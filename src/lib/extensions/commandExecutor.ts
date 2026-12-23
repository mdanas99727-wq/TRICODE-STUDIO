/**
 * Shared Slash Command Executor for TriCode Studio.
 *
 * ONE execution pipeline consumed identically by BOTH:
 *   - Claude Code Terminal (`origin: 'terminal'`)
 *   - Automatic CLI / Brain Orchestrator (`origin: 'auto-cli'`)
 *
 * Guarantees:
 * - Same command resolution, permission checks, policy flags (`disableModelInvocation`, `userInvocable`)
 * - Same argument validation and `$ARGUMENTS` / `$ARGUMENTS[N]` / `$N` substitution
 * - Safe supporting-file loading with path-traversal guards (NEVER executes embedded shell snippets)
 * - Automatic skill routing through the shared Skill Router
 * - Optional agent delegation via `runAgentTask` ONLY when the command declares a linked agent
 * - Cancellation (`AbortController`), timeout, failure recovery
 * - Single authoritative execution log written into `unifiedRuntime`
 */

import type {
  AgentRecord,
  CommandExecutionRecord,
  ExecutionOrigin,
  HookRecord,
  PermissionMode,
  ProviderId,
  RuleRecord,
  SkillActivationMode,
  SkillRecord,
  SlashCommandRecord,
} from '../../shared/types.js';
import { evaluateExtensionAction } from '../permissions.js';
import { runAgentTask, type AgentProviderRunner } from './agentOrchestrator.js';
import {
  expandCommandArguments,
  isSafeRelativeReference,
  validateCommandArguments,
} from './commandEngine.js';
import { formatContextRulesPrompt, selectActiveRules } from './contextEngine.js';
import type { LocalBinaryStatus } from './dependencyResolver.js';
import type { HookRunnerResult } from './hookEngine.js';
import {
  buildSkillRouterPromptBlock,
  routeSkillsForTask,
  type SkillRouterCache,
} from './skillRouter.js';
import {
  dispatchUnifiedHooks,
  getSharedSkillRouterCache,
  getUnifiedRuntimeSnapshot,
  recordSkillActivationsInRuntime,
  upsertCommandExecutionInRuntime,
} from './unifiedRuntime.js';

export type CommandPromptRunner = (params: {
  prompt: string;
  systemPrompt: string;
  command: SlashCommandRecord;
  allowedTools?: string[];
  disallowedTools?: string[];
  model?: string;
  signal: AbortSignal;
}) => Promise<string>;

export interface ExecuteCommandTaskParams {
  /** Raw slash command input, e.g. `/review src/App.tsx` or `/video:render intro.mp4` */
  input?: string;
  /** Or explicit command record already resolved by caller */
  command?: SlashCommandRecord;
  rawArgs?: string;
  origin: ExecutionOrigin;
  invokedBy: 'user' | 'brain';
  model: string;
  providerId?: ProviderId;
  permissionMode?: PermissionMode;
  commands?: SlashCommandRecord[];
  skills?: SkillRecord[];
  agents?: AgentRecord[];
  hooks?: HookRecord[];
  rules?: RuleRecord[];
  skillActivationMode?: SkillActivationMode;
  maxSkillsPerTask?: number;
  excludedSkillIds?: string[];
  binaryStatuses?: Record<string, LocalBinaryStatus>;
  connectedMcpServers?: string[];
  cache?: SkillRouterCache;
  /** Optional injectable safe file reader for supporting references (relative path -> content | null). */
  readFile?: (relativePath: string) => Promise<string | null> | string | null;
  /** Injectable LLM runner for command instructions. */
  runner?: CommandPromptRunner;
  /** Injectable agent runner when command delegates to a linked specialist agent. */
  agentRunner?: AgentProviderRunner;
  /** Skip delegating to linkedAgentName even if present (e.g. direct prompt preview). */
  skipAgentDelegation?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Optional shared hook runner; when supplied, fires PreToolUse/PostToolUse/PostToolUseFailure via unifiedRuntime. */
  runCommandHook?: (hook: HookRecord, stdinJson: string, timeoutMs: number, signal?: AbortSignal) => Promise<HookRunnerResult>;
  /** If true, returns record + expanded prompt without invoking runner. */
  dryRun?: boolean;
  /** If true, skips recording into the global unifiedRuntime singleton (useful for isolated tests). */
  skipRuntimeRecord?: boolean;
}

export interface ExecuteCommandTaskResult {
  record: CommandExecutionRecord;
  command?: SlashCommandRecord;
  expandedPrompt: string;
  systemPrompt: string;
  missingReferences: string[];
  warnings: string[];
}

function makeExecId(): string {
  return `cmdexec_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function parseInputToken(raw: string): { token: string; rawArgs: string } | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/')) return null;
  const idx = trimmed.search(/\s/);
  if (idx < 0) return { token: trimmed.toLowerCase(), rawArgs: '' };
  return {
    token: trimmed.slice(0, idx).toLowerCase(),
    rawArgs: trimmed.slice(idx + 1).trim(),
  };
}

export async function executeCommandTask(
  params: ExecuteCommandTaskParams
): Promise<ExecuteCommandTaskResult> {
  const startedAt = Date.now();
  const snap = getUnifiedRuntimeSnapshot();
  const commandPool = params.commands ?? snap.commands;
  const skillPool = params.skills ?? snap.skills;
  const agentPool = params.agents ?? snap.agents;
  const hookPool = params.hooks ?? snap.hooks;
  const rulePool = params.rules ?? snap.rules;
  const permissionMode = params.permissionMode ?? snap.permissionMode;
  const excludedSkillIds = params.excludedSkillIds ?? snap.excludedSkillIds;
  const binaryStatuses = params.binaryStatuses ?? snap.binaryStatuses;
  const skillActivationMode = params.skillActivationMode ?? snap.skillActivationMode;
  const maxSkillsPerTask = params.maxSkillsPerTask ?? snap.maxSkillsPerTask;
  const connectedMcpServers =
    params.connectedMcpServers ??
    snap.mcpServers.filter((m) => m.status === 'connected').map((m) => m.name);

  let resolvedCommand = params.command;
  let rawArgs = params.rawArgs ?? '';
  let requestedToken = resolvedCommand?.command || '';

  if (!resolvedCommand && params.input) {
    const parsed = parseInputToken(params.input);
    if (parsed) {
      requestedToken = parsed.token;
      rawArgs = params.rawArgs ?? parsed.rawArgs;
      resolvedCommand = commandPool.find((c) => c.command.toLowerCase() === parsed.token);
    }
  }

  const persist = (rec: CommandExecutionRecord) => {
    if (!params.skipRuntimeRecord) {
      upsertCommandExecutionInRuntime(rec);
    }
  };

  if (!resolvedCommand) {
    const errMsg = requestedToken
      ? `Unknown slash command "${requestedToken}". Use /commands or /help to inspect registered commands.`
      : 'No slash command provided.';
    const rec: CommandExecutionRecord = {
      id: makeExecId(),
      commandId: 'unknown',
      commandName: requestedToken || '(unknown)',
      rawArgs,
      resolvedArgs: [],
      origin: params.origin,
      invokedBy: params.invokedBy,
      model: params.model,
      providerId: params.providerId,
      activatedSkills: [],
      delegatedAgents: [],
      loadedFiles: [],
      toolsUsed: [],
      permissionDecisions: [],
      status: 'error',
      error: errMsg,
      startedAt,
      completedAt: Date.now(),
      durationMs: Date.now() - startedAt,
    };
    persist(rec);
    return {
      record: rec,
      expandedPrompt: '',
      systemPrompt: '',
      missingReferences: [],
      warnings: [],
    };
  }

  const cmd = resolvedCommand;
  const warnings: string[] = [];
  const missingReferences: string[] = [];
  const loadedFiles: string[] = [];
  const permissionDecisions: CommandExecutionRecord['permissionDecisions'] = [];

  const finalizeBlocked = (
    status: 'blocked' | 'denied' | 'error' | 'cancelled',
    error: string,
    resolvedArgs: string[] = []
  ): ExecuteCommandTaskResult => {
    const completedAt = Date.now();
    const rec: CommandExecutionRecord = {
      id: makeExecId(),
      commandId: cmd.id,
      commandName: cmd.command,
      rawArgs,
      resolvedArgs,
      origin: params.origin,
      invokedBy: params.invokedBy,
      model: cmd.model || params.model,
      providerId: params.providerId,
      activatedSkills: [],
      delegatedAgents: [],
      loadedFiles,
      toolsUsed: [],
      permissionDecisions,
      status,
      error,
      startedAt,
      completedAt,
      durationMs: completedAt - startedAt,
    };
    persist(rec);
    return {
      record: rec,
      command: cmd,
      expandedPrompt: '',
      systemPrompt: '',
      missingReferences,
      warnings,
    };
  };

  // 1. Enabled / compatibility / invocation policy checks
  if (!cmd.enabled) {
    return finalizeBlocked('blocked', `Command ${cmd.command} is disabled in the shared Extensions registry.`);
  }
  if (cmd.compatStatus === 'incompatible' || cmd.compatStatus === 'invalid') {
    return finalizeBlocked(
      'blocked',
      `Command ${cmd.command} is ${cmd.compatStatus}: ${(cmd.compatNotes || ['missing body or invalid format']).join(' ')}`
    );
  }
  if (params.invokedBy === 'brain' && cmd.disableModelInvocation === true) {
    return finalizeBlocked(
      'blocked',
      `Command ${cmd.command} sets disable-model-invocation: true and cannot be auto-invoked by the Brain.`
    );
  }
  if (params.invokedBy === 'user' && cmd.userInvocable === false) {
    return finalizeBlocked(
      'blocked',
      `Command ${cmd.command} sets user-invocable: false and is reserved for automated invocation.`
    );
  }

  // 2. Shared Permission Engine check
  const perm = evaluateExtensionAction({
    subsystem: 'command',
    actionName: cmd.command,
    mode: permissionMode,
    enabled: cmd.enabled,
  });
  const permAllowed = perm.decision === 'allow';
  permissionDecisions.push({
    action: `command:${cmd.command}`,
    allowed: permAllowed,
    reason: perm.reason,
  });
  if (perm.decision === 'deny') {
    return finalizeBlocked('denied', perm.reason || `Permission denied for ${cmd.command}.`);
  }

  // 3. Shell snippet safety notice (never auto-execute shell snippets embedded in imported markdown)
  if (cmd.shellSnippets && cmd.shellSnippets.length > 0) {
    warnings.push(
      `Command ${cmd.command} contains ${cmd.shellSnippets.length} shell snippet(s) (!\`...\`). Skipped automatic execution for safety; run manually with explicit permission if needed.`
    );
  }

  // 4. Argument validation & placeholder expansion
  const argCheck = validateCommandArguments(cmd, rawArgs);
  warnings.push(...argCheck.warnings);
  if (!argCheck.valid) {
    return finalizeBlocked('error', argCheck.errors.join(' '), argCheck.args);
  }
  const expandedBody = expandCommandArguments(cmd.body || '', rawArgs);

  // 5. Supporting relative file loading (strict traversal guard)
  const fileBlocks: string[] = [];
  if (cmd.supportingFiles && cmd.supportingFiles.length > 0) {
    for (const ref of cmd.supportingFiles) {
      if (!isSafeRelativeReference(ref)) {
        missingReferences.push(ref);
        warnings.push(`Blocked unsafe relative reference: ${ref}`);
        continue;
      }
      if (params.readFile) {
        try {
          const content = await params.readFile(ref);
          if (typeof content === 'string') {
            loadedFiles.push(ref);
            fileBlocks.push(`--- Referenced file: ${ref} ---\n${content.slice(0, 6000)}`);
          } else {
            missingReferences.push(ref);
          }
        } catch {
          missingReferences.push(ref);
        }
      }
    }
    if (missingReferences.length > 0) {
      warnings.push(`Missing referenced file(s): ${missingReferences.join(', ')}`);
    }
  }

  // 6. Automatic Skill Routing via shared router (respecting exclusions, deps, maxSkills)
  let activatedSkillNames: string[] = [];
  let skillPromptBlock = '';
  const linkedSkill = cmd.linkedSkillId
    ? skillPool.find((s) => s.id === cmd.linkedSkillId && s.enabled && !excludedSkillIds.includes(s.id))
    : undefined;

  if (linkedSkill) {
    activatedSkillNames = [linkedSkill.name];
    skillPromptBlock = `Active Skill (${linkedSkill.name}):\n${(linkedSkill.body || '').slice(0, 4000)}`;
    if (!params.skipRuntimeRecord) {
      recordSkillActivationsInRuntime(
        [
          {
            skillId: linkedSkill.id,
            skillName: linkedSkill.name,
            reason: 'slash-command',
            selectionReason: `Linked to ${cmd.command}`,
            matchedTerms: [cmd.command],
            activatedAt: Date.now(),
            active: true,
            loadedResources: loadedFiles,
          },
        ],
        params.origin
      );
    }
  } else if (skillPool.length > 0 && skillActivationMode !== 'disabled') {
    const routed = routeSkillsForTask({
      prompt: `${cmd.command} ${cmd.description} ${rawArgs} ${(cmd.requiredSkills || []).join(' ')}`,
      skills: skillPool,
      mode: skillActivationMode,
      maxSkills: maxSkillsPerTask,
      excludedSkillIds,
      binaryStatuses,
      connectedMcpServers,
      cache: params.cache ?? getSharedSkillRouterCache(),
      allowExplicitMention: true,
    });
    if (routed.selected.length > 0) {
      activatedSkillNames = routed.selected.map((s) => s.skill.name);
      skillPromptBlock = buildSkillRouterPromptBlock(routed, {});
      if (!params.skipRuntimeRecord) {
        recordSkillActivationsInRuntime(
          routed.selected.map((s) => ({
            skillId: s.skill.id,
            skillName: s.skill.name,
            reason: 'auto-router' as const,
            selectionReason: s.selectionReason,
            matchedTerms: s.matchedTerms,
            score: s.score,
            activatedAt: Date.now(),
            active: true,
            loadedResources: [],
          })),
          params.origin
        );
      }
    }
  }

  // 7. Rules context
  const activeRules = selectActiveRules(rulePool, loadedFiles, 4000);
  const rulesText = activeRules.selected.length > 0 ? formatContextRulesPrompt(activeRules.selected) : '';

  const expandedPromptParts: string[] = [
    `[Command ${cmd.command}${cmd.namespace ? ` (${cmd.namespace})` : ''} · scope=${cmd.scope} · origin=${params.origin}]`,
    expandedBody,
  ];
  if (fileBlocks.length > 0) {
    expandedPromptParts.push(fileBlocks.join('\n\n'));
  }
  const expandedPrompt = expandedPromptParts.join('\n\n');

  const systemParts: string[] = [
    `Executing slash command ${cmd.command} inside TriCode Studio shared runtime (origin: ${params.origin}).`,
  ];
  if (cmd.allowedTools && cmd.allowedTools.length > 0) {
    systemParts.push(`Allowed tools: ${cmd.allowedTools.join(', ')}`);
  }
  if (cmd.disallowedTools && cmd.disallowedTools.length > 0) {
    systemParts.push(`Disallowed tools: ${cmd.disallowedTools.join(', ')}`);
  }
  if (cmd.effort) {
    systemParts.push(`Requested effort: ${cmd.effort}`);
  }
  if (rulesText) systemParts.push(rulesText);
  if (skillPromptBlock) systemParts.push(skillPromptBlock.slice(0, 4000));
  let systemPrompt = systemParts.join('\n\n');

  const execId = makeExecId();
  const runningRecord: CommandExecutionRecord = {
    id: execId,
    commandId: cmd.id,
    commandName: cmd.command,
    rawArgs,
    resolvedArgs: argCheck.args,
    origin: params.origin,
    invokedBy: params.invokedBy,
    model: cmd.model || params.model,
    providerId: params.providerId,
    activatedSkills: activatedSkillNames,
    delegatedAgents: [],
    loadedFiles,
    toolsUsed: [],
    permissionDecisions,
    status: 'running',
    startedAt,
  };

  if (params.dryRun) {
    const dryRec: CommandExecutionRecord = {
      ...runningRecord,
      status: 'completed',
      result: expandedPrompt,
      completedAt: Date.now(),
      durationMs: Date.now() - startedAt,
    };
    persist(dryRec);
    return {
      record: dryRec,
      command: cmd,
      expandedPrompt,
      systemPrompt,
      missingReferences,
      warnings,
    };
  }

  persist(runningRecord);

  // 8. Timeout + AbortController coordination
  const controller = new AbortController();
  let timedOut = false;
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const onParentAbort = () => controller.abort();
  if (params.signal) {
    if (params.signal.aborted) {
      const cancelledRec: CommandExecutionRecord = {
        ...runningRecord,
        status: 'cancelled',
        error: 'Command cancelled before execution.',
        completedAt: Date.now(),
        durationMs: Date.now() - startedAt,
      };
      persist(cancelledRec);
      return { record: cancelledRec, command: cmd, expandedPrompt, systemPrompt, missingReferences, warnings };
    }
    params.signal.addEventListener('abort', onParentAbort, { once: true });
  }
  if (params.timeoutMs && params.timeoutMs > 0) {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, params.timeoutMs);
  }

  try {
    // 8b. Shared PreToolUse hook check (one dispatcher for both Terminal and Automatic CLI)
    const hookToolName = `SlashCommand:${cmd.command}`;
    if (params.runCommandHook) {
      const preHook = await dispatchUnifiedHooks({
        origin: params.origin,
        correlationId: `${execId}:pre`,
        requireTrust: true,
        persistToStorage: !params.skipRuntimeRecord,
        signal: controller.signal,
        context: {
          event: 'PreToolUse',
          executionId: execId,
          toolName: hookToolName,
          commandId: cmd.id,
          payload: { command: cmd.command, args: rawArgs, prompt: expandedPrompt },
          permissionMode,
        },
        runCommandHook: params.runCommandHook,
      });
      if (preHook.additionalContext.length > 0) {
        systemPrompt = `${systemPrompt}\n\n[Hook Context]\n${preHook.additionalContext.join('\n')}`;
      }
      if (preHook.blocked || preHook.stopped || preHook.needsPermission) {
        const reason = preHook.blockReason || (preHook.needsPermission ? `Hook requested permission before executing ${cmd.command}.` : `Hook blocked ${cmd.command}.`);
        const deniedRec: CommandExecutionRecord = {
          ...runningRecord,
          status: 'denied',
          error: reason,
          permissionDecisions: [...permissionDecisions, { action: `PreToolUse:${cmd.command}`, allowed: false, reason }],
          completedAt: Date.now(),
          durationMs: Date.now() - startedAt,
        };
        persist(deniedRec);
        return { record: deniedRec, command: cmd, expandedPrompt, systemPrompt, missingReferences, warnings: [...warnings, reason] };
      }
    }

    // 9. Optional agent delegation ONLY when command declares linkedAgentName and caller provided agentRunner (or runner is absent)
    const delegatedAgents: string[] = [];
    const linkedAgent = cmd.linkedAgentName
      ? agentPool.find((a) => a.name.toLowerCase() === cmd.linkedAgentName!.toLowerCase() && a.enabled)
      : undefined;

    if (linkedAgent && !params.skipAgentDelegation && params.agentRunner) {
      delegatedAgents.push(linkedAgent.name);
      const agentRes = await runAgentTask({
        agent: linkedAgent,
        task: expandedPrompt,
        origin: params.origin,
        parentModel: cmd.model || params.model,
        parentProviderId: params.providerId,
        parentPermissionMode: permissionMode,
        skills: skillPool,
        rules: rulePool,
        skillActivationMode: 'disabled', // already routed once above
        excludedSkillIds,
        binaryStatuses,
        connectedMcpServers,
        signal: controller.signal,
        runner: params.agentRunner,
      });
      const completedAt = Date.now();
      const status: CommandExecutionRecord['status'] =
        agentRes.status === 'completed'
          ? 'completed'
          : agentRes.status === 'cancelled'
          ? 'cancelled'
          : agentRes.status === 'denied'
          ? 'denied'
          : 'error';
      const doneRec: CommandExecutionRecord = {
        ...runningRecord,
        delegatedAgents,
        toolsUsed: agentRes.toolsUsed || [],
        status,
        result: agentRes.output,
        error: agentRes.error,
        completedAt,
        durationMs: completedAt - startedAt,
      };
      persist(doneRec);
      if (params.runCommandHook) {
        await dispatchUnifiedHooks({
          origin: params.origin,
          correlationId: `${execId}:post`,
          requireTrust: true,
          persistToStorage: !params.skipRuntimeRecord,
          context: {
            event: status === 'completed' ? 'PostToolUse' : 'PostToolUseFailure',
            executionId: execId,
            toolName: hookToolName,
            commandId: cmd.id,
            payload: {
              command: cmd.command,
              args: rawArgs,
              ok: status === 'completed',
              ...(status === 'completed' ? {} : { error: agentRes.error }),
            },
            permissionMode,
          },
          runCommandHook: params.runCommandHook,
        });
      }
      return { record: doneRec, command: cmd, expandedPrompt, systemPrompt, missingReferences, warnings };
    }

    if (!params.runner) {
      // Prepared-only mode when caller handles streaming turn directly (e.g., Terminal interactive loop)
      const doneRec: CommandExecutionRecord = {
        ...runningRecord,
        delegatedAgents: linkedAgent ? [linkedAgent.name] : [],
        status: 'completed',
        result: expandedPrompt,
        completedAt: Date.now(),
        durationMs: Date.now() - startedAt,
      };
      persist(doneRec);
      return { record: doneRec, command: cmd, expandedPrompt, systemPrompt, missingReferences, warnings };
    }

    const output = await params.runner({
      prompt: expandedPrompt,
      systemPrompt,
      command: cmd,
      allowedTools: cmd.allowedTools,
      disallowedTools: cmd.disallowedTools,
      model: cmd.model || params.model,
      signal: controller.signal,
    });

    const completedAt = Date.now();
    const doneRec: CommandExecutionRecord = {
      ...runningRecord,
      delegatedAgents: linkedAgent && !params.skipAgentDelegation ? [linkedAgent.name] : [],
      status: 'completed',
      result: output,
      completedAt,
      durationMs: completedAt - startedAt,
    };
    persist(doneRec);
    if (params.runCommandHook) {
      await dispatchUnifiedHooks({
        origin: params.origin,
        correlationId: `${execId}:post`,
        requireTrust: true,
        persistToStorage: !params.skipRuntimeRecord,
        context: {
          event: 'PostToolUse',
          executionId: execId,
          toolName: hookToolName,
          commandId: cmd.id,
          payload: { command: cmd.command, args: rawArgs, ok: true, length: output.length },
          permissionMode,
        },
        runCommandHook: params.runCommandHook,
      });
    }
    return { record: doneRec, command: cmd, expandedPrompt, systemPrompt, missingReferences, warnings };
  } catch (err) {
    const completedAt = Date.now();
    const isAbort = controller.signal.aborted;
    const status: CommandExecutionRecord['status'] = isAbort ? 'cancelled' : 'error';
    const message = timedOut
      ? `Command ${cmd.command} timed out after ${params.timeoutMs}ms.`
      : isAbort
      ? `Command ${cmd.command} was cancelled.`
      : err instanceof Error
      ? err.message
      : String(err);
    const errRec: CommandExecutionRecord = {
      ...runningRecord,
      status,
      error: message,
      completedAt,
      durationMs: completedAt - startedAt,
    };
    persist(errRec);
    if (params.runCommandHook) {
      await dispatchUnifiedHooks({
        origin: params.origin,
        correlationId: `${execId}:post-err`,
        requireTrust: true,
        persistToStorage: !params.skipRuntimeRecord,
        context: {
          event: 'PostToolUseFailure',
          executionId: execId,
          toolName: `SlashCommand:${cmd.command}`,
          commandId: cmd.id,
          payload: { command: cmd.command, args: rawArgs, error: message },
          permissionMode,
        },
        runCommandHook: params.runCommandHook,
      });
    }
    return { record: errRec, command: cmd, expandedPrompt, systemPrompt, missingReferences, warnings };
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    if (params.signal) params.signal.removeEventListener('abort', onParentAbort);
  }
}
