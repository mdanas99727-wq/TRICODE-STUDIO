import {
  AiRouterConfig,
  AutoCliCycleRecord,
  AutoCliFatalErrorKind,
  AutoCliMode,
  AutoCliPauseReason,
  AutoCliRunLog,
  AutoCliStatus,
  BrainDecision,
  BridgeConfig,
  CliCommandSummary,
  CliExecutionReport,
  ExecutionEngine,
  GeminiKeyPoolConfig,
  ProviderId,
  RouterProviderId,
  TerminalEntry,
  WorkspaceProject,
} from '../shared/types';
import { computeDiffStats } from './geminiHistory';
import { formatCooldownRemaining, getEarliestModelCooldown } from './geminiKeyPool';
import { getRouterStatusSummary, parseRouterTarget } from './aiRouter';
import { assembleUnifiedBrainPrompt } from './brain/promptAssembler.js';
import { mapReasoningEffortForProvider } from './brain/capabilityAdapters.js';
import type { BrainConfig, BrainProfileManifest } from './brain/types.js';
import {
  classifyEmptyBrainResponse,
  type BrainStreamDiagnostics,
} from './streamParsing.js';

/**
 * Harmless notice emitted by Claude Code CLI when run against FreeLLMAPI's `auto` model ID.
 * Never treat this as a fatal error or inflate error counts.
 */
export function isHarmlessClaudeCliNotice(text?: string | null): boolean {
  if (!text) return false;
  return /\[claude-code:unrecognized_model\]/i.test(text);
}

/**
 * Compute an honest Backend display label for `claude CLI`, prioritizing a detected
 * custom ANTHROPIC_BASE_URL (e.g. FreeLLMAPI at 127.0.0.1:31415) over Anthropic login status.
 */
export function getClaudeBackendDisplay(bridge: Pick<
  BridgeConfig,
  'claudeUsesCustomBaseUrl' | 'claudeCustomBaseOrigin' | 'claudeAuthStatus' | 'claudeAuthEmail'
>): {
  label: string;
  shortLabel: string;
  isCustom: boolean;
  isPaidLogin: boolean;
} {
  const customOrigin = (bridge.claudeCustomBaseOrigin || '').trim();
  const hasCustom = Boolean(bridge.claudeUsesCustomBaseUrl || customOrigin);
  if (hasCustom) {
    const endpoint = customOrigin || 'custom ANTHROPIC_BASE_URL';
    const isFreeLlm = /31415|freellm/i.test(endpoint);
    const shortLabel = isFreeLlm ? `FreeLLMAPI (${endpoint})` : `Custom endpoint (${endpoint})`;
    return {
      label: shortLabel,
      shortLabel,
      isCustom: true,
      isPaidLogin: false,
    };
  }
  if (bridge.claudeAuthStatus === 'logged_in') {
    const emailSuffix = bridge.claudeAuthEmail ? ` · ${bridge.claudeAuthEmail}` : '';
    return {
      label: `Anthropic Account Login${emailSuffix}`,
      shortLabel: `Anthropic Account Login${emailSuffix}`,
      isCustom: false,
      isPaidLogin: true,
    };
  }
  const fallback = bridge.claudeAuthStatus || 'not checked';
  return {
    label: fallback,
    shortLabel: fallback,
    isCustom: false,
    isPaidLogin: false,
  };
}

export interface FatalExecutorClassification {
  fatal: boolean;
  kind?: AutoCliFatalErrorKind;
  message?: string;
}

/**
 * Classify fatal executor errors BEFORE feeding results back to the Brain so
 * Automatic CLI immediately pauses (`paused_error`) instead of burning cycles.
 */
export function classifyFatalExecutorError(
  report: Pick<CliExecutionReport, 'exitError' | 'toolErrors' | 'finalOutput' | 'aborted'>
): FatalExecutorClassification {
  if (report.aborted) {
    return { fatal: false };
  }

  const candidateTexts: string[] = [];
  if (report.exitError && !isHarmlessClaudeCliNotice(report.exitError)) {
    candidateTexts.push(report.exitError.trim());
  }
  for (const err of report.toolErrors || []) {
    if (err && !isHarmlessClaudeCliNotice(err)) {
      candidateTexts.push(err.trim());
    }
  }
  // Only inspect finalOutput if there were no real assistant responses beyond a raw failure line
  const hasToolErrors = candidateTexts.length > 0;
  if (!hasToolErrors && report.finalOutput && !isHarmlessClaudeCliNotice(report.finalOutput)) {
    const fo = report.finalOutput.trim();
    if (/^(?:\[[^\]]+\]\s*)?(?:all \d+ eligible gemini keys? failed|error:\s*econnrefused|gemini_byok_required)/i.test(fo)) {
      candidateTexts.push(fo);
    }
  }

  if (candidateTexts.length === 0) {
    return { fatal: false };
  }

  const primary = candidateTexts[0];
  const combined = candidateTexts.join('\n');

  if (
    /econnrefused|enotfound|etimedout|connection refused|failed to fetch|fetch failed|unable to connect|connect econnrefused/i.test(
      combined
    )
  ) {
    return {
      fatal: true,
      kind: 'conn_refused',
      message: primary.slice(0, 400),
    };
  }

  if (
    /temporarily overloaded|currently experiencing high demand|spikes in demand|\b503\b.*(?:high demand|overload|unavailable)/i.test(
      combined
    )
  ) {
    return {
      fatal: true,
      kind: 'gemini_overload',
      message: primary.slice(0, 400),
    };
  }

  if (
    /all \d+ eligible gemini keys? failed|all \d+ gemini keys are currently unavailable|1\/1 eligible gemini key failed|all \d+ ai router routes? failed|no enabled ai router|earliest cooldown ends in|no enabled gemini api keys/i.test(
      combined
    )
  ) {
    return {
      fatal: true,
      kind: 'gemini_cooldown',
      message: primary.slice(0, 400),
    };
  }

  if (
    /gemini_byok_required|api[_\s]?key[_\s]?invalid|invalid api key|\b401\b|\b403\b|free_tier_verification_required|not logged in|authentication required|unauthorized|please sign in/i.test(
      combined
    )
  ) {
    return {
      fatal: true,
      kind: 'auth_required',
      message: primary.slice(0, 400),
    };
  }

  return { fatal: false };
}

export interface AutoCliPreflightResult {
  ok: boolean;
  warnings: string[];
  blockedReason?: string;
  brainBlocked?: boolean;
  executorBlocked?: boolean;
}

/**
 * Lightweight pre-flight check before starting an Automatic CLI loop.
 */
export function preflightAutoCliCheck(params: {
  brainProvider: ProviderId;
  brainModel: string;
  executorEngine: ExecutionEngine;
  executorProvider: ProviderId;
  executorModel: string;
  geminiPool: GeminiKeyPoolConfig;
  aiRouter?: AiRouterConfig;
  bridge: Pick<BridgeConfig, 'connected' | 'claudeCliAvailable'>;
  nowMs?: number;
}): AutoCliPreflightResult {
  const nowMs = params.nowMs ?? Date.now();
  const warnings: string[] = [];
  let brainBlocked = false;
  let executorBlocked = false;

  const checkRouterOrGemini = (provider: ProviderId, model: string, roleLabel: 'Brain' | 'Executor'): boolean => {
    if (provider === 'router' && params.aiRouter) {
      const parsed = parseRouterTarget(model);
      const filterPid = parsed.filterProviderId;
      const st = getRouterStatusSummary(params.aiRouter, {
        nowMs,
        filterProviderId: filterPid,
        targetModelId: parsed.pinnedModelId,
      });
      if (st.enabledCount === 0) {
        if (!params.aiRouter.autoFallbackToFreeLlm && !params.aiRouter.autoFallbackToOllama) {
          warnings.push(`${roleLabel} AI Router has no enabled routes${filterPid ? ` for ${filterPid}` : ''}.`);
          return true;
        }
      } else if (st.readyCount === 0 && !params.aiRouter.autoFallbackToFreeLlm && !params.aiRouter.autoFallbackToOllama) {
        const wait = st.earliestResetMs ? ` (${formatCooldownRemaining(st.earliestResetMs, nowMs)} remaining)` : '';
        const targetLabel = parsed.pinnedModelId ? `${filterPid}:${parsed.pinnedModelId}` : filterPid || 'auto';
        warnings.push(`${roleLabel} AI Router has 0/${st.enabledCount} ready routes for ${targetLabel}${wait}.`);
        return true;
      }
      return false;
    }
    if (provider === 'gemini' && params.geminiPool.keys.length > 0) {
      const st = getEarliestModelCooldown(params.geminiPool, model, nowMs);
      if (st.enabled > 0 && st.usable === 0) {
        const wait = st.earliestResetMs ? ` (${formatCooldownRemaining(st.earliestResetMs, nowMs)} remaining)` : '';
        warnings.push(
          `${roleLabel} model ${model} is currently ${
            st.isOverloadedOnly
              ? 'overloaded (503 high demand)'
              : st.isUnavailableOnly
              ? 'temporarily unavailable (503)'
              : 'in cooldown'
          }${wait}.`
        );
        return true;
      }
    }
    return false;
  };

  if (checkRouterOrGemini(params.brainProvider, params.brainModel, 'Brain')) {
    brainBlocked = true;
  }

  if (params.executorEngine === 'claude-cli') {
    if (!params.bridge.connected) {
      executorBlocked = true;
      warnings.push('Claude CLI executor requires the Local Companion Bridge to be connected.');
    } else if (!params.bridge.claudeCliAvailable) {
      executorBlocked = true;
      warnings.push('Claude CLI binary was not detected on PATH by the Companion Bridge.');
    }
  } else if (checkRouterOrGemini(params.executorProvider, params.executorModel, 'Executor')) {
    executorBlocked = true;
  }

  return {
    ok: !brainBlocked && !executorBlocked,
    warnings,
    blockedReason: warnings[0],
    brainBlocked,
    executorBlocked,
  };
}

const HEAVY_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.venv',
  'venv',
  'site-packages',
  '__pycache__',
  'dist',
  'build',
  '.next',
  '.cache',
  'coverage',
]);

export const MAX_REPORT_CHARS = 9000;
export const MAX_WORKSPACE_TREE_ITEMS = 120;
export const MAX_CLAUDE_MD_CHARS = 3000;
export const STALL_TIMEOUT_MS = 60_000;

const ACTIVE_RUN_STATUSES = new Set<AutoCliStatus>([
  'generating_prompt',
  'running_cli',
  'awaiting_approval',
  'reviewing',
]);

const ACTIVE_CYCLE_PHASES = new Set<AutoCliCycleRecord['phase']>([
  'generating_prompt',
  'running_cli',
  'awaiting_approval',
  'reviewing',
]);

/**
 * Pure stall watchdog helper: returns true when no streaming chunk or tool event
 * has arrived for at least `thresholdMs` (default 60 seconds).
 */
export function isStreamStalled(
  lastEventAt: number,
  nowMs: number = Date.now(),
  thresholdMs: number = STALL_TIMEOUT_MS
): boolean {
  if (!lastEventAt || lastEventAt <= 0) return false;
  return nowMs - lastEventAt >= thresholdMs;
}

/**
 * Convert stale active runs persisted in localStorage into `'interrupted'` on app load/refresh
 * when no live in-memory AbortController is attached.
 */
export function sanitizeStaleAutoCliRuns(
  runs: AutoCliRunLog[],
  activeRunIds: ReadonlySet<string> = new Set()
): AutoCliRunLog[] {
  if (!Array.isArray(runs)) return [];
  return runs.map((run) => {
    if (!run || !ACTIVE_RUN_STATUSES.has(run.status) || activeRunIds.has(run.id)) {
      return run;
    }
    const nextCycles = Array.isArray(run.cycles)
      ? run.cycles.map((c) =>
          ACTIVE_CYCLE_PHASES.has(c.phase)
            ? {
                ...c,
                phase: 'interrupted' as const,
                error:
                  c.error ||
                  'Run was interrupted by a page reload before this cycle finished. Click Resume or Retry to continue.',
                livePhaseLabel: undefined,
                completedAt: c.completedAt || run.updatedAt || Date.now(),
              }
            : c
        )
      : [];
    return {
      ...run,
      status: 'interrupted' as const,
      pauseReason: null,
      cycles: nextCycles,
    };
  });
}

/**
 * Strip markdown code fences (```json ... ```) and locate the outermost JSON object.
 */
function extractJsonObjectText(raw: string): string {
  let cleaned = (raw || '').trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    cleaned = fenceMatch[1].trim();
  }
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
    cleaned = cleaned.slice(firstBrace, lastBrace + 1);
  }
  return cleaned;
}

/**
 * Robustly parse a BrainDecision JSON payload from any Gemini/FreeLLMAPI/Ollama model output.
 */
export function parseBrainDecision(
  rawText: string,
  diag?: BrainStreamDiagnostics
): { ok: boolean; decision?: BrainDecision; error?: string } {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    return {
      ok: false,
      error: diag ? classifyEmptyBrainResponse(diag).message : 'Brain returned an empty response.',
    };
  }

  const candidate = extractJsonObjectText(trimmed);
  let parsed: Record<string, unknown> | null = null;

  const tryParse = (s: string) => {
    try {
      const val = JSON.parse(s);
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return val as Record<string, unknown>;
      }
    } catch {
      // try next repair
    }
    return null;
  };

  parsed = tryParse(candidate);
  if (!parsed) {
    // Repair common LLM JSON slips: trailing commas & unescaped newlines inside simple quotes
    const repaired = candidate
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
    parsed = tryParse(repaired);
  }

  if (!parsed) {
    // Fallback extraction if model answered with plain prose
    const upper = trimmed.toUpperCase();
    if (/\bTASK\s+COMPLETED?\b|\bALL\s+DONE\b|"STATUS"\s*:\s*"DONE"/i.test(upper)) {
      return {
        ok: true,
        decision: {
          status: 'DONE',
          summary: trimmed.slice(0, 600),
          issues_found: [],
          next_prompt: '',
        },
      };
    }
    return {
      ok: false,
      error: 'Could not parse structured JSON decision from Brain response.',
    };
  }

  const statusRaw = String(parsed.status || '').trim().toUpperCase();
  const status: 'CONTINUE' | 'DONE' =
    statusRaw === 'DONE' || statusRaw === 'COMPLETE' || statusRaw === 'COMPLETED'
      ? 'DONE'
      : 'CONTINUE';

  const nextPrompt = typeof parsed.next_prompt === 'string'
    ? parsed.next_prompt.trim()
    : typeof parsed.nextPrompt === 'string'
    ? parsed.nextPrompt.trim()
    : typeof parsed.prompt === 'string'
    ? parsed.prompt.trim()
    : '';

  const summary = typeof parsed.summary === 'string'
    ? parsed.summary.trim()
    : status === 'DONE'
    ? 'Task verified complete.'
    : 'Proceeding with next implementation step.';

  const rawIssues = Array.isArray(parsed.issues_found)
    ? parsed.issues_found
    : Array.isArray(parsed.issues)
    ? parsed.issues
    : [];
  const issues_found = rawIssues
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .slice(0, 12);

  const verification_hint =
    typeof parsed.verification_hint === 'string' && parsed.verification_hint.trim()
      ? parsed.verification_hint.trim()
      : undefined;

  const target_agent =
    typeof parsed.target_agent === 'string' && parsed.target_agent.trim()
      ? parsed.target_agent.trim().replace(/^@?agent-?/i, '')
      : typeof parsed.agent === 'string' && parsed.agent.trim()
      ? parsed.agent.trim().replace(/^@?agent-?/i, '')
      : undefined;

  const target_command_raw =
    typeof parsed.target_command === 'string' && parsed.target_command.trim()
      ? parsed.target_command.trim()
      : typeof parsed.command === 'string' && parsed.command.trim()
      ? parsed.command.trim()
      : undefined;
  const target_command = target_command_raw
    ? (target_command_raw.startsWith('/') ? target_command_raw : `/${target_command_raw}`).split(/\s+/)[0]
    : undefined;
  const command_args =
    typeof parsed.command_args === 'string' && parsed.command_args.trim()
      ? parsed.command_args.trim()
      : undefined;

  const rawPlan = Array.isArray(parsed.task_plan)
    ? parsed.task_plan
    : Array.isArray(parsed.plan)
    ? parsed.plan
    : [];
  const task_plan = rawPlan
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .slice(0, 8)
    .map((item, idx) => ({
      id: typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `step_${idx + 1}`,
      title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : `Step ${idx + 1}`,
      description: typeof item.description === 'string' ? item.description.trim() : undefined,
      agentName:
        typeof item.agentName === 'string' && item.agentName.trim()
          ? item.agentName.trim().replace(/^@?agent-?/i, '')
          : typeof item.agent === 'string' && item.agent.trim()
          ? item.agent.trim().replace(/^@?agent-?/i, '')
          : undefined,
      commandName:
        typeof item.commandName === 'string' && item.commandName.trim()
          ? (item.commandName.trim().startsWith('/') ? item.commandName.trim() : `/${item.commandName.trim()}`)
          : undefined,
      dependsOn: Array.isArray(item.dependsOn) ? item.dependsOn.map(String) : undefined,
    }));

  if (status === 'CONTINUE' && !nextPrompt && !target_command) {
    return {
      ok: false,
      error: 'Brain returned status "CONTINUE" without a concrete next_prompt.',
    };
  }

  return {
    ok: true,
    decision: {
      status,
      summary,
      issues_found,
      next_prompt: status === 'DONE' ? '' : (nextPrompt || `${target_command}${command_args ? ` ${command_args}` : ''}`),
      verification_hint,
      ...(target_agent ? { target_agent } : {}),
      ...(target_command ? { target_command } : {}),
      ...(command_args ? { command_args } : {}),
      ...(task_plan.length > 0 ? { task_plan } : {}),
    },
  };
}

/**
 * Normalize prompt text for duplicate/stuck detection.
 */
export function normalizePromptForComparison(text: string): string {
  return (text || '')
    .toLowerCase()
    .replace(/```[\s\S]*?```/g, (b) => b.replace(/\s+/g, ' '))
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detect identical or near-identical consecutive prompts (Jaccard >= 0.92).
 */
export function isDuplicatePrompt(prevPrompt: string | undefined, nextPrompt: string): boolean {
  if (!prevPrompt || !nextPrompt) return false;
  const a = normalizePromptForComparison(prevPrompt);
  const b = normalizePromptForComparison(nextPrompt);
  if (!a || !b) return false;
  if (a === b) return true;

  const setA = new Set(a.split(' ').filter((w) => w.length > 1));
  const setB = new Set(b.split(' ').filter((w) => w.length > 1));
  if (setA.size < 4 || setB.size < 4) return false;

  let intersection = 0;
  for (const word of setA) {
    if (setB.has(word)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  if (union === 0) return false;
  return intersection / union >= 0.92;
}

/**
 * Filter heavy/noisy directories out of a file path list for compact Brain context.
 */
export function filterWorkspaceFileList(paths: string[]): string[] {
  return paths
    .filter((p) => {
      const normalized = p.replace(/\\/g, '/');
      const parts = normalized.split('/').filter(Boolean);
      return !parts.some((seg) => HEAVY_DIR_NAMES.has(seg));
    })
    .slice(0, MAX_WORKSPACE_TREE_ITEMS);
}

/**
 * Build compact workspace context summary sent to the Brain orchestrator.
 */
export function buildWorkspaceContextSummary(params: {
  workspace: WorkspaceProject;
  fileList?: string[];
  claudeMdContent?: string;
}): string {
  const { workspace, fileList, claudeMdContent } = params;
  const isLocal = workspace.source === 'local' && Boolean(workspace.localPath);
  const rawPaths =
    fileList && fileList.length > 0 ? fileList : Object.keys(workspace.files || {});
  const filtered = filterWorkspaceFileList(rawPaths);

  const lines: string[] = [
    `Workspace: ${workspace.name} (${isLocal ? `LOCAL: ${workspace.localPath}` : 'VIRTUAL browser workspace'})`,
  ];
  if (workspace.addDirs && workspace.addDirs.length > 0) {
    lines.push(`Additional directories (--add-dir): ${workspace.addDirs.join(', ')}`);
  }
  lines.push(
    filtered.length > 0
      ? `Files (${filtered.length}${rawPaths.length > filtered.length ? '+' : ''}):\n${filtered.map((f) => `- ${f}`).join('\n')}`
      : 'Files: (empty or not yet listed)'
  );

  const mdSource = claudeMdContent ?? workspace.files?.['CLAUDE.md'] ?? '';
  if (mdSource.trim()) {
    lines.push(`\nCLAUDE.md excerpt:\n${mdSource.trim().slice(0, MAX_CLAUDE_MD_CHARS)}`);
  }

  return lines.join('\n');
}

export function buildBrainSystemPrompt(options?: {
  brainConfig?: BrainConfig;
  customProfiles?: BrainProfileManifest[];
  goal?: string;
}): string {
  if (options?.brainConfig) {
    return assembleUnifiedBrainPrompt({
      goal: options.goal || 'Execute the active Automatic CLI Master Goal',
      origin: 'auto-cli',
      config: options.brainConfig,
      customProfiles: options.customProfiles,
      requireJsonOrchestratorContract: true,
    }).systemInstruction;
  }
  return [
    'You are the Brain / Prompt Architect & Quality Reviewer inside TriCode Studio Automatic CLI.',
    'You share the exact same Skills, Agents, Commands, Hooks, Rules, MCP tools, and Permission Engine as Claude Code Terminal.',
    'You orchestrate a coding CLI agent in a closed loop until the user\'s Master Goal is completely implemented and verified.',
    'Always respond with STRICT JSON ONLY (no prose outside JSON, no markdown commentary):',
    '{',
    '  "status": "CONTINUE" | "DONE",',
    '  "summary": "Brief assessment of progress or final completion summary",',
    '  "issues_found": ["optional list of bugs, gaps, or failing checks found in the previous CLI run"],',
    '  "target_agent": "optional agent name from Available Agents (e.g. explorer, coder, reviewer, verifier)",',
    '  "target_command": "optional slash command from Auto-Invocable Slash Commands (NEVER select User-Only commands)",',
    '  "command_args": "optional argument string for target_command",',
    '  "task_plan": [{"id": "s1", "title": "short step", "agentName": "optional", "commandName": "optional", "dependsOn": []}],',
    '  "next_prompt": "Exact, concrete, self-contained instruction for the coding CLI next (empty string when status is DONE)",',
    '  "verification_hint": "Optional command/check the CLI should run to verify (e.g. npm test, tsc --noEmit)"',
    '}',
    'Rules:',
    '- Return "CONTINUE" with one focused, actionable next_prompt if any feature, fix, or verification is still missing or failing.',
    '- Use available skills, Auto-Invocable Slash Commands, and delegate specialist work to matching agents from the Shared TriCode Runtime when helpful.',
    '- Never auto-invoke commands marked disable-model-invocation / User-Only.',
    '- Inspect tool errors, shell exit codes, and modified files critically. Do NOT accept unverified claims.',
    '- Never repeat an identical prompt twice; if a prior approach failed, explicitly adjust strategy in next_prompt.',
    '- Return "DONE" only when the Master Goal is satisfied and there are no unresolved errors.',
  ].join('\n');
}

export function buildBrainUserPrompt(params: {
  goal: string;
  workspaceContext: string;
  cycleNumber: number;
  maxCycles: number;
  priorCycles: AutoCliCycleRecord[];
  latestReport?: CliExecutionReport;
  steeringNote?: string;
  runtimeContext?: string;
}): string {
  const sections: string[] = [
    `Master Goal:\n${params.goal.trim()}`,
    `Cycle: ${params.cycleNumber} of ${params.maxCycles}`,
    params.workspaceContext,
  ];

  if (params.runtimeContext && params.runtimeContext.trim()) {
    sections.push(params.runtimeContext.trim());
  }

  if (params.steeringNote && params.steeringNote.trim()) {
    sections.push(`User Mid-Loop Steering Note (highest priority):\n${params.steeringNote.trim()}`);
  }

  if (params.priorCycles.length > 0) {
    const historyLines = params.priorCycles.slice(-6).map((c) => {
      const verdict = c.reviewDecision?.status || c.phase;
      const sum = c.reviewDecision?.summary || c.executionReport?.summaryText?.slice(0, 220) || c.error || '';
      return `Cycle #${c.cycle} [${verdict}]: ${sum.slice(0, 300)}`;
    });
    sections.push(`Prior Cycle Summaries:\n${historyLines.join('\n')}`);
  }

  if (params.latestReport) {
    sections.push(`Latest CLI Execution Report (Cycle #${params.latestReport.cycleNumber || params.cycleNumber - 1}):\n${params.latestReport.summaryText}`);
    sections.push(
      'Review the latest execution report carefully. If anything failed or remains incomplete, return "CONTINUE" with a targeted fix prompt. Otherwise return "DONE".'
    );
  } else {
    sections.push(
      'This is Cycle 1. Generate a clear, concrete first prompt for the coding CLI to inspect the workspace and start implementing/fixing the Master Goal.'
    );
  }

  return sections.join('\n\n---\n\n');
}

function tailLines(text: string, maxLines = 40): string {
  if (!text) return '';
  const lines = text.split('\n');
  return lines.slice(-maxLines).join('\n').trim();
}

/**
 * Assemble a compact, capped Execution Report from the TerminalEntry items emitted during one CLI turn.
 */
export function buildExecutionReportFromEntries(params: {
  entries: TerminalEntry[];
  prompt: string;
  engine: ExecutionEngine;
  provider: ProviderId;
  model: string;
  durationMs: number;
  aborted?: boolean;
  exitError?: string;
  cycleNumber?: number;
}): CliExecutionReport {
  const { entries, prompt, engine, provider, model, durationMs, aborted, exitError, cycleNumber } = params;

  const assistantTexts: string[] = [];
  const modifiedFileSet = new Set<string>();
  let additions = 0;
  let deletions = 0;
  const commandsRun: CliCommandSummary[] = [];
  const toolErrors: string[] = [];

  for (const e of entries) {
    if (e.kind === 'assistant' && e.content.trim()) {
      assistantTexts.push(e.content.trim());
    } else if (e.kind === 'error' && e.content.trim()) {
      if (!isHarmlessClaudeCliNotice(e.content)) {
        toolErrors.push(e.content.trim().slice(0, 400));
      }
    } else if (e.kind === 'tool' && e.tool) {
      const name = e.tool.name;
      const args = e.tool.args || {};
      if (e.tool.diff) {
        const stats = computeDiffStats(e.tool.diff);
        additions += stats.added;
        deletions += stats.removed;
      }
      if (name === 'Write' || name === 'Edit' || name === 'Delete') {
        const target = String(args.path || args.file_path || '').trim();
        if (target && e.tool.status === 'completed') {
          modifiedFileSet.add(target);
        }
      }
      if (name === 'Bash' || name === 'Shell') {
        const isSchemaRejected =
          Boolean(e.tool.rejectedBeforeExec) ||
          /^Invalid Bash tool call:/i.test(e.tool.output || '');
        if (!isSchemaRejected) {
          const cmd = String(args.command || args.cmd || args.script || '').trim();
          commandsRun.push({
            command: cmd || name,
            exitCode: e.tool.status === 'error' ? 1 : 0,
            outputTail: tailLines(e.tool.output || '', 40),
            isError: e.tool.status === 'error',
          });
        }
      }
      if (e.tool.status === 'error' || e.tool.status === 'denied') {
        toolErrors.push(
          `[${name}] ${e.tool.status}: ${(e.tool.output || 'failed').slice(0, 350)}`
        );
      }
    } else if (e.kind === 'shell') {
      commandsRun.push({
        command: e.command || 'shell',
        exitCode: e.exitCode,
        outputTail: tailLines(e.content || '', 40),
        isError: typeof e.exitCode === 'number' && e.exitCode !== 0,
      });
    }
  }

  const modifiedFiles = Array.from(modifiedFileSet);
  const finalOutput = assistantTexts.join('\n\n').slice(-4000);

  const reportLines: string[] = [
    `Engine: ${engine === 'claude-cli' ? 'Local claude CLI' : `TriCode Agent (${provider}:${model})`}`,
    `Duration: ${(durationMs / 1000).toFixed(1)}s${aborted ? ' [ABORTED]' : ''}`,
  ];
  if (exitError) {
    reportLines.push(`Execution Error: ${exitError.slice(0, 500)}`);
  }
  reportLines.push(
    modifiedFiles.length > 0
      ? `Files Modified (${modifiedFiles.length}): ${modifiedFiles.join(', ')} (+${additions}/-${deletions})`
      : 'Files Modified: none'
  );
  if (commandsRun.length > 0) {
    reportLines.push('Commands Run:');
    for (const c of commandsRun.slice(-6)) {
      reportLines.push(
        `  $ ${c.command} [exit ${c.exitCode ?? '?'}]\n${c.outputTail ? c.outputTail.slice(-900) : '  (no output)'}`
      );
    }
  }
  if (toolErrors.length > 0) {
    reportLines.push(`Errors (${toolErrors.length}):\n${toolErrors.slice(-6).map((err) => `- ${err}`).join('\n')}`);
  }
  if (finalOutput) {
    reportLines.push(`Final CLI Response:\n${finalOutput}`);
  } else if (!exitError) {
    reportLines.push('Final CLI Response: (no assistant text emitted)');
  }

  return {
    cycleNumber,
    prompt,
    engine,
    provider,
    model,
    finalOutput,
    modifiedFiles,
    diffStats: { additions, deletions },
    commandsRun,
    toolErrors,
    exitError,
    aborted,
    durationMs,
    summaryText: reportLines.join('\n\n').slice(0, MAX_REPORT_CHARS),
  };
}

export interface LoopTransitionInput {
  decision?: BrainDecision;
  mode: AutoCliMode;
  currentCycle: number;
  maxCycles: number;
  previousPrompt?: string;
  consecutiveErrors: number;
  pauseRequested: boolean;
  stopRequested: boolean;
  fatalError?: string;
  fatalExecutorError?: boolean;
}

export interface LoopTransitionResult {
  nextStatus: AutoCliStatus;
  pauseReason: AutoCliPauseReason;
  shouldDispatchCli: boolean;
  nextCycleNumber: number;
  warning?: string;
}

/**
 * Pure closed-loop state machine transition evaluator for Automatic CLI.
 */
export function evaluateLoopTransition(input: LoopTransitionInput): LoopTransitionResult {
  if (input.stopRequested) {
    return {
      nextStatus: 'stopped',
      pauseReason: null,
      shouldDispatchCli: false,
      nextCycleNumber: input.currentCycle,
    };
  }

  if (input.fatalExecutorError && input.fatalError) {
    return {
      nextStatus: 'paused_error',
      pauseReason: 'fatal_executor_error',
      shouldDispatchCli: false,
      nextCycleNumber: input.currentCycle,
      warning: input.fatalError,
    };
  }

  if (input.fatalError) {
    if (input.consecutiveErrors >= 2) {
      return {
        nextStatus: 'paused',
        pauseReason: 'consecutive_errors',
        shouldDispatchCli: false,
        nextCycleNumber: input.currentCycle,
        warning: `Auto-paused after ${input.consecutiveErrors} consecutive errors: ${input.fatalError}`,
      };
    }
    return {
      nextStatus: 'error',
      pauseReason: null,
      shouldDispatchCli: false,
      nextCycleNumber: input.currentCycle,
      warning: input.fatalError,
    };
  }

  if (!input.decision) {
    return {
      nextStatus: 'paused',
      pauseReason: 'consecutive_errors',
      shouldDispatchCli: false,
      nextCycleNumber: input.currentCycle,
      warning: 'No valid decision returned by Brain.',
    };
  }

  if (input.decision.status === 'DONE') {
    return {
      nextStatus: 'completed',
      pauseReason: null,
      shouldDispatchCli: false,
      nextCycleNumber: input.currentCycle,
    };
  }

  // Brain wants to CONTINUE
  if (input.pauseRequested) {
    return {
      nextStatus: 'paused',
      pauseReason: 'user_paused',
      shouldDispatchCli: false,
      nextCycleNumber: input.currentCycle,
    };
  }

  if (input.currentCycle > input.maxCycles) {
    return {
      nextStatus: 'paused',
      pauseReason: 'max_cycles',
      shouldDispatchCli: false,
      nextCycleNumber: input.maxCycles,
      warning: `Reached max cycles (${input.maxCycles}). Click "+3 More Cycles" to continue.`,
    };
  }

  if (isDuplicatePrompt(input.previousPrompt, input.decision.next_prompt)) {
    return {
      nextStatus: 'paused',
      pauseReason: 'duplicate_prompt',
      shouldDispatchCli: false,
      nextCycleNumber: input.currentCycle,
      warning:
        'Auto-paused: Brain emitted nearly the same prompt twice in a row. Add a steering note or edit the prompt before resuming.',
    };
  }

  if (input.mode === 'confirm-prompt') {
    return {
      nextStatus: 'awaiting_confirm',
      pauseReason: null,
      shouldDispatchCli: false,
      nextCycleNumber: input.currentCycle,
    };
  }

  return {
    nextStatus: 'running_cli',
    pauseReason: null,
    shouldDispatchCli: true,
    nextCycleNumber: input.currentCycle,
  };
}

/**
 * Build the provider-safe Brain request payload for Automatic CLI.
 * Intentionally omits `temperature` to match the working Terminal path and avoid
 * rejecting requests on reasoning models or auto-routing gateways.
 */
export function buildAutoCliBrainRequestParams(params: {
  brainConfig: BrainConfig;
  customProfiles?: BrainProfileManifest[];
  goal: string;
  userPrompt: string;
}): {
  model: string;
  systemInstruction: string;
  messages: Array<{ role: 'user'; content: string }>;
  effort?: BrainConfig['reasoningEffort'];
  temperature: undefined;
} {
  const effortMap = mapReasoningEffortForProvider(
    params.brainConfig.selectedProvider,
    params.brainConfig.selectedModel,
    params.brainConfig.reasoningEffort
  );
  return {
    model: params.brainConfig.selectedModel,
    systemInstruction: buildBrainSystemPrompt({
      brainConfig: params.brainConfig,
      customProfiles: params.customProfiles,
      goal: params.goal,
    }),
    messages: [{ role: 'user', content: params.userPrompt }],
    effort: effortMap.supported
      ? (effortMap.sentLevel as BrainConfig['reasoningEffort'])
      : undefined,
    temperature: undefined,
  };
}
