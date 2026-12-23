/**
 * Phase 14 — Unified Capability Routing, Autonomy Profiles & Multi-Agent Specialist Roles.
 *
 * Reuses existing Skills Router, Agents Registry, Commands Registry, MCP servers,
 * Plugins, Local Tool Registry, Pipeline Templates, and central Permission Engine.
 * NEVER selects unavailable tools or executes untrusted plugins/MCP components.
 */

import type {
  AgentRecord,
  McpServerConfig,
  PermissionMode,
  PluginRecord,
  SkillActivationMode,
  SkillRecord,
  SlashCommandRecord,
} from '../../shared/types.js';
import type { LocalToolRecord } from '../local/index.js';
import { BUILTIN_PIPELINE_TEMPLATES, selectPipelineTemplateForGoal } from '../pipeline/templates.js';
import type { DomainPackDefinition } from '../projects/types.js';
import { evaluateExtensionAction } from '../permissions.js';
import { routeSkillsForTask, type SkillRouterCache } from '../extensions/skillRouter.js';
import type {
  CapabilityRoutingResult,
  CapabilitySkipItem,
  OperatorAutonomyProfile,
  OperatorTaskNode,
  ProviderCandidateInfo,
  SpecialistAgentRole,
} from './types.js';

export interface AutonomyProfileMeta {
  id: OperatorAutonomyProfile;
  label: string;
  description: string;
  mapsToPermissionMode: PermissionMode;
}

export const AUTONOMY_PROFILES: Record<OperatorAutonomyProfile, AutonomyProfileMeta> = {
  planning_only: {
    id: 'planning_only',
    label: 'Planning Only',
    description: 'Drafts objective understanding, capability routing, and task DAGs without executing any operations.',
    mapsToPermissionMode: 'plan',
  },
  confirm_actions: {
    id: 'confirm_actions',
    label: 'Confirm Actions',
    description: 'Executes read-only steps and asks approval before edits, commands, pipelines, or external actions.',
    mapsToPermissionMode: 'default',
  },
  trusted_workspace: {
    id: 'trusted_workspace',
    label: 'Trusted Workspace',
    description: 'Runs ordinary authorized operations inside approved roots with minimal interruptions; still requires explicit approval for destructive, publishing, credential, or outside-root actions.',
    mapsToPermissionMode: 'acceptEdits',
  },
};

export interface SpecialistRoleMeta {
  role: SpecialistAgentRole;
  label: string;
  defaultAgentSlug: string;
  focus: string;
  keywords: RegExp;
}

export const SPECIALIST_AGENT_ROLES: readonly SpecialistRoleMeta[] = [
  { role: 'planner', label: 'Planner', defaultAgentSlug: 'planner', focus: 'Objective decomposition, milestones, and sequencing.', keywords: /plan|scope|milestone|roadmap|break\s*down/i },
  { role: 'researcher', label: 'Researcher', defaultAgentSlug: 'explorer', focus: 'Evidence gathering, repository inspection, and citations.', keywords: /research|source|inspect|find|explore|literature|data/i },
  { role: 'architect', label: 'Architect', defaultAgentSlug: 'architect', focus: 'System structure, interfaces, schemas, and dependencies.', keywords: /architect|schema|design\s*system|structure|api\s*spec/i },
  { role: 'developer', label: 'Developer', defaultAgentSlug: 'coder', focus: 'Implementation, refactoring, scripts, and build automation.', keywords: /code|build|implement|develop|script|feature|website|app|android/i },
  { role: 'designer', label: 'Designer', defaultAgentSlug: 'designer', focus: 'Visual identity, typography, layouts, 2D/3D concept work.', keywords: /brand|logo|palette|typography|graphic|ui|layout|concept|3d|environment/i },
  { role: 'animator', label: 'Animator', defaultAgentSlug: 'animator', focus: 'Character rigs, blocking, keyframes, and Blender actions.', keywords: /animat|rig|keyframe|storyboard|scene|blender|character|shot/i },
  { role: 'video_editor', label: 'Video Editor', defaultAgentSlug: 'editor', focus: 'Timelines, FFmpeg encoding, audio mixing, and subtitles.', keywords: /video|edit|ffmpeg|subtitle|srt|audio|mix|loudness|episode|concat/i },
  { role: 'tester', label: 'Tester', defaultAgentSlug: 'verifier', focus: 'Automated tests, builds, and runtime verification.', keywords: /test|build|lint|typecheck|compile|assert/i },
  { role: 'reviewer', label: 'Reviewer', defaultAgentSlug: 'reviewer', focus: 'Code, design, security, and continuity critiques.', keywords: /review|audit|critique|continuity|canon|security/i },
  { role: 'quality_controller', label: 'Quality Controller', defaultAgentSlug: 'qa', focus: 'Completion gates, FFprobe checks, and deliverable readiness.', keywords: /qa|quality|ffprobe|verify|gate|check|validate|ready|export/i },
  { role: 'documentation_specialist', label: 'Documentation Specialist', defaultAgentSlug: 'documenter', focus: 'Reports, briefs, SOPs, runbooks, and release notes.', keywords: /doc|report|summary|brief|readme|guide|lesson|curriculum|marketing/i },
  { role: 'project_coordinator', label: 'Project Coordinator', defaultAgentSlug: 'coordinator', focus: 'Cross-stage handoffs, dependencies, and status tracking.', keywords: /coordinat|launch|schedule|handoff|manage|campaign|deliver/i },
];

export function getSpecialistRoleMeta(role: SpecialistAgentRole): SpecialistRoleMeta {
  return SPECIALIST_AGENT_ROLES.find((r) => r.role === role) || SPECIALIST_AGENT_ROLES[0];
}

export function inferSpecialistRoleForText(text: string): SpecialistAgentRole {
  for (const meta of SPECIALIST_AGENT_ROLES) {
    if (meta.keywords.test(text)) return meta.role;
  }
  return 'project_coordinator';
}

/**
 * Selects the best confirmed & connected AI provider/model for a given reasoning role.
 * NEVER claims a provider is available unless configured && connected are true.
 */
export function selectProviderForRole(
  providers: ProviderCandidateInfo[],
  purpose: 'planning' | 'coding' | 'reasoning' | 'analysis'
): { providerId: ProviderCandidateInfo['providerId']; model: string; role: string; reason: string } | undefined {
  const usable = providers.filter((p) => p.configured && p.connected);
  if (usable.length === 0) return undefined;
  const matching = usable.filter((p) => p.capabilities.includes(purpose));
  const pool = matching.length > 0 ? matching : usable;
  const ranked = [...pool].sort((a, b) => (b.contextLimit || 0) - (a.contextLimit || 0));
  const best = ranked[0];
  return {
    providerId: best.providerId,
    model: best.model,
    role: purpose,
    reason: matching.length > 0
      ? `Confirmed provider supporting ${purpose} (context ${best.contextLimit ? `${Math.round(best.contextLimit / 1000)}k` : 'default'}).`
      : `Fallback confirmed provider (${best.providerId}) selected for ${purpose}.`,
  };
}

/**
 * Maps domain pack specialized agent names + task needs to real enabled registry agents.
 * Always falls back cleanly to specialist role labels without inventing tool permissions.
 */
export function resolveSpecialistAgentsForDomain(
  domainPack: DomainPackDefinition,
  registryAgents: AgentRecord[]
): Array<{ role: SpecialistAgentRole; agentName: string; scope: string }> {
  const enabled = registryAgents.filter((a) => a.enabled && a.compatStatus !== 'incompatible');
  const out: Array<{ role: SpecialistAgentRole; agentName: string; scope: string }> = [];
  const usedRoles = new Set<SpecialistAgentRole>();

  const findAgent = (slug: string): AgentRecord | undefined => {
    const clean = slug.toLowerCase();
    return (
      enabled.find((a) => a.name.toLowerCase() === clean) ||
      enabled.find((a) => a.name.toLowerCase().includes(clean) || clean.includes(a.name.toLowerCase()))
    );
  };

  for (const spec of domainPack.specializedAgents) {
    const role = inferSpecialistRoleForText(spec);
    if (usedRoles.has(role)) continue;
    usedRoles.add(role);
    const match = findAgent(spec);
    out.push({
      role,
      agentName: match ? match.name : spec,
      scope: match ? match.scope : 'role',
    });
  }

  // Ensure planner & quality_controller exist for coordinated reviews
  for (const requiredRole of ['planner', 'quality_controller'] as SpecialistAgentRole[]) {
    if (!usedRoles.has(requiredRole)) {
      const meta = getSpecialistRoleMeta(requiredRole);
      const match = findAgent(meta.defaultAgentSlug);
      out.push({
        role: requiredRole,
        agentName: match ? match.name : meta.defaultAgentSlug,
        scope: match ? match.scope : 'role',
      });
    }
  }
  return out;
}

/**
 * Unified capability routing across all TriCode registries.
 * Strictly blocks untrusted MCP/plugins and refuses to claim unavailable local tools exist.
 */
export function routeCapabilitiesForObjective(params: {
  objective: string;
  domainPack: DomainPackDefinition;
  skills: SkillRecord[];
  agents: AgentRecord[];
  commands: SlashCommandRecord[];
  mcpServers: McpServerConfig[];
  plugins: PluginRecord[];
  localTools: LocalToolRecord[];
  bridgeConnected: boolean;
  providers: ProviderCandidateInfo[];
  skillActivationMode?: SkillActivationMode;
  maxSkillsPerTask?: number;
  excludedSkillIds?: string[];
  routerCache?: SkillRouterCache;
}): CapabilityRoutingResult {
  const skippedUnavailable: CapabilitySkipItem[] = [];

  // 1. Skills (reuse existing Skill Router)
  const connectedMcpNames = params.mcpServers
    .filter((m) => m.enabled && m.trusted && m.status === 'connected')
    .map((m) => m.name);
  let selectedSkills: string[] = [];
  if (params.skills.length > 0 && params.skillActivationMode !== 'disabled') {
    const routed = routeSkillsForTask({
      prompt: `${params.objective} ${params.domainPack.name} ${params.domainPack.workflowStages.join(' ')}`,
      skills: params.skills,
      mode: params.skillActivationMode || 'automatic',
      maxSkills: params.maxSkillsPerTask ?? 4,
      excludedSkillIds: params.excludedSkillIds || [],
      connectedMcpServers: connectedMcpNames,
      cache: params.routerCache,
      allowExplicitMention: true,
    });
    selectedSkills = routed.selected.map((s) => s.skill.name);
    for (const sk of routed.skippedBlocked || []) {
      skippedUnavailable.push({ kind: 'skill', name: sk.skill.name, reason: sk.reasons.join('; ') });
    }
  }

  // 2. Agents (reuse registry + domain pack specialists)
  const selectedAgents = resolveSpecialistAgentsForDomain(params.domainPack, params.agents);

  // 3. Commands (exclude user-only / disabled)
  const selectedCommands: string[] = [];
  const objLower = params.objective.toLowerCase();
  for (const cmd of params.commands) {
    if (!cmd.enabled || cmd.compatStatus === 'incompatible' || cmd.compatStatus === 'invalid') continue;
    if (cmd.disableModelInvocation === true) {
      skippedUnavailable.push({ kind: 'command', name: cmd.command, reason: 'User-only command (disableModelInvocation).' });
      continue;
    }
    const nameTok = cmd.command.replace(/^\//, '').toLowerCase();
    if (objLower.includes(nameTok) || objLower.includes(cmd.command.toLowerCase())) {
      selectedCommands.push(cmd.command);
    }
  }

  // 4. MCP Tools (ONLY enabled && trusted && connected)
  const selectedMcpTools: string[] = [];
  for (const srv of params.mcpServers) {
    if (!srv.enabled) {
      skippedUnavailable.push({ kind: 'mcp', name: srv.name, reason: 'MCP server is disabled.' });
      continue;
    }
    if (!srv.trusted) {
      skippedUnavailable.push({ kind: 'mcp', name: srv.name, reason: 'Untrusted MCP server blocked by security policy.' });
      continue;
    }
    if (srv.status !== 'connected') {
      skippedUnavailable.push({ kind: 'mcp', name: srv.name, reason: `MCP server status is "${srv.status}" (not connected).` });
      continue;
    }
    for (const t of srv.tools.slice(0, 6)) {
      selectedMcpTools.push(t.qualifiedName || `${srv.name}.${t.name}`);
    }
  }

  // 5. Plugins (ONLY enabled && trusted && active)
  const selectedPlugins: string[] = [];
  for (const pl of params.plugins) {
    if (!pl.trusted) {
      skippedUnavailable.push({ kind: 'plugin', name: pl.name, reason: 'Untrusted plugin blocked by security policy.' });
      continue;
    }
    if (!pl.enabled || !pl.active) {
      skippedUnavailable.push({ kind: 'plugin', name: pl.name, reason: 'Plugin is not enabled/active.' });
      continue;
    }
    selectedPlugins.push(pl.name);
  }

  // 6. Local Executables (ONLY installed_verified when Bridge connected)
  const selectedLocalTools: string[] = [];
  const toolById = new Map(params.localTools.map((t) => [t.id.toLowerCase(), t]));
  for (const reqTool of params.domainPack.requiredTools) {
    const key = reqTool.toLowerCase();
    if (!params.bridgeConnected) {
      skippedUnavailable.push({
        kind: 'local_tool',
        name: reqTool,
        reason: 'Companion Bridge disconnected; local tool availability unverified.',
      });
      continue;
    }
    const found = toolById.get(key) || params.localTools.find((t) => t.name.toLowerCase() === key);
    if (found && found.status === 'installed_verified') {
      selectedLocalTools.push(found.id);
    } else {
      skippedUnavailable.push({
        kind: 'local_tool',
        name: reqTool,
        reason: found ? `Local tool status is "${found.status}".` : 'Local tool not discovered on connected device.',
      });
    }
  }

  // 7. Pipeline Template (reuse Phase 11 templates)
  const matchedTemplate = selectPipelineTemplateForGoal(params.objective);
  const selectedPipelineTemplateId =
    matchedTemplate?.id ||
    params.domainPack.pipelineTemplateIds.find((tid) => BUILTIN_PIPELINE_TEMPLATES.some((t) => t.id === tid));

  // 8. Provider Selection (strictly confirmed & connected)
  const purpose =
    params.domainPack.category === 'engineering'
      ? 'coding'
      : params.domainPack.category === 'knowledge'
      ? 'analysis'
      : 'planning';
  const selectedProvider = selectProviderForRole(params.providers, purpose);
  if (!selectedProvider) {
    skippedUnavailable.push({
      kind: 'provider',
      name: 'ai-provider',
      reason: 'No confirmed/connected AI provider available; using deterministic fallback.',
    });
  }

  return {
    selectedSkills,
    selectedAgents,
    selectedCommands,
    selectedMcpTools,
    selectedPlugins,
    selectedLocalTools,
    selectedPipelineTemplateId,
    selectedProvider,
    skippedUnavailable,
  };
}

/**
 * Central permission gate for Universal AI Operator tasks across all 3 Autonomy Profiles.
 * Destructive, external_publish, credential, and outside_root actions ALWAYS require
 * explicit approval or hard-deny — even inside Trusted Workspace mode.
 */
export function evaluateOperatorTaskPermission(params: {
  profile: OperatorAutonomyProfile;
  action: OperatorTaskNode['permissionAction'];
  taskTitle: string;
  trustedWorkspaceRoot?: boolean;
  denyRules?: string[];
  allowRules?: string[];
  commandText?: string;
}): { decision: 'allow' | 'ask' | 'deny'; reason: string } {
  const { profile, action, taskTitle } = params;

  // Hard security boundaries across ALL profiles
  if (action === 'outside_root') {
    const ext = evaluateExtensionAction({
      subsystem: 'local-exec',
      actionName: taskTitle,
      mode: AUTONOMY_PROFILES[profile].mapsToPermissionMode,
      outsideApprovedRoot: true,
    });
    return { decision: ext.decision, reason: ext.reason };
  }
  if (action === 'credential') {
    const ext = evaluateExtensionAction({
      subsystem: 'local-exec',
      actionName: taskTitle,
      mode: AUTONOMY_PROFILES[profile].mapsToPermissionMode,
      attemptsSecretRead: true,
    });
    return { decision: ext.decision, reason: ext.reason };
  }

  // Always check explicit deny rules / destructive patterns first
  if (action === 'destructive' || action === 'external_publish') {
    return {
      decision: profile === 'planning_only' ? 'deny' : 'ask',
      reason:
        action === 'destructive'
          ? `Destructive action ("${taskTitle}") ALWAYS requires explicit user approval.`
          : `External publishing/irreversible action ("${taskTitle}") ALWAYS requires explicit user approval.`,
    };
  }

  if (profile === 'planning_only') {
    if (action === 'read') {
      return { decision: 'allow', reason: 'Read-only inspection allowed in Planning Only profile.' };
    }
    return { decision: 'deny', reason: 'Blocked in Planning Only profile; approve or switch autonomy profile to execute.' };
  }

  if (profile === 'confirm_actions') {
    if (action === 'read') {
      return { decision: 'allow', reason: 'Read-only step auto-allowed.' };
    }
    return { decision: 'ask', reason: `Confirm Actions profile requires approval for "${taskTitle}".` };
  }

  // trusted_workspace: ordinary read/edit/exec allowed inside approved workspace boundaries
  if (action === 'read' || action === 'edit') {
    return { decision: 'allow', reason: 'Authorized within Trusted Workspace boundaries.' };
  }
  if (action === 'exec') {
    if (params.trustedWorkspaceRoot === false) {
      return { decision: 'ask', reason: 'Workspace root is not yet marked trusted; confirm execution.' };
    }
    if (params.commandText && /\b(rm\s+-rf|del\s+\/s|git\s+push\s+--force|git\s+reset\s+--hard|sudo\s+)\b/i.test(params.commandText)) {
      return { decision: 'ask', reason: 'Potentially destructive command requires explicit approval even in Trusted Workspace.' };
    }
    return { decision: 'allow', reason: 'Authorized workspace execution inside Trusted Workspace profile.' };
  }

  return { decision: 'ask', reason: `Confirmation required for "${taskTitle}".` };
}
