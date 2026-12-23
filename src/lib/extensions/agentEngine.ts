/**
 * Native Subagents Engine for Claude Code `.claude/agents/*.md`.
 * Supports full frontmatter (model, tools, disallowedTools, permissionMode, skills,
 * memory, background, isolation) while preserving all unknown keys verbatim.
 *
 * AgentExecutor runs delegated subagents SEQUENTIALLY through the shared
 * permission engine and tool executor — never fakes parallel execution.
 */

import type {
  AgentExecutionRecord,
  AgentRecord,
  PermissionMode,
} from '../../shared/types.js';
import { computeContentHash, normalizeSlug } from './skillEngine.js';
import { parseYamlFrontmatter, toOptionalBoolean, toStringArray } from './yamlFrontmatter.js';

const KNOWN_AGENT_KEYS = new Set([
  'name',
  'description',
  'model',
  'tools',
  'allowedTools',
  'allowed-tools',
  'disallowedTools',
  'disallowed-tools',
  'permissionMode',
  'permission-mode',
  'skills',
  'memory',
  'background',
  'isolation',
]);

const VALID_PERMISSION_MODES = new Set<PermissionMode>([
  'default',
  'acceptEdits',
  'plan',
  'auto',
  'dontAsk',
  'bypassPermissions',
]);

export function parseAgentRecord(params: {
  filePath: string;
  relativePath: string;
  rawContent: string;
  scope: AgentRecord['scope'];
  pluginName?: string;
  enabled?: boolean;
}): AgentRecord {
  const parsed = parseYamlFrontmatter(params.rawContent);
  const data = parsed.data;
  const baseName = params.relativePath
    .replace(/\\/g, '/')
    .split('/')
    .pop()
    ?.replace(/\.md$/i, '') || 'agent';

  const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : baseName;
  const unknownKeys = Object.keys(data).filter((k) => !KNOWN_AGENT_KEYS.has(k));

  const rawPerm = typeof (data.permissionMode ?? data['permission-mode']) === 'string'
    ? String(data.permissionMode ?? data['permission-mode']).trim()
    : undefined;
  const permissionMode =
    rawPerm && VALID_PERMISSION_MODES.has(rawPerm as PermissionMode)
      ? (rawPerm as PermissionMode)
      : undefined;

  const tools = toStringArray(data.tools ?? data.allowedTools ?? data['allowed-tools']);
  const disallowedTools = toStringArray(data.disallowedTools ?? data['disallowed-tools']);
  const skills = toStringArray(data.skills);

  return {
    id: `agent_${params.scope}_${computeContentHash(params.filePath.replace(/\\/g, '/').toLowerCase())}`,
    name,
    description: typeof data.description === 'string' ? data.description.trim() : '',
    scope: params.scope,
    filePath: params.filePath,
    pluginName: params.pluginName,
    model: typeof data.model === 'string' && data.model.trim() ? data.model.trim() : undefined,
    tools: tools.length > 0 ? tools : undefined,
    disallowedTools: disallowedTools.length > 0 ? disallowedTools : undefined,
    permissionMode,
    skills: skills.length > 0 ? skills : undefined,
    memory: typeof data.memory === 'string' && data.memory.trim() ? data.memory.trim() : undefined,
    background: toOptionalBoolean(data.background),
    isolation: typeof data.isolation === 'string' && data.isolation.trim() ? data.isolation.trim() : undefined,
    instructions: parsed.body.trim(),
    rawFrontmatter: data,
    unknownKeys,
    enabled: params.enabled !== false,
    parseErrors: parsed.parseErrors,
  };
}

export function resolveAgentByName(agents: AgentRecord[], query: string): AgentRecord | undefined {
  const clean = query.replace(/^@?agent-?/i, '').trim().toLowerCase();
  if (!clean) return undefined;
  return (
    agents.find((a) => a.enabled && a.name.toLowerCase() === clean) ||
    agents.find((a) => a.enabled && normalizeSlug(a.name) === normalizeSlug(clean))
  );
}

/**
 * Checks whether a specific tool call is allowed by an agent's scoped tool restrictions.
 * Deny always overrides allow. Empty `tools` means inherit parent toolset.
 */
export function isToolAllowedForAgent(agent: AgentRecord, toolName: string): { allowed: boolean; reason?: string } {
  const norm = toolName.trim().toLowerCase();
  if (agent.disallowedTools && agent.disallowedTools.some((d) => d.toLowerCase() === norm || d === '*')) {
    return { allowed: false, reason: `Tool "${toolName}" is disallowed by agent "${agent.name}".` };
  }
  if (agent.tools && agent.tools.length > 0) {
    const allowed = agent.tools.some((t) => {
      const tl = t.toLowerCase();
      return tl === norm || tl === '*' || (tl.endsWith('*') && norm.startsWith(tl.slice(0, -1)));
    });
    if (!allowed) {
      return { allowed: false, reason: `Tool "${toolName}" is outside agent "${agent.name}"'s allowed tools (${agent.tools.join(', ')}).` };
    }
  }
  return { allowed: true };
}

export interface RunAgentDelegationParams {
  agent: AgentRecord;
  task: string;
  parentModel: string;
  parentPermissionMode: PermissionMode;
  executeSubtask: (ctx: {
    agent: AgentRecord;
    task: string;
    systemPrompt: string;
    model: string;
    effectivePermissionMode: PermissionMode;
    isToolPermitted: (toolName: string) => { allowed: boolean; reason?: string };
  }) => Promise<{ output: string; toolCallsCount: number; error?: string }>;
}

/**
 * Executes a single delegated agent sequentially and returns an audit record.
 * Never escalates permissionMode above the parent unless the agent itself restricts it.
 */
export async function executeAgentDelegation(
  params: RunAgentDelegationParams
): Promise<AgentExecutionRecord> {
  const { agent, task, parentModel, parentPermissionMode } = params;
  // Never silently escalate permissions to bypassPermissions from an imported agent definition.
  const effectivePermissionMode: PermissionMode =
    agent.permissionMode && agent.permissionMode !== 'bypassPermissions'
      ? agent.permissionMode
      : parentPermissionMode;

  const model = agent.model && agent.model !== 'inherit' ? agent.model : parentModel;
  const startedAt = Date.now();
  const record: AgentExecutionRecord = {
    id: `agrun_${startedAt}_${Math.random().toString(36).slice(2, 7)}`,
    agentId: agent.id,
    agentName: agent.name,
    task,
    model,
    allowedTools: agent.tools,
    disallowedTools: agent.disallowedTools,
    permissionMode: effectivePermissionMode,
    status: 'running',
    startedAt,
    toolCallsCount: 0,
  };

  if (!agent.enabled) {
    return {
      ...record,
      status: 'denied',
      completedAt: Date.now(),
      error: `Agent "${agent.name}" is disabled.`,
    };
  }

  const systemParts = [
    `You are delegated subagent "${agent.name}".`,
    agent.description ? `Role: ${agent.description}` : '',
    agent.instructions ? `Instructions:\n${agent.instructions}` : '',
    agent.tools?.length ? `Allowed tools: ${agent.tools.join(', ')}` : '',
    agent.disallowedTools?.length ? `Disallowed tools: ${agent.disallowedTools.join(', ')}` : '',
    agent.skills?.length ? `Associated skills: ${agent.skills.join(', ')}` : '',
    'Execution is sequential and governed by TriCode Studio permission controls. Report concise findings back to the parent session.',
  ].filter(Boolean);

  try {
    const res = await params.executeSubtask({
      agent,
      task,
      systemPrompt: systemParts.join('\n\n'),
      model,
      effectivePermissionMode,
      isToolPermitted: (toolName) => isToolAllowedForAgent(agent, toolName),
    });
    const completedAt = Date.now();
    return {
      ...record,
      status: res.error ? 'error' : 'completed',
      completedAt,
      durationMs: completedAt - startedAt,
      output: res.output,
      error: res.error,
      toolCallsCount: res.toolCallsCount,
    };
  } catch (err) {
    const completedAt = Date.now();
    return {
      ...record,
      status: 'error',
      completedAt,
      durationMs: completedAt - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

// =====================================================================
// Phase 3: Centralized Agent Registry, Native Agents & Isolated Memory
// =====================================================================

const AGENT_SCOPE_PRIORITY: Record<AgentRecord['scope'], number> = {
  project: 10,
  user: 20,
  plugin: 30,
  library: 40,
  native: 50,
};

/**
 * Built-in native TriCode agents available in BOTH Claude Code Terminal and Automatic CLI
 * even when no local `.claude/agents/*.md` files exist on disk.
 * Scoped/user/project agents with the same name always override native defaults.
 */
export function createNativeTriCodeAgents(): AgentRecord[] {
  const defs: Array<{
    name: string;
    description: string;
    tools?: string[];
    disallowedTools?: string[];
    permissionMode?: PermissionMode;
    instructions: string;
    skills?: string[];
  }> = [
    {
      name: 'explorer',
      description: 'Read-only codebase exploration, architecture mapping, dependency tracing, and fast search.',
      tools: ['Read', 'Glob', 'Grep', 'WebFetch', 'ActivateSkill', 'ReadSkillResource'],
      disallowedTools: ['Write', 'Edit', 'Delete', 'Bash'],
      permissionMode: 'plan',
      instructions:
        'Map project files, locate symbols, trace data flow, and summarize findings concisely with exact file paths. Never modify files.',
    },
    {
      name: 'coder',
      description: 'Focused implementation specialist for writing, editing, and refactoring application code cleanly.',
      tools: ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'Bash', 'ActivateSkill', 'ReadSkillResource'],
      instructions:
        'Implement the assigned change cleanly following existing project patterns, keep edits surgical, and verify syntax/logic before returning.',
    },
    {
      name: 'reviewer',
      description: 'Quality reviewer specializing in bug detection, security hardening, edge cases, and regression checks.',
      tools: ['Read', 'Glob', 'Grep', 'ActivateSkill', 'ReadSkillResource'],
      disallowedTools: ['Write', 'Edit', 'Delete'],
      permissionMode: 'plan',
      instructions:
        'Critically inspect code, diffs, and execution reports for bugs, missing checks, security flaws, or regressions. Return actionable findings.',
    },
    {
      name: 'verifier',
      description: 'Test and build verification agent that runs checks, inspects exit codes, and confirms fixes honestly.',
      tools: ['Read', 'Glob', 'Grep', 'Bash', 'ActivateSkill', 'ReadSkillResource'],
      instructions:
        'Execute relevant tests, typechecks, or build commands, analyze actual stdout/stderr and exit codes, and report pass/fail results honestly.',
    },
  ];

  return defs.map((d) => ({
    id: `agent_native_${normalizeSlug(d.name)}`,
    name: d.name,
    description: d.description,
    scope: 'native',
    filePath: `tricode://native/agents/${d.name}.md`,
    sourceLabel: 'TriCode Native',
    tools: d.tools,
    disallowedTools: d.disallowedTools,
    permissionMode: d.permissionMode,
    skills: d.skills,
    instructions: d.instructions,
    rawFrontmatter: { name: d.name, description: d.description, native: true },
    unknownKeys: [],
    enabled: true,
    compatStatus: 'compatible',
    dependencyStatus: 'ready',
    missingDependencies: [],
    parseErrors: [],
  }));
}

export function evaluateAgentDependencies(
  agent: AgentRecord,
  options?: {
    availableSkillNames?: ReadonlySet<string>;
    connectedMcpServers?: ReadonlySet<string>;
    binaryStatuses?: Record<string, { available: boolean }>;
  }
): Pick<AgentRecord, 'compatStatus' | 'dependencyStatus' | 'missingDependencies'> {
  if (agent.parseErrors.length > 0) {
    return {
      compatStatus: 'incompatible',
      dependencyStatus: 'unknown',
      missingDependencies: agent.parseErrors.slice(0, 3),
    };
  }

  const missing: string[] = [];
  let hasMissingMcp = false;

  if (agent.tools && options?.connectedMcpServers) {
    for (const t of agent.tools) {
      if (t.startsWith('mcp__')) {
        const srv = t.split('__')[1];
        if (srv && !options.connectedMcpServers.has(srv)) {
          hasMissingMcp = true;
          missing.push(`mcp:${srv}`);
        }
      }
    }
  }

  if (agent.skills && options?.availableSkillNames && options.availableSkillNames.size > 0) {
    for (const sk of agent.skills) {
      const norm = normalizeSlug(sk);
      if (!options.availableSkillNames.has(norm)) {
        missing.push(`skill:${sk}`);
      }
    }
  }

  if (options?.binaryStatuses) {
    const rawDeps = Array.isArray(agent.rawFrontmatter?.dependencies)
      ? agent.rawFrontmatter.dependencies.map(String)
      : [];
    for (const dep of rawDeps) {
      const st = options.binaryStatuses[dep.toLowerCase()];
      if (st && !st.available) {
        missing.push(`tool:${dep}`);
      }
    }
  }

  if (hasMissingMcp) {
    return {
      compatStatus: 'requires-mcp',
      dependencyStatus: 'missing-mcp',
      missingDependencies: Array.from(new Set(missing)),
    };
  }
  if (missing.some((m) => m.startsWith('tool:'))) {
    return {
      compatStatus: 'requires-local-tools',
      dependencyStatus: 'missing-deps',
      missingDependencies: Array.from(new Set(missing)),
    };
  }
  if (missing.length > 0) {
    return {
      compatStatus: 'partial',
      dependencyStatus: 'missing-deps',
      missingDependencies: Array.from(new Set(missing)),
    };
  }
  return {
    compatStatus: 'compatible',
    dependencyStatus: 'ready',
    missingDependencies: [],
  };
}

/**
 * Merges discovered, imported, and native TriCode agents into one deduplicated registry.
 * Precedence: project > user > plugin > library > native.
 * Respects `disabledAgentIds` uniformly across Terminal and Automatic CLI.
 */
export function mergeAndDeduplicateAgents(
  discoveredAgents: AgentRecord[],
  disabledIds: Iterable<string> = [],
  options?: {
    includeNative?: boolean;
    availableSkillNames?: ReadonlySet<string>;
    connectedMcpServers?: ReadonlySet<string>;
    binaryStatuses?: Record<string, { available: boolean }>;
  }
): AgentRecord[] {
  const disabled = disabledIds instanceof Set ? disabledIds : new Set(disabledIds);
  const candidates: AgentRecord[] = [
    ...discoveredAgents,
    ...(options?.includeNative !== false ? createNativeTriCodeAgents() : []),
  ];

  const bySlug = new Map<string, AgentRecord>();
  for (const agent of candidates) {
    const key = normalizeSlug(agent.name);
    const existing = bySlug.get(key);
    if (
      !existing ||
      AGENT_SCOPE_PRIORITY[agent.scope] < AGENT_SCOPE_PRIORITY[existing.scope] ||
      (AGENT_SCOPE_PRIORITY[agent.scope] === AGENT_SCOPE_PRIORITY[existing.scope] &&
        Boolean(agent.imported) &&
        !existing.imported)
    ) {
      bySlug.set(key, agent);
    }
  }

  return Array.from(bySlug.values())
    .sort((a, b) => AGENT_SCOPE_PRIORITY[a.scope] - AGENT_SCOPE_PRIORITY[b.scope] || a.name.localeCompare(b.name))
    .map((agent) => {
      const deps = evaluateAgentDependencies(agent, options);
      return {
        ...agent,
        enabled: !disabled.has(agent.id) && !disabled.has(agent.filePath),
        compatStatus: deps.compatStatus,
        dependencyStatus: deps.dependencyStatus,
        missingDependencies: deps.missingDependencies,
      };
    });
}

// Isolated per-agent memory buffer (no cross-agent pollution)
const agentMemoryStore = new Map<string, string[]>();
const MAX_AGENT_MEMORY_ENTRIES = 12;

export function getAgentMemory(agentId: string): string[] {
  return [...(agentMemoryStore.get(agentId) || [])];
}

export function appendAgentMemory(agentId: string, note: string): string[] {
  const clean = note.trim().slice(0, 600);
  if (!clean) return getAgentMemory(agentId);
  const prev = agentMemoryStore.get(agentId) || [];
  const next = [...prev, clean].slice(-MAX_AGENT_MEMORY_ENTRIES);
  agentMemoryStore.set(agentId, next);
  return [...next];
}

export function clearAgentMemory(agentId?: string): void {
  if (agentId) agentMemoryStore.delete(agentId);
  else agentMemoryStore.clear();
}

export function buildAgentSystemPrompt(params: {
  agent: AgentRecord;
  effectivePermissionMode: PermissionMode;
  rulesPrompt?: string;
  routedSkillsPrompt?: string;
  workspaceSummary?: string;
  memoryNotes?: string[];
  dependencyOutputs?: Array<{ taskId: string; agentName: string; output: string }>;
}): string {
  const { agent, effectivePermissionMode } = params;
  const parts: string[] = [
    `You are TriCode Studio agent "${agent.name}" (scope=${agent.scope}, permissionMode=${effectivePermissionMode}).`,
    agent.description ? `Role: ${agent.description}` : '',
    agent.instructions ? `Agent Instructions:\n${agent.instructions}` : '',
    agent.tools?.length ? `Allowed tools: ${agent.tools.join(', ')}` : 'Allowed tools: inherited from parent session',
    agent.disallowedTools?.length ? `Disallowed tools: ${agent.disallowedTools.join(', ')}` : '',
    agent.skills?.length ? `Preferred skills: ${agent.skills.join(', ')}` : '',
  ];

  if (params.rulesPrompt?.trim()) {
    parts.push(`Project Instructions & Rules:\n${params.rulesPrompt.trim()}`);
  }
  if (params.routedSkillsPrompt?.trim()) {
    parts.push(params.routedSkillsPrompt.trim());
  }
  if (params.workspaceSummary?.trim()) {
    parts.push(`Workspace Context:\n${params.workspaceSummary.trim()}`);
  }
  const mem = params.memoryNotes && params.memoryNotes.length > 0 ? params.memoryNotes : getAgentMemory(agent.id);
  if (mem.length > 0) {
    parts.push(`Isolated Agent Memory (${agent.name}):\n${mem.map((m) => `- ${m}`).join('\n')}`);
  }
  if (params.dependencyOutputs && params.dependencyOutputs.length > 0) {
    parts.push(
      `Prior Task Outputs:\n${params.dependencyOutputs
        .map((d) => `[${d.taskId} · ${d.agentName}]\n${d.output.slice(0, 1500)}`)
        .join('\n\n')}`
    );
  }
  parts.push(
    'Stay strictly within your assigned scope and tool permissions. Be concise, factual, and report concrete findings or errors back to the orchestrator.'
  );
  return parts.filter(Boolean).join('\n\n');
}

/**
 * Picks the most suitable enabled agent for a task description when no explicit agent name is given.
 */
export function selectBestAgentForTask(agents: AgentRecord[], taskPrompt: string): AgentRecord | undefined {
  const enabled = agents.filter((a) => a.enabled && a.compatStatus !== 'incompatible');
  if (enabled.length === 0) return undefined;
  const text = taskPrompt.toLowerCase();

  // Exact @agent-<name> mention always wins
  const mention = text.match(/@agent-([a-z0-9_-]+)/i);
  if (mention) {
    const direct = resolveAgentByName(enabled, mention[1]);
    if (direct) return direct;
  }

  let best: { agent: AgentRecord; score: number } | null = null;
  for (const agent of enabled) {
    let score = 0;
    const descTokens = `${agent.name} ${agent.description} ${(agent.skills || []).join(' ')}`
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3);
    for (const tok of new Set(descTokens)) {
      if (text.includes(tok)) score += tok === agent.name.toLowerCase() ? 6 : 2;
    }
    if (/review|audit|security|bug|check|regress/.test(text) && /review/.test(agent.name.toLowerCase())) {
      score += 5;
    }
    if (/test|verify|build|typecheck|lint|tsc|compile/.test(text) && /verif|test/.test(agent.name.toLowerCase())) {
      score += 5;
    }
    if (/find|search|explore|map|locate|inspect|trace|where/.test(text) && /explor|search|research/.test(agent.name.toLowerCase())) {
      score += 5;
    }
    if (/implement|build|create|fix|refactor|write|edit|add|update/.test(text) && /cod|dev|build/.test(agent.name.toLowerCase())) {
      score += 4;
    }
    // Prefer scoped project/user/plugin agents over native defaults on ties
    score += (60 - AGENT_SCOPE_PRIORITY[agent.scope]) * 0.01;
    if (!best || score > best.score) {
      best = { agent, score };
    }
  }
  return best?.agent || enabled[0];
}

