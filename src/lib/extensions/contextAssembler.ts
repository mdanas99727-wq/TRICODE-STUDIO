/**
 * Phase 8 — Unified Context Assembly Engine & Session Compaction.
 *
 * ONE authoritative assembler shared by Claude Code Terminal, Automatic CLI,
 * and reusable across Multi-AI Chat. Enforces deterministic priority order,
 * token budgets, response reserve, deduplication, untrusted-data fencing, and
 * full structured `ContextTrace` (included[] + omitted[] with reasons).
 */

import type {
  ContextLayerKind,
  ContextTrace,
  ContextTraceItem,
  ExecutionOrigin,
  MemoryEntry,
  MemoryRetrievalMode,
  MemorySessionRecord,
  MemorySessionSummary,
  RuleRecord,
} from '../../shared/types.js';
import { selectActiveRules } from './contextEngine.js';
import {
  computeMemoryHash,
  estimateMemoryTokens,
  fenceUntrustedMemoryBlock,
  redactMemorySecrets,
  retrieveRelevantMemories,
  screenPromptInjection,
} from './memoryEngine.js';

export interface ContextAssemblerInput {
  goal: string;
  origin: ExecutionOrigin | 'system';
  workspaceId?: string;
  sessionId?: string;
  securitySystemInstructions?: string[];
  userInstructions?: string;
  rules?: RuleRecord[];
  activePaths?: string[];
  memoryEntries?: MemoryEntry[];
  sessionRecord?: MemorySessionRecord;
  workspaceFilesBlock?: string;
  agentBlock?: string;
  skillsBlock?: string;
  commandsBlock?: string;
  hooksBlock?: string;
  mcpBlock?: string;
  pluginsBlock?: string;
  runtimeConstraintsBlock?: string;
  /** Token budget controls */
  modelContextLimit?: number;
  responseReserveTokens?: number;
  memoryBudgetTokens?: number;
  semanticScoreFn?: (query: string, entry: MemoryEntry) => number;
  callerNamespace?: string;
}

export interface AssembledContextResult {
  contextText: string;
  memoryBlockText: string;
  includedMemoryIds: string[];
  retrievalMode: MemoryRetrievalMode;
  trace: ContextTrace;
}

interface CandidateSection {
  id: string;
  kind: ContextLayerKind;
  label: string;
  priority: number; // lower = higher priority (never dropped first)
  text: string;
  source?: string;
  score?: number;
  neverDrop?: boolean;
  isMemory?: boolean;
  memoryId?: string;
  wrapUntrusted?: boolean;
}

export function assembleUnifiedContext(input: ContextAssemblerInput): AssembledContextResult {
  const modelContextLimit = input.modelContextLimit ?? 32000;
  const responseReserveTokens = input.responseReserveTokens ?? 4096;
  const memoryBudgetTokens = input.memoryBudgetTokens ?? 2400;
  const totalBudgetTokens = Math.max(512, modelContextLimit - responseReserveTokens);

  const candidates: CandidateSection[] = [];
  const injectionWarnings: string[] = [];
  const seenHashes = new Set<string>();
  let deduplicatedCount = 0;

  // 1. Security / System Instructions (never dropped)
  if (input.securitySystemInstructions && input.securitySystemInstructions.length > 0) {
    candidates.push({
      id: 'sec_sys',
      kind: 'security-system',
      label: 'Security & System Guardrails',
      priority: 1,
      neverDrop: true,
      text: input.securitySystemInstructions.join('\n'),
    });
  }

  // 2. Runtime Constraints (short, essential)
  if (input.runtimeConstraintsBlock?.trim()) {
    candidates.push({
      id: 'rt_constraints',
      kind: 'runtime-constraint',
      label: 'Runtime Constraints & Readiness',
      priority: 2,
      neverDrop: true,
      text: input.runtimeConstraintsBlock.trim(),
    });
  }

  // 3. Current Task / Goal
  if (input.goal.trim()) {
    candidates.push({
      id: 'current_task',
      kind: 'task',
      label: 'Current Task Objective',
      priority: 3,
      neverDrop: true,
      text: `Current Task: ${input.goal.trim()}`,
    });
  }

  // 4. User Instructions / Output Style
  if (input.userInstructions?.trim()) {
    candidates.push({
      id: 'user_inst',
      kind: 'user-instruction',
      label: 'User Instructions',
      priority: 4,
      text: input.userInstructions.trim(),
    });
  }

  // 5. Project & Nested Rules / CLAUDE.md
  const omittedPreBudget: ContextTraceItem[] = [];
  if (input.rules && input.rules.length > 0) {
    const selectedRules = selectActiveRules(input.rules, input.activePaths || [], 12000);
    for (const r of selectedRules.selected) {
      const sec = redactMemorySecrets(r.content || '');
      const inj = screenPromptInjection(sec.text);
      if (inj.flagged) injectionWarnings.push(`Rule "${r.name}": ${inj.notes.join(', ')}`);
      const isNested = r.layer === 'nested-claude' || r.layer === 'project-rule';
      candidates.push({
        id: `rule_${r.id}`,
        kind: isNested ? 'nested-rule' : 'project-claude',
        label: `Rule [${r.layer}] ${r.name}`,
        priority: isNested ? 6 : 5,
        source: r.filePath,
        wrapUntrusted: inj.flagged,
        text: `### Rule [${r.layer}] ${r.name}\n${inj.sanitized}`,
      });
    }
    if (selectedRules.skippedByPath > 0) {
      omittedPreBudget.push({
        id: 'rules_skipped_path',
        kind: 'nested-rule',
        label: `${selectedRules.skippedByPath} path-scoped rule(s)`,
        tokens: 0,
        priority: 6,
        status: 'omitted',
        reason: 'Active file paths did not match rule `paths:` glob filter.',
      });
    }
  }

  // 6. Retrieve Persistent Memory (strict workspace isolation + keyword/hybrid mode)
  const retrieval = retrieveRelevantMemories({
    query: input.goal,
    entries: input.memoryEntries || [],
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    includeCandidates: false,
    limit: 24,
    semanticScoreFn: input.semanticScoreFn,
    callerNamespace: input.callerNamespace,
  });

  if (retrieval.excludedCrossProject > 0) {
    omittedPreBudget.push({
      id: 'mem_cross_project',
      kind: 'memory-retrieved',
      label: `${retrieval.excludedCrossProject} cross-project memory entr(ies)`,
      tokens: 0,
      priority: 8,
      status: 'omitted',
      reason: 'Excluded by strict cross-project workspace isolation.',
    });
  }
  if (retrieval.excludedNamespace > 0) {
    omittedPreBudget.push({
      id: 'mem_namespace_isolated',
      kind: 'memory-retrieved',
      label: `${retrieval.excludedNamespace} namespaced plugin/MCP memory entr(ies)`,
      tokens: 0,
      priority: 8,
      status: 'omitted',
      reason: 'Excluded by plugin/MCP namespace isolation.',
    });
  }

  for (const item of retrieval.entries) {
    const e = item.entry;
    const isPinned = e.pinned;
    if (e.injectionFlagged) {
      injectionWarnings.push(`Memory "${e.title}": ${(e.injectionNotes || []).join(', ')}`);
    }
    candidates.push({
      id: `mem_${e.id}`,
      kind: isPinned ? 'memory-pinned' : 'memory-retrieved',
      label: `[${e.scope}/${e.category}] ${e.title}`,
      priority: isPinned ? 7 : 8,
      score: item.score,
      source: e.sourceRef || e.source,
      isMemory: true,
      memoryId: e.id,
      wrapUntrusted: true,
      text: `Memory [${e.scope}/${e.category}] ${e.title} (v${e.version}, conf ${Math.round(e.confidence * 100)}%):\n${e.content}`,
    });
  }

  // 7. Session Continuity Summary
  if (input.sessionRecord?.summary) {
    const s = input.sessionRecord.summary;
    const lines = [
      `Objective: ${s.objective}`,
      s.requirements.length > 0 ? `Requirements: ${s.requirements.join('; ')}` : '',
      s.completedSteps.length > 0 ? `Completed: ${s.completedSteps.join('; ')}` : '',
      s.outstandingTasks.length > 0 ? `Outstanding: ${s.outstandingTasks.join('; ')}` : '',
      s.decisions.length > 0 ? `Decisions: ${s.decisions.join('; ')}` : '',
      s.modifiedFiles.length > 0 ? `Modified Files: ${s.modifiedFiles.join(', ')}` : '',
      s.testResults.length > 0 ? `Test Results: ${s.testResults.join('; ')}` : '',
      s.errorsAndResolutions.length > 0 ? `Errors/Resolutions: ${s.errorsAndResolutions.join('; ')}` : '',
      s.blockers.length > 0 ? `Blockers: ${s.blockers.join('; ')}` : '',
    ].filter(Boolean);
    candidates.push({
      id: `sess_${input.sessionRecord.id}`,
      kind: 'session-summary',
      label: `Session Recovery: ${input.sessionRecord.title}`,
      priority: 9,
      source: input.sessionRecord.origin,
      text: `Session Continuation Summary (${input.sessionRecord.title}, last origin: ${input.sessionRecord.origin}):\n${lines.join('\n')}`,
    });
  }

  // 8. Supporting Runtime Context Blocks
  if (input.workspaceFilesBlock?.trim()) {
    candidates.push({
      id: 'ws_files',
      kind: 'workspace-files',
      label: 'Workspace Files Summary',
      priority: 10,
      text: input.workspaceFilesBlock.trim(),
    });
  }
  if (input.agentBlock?.trim()) {
    candidates.push({
      id: 'agents_block',
      kind: 'agent',
      label: 'Available Agents',
      priority: 11,
      text: input.agentBlock.trim(),
    });
  }
  if (input.skillsBlock?.trim()) {
    candidates.push({
      id: 'skills_block',
      kind: 'skill',
      label: 'Auto-Routed Skills',
      priority: 12,
      text: input.skillsBlock.trim(),
    });
  }
  if (input.commandsBlock?.trim()) {
    candidates.push({
      id: 'cmds_block',
      kind: 'command',
      label: 'Available Slash Commands',
      priority: 13,
      text: input.commandsBlock.trim(),
    });
  }
  if (input.hooksBlock?.trim()) {
    candidates.push({
      id: 'hooks_block',
      kind: 'hook',
      label: 'Trusted Hooks',
      priority: 14,
      text: input.hooksBlock.trim(),
    });
  }
  if (input.mcpBlock?.trim()) {
    candidates.push({
      id: 'mcp_block',
      kind: 'mcp',
      label: 'Connected MCP Servers & Tools',
      priority: 15,
      text: input.mcpBlock.trim(),
    });
  }
  if (input.pluginsBlock?.trim()) {
    candidates.push({
      id: 'plugins_block',
      kind: 'plugin',
      label: 'Active Plugins',
      priority: 16,
      text: input.pluginsBlock.trim(),
    });
  }

  // Sort strictly by priority, then descending retrieval score
  candidates.sort((a, b) => a.priority - b.priority || (b.score ?? 0) - (a.score ?? 0));

  const included: ContextTraceItem[] = [];
  const omitted: ContextTraceItem[] = [...omittedPreBudget];
  const outputChunks: string[] = [];
  const memoryChunks: string[] = [];
  const includedMemoryIds: string[] = [];
  let totalUsedTokens = 0;
  let memoryUsedTokens = 0;

  for (const c of candidates) {
    const dedupKey = computeMemoryHash(c.text.toLowerCase().replace(/\s+/g, ' ').trim());
    if (seenHashes.has(dedupKey)) {
      deduplicatedCount++;
      omitted.push({
        id: c.id,
        kind: c.kind,
        label: c.label,
        tokens: estimateMemoryTokens(c.text),
        priority: c.priority,
        score: c.score,
        source: c.source,
        status: 'omitted',
        reason: 'Duplicate content removed during context assembly.',
      });
      continue;
    }

    const finalText = c.wrapUntrusted ? fenceUntrustedMemoryBlock(c.source || c.label, c.text) : c.text;
    const tokens = estimateMemoryTokens(finalText);

    if (c.isMemory && memoryUsedTokens + tokens > memoryBudgetTokens && !c.neverDrop) {
      omitted.push({
        id: c.id,
        kind: c.kind,
        label: c.label,
        tokens,
        priority: c.priority,
        score: c.score,
        source: c.source,
        status: 'omitted',
        reason: `Exceeded memory budget (${memoryUsedTokens + tokens} > ${memoryBudgetTokens} tokens).`,
      });
      continue;
    }

    if (!c.neverDrop && totalUsedTokens + tokens > totalBudgetTokens) {
      omitted.push({
        id: c.id,
        kind: c.kind,
        label: c.label,
        tokens,
        priority: c.priority,
        score: c.score,
        source: c.source,
        status: 'omitted',
        reason: `Exceeded total context budget (${totalUsedTokens + tokens} > ${totalBudgetTokens} tokens).`,
      });
      continue;
    }

    seenHashes.add(dedupKey);
    outputChunks.push(finalText);
    totalUsedTokens += tokens;
    if (c.isMemory) {
      memoryUsedTokens += tokens;
      memoryChunks.push(finalText);
      if (c.memoryId) includedMemoryIds.push(c.memoryId);
    }

    included.push({
      id: c.id,
      kind: c.kind,
      label: c.label,
      tokens,
      priority: c.priority,
      score: c.score,
      source: c.source,
      status: 'included',
      reason: c.neverDrop
        ? 'Required priority layer (protected from trimming).'
        : c.isMemory
        ? `Retrieved (${retrieval.mode} score ${c.score?.toFixed(2) ?? 'n/a'}).`
        : 'Included within context token budget.',
    });
  }

  return {
    contextText: outputChunks.join('\n\n'),
    memoryBlockText: memoryChunks.join('\n\n'),
    includedMemoryIds,
    retrievalMode: retrieval.mode,
    trace: {
      assembledAt: Date.now(),
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      origin: input.origin,
      retrievalMode: retrieval.mode,
      modelContextLimit,
      responseReserveTokens,
      memoryBudgetTokens,
      totalBudgetTokens,
      totalUsedTokens,
      memoryUsedTokens,
      included,
      omitted,
      injectionWarnings,
      deduplicatedCount,
    },
  };
}

/* ================= CONTEXT COMPACTION & SESSION RECOVERY ================= */

export function compactSessionToSummary(params: {
  objective: string;
  notes: string[];
  modifiedFiles?: string[];
  requirements?: string[];
  testResults?: string[];
  errorsAndResolutions?: string[];
  blockers?: string[];
  sourceRefs?: string[];
}): MemorySessionSummary {
  const completedSteps: string[] = [];
  const outstandingTasks: string[] = [];
  const decisions: string[] = [];
  const testResults: string[] = [...(params.testResults || [])];
  const errorsAndResolutions: string[] = [...(params.errorsAndResolutions || [])];
  const blockers: string[] = [...(params.blockers || [])];
  const requirements: string[] = [...(params.requirements || [])];

  for (const raw of params.notes) {
    const clean = redactMemorySecrets(raw.trim()).text;
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (/(?:\bcompleted\b|\bdone\b|\bfinished\b|\bimplemented\b|✓|\[x\])/i.test(clean)) {
      completedSteps.push(clean.slice(0, 220));
    } else if (/(?:\btodo\b|\bnext\b|\bpending\b|\bremaining\b|\boutstanding\b|\[ \])/i.test(clean)) {
      outstandingTasks.push(clean.slice(0, 220));
    } else if (/(?:\bdecided\b|\bdecision\b|\bchose\b|\barchitecture\b|\busing\b)/i.test(clean)) {
      decisions.push(clean.slice(0, 220));
    } else if (/(?:\bpass(?:ed|ing)?\b|\bfail(?:ed|ing)?\b|\btests?\b|\blint\b|\bbuild\b)/i.test(lower)) {
      testResults.push(clean.slice(0, 220));
    } else if (/(?:\berror\b|\bfix(?:ed)?\b|\bbug\b|\bexception\b)/i.test(lower)) {
      errorsAndResolutions.push(clean.slice(0, 220));
    } else if (/(?:\bblocked\b|\bblocker\b|\bcannot\b|\bunavailable\b)/i.test(lower)) {
      blockers.push(clean.slice(0, 220));
    } else if (/(?:\bmust\b|\brequire\b|\brequirement\b|\bconstraint\b)/i.test(lower)) {
      requirements.push(clean.slice(0, 220));
    }
  }

  return {
    objective: redactMemorySecrets(params.objective.trim()).text || 'Unspecified task objective',
    requirements: Array.from(new Set(requirements)).slice(0, 12),
    completedSteps: Array.from(new Set(completedSteps)).slice(0, 16),
    outstandingTasks: Array.from(new Set(outstandingTasks)).slice(0, 16),
    decisions: Array.from(new Set(decisions)).slice(0, 12),
    modifiedFiles: Array.from(new Set(params.modifiedFiles || [])).slice(0, 24),
    testResults: Array.from(new Set(testResults)).slice(0, 12),
    errorsAndResolutions: Array.from(new Set(errorsAndResolutions)).slice(0, 12),
    blockers: Array.from(new Set(blockers)).slice(0, 8),
    sourceRefs: Array.from(new Set(params.sourceRefs || [])).slice(0, 16),
    compactedAt: Date.now(),
    messageCountCompacted: params.notes.length,
  };
}
