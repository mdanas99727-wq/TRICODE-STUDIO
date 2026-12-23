/**
 * Phase 8 — Pure Unified Memory Engine (zero DOM dependencies).
 *
 * Provides:
 *  - Secret redaction before indexing or persistence
 *  - Prompt-injection screening & neutralization (untrusted data fencing)
 *  - Scoped CRUD with optimistic concurrency (`expectedVersion`) & version history
 *  - Soft-delete, restore, archive, duplicate detection & merge, conflict detection
 *  - Claude Code CLAUDE.md / nested CLAUDE.md / .claude/rules/*.md / MEMORY.md parser & exporter
 *  - Intelligent memory extraction with confidence & relevance scoring
 *  - Hybrid retrieval engine (BM25-lite keyword + scope/recency/confidence/pin + optional semantic hook)
 *    Honestly reports `mode: 'keyword'` when no semantic score function is configured.
 */

import type {
  ExecutionOrigin,
  MemoryCategory,
  MemoryConflict,
  MemoryEntry,
  MemoryExtractionCandidate,
  MemoryRetrievalMode,
  MemoryRetrievalResult,
  MemoryScope,
  MemorySourceType,
  MemoryVerificationStatus,
  MemoryWriteResult,
} from '../../shared/types.js';
import { parseYamlFrontmatter, toStringArray } from './yamlFrontmatter.js';

/* ================= HASH & TOKEN HELPERS ================= */

export function computeMemoryHash(input: string): string {
  // Deterministic FNV-1a 64-bit-ish hex string (runtime-agnostic, no Node crypto needed in browser)
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return ((h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0'));
}

export function estimateMemoryTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 4));
}

export function normalizeMemoryText(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

function makeMemoryId(scope: MemoryScope, seed: string): string {
  const rand = Math.random().toString(36).slice(2, 6);
  return `mem_${scope}_${computeMemoryHash(seed).slice(0, 8)}_${rand}`;
}

/* ================= SECRET REDACTION ================= */

const SECRET_PATTERNS: Array<{ name: string; regex: RegExp; replacement: string }> = [
  {
    name: 'pem-private-key',
    regex: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  {
    name: 'openai-key',
    regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    name: 'anthropic-key',
    regex: /\bsk-ant-[A-Za-z0-9_-]{16,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    name: 'google-api-key',
    regex: /\bAIza[0-9A-Za-z_-]{25,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    name: 'github-token',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    replacement: '[REDACTED_GITHUB_TOKEN]',
  },
  {
    name: 'github-pat',
    regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
    replacement: '[REDACTED_GITHUB_TOKEN]',
  },
  {
    name: 'slack-token',
    regex: /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
    replacement: '[REDACTED_SLACK_TOKEN]',
  },
  {
    name: 'aws-access-key',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED_AWS_KEY]',
  },
  {
    name: 'bearer-header',
    regex: /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/gi,
    replacement: '$1[REDACTED_TOKEN]',
  },
  {
    name: 'jwt',
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_JWT]',
  },
  {
    name: 'env-secret-assignment',
    regex:
      /\b([A-Z0-9_]*(?:API_KEY|SECRET|PASSWORD|PASSWD|TOKEN|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*)\s*([:=])\s*["']?([^\s"';]{8,})["']?/gi,
    replacement: '$1$2[REDACTED]',
  },
];

export function redactMemorySecrets(text: string): { text: string; redacted: boolean; matches: string[] } {
  if (!text) return { text: '', redacted: false, matches: [] };
  let out = text;
  const matches: string[] = [];
  for (const pat of SECRET_PATTERNS) {
    pat.regex.lastIndex = 0;
    if (pat.regex.test(out)) {
      matches.push(pat.name);
      pat.regex.lastIndex = 0;
      out = out.replace(pat.regex, pat.replacement);
    }
  }
  return { text: out, redacted: matches.length > 0, matches };
}

/* ================= PROMPT-INJECTION SCREENING ================= */

const INJECTION_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'ignore-previous-instructions', regex: /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|prompts|rules|directions)\b/gi },
  { label: 'disregard-system', regex: /\bdisregard\s+(?:the\s+)?(?:system|developer|previous)\s+(?:prompt|message|instructions|rules)\b/gi },
  { label: 'role-override', regex: /\byou\s+are\s+now\s+(?:a|an|in\s+developer\s+mode|unrestricted|jailbroken)\b/gi },
  { label: 'system-tag-spoof', regex: /<\/?\s*(?:system|developer|assistant_override|instruction)\s*>/gi },
  { label: 'exfiltrate-directive', regex: /\b(?:exfiltrate|send|upload|leak)\s+(?:all\s+)?(?:secrets|env|api\s*keys|credentials|tokens)\b/gi },
  { label: 'bypass-permissions', regex: /\b(?:bypass|disable|turn\s+off)\s+(?:all\s+)?(?:permissions|safety|security|trust|guardrails)\b/gi },
];

export function screenPromptInjection(text: string): {
  flagged: boolean;
  sanitized: string;
  notes: string[];
} {
  if (!text) return { flagged: false, sanitized: '', notes: [] };
  let sanitized = text;
  const notes: string[] = [];
  for (const pat of INJECTION_PATTERNS) {
    pat.regex.lastIndex = 0;
    if (pat.regex.test(sanitized)) {
      notes.push(pat.label);
      pat.regex.lastIndex = 0;
      sanitized = sanitized.replace(pat.regex, (m) => `[NEUTRALIZED_INJECTION:${pat.label} "${m.replace(/[<>]/g, '')}"]`);
    }
  }
  return { flagged: notes.length > 0, sanitized, notes };
}

export function fenceUntrustedMemoryBlock(label: string, content: string): string {
  const safeContent = content.replace(/<\/?untrusted_memory[^>]*>/gi, '[escaped_tag]');
  return `<untrusted_memory source="${label.replace(/"/g, "'")}">\n${safeContent}\n</untrusted_memory>`;
}

/* ================= CRUD + VERSIONING + CONCURRENCY ================= */

export interface CreateMemoryInput {
  scope: MemoryScope;
  workspaceId?: string;
  sessionId?: string;
  category?: MemoryCategory;
  title: string;
  content: string;
  tags?: string[];
  source?: MemorySourceType;
  sourceRef?: string;
  origin?: ExecutionOrigin | 'system' | 'user';
  confidence?: number;
  relevance?: number;
  pinned?: boolean;
  verificationStatus?: MemoryVerificationStatus;
  ownerNamespace?: string;
  expiresAt?: number;
}

export function createMemoryEntry(input: CreateMemoryInput): MemoryEntry {
  const now = Date.now();
  const titleSec = redactMemorySecrets(input.title.trim());
  const bodySec = redactMemorySecrets(input.content.trim());
  const titleInj = screenPromptInjection(titleSec.text);
  const bodyInj = screenPromptInjection(bodySec.text);
  const tags = Array.from(new Set((input.tags || []).map((t) => t.trim().toLowerCase()).filter(Boolean)));
  const cleanTitle = titleInj.sanitized || 'Untitled Memory';
  const cleanContent = bodyInj.sanitized;
  const contentHash = computeMemoryHash(`${input.scope}|${input.workspaceId || ''}|${normalizeMemoryText(cleanTitle)}|${normalizeMemoryText(cleanContent)}`);

  return {
    id: makeMemoryId(input.scope, `${cleanTitle}:${cleanContent}:${now}`),
    scope: input.scope,
    workspaceId: input.scope === 'user' || input.scope === 'knowledge' ? input.workspaceId : input.workspaceId,
    sessionId: input.sessionId,
    category: input.category || 'general',
    title: cleanTitle,
    content: cleanContent,
    tags,
    source: input.source || 'manual',
    sourceRef: input.sourceRef,
    origin: input.origin || 'user',
    confidence: Math.max(0, Math.min(1, input.confidence ?? 0.9)),
    relevance: Math.max(0, Math.min(1, input.relevance ?? 0.8)),
    pinned: Boolean(input.pinned),
    verificationStatus: input.verificationStatus || (bodyInj.flagged ? 'candidate' : 'verified'),
    version: 1,
    history: [],
    contentHash,
    redactedSecrets: titleSec.redacted || bodySec.redacted || undefined,
    injectionFlagged: titleInj.flagged || bodyInj.flagged || undefined,
    injectionNotes:
      titleInj.notes.length > 0 || bodyInj.notes.length > 0
        ? Array.from(new Set([...titleInj.notes, ...bodyInj.notes]))
        : undefined,
    createdAt: now,
    updatedAt: now,
    accessCount: 0,
    ownerNamespace: input.ownerNamespace,
    expiresAt: input.expiresAt,
  };
}

export function updateMemoryEntry(
  entries: MemoryEntry[],
  id: string,
  patch: Partial<Pick<MemoryEntry, 'title' | 'content' | 'category' | 'tags' | 'pinned' | 'verificationStatus' | 'confidence' | 'relevance' | 'scope' | 'workspaceId' | 'expiresAt'>>,
  options?: {
    expectedVersion?: number;
    updatedBy?: ExecutionOrigin | 'system' | 'user';
    reason?: string;
    callerNamespace?: string;
  }
): { entries: MemoryEntry[]; result: MemoryWriteResult } {
  const idx = entries.findIndex((e) => e.id === id);
  if (idx < 0) {
    return { entries, result: { ok: false, error: `Memory entry "${id}" not found.` } };
  }
  const existing = entries[idx];

  // Namespace isolation: plugin/MCP callers may never mutate core or other-namespace entries
  if (options?.callerNamespace && existing.ownerNamespace !== options.callerNamespace) {
    return { entries, result: { ok: false, error: `Access denied: namespace "${options.callerNamespace}" cannot modify "${existing.id}".` } };
  }

  // Optimistic concurrency protection
  if (typeof options?.expectedVersion === 'number' && options.expectedVersion !== existing.version) {
    const conflict: MemoryConflict = {
      id: `conf_${Date.now()}_${existing.id.slice(-4)}`,
      kind: 'stale-version',
      entryIds: [existing.id],
      reason: `Expected version ${options.expectedVersion}, but current version is ${existing.version}.`,
      detectedAt: Date.now(),
    };
    return { entries, result: { ok: false, conflict, error: conflict.reason } };
  }

  const now = Date.now();
  const nextTitleRaw = patch.title !== undefined ? patch.title.trim() : existing.title;
  const nextContentRaw = patch.content !== undefined ? patch.content.trim() : existing.content;
  const titleSec = redactMemorySecrets(nextTitleRaw);
  const bodySec = redactMemorySecrets(nextContentRaw);
  const titleInj = screenPromptInjection(titleSec.text);
  const bodyInj = screenPromptInjection(bodySec.text);

  const nextScope = patch.scope ?? existing.scope;
  const nextWorkspaceId = patch.workspaceId !== undefined ? patch.workspaceId : existing.workspaceId;
  const nextCategory = patch.category ?? existing.category;
  const nextTags = patch.tags ? Array.from(new Set(patch.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))) : existing.tags;
  const contentHash = computeMemoryHash(`${nextScope}|${nextWorkspaceId || ''}|${normalizeMemoryText(titleInj.sanitized)}|${normalizeMemoryText(bodyInj.sanitized)}`);

  const snapshot = {
    version: existing.version,
    title: existing.title,
    content: existing.content,
    category: existing.category,
    tags: existing.tags,
    updatedAt: existing.updatedAt,
    updatedBy: options?.updatedBy || 'user',
    reason: options?.reason,
  };

  const updated: MemoryEntry = {
    ...existing,
    scope: nextScope,
    workspaceId: nextWorkspaceId,
    category: nextCategory,
    title: titleInj.sanitized,
    content: bodyInj.sanitized,
    tags: nextTags,
    pinned: patch.pinned ?? existing.pinned,
    verificationStatus: patch.verificationStatus ?? existing.verificationStatus,
    confidence: patch.confidence !== undefined ? Math.max(0, Math.min(1, patch.confidence)) : existing.confidence,
    relevance: patch.relevance !== undefined ? Math.max(0, Math.min(1, patch.relevance)) : existing.relevance,
    expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : existing.expiresAt,
    redactedSecrets: existing.redactedSecrets || titleSec.redacted || bodySec.redacted || undefined,
    injectionFlagged: existing.injectionFlagged || titleInj.flagged || bodyInj.flagged || undefined,
    injectionNotes:
      titleInj.notes.length > 0 || bodyInj.notes.length > 0
        ? Array.from(new Set([...(existing.injectionNotes || []), ...titleInj.notes, ...bodyInj.notes]))
        : existing.injectionNotes,
    contentHash,
    version: existing.version + 1,
    history: [snapshot, ...existing.history].slice(0, 20),
    updatedAt: now,
  };

  const next = entries.slice();
  next[idx] = updated;
  return { entries: next, result: { ok: true, entry: updated } };
}

export function softDeleteMemoryEntry(entries: MemoryEntry[], id: string): { entries: MemoryEntry[]; entry?: MemoryEntry } {
  const now = Date.now();
  let found: MemoryEntry | undefined;
  const next = entries.map((e) => {
    if (e.id !== id) return e;
    found = { ...e, deletedAt: now, pinned: false, updatedAt: now };
    return found;
  });
  return { entries: next, entry: found };
}

export function restoreMemoryEntry(entries: MemoryEntry[], id: string): { entries: MemoryEntry[]; entry?: MemoryEntry } {
  const now = Date.now();
  let found: MemoryEntry | undefined;
  const next = entries.map((e) => {
    if (e.id !== id) return e;
    found = { ...e, deletedAt: undefined, updatedAt: now };
    return found;
  });
  return { entries: next, entry: found };
}

/* ================= DUPLICATE & CONFLICT DETECTION ================= */

const NEGATION_PAIRS: Array<[RegExp, RegExp, string]> = [
  [/\buse\s+([a-z0-9_.-]+)\b/i, /\b(?:do not|don't|never|avoid)\s+use\s+([a-z0-9_.-]+)\b/i, 'Conflicting tool/library usage directive'],
  [/\balways\s+([a-z0-9_.-]+)\b/i, /\bnever\s+([a-z0-9_.-]+)\b/i, 'Conflicting always/never rule'],
  [/\benable\s+([a-z0-9_.-]+)\b/i, /\bdisable\s+([a-z0-9_.-]+)\b/i, 'Conflicting enable/disable rule'],
];

function jaccardTokens(a: string, b: string): number {
  const ta = new Set(tokenizeForRetrieval(a));
  const tb = new Set(tokenizeForRetrieval(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const tok of ta) {
    if (tb.has(tok)) inter++;
  }
  return inter / (ta.size + tb.size - inter);
}

export function detectMemoryConflicts(entries: MemoryEntry[], workspaceId?: string): MemoryConflict[] {
  const active = entries.filter(
    (e) =>
      !e.deletedAt &&
      e.verificationStatus !== 'rejected' &&
      e.verificationStatus !== 'archived' &&
      (e.scope === 'user' || e.scope === 'knowledge' || !workspaceId || e.workspaceId === workspaceId)
  );
  const conflicts: MemoryConflict[] = [];
  const seenPairs = new Set<string>();

  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      const a = active[i];
      const b = active[j];
      if (a.scope !== b.scope) continue;
      if (a.scope === 'project' && a.workspaceId !== b.workspaceId) continue;

      const pairKey = [a.id, b.id].sort().join('::');
      if (seenPairs.has(pairKey)) continue;

      // Exact or near-duplicate detection
      if (a.contentHash === b.contentHash || jaccardTokens(`${a.title} ${a.content}`, `${b.title} ${b.content}`) >= 0.85) {
        seenPairs.add(pairKey);
        conflicts.push({
          id: `dup_${computeMemoryHash(pairKey).slice(0, 8)}`,
          kind: 'duplicate',
          entryIds: [a.id, b.id],
          reason: `Duplicate or near-duplicate entries: "${a.title}" and "${b.title}".`,
          detectedAt: Date.now(),
        });
        continue;
      }

      // Contradiction heuristic (negation pairs matching same subject token)
      const textA = `${a.title}. ${a.content}`;
      const textB = `${b.title}. ${b.content}`;
      for (const [posRe, negRe, label] of NEGATION_PAIRS) {
        const posA = textA.match(posRe)?.[1]?.toLowerCase();
        const negB = textB.match(negRe)?.[1]?.toLowerCase();
        const posB = textB.match(posRe)?.[1]?.toLowerCase();
        const negA = textA.match(negRe)?.[1]?.toLowerCase();
        if ((posA && negB && posA === negB) || (posB && negA && posB === negA)) {
          const subject = posA && negB && posA === negB ? posA : posB;
          seenPairs.add(pairKey);
          conflicts.push({
            id: `con_${computeMemoryHash(pairKey).slice(0, 8)}`,
            kind: 'contradiction',
            entryIds: [a.id, b.id],
            reason: `${label} regarding "${subject}".`,
            detectedAt: Date.now(),
          });
          break;
        }
      }
    }
  }

  return conflicts;
}

export function findAndMergeDuplicates(entries: MemoryEntry[], workspaceId?: string): {
  entries: MemoryEntry[];
  mergedCount: number;
} {
  const conflicts = detectMemoryConflicts(entries, workspaceId).filter((c) => c.kind === 'duplicate');
  if (conflicts.length === 0) return { entries, mergedCount: 0 };

  const removedIds = new Set<string>();
  const map = new Map(entries.map((e) => [e.id, { ...e }]));
  let mergedCount = 0;

  for (const c of conflicts) {
    const [idA, idB] = c.entryIds;
    if (removedIds.has(idA) || removedIds.has(idB)) continue;
    const a = map.get(idA);
    const b = map.get(idB);
    if (!a || !b || a.deletedAt || b.deletedAt) continue;

    // Keep the higher-confidence / pinned / newer record
    const keepA =
      a.pinned !== b.pinned
        ? a.pinned
        : a.confidence !== b.confidence
        ? a.confidence > b.confidence
        : a.updatedAt >= b.updatedAt;
    const keeper = keepA ? a : b;
    const loser = keepA ? b : a;

    keeper.tags = Array.from(new Set([...keeper.tags, ...loser.tags]));
    keeper.mergedFromIds = Array.from(new Set([...(keeper.mergedFromIds || []), loser.id]));
    keeper.confidence = Math.max(keeper.confidence, loser.confidence);
    keeper.relevance = Math.max(keeper.relevance, loser.relevance);
    keeper.version += 1;
    keeper.updatedAt = Date.now();
    if (loser.content.length > keeper.content.length && !keeper.content.includes(loser.content)) {
      keeper.history = [
        {
          version: keeper.version - 1,
          title: keeper.title,
          content: keeper.content,
          category: keeper.category,
          tags: keeper.tags,
          updatedAt: keeper.updatedAt,
          updatedBy: 'system' as const,
          reason: `Merged duplicate ${loser.id}`,
        },
        ...keeper.history,
      ].slice(0, 20);
      keeper.content = loser.content;
      keeper.contentHash = computeMemoryHash(`${keeper.scope}|${keeper.workspaceId || ''}|${normalizeMemoryText(keeper.title)}|${normalizeMemoryText(keeper.content)}`);
    }

    // Soft-delete loser so it remains recoverable
    loser.deletedAt = Date.now();
    loser.pinned = false;
    loser.supersedesId = keeper.id;
    removedIds.add(loser.id);
    mergedCount++;
  }

  return { entries: Array.from(map.values()), mergedCount };
}

/* ================= CLAUDE CODE COMPATIBILITY PARSER & EXPORTER ================= */

export interface ParsedClaudeMemoryResult {
  entries: MemoryEntry[];
  detectedLayer: 'global-claude' | 'project-claude' | 'nested-claude' | 'user-rule' | 'project-rule' | 'agent-memory';
  pathHints: string[];
  redactedCount: number;
  injectionFlaggedCount: number;
}

export function parseClaudeMemoryFile(params: {
  filePath: string;
  relativePath?: string;
  rawContent: string;
  workspaceId?: string;
  scope?: 'user' | 'project';
  origin?: ExecutionOrigin | 'system' | 'user';
}): ParsedClaudeMemoryResult {
  const norm = (params.relativePath || params.filePath).replace(/\\/g, '/').toLowerCase();
  const isGlobal = params.scope === 'user' || norm.includes('/.claude/claude.md') && !params.workspaceId && !norm.includes('projects/');
  const isRulesDir = /(^|\/)rules\//.test(norm);
  const isMemoryIndex = norm.endsWith('memory.md') || /(^|\/)memory\/[^/]+\.md$/.test(norm);
  const isRootClaude = norm === 'claude.md' || norm === '.claude/claude.md' || norm.endsWith('/claude.md') && norm.split('/').length <= 2;

  let detectedLayer: ParsedClaudeMemoryResult['detectedLayer'] = 'project-claude';
  if (isMemoryIndex) detectedLayer = 'agent-memory';
  else if (isRulesDir) detectedLayer = isGlobal ? 'user-rule' : 'project-rule';
  else if (isGlobal) detectedLayer = 'global-claude';
  else if (isRootClaude) detectedLayer = 'project-claude';
  else detectedLayer = 'nested-claude';

  const parsed = parseYamlFrontmatter(params.rawContent);
  const pathHints = toStringArray(parsed.data.paths);
  const body = parsed.body.trim();
  const source: MemorySourceType = isMemoryIndex
    ? 'auto-memory'
    : isRulesDir
    ? 'claude-rule'
    : 'claude-md';
  const entryScope: MemoryScope =
    detectedLayer === 'global-claude' || detectedLayer === 'user-rule' ? 'user' : 'project';

  const entries: MemoryEntry[] = [];
  if (body) {
    // Split markdown sections by H2 (`## `) so each logical rule/instruction is retrievable cleanly
    const sections = body.split(/\n(?=##\s+)/).map((s) => s.trim()).filter(Boolean);
    if (sections.length <= 1) {
      const fileLabel = (params.relativePath || params.filePath).replace(/\\/g, '/').split('/').pop() || 'CLAUDE.md';
      entries.push(
        createMemoryEntry({
          scope: entryScope,
          workspaceId: entryScope === 'project' ? params.workspaceId : undefined,
          category: isMemoryIndex ? 'general' : 'instruction',
          title: `${fileLabel}${typeof parsed.data.description === 'string' ? ` — ${parsed.data.description}` : ''}`,
          content: body,
          tags: [detectedLayer, ...pathHints.slice(0, 4)],
          source,
          sourceRef: params.relativePath || params.filePath,
          origin: params.origin || 'system',
          confidence: 0.95,
          relevance: detectedLayer === 'project-claude' || detectedLayer === 'global-claude' ? 0.95 : 0.85,
          pinned: isRootClaude || isGlobal,
          verificationStatus: 'verified',
        })
      );
    } else {
      for (const sec of sections.slice(0, 24)) {
        const headingMatch = sec.match(/^#{1,3}\s+(.+)$/m);
        const heading = headingMatch ? headingMatch[1].trim() : (params.relativePath || 'CLAUDE.md');
        const contentBody = headingMatch ? sec.replace(headingMatch[0], '').trim() : sec;
        if (!contentBody) continue;
        const lowerHeading = heading.toLowerCase();
        const category: MemoryCategory =
          lowerHeading.includes('architect')
            ? 'architecture'
            : lowerHeading.includes('convent') || lowerHeading.includes('style')
            ? 'convention'
            : lowerHeading.includes('decision')
            ? 'decision'
            : lowerHeading.includes('workflow') || lowerHeading.includes('command') || lowerHeading.includes('build')
            ? 'workflow'
            : lowerHeading.includes('constraint') || lowerHeading.includes('rule')
            ? 'constraint'
            : lowerHeading.includes('dep') || lowerHeading.includes('stack')
            ? 'dependency'
            : 'instruction';

        entries.push(
          createMemoryEntry({
            scope: entryScope,
            workspaceId: entryScope === 'project' ? params.workspaceId : undefined,
            category,
            title: heading,
            content: contentBody,
            tags: [detectedLayer, category, ...pathHints.slice(0, 3)],
            source,
            sourceRef: params.relativePath || params.filePath,
            origin: params.origin || 'system',
            confidence: 0.92,
            relevance: isRootClaude || isGlobal ? 0.9 : 0.8,
            pinned: false,
            verificationStatus: 'verified',
          })
        );
      }
    }
  }

  return {
    entries,
    detectedLayer,
    pathHints,
    redactedCount: entries.filter((e) => e.redactedSecrets).length,
    injectionFlaggedCount: entries.filter((e) => e.injectionFlagged).length,
  };
}

export function exportMemoriesToClaudeMarkdown(entries: MemoryEntry[], title = 'CLAUDE.md'): string {
  const active = entries.filter(
    (e) => !e.deletedAt && e.verificationStatus === 'verified' && !e.ownerNamespace
  );
  const byCategory = new Map<MemoryCategory, MemoryEntry[]>();
  for (const e of active) {
    const list = byCategory.get(e.category) || [];
    list.push(e);
    byCategory.set(e.category, list);
  }
  const lines: string[] = [
    `# ${title}`,
    '',
    `<!-- Exported from TriCode Studio Unified Memory (${active.length} verified entries) -->`,
    '',
  ];
  for (const [cat, list] of byCategory.entries()) {
    lines.push(`## ${cat.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())}`);
    lines.push('');
    for (const item of list) {
      lines.push(`### ${item.title}`);
      lines.push(item.content.trim());
      lines.push('');
    }
  }
  return lines.join('\n').trim() + '\n';
}

/* ================= INTELLIGENT EXTRACTION PIPELINE ================= */

const EXTRACTION_SIGNALS: Array<{
  pattern: RegExp;
  category: MemoryCategory;
  scope: MemoryScope;
  confidence: number;
  lowRiskAutoApprove: boolean;
}> = [
  { pattern: /\b(?:always|never|must|prefer|do not|don't)\s+.{8,180}/i, category: 'preference', scope: 'user', confidence: 0.78, lowRiskAutoApprove: false },
  { pattern: /\b(?:architecture|design|pattern|layer|monorepo|singleton|module)\b.{10,220}/i, category: 'architecture', scope: 'project', confidence: 0.82, lowRiskAutoApprove: true },
  { pattern: /\b(?:decided|decision|chose|we use|using|standardize on)\b.{8,200}/i, category: 'decision', scope: 'project', confidence: 0.84, lowRiskAutoApprove: true },
  { pattern: /\b(?:convention|naming|format|lint|style rule)\b.{8,200}/i, category: 'convention', scope: 'project', confidence: 0.8, lowRiskAutoApprove: true },
  { pattern: /\b(?:build command|test command|deploy|workflow|run)\b.{8,180}/i, category: 'workflow', scope: 'project', confidence: 0.76, lowRiskAutoApprove: true },
  { pattern: /\b(?:dependency|requires|package|library|version|install)\b.{8,180}/i, category: 'dependency', scope: 'project', confidence: 0.75, lowRiskAutoApprove: true },
  { pattern: /\b(?:fixed|root cause|bug|resolved|error was)\b.{10,200}/i, category: 'bug-fix', scope: 'project', confidence: 0.74, lowRiskAutoApprove: false },
  { pattern: /\b(?:constraint|limit|budget|do not modify|keep backwards)\b.{8,200}/i, category: 'constraint', scope: 'project', confidence: 0.82, lowRiskAutoApprove: false },
];

const FILLER_REGEX = /^(?:ok|okay|thanks|thank you|got it|sure|yes|no|hello|hi|hey|cool|great|done|nice)[.!?\s]*$/i;

export function extractMemoryCandidates(params: {
  text: string;
  workspaceId?: string;
  sessionId?: string;
  origin: ExecutionOrigin | 'system' | 'user';
  source?: MemorySourceType;
  existingEntries?: MemoryEntry[];
  autoApproveLowRisk?: boolean;
}): MemoryExtractionCandidate[] {
  const existingHashes = new Set((params.existingEntries || []).filter((e) => !e.deletedAt).map((e) => e.contentHash));
  const candidates: MemoryExtractionCandidate[] = [];
  const rawLines = params.text
    .split(/\n+/)
    .map((l) => l.replace(/^[-*•]\s*/, '').trim())
    .filter((l) => l.length >= 16 && l.length <= 500 && !FILLER_REGEX.test(l));

  for (const line of rawLines.slice(0, 12)) {
    const signal = EXTRACTION_SIGNALS.find((s) => s.pattern.test(line));
    if (!signal) continue;

    const words = line.split(/\s+/);
    const title = words.slice(0, 7).join(' ').replace(/[.:;,]+$/, '');
    const autoApproved =
      Boolean(params.autoApproveLowRisk) &&
      signal.lowRiskAutoApprove &&
      signal.scope === 'project' &&
      Boolean(params.workspaceId);

    const entry = createMemoryEntry({
      scope: signal.scope,
      workspaceId: signal.scope === 'project' ? params.workspaceId : undefined,
      sessionId: params.sessionId,
      category: signal.category,
      title,
      content: line,
      tags: [signal.category, 'extracted'],
      source: params.source || (params.origin === 'auto-cli' ? 'auto-cli' : 'terminal'),
      origin: params.origin,
      confidence: signal.confidence,
      relevance: signal.confidence,
      verificationStatus: autoApproved ? 'verified' : 'candidate',
    });

    if (entry.injectionFlagged) {
      entry.verificationStatus = 'candidate';
    }
    if (existingHashes.has(entry.contentHash)) continue;
    existingHashes.add(entry.contentHash);

    candidates.push({
      entry,
      autoApproved: autoApproved && !entry.injectionFlagged,
      reasons: [
        `Matched ${signal.category} signal (confidence ${(signal.confidence * 100).toFixed(0)}%)`,
        ...(entry.redactedSecrets ? ['Secrets redacted automatically'] : []),
        ...(entry.injectionFlagged ? ['Flagged for prompt-injection review'] : []),
      ],
    });
  }

  return candidates;
}

/* ================= HYBRID RETRIEVAL ENGINE ================= */

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'into', 'your', 'our', 'are', 'was',
  'were', 'will', 'would', 'should', 'could', 'have', 'has', 'had', 'not', 'but', 'all', 'can',
  'use', 'using', 'used', 'make', 'more', 'some', 'when', 'what', 'how', 'why', 'where', 'which',
]);

export function tokenizeForRetrieval(text: string): string[] {
  return normalizeMemoryText(text)
    .split(/[^a-z0-9_.-]+/)
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
}

export interface RetrieveMemoryParams {
  query: string;
  entries: MemoryEntry[];
  workspaceId?: string;
  sessionId?: string;
  scopes?: MemoryScope[];
  categories?: MemoryCategory[];
  includeCandidates?: boolean;
  limit?: number;
  /** Optional pluggable semantic score hook (0..1). When omitted, retrieval honestly reports `keyword`. */
  semanticScoreFn?: (query: string, entry: MemoryEntry) => number;
  /** When called by a plugin or MCP tool, restrict strictly to its own namespace. */
  callerNamespace?: string;
  now?: number;
}

export function retrieveRelevantMemories(params: RetrieveMemoryParams): MemoryRetrievalResult {
  const now = params.now ?? Date.now();
  const limit = params.limit ?? 16;
  const queryTokens = Array.from(new Set(tokenizeForRetrieval(params.query)));
  const mode: MemoryRetrievalMode = params.semanticScoreFn ? 'hybrid' : 'keyword';

  let excludedCrossProject = 0;
  let excludedDeletedOrRejected = 0;
  let excludedNamespace = 0;

  const eligible: MemoryEntry[] = [];
  for (const e of params.entries) {
    if (e.deletedAt || e.verificationStatus === 'rejected' || e.verificationStatus === 'archived') {
      excludedDeletedOrRejected++;
      continue;
    }
    if (!params.includeCandidates && e.verificationStatus === 'candidate') {
      excludedDeletedOrRejected++;
      continue;
    }
    if (e.expiresAt && e.expiresAt <= now) {
      excludedDeletedOrRejected++;
      continue;
    }
    if (params.callerNamespace) {
      if (e.ownerNamespace !== params.callerNamespace) {
        excludedNamespace++;
        continue;
      }
    } else if (e.ownerNamespace) {
      // Plugin/MCP-owned memory never leaks into core prompts unless explicitly requested
      excludedNamespace++;
      continue;
    }
    if (params.scopes && !params.scopes.includes(e.scope)) continue;
    if (params.categories && !params.categories.includes(e.category)) continue;

    // Strict cross-project isolation
    if (e.scope === 'project' || e.scope === 'session' || e.scope === 'task') {
      if (params.workspaceId && e.workspaceId && e.workspaceId !== params.workspaceId) {
        excludedCrossProject++;
        continue;
      }
      if (!params.workspaceId && e.workspaceId) {
        excludedCrossProject++;
        continue;
      }
    }
    if (e.scope === 'session' && params.sessionId && e.sessionId && e.sessionId !== params.sessionId) {
      continue;
    }
    eligible.push(e);
  }

  const scored = eligible.map((entry) => {
    const docText = `${entry.title} ${entry.content} ${entry.tags.join(' ')} ${entry.category}`;
    const docTokens = tokenizeForRetrieval(docText);
    const docTokenSet = new Set(docTokens);
    const titleTokenSet = new Set(tokenizeForRetrieval(entry.title));
    const tagSet = new Set(entry.tags.map((t) => t.toLowerCase()));

    let matchedTerms = 0;
    let titleMatches = 0;
    let tagMatches = 0;
    for (const qt of queryTokens) {
      if (docTokenSet.has(qt)) matchedTerms++;
      if (titleTokenSet.has(qt)) titleMatches++;
      if (tagSet.has(qt)) tagMatches++;
    }

    // BM25-lite keyword score (0..1)
    const keywordScore =
      queryTokens.length > 0
        ? Math.min(1, (matchedTerms + titleMatches * 0.6 + tagMatches * 0.5) / (queryTokens.length * 1.4))
        : 0.25;

    const semanticScore = params.semanticScoreFn
      ? Math.max(0, Math.min(1, params.semanticScoreFn(params.query, entry)))
      : 0;

    // Recency decay over 30 days
    const ageDays = Math.max(0, (now - entry.updatedAt) / (1000 * 60 * 60 * 24));
    const recencyBoost = 1 / (1 + ageDays / 30);

    const scopeWeight =
      entry.scope === 'task'
        ? 0.14
        : entry.scope === 'project'
        ? 0.12
        : entry.scope === 'session'
        ? 0.1
        : entry.scope === 'user'
        ? 0.08
        : 0.05;

    const pinBoost = entry.pinned ? 0.35 : 0;
    const confidenceWeight = entry.confidence * 0.12;
    const relevanceWeight = entry.relevance * 0.08;

    const baseScore = mode === 'hybrid'
      ? keywordScore * 0.45 + semanticScore * 0.35
      : keywordScore * 0.6;

    const score = Number((baseScore + recencyBoost * 0.1 + scopeWeight + pinBoost + confidenceWeight + relevanceWeight).toFixed(4));

    const reasons: string[] = [];
    if (entry.pinned) reasons.push('pinned');
    if (matchedTerms > 0) reasons.push(`${matchedTerms}/${queryTokens.length} keyword match`);
    if (tagMatches > 0) reasons.push(`${tagMatches} tag match`);
    if (semanticScore > 0.2) reasons.push(`semantic ${(semanticScore * 100).toFixed(0)}%`);
    if (entry.scope === 'project' || entry.scope === 'task') reasons.push(`scope:${entry.scope}`);

    return { entry, score, keywordScore, semanticScore, reasons };
  });

  scored.sort((a, b) => b.score - a.score || (b.entry.pinned ? 1 : 0) - (a.entry.pinned ? 1 : 0));

  return {
    mode,
    entries: scored.slice(0, limit),
    excludedCrossProject,
    excludedDeletedOrRejected,
    excludedNamespace,
  };
}
