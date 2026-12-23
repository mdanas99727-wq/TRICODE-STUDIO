/**
 * Phase 8 — Persistent Unified Memory Store (browser localStorage + Node fallback).
 *
 * Uses a single versioned store shared identically by Claude Code Terminal and
 * Automatic CLI. Supports schema migration, backup/export/import with secret
 * redaction & prompt-injection screening, session persistence, and an audit log
 * ring buffer.
 */

import type {
  MemoryAuditEntry,
  MemoryBundleExport,
  MemoryEntry,
  MemorySessionRecord,
} from '../../shared/types.js';
import {
  computeMemoryHash,
  createMemoryEntry,
  redactMemorySecrets,
  screenPromptInjection,
} from './memoryEngine.js';

export const MEMORY_STORE_VERSION = 1;
export const MEMORY_STORAGE_KEY = 'tricode_unified_memory_v1';
export const MEMORY_SESSIONS_KEY = 'tricode_unified_sessions_v1';
export const MEMORY_AUDIT_KEY = 'tricode_unified_memory_audit_v1';
export const MEMORY_SETTINGS_KEY = 'tricode_unified_memory_settings_v1';
const MAX_AUDIT_ENTRIES = 200;
const MAX_SESSIONS = 40;

export interface MemoryStorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const inMemoryFallback = new Map<string, string>();

const fallbackAdapter: MemoryStorageAdapter = {
  getItem: (k) => inMemoryFallback.get(k) ?? null,
  setItem: (k, v) => {
    inMemoryFallback.set(k, v);
  },
  removeItem: (k) => {
    inMemoryFallback.delete(k);
  },
};

function getDefaultStorage(): MemoryStorageAdapter {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Restricted storage context
  }
  return fallbackAdapter;
}

export interface PersistedMemorySettings {
  autoExtract: boolean;
  autoApproveLowRisk: boolean;
  memoryBudgetTokens: number;
  modelContextLimit: number;
  responseReserveTokens: number;
}

export const DEFAULT_MEMORY_SETTINGS: PersistedMemorySettings = {
  autoExtract: true,
  autoApproveLowRisk: false,
  memoryBudgetTokens: 2400,
  modelContextLimit: 32000,
  responseReserveTokens: 4096,
};

interface RawMemoryPayload {
  schemaVersion?: number;
  entries?: unknown[];
}

export function migrateMemoryStore(raw: unknown): MemoryEntry[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as RawMemoryPayload;
  const list = Array.isArray(obj.entries) ? obj.entries : Array.isArray(raw) ? (raw as unknown[]) : [];
  const out: MemoryEntry[] = [];
  const now = Date.now();

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Partial<MemoryEntry>;
    if (typeof r.title !== 'string' || typeof r.content !== 'string') continue;

    // Re-screen secrets & prompt injection on every load/migration defensively
    const titleSec = redactMemorySecrets(r.title);
    const bodySec = redactMemorySecrets(r.content);
    const titleInj = screenPromptInjection(titleSec.text);
    const bodyInj = screenPromptInjection(bodySec.text);

    const scope = r.scope === 'user' || r.scope === 'project' || r.scope === 'session' || r.scope === 'task' || r.scope === 'knowledge'
      ? r.scope
      : 'project';

    out.push({
      id: typeof r.id === 'string' && r.id ? r.id : `mem_${scope}_${computeMemoryHash(`${titleInj.sanitized}:${bodyInj.sanitized}`).slice(0, 8)}`,
      scope,
      workspaceId: typeof r.workspaceId === 'string' ? r.workspaceId : undefined,
      sessionId: typeof r.sessionId === 'string' ? r.sessionId : undefined,
      category: typeof r.category === 'string' ? r.category : 'general',
      title: titleInj.sanitized,
      content: bodyInj.sanitized,
      tags: Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === 'string') : [],
      source: typeof r.source === 'string' ? r.source : 'manual',
      sourceRef: typeof r.sourceRef === 'string' ? r.sourceRef : undefined,
      origin: r.origin || 'user',
      confidence: typeof r.confidence === 'number' ? Math.max(0, Math.min(1, r.confidence)) : 0.85,
      relevance: typeof r.relevance === 'number' ? Math.max(0, Math.min(1, r.relevance)) : 0.8,
      pinned: Boolean(r.pinned),
      verificationStatus:
        r.verificationStatus === 'candidate' ||
        r.verificationStatus === 'verified' ||
        r.verificationStatus === 'unverified' ||
        r.verificationStatus === 'rejected' ||
        r.verificationStatus === 'archived'
          ? r.verificationStatus
          : 'verified',
      version: typeof r.version === 'number' && r.version >= 1 ? r.version : 1,
      history: Array.isArray(r.history) ? r.history.slice(0, 20) : [],
      contentHash:
        typeof r.contentHash === 'string' && r.contentHash
          ? r.contentHash
          : computeMemoryHash(`${scope}|${r.workspaceId || ''}|${titleInj.sanitized}|${bodyInj.sanitized}`),
      redactedSecrets: Boolean(r.redactedSecrets || titleSec.redacted || bodySec.redacted) || undefined,
      injectionFlagged: Boolean(r.injectionFlagged || titleInj.flagged || bodyInj.flagged) || undefined,
      injectionNotes:
        Array.isArray(r.injectionNotes) || titleInj.notes.length > 0 || bodyInj.notes.length > 0
          ? Array.from(new Set([...(r.injectionNotes || []), ...titleInj.notes, ...bodyInj.notes]))
          : undefined,
      deletedAt: typeof r.deletedAt === 'number' ? r.deletedAt : undefined,
      createdAt: typeof r.createdAt === 'number' ? r.createdAt : now,
      updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : now,
      lastAccessedAt: typeof r.lastAccessedAt === 'number' ? r.lastAccessedAt : undefined,
      accessCount: typeof r.accessCount === 'number' ? r.accessCount : 0,
      supersedesId: typeof r.supersedesId === 'string' ? r.supersedesId : undefined,
      mergedFromIds: Array.isArray(r.mergedFromIds) ? r.mergedFromIds : undefined,
      ownerNamespace: typeof r.ownerNamespace === 'string' ? r.ownerNamespace : undefined,
      expiresAt: typeof r.expiresAt === 'number' ? r.expiresAt : undefined,
    });
  }
  return out;
}

export function loadMemoryStore(storage: MemoryStorageAdapter = getDefaultStorage()): MemoryEntry[] {
  try {
    const raw = storage.getItem(MEMORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return migrateMemoryStore(parsed);
  } catch {
    return [];
  }
}

export function saveMemoryStore(entries: MemoryEntry[], storage: MemoryStorageAdapter = getDefaultStorage()): void {
  try {
    storage.setItem(
      MEMORY_STORAGE_KEY,
      JSON.stringify({
        schemaVersion: MEMORY_STORE_VERSION,
        updatedAt: Date.now(),
        entries,
      })
    );
  } catch {
    // Storage quota or unavailable — keep runtime in memory
  }
}

export function loadMemorySessions(storage: MemoryStorageAdapter = getDefaultStorage()): MemorySessionRecord[] {
  try {
    const raw = storage.getItem(MEMORY_SESSIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.sessions) ? parsed.sessions.slice(0, MAX_SESSIONS) : [];
  } catch {
    return [];
  }
}

export function saveMemorySessions(
  sessions: MemorySessionRecord[],
  storage: MemoryStorageAdapter = getDefaultStorage()
): void {
  try {
    storage.setItem(
      MEMORY_SESSIONS_KEY,
      JSON.stringify({
        schemaVersion: MEMORY_STORE_VERSION,
        updatedAt: Date.now(),
        sessions: sessions.slice(0, MAX_SESSIONS),
      })
    );
  } catch {
    // ignore quota error
  }
}

export function loadMemoryAuditLog(storage: MemoryStorageAdapter = getDefaultStorage()): MemoryAuditEntry[] {
  try {
    const raw = storage.getItem(MEMORY_AUDIT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed?.entries) ? parsed.entries.slice(0, MAX_AUDIT_ENTRIES) : [];
  } catch {
    return [];
  }
}

export function appendMemoryAuditLog(
  items: MemoryAuditEntry[],
  storage: MemoryStorageAdapter = getDefaultStorage()
): MemoryAuditEntry[] {
  const existing = loadMemoryAuditLog(storage);
  const next = [...items, ...existing].slice(0, MAX_AUDIT_ENTRIES);
  try {
    storage.setItem(MEMORY_AUDIT_KEY, JSON.stringify({ schemaVersion: MEMORY_STORE_VERSION, entries: next }));
  } catch {
    // ignore
  }
  return next;
}

export function clearMemoryAuditLog(storage: MemoryStorageAdapter = getDefaultStorage()): void {
  try {
    storage.removeItem(MEMORY_AUDIT_KEY);
  } catch {
    // ignore
  }
}

export function loadMemorySettings(storage: MemoryStorageAdapter = getDefaultStorage()): PersistedMemorySettings {
  try {
    const raw = storage.getItem(MEMORY_SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_MEMORY_SETTINGS };
    const parsed = JSON.parse(raw);
    return {
      autoExtract: typeof parsed?.autoExtract === 'boolean' ? parsed.autoExtract : DEFAULT_MEMORY_SETTINGS.autoExtract,
      autoApproveLowRisk: typeof parsed?.autoApproveLowRisk === 'boolean' ? parsed.autoApproveLowRisk : DEFAULT_MEMORY_SETTINGS.autoApproveLowRisk,
      memoryBudgetTokens: typeof parsed?.memoryBudgetTokens === 'number' && parsed.memoryBudgetTokens >= 200 ? parsed.memoryBudgetTokens : DEFAULT_MEMORY_SETTINGS.memoryBudgetTokens,
      modelContextLimit: typeof parsed?.modelContextLimit === 'number' && parsed.modelContextLimit >= 2000 ? parsed.modelContextLimit : DEFAULT_MEMORY_SETTINGS.modelContextLimit,
      responseReserveTokens: typeof parsed?.responseReserveTokens === 'number' && parsed.responseReserveTokens >= 256 ? parsed.responseReserveTokens : DEFAULT_MEMORY_SETTINGS.responseReserveTokens,
    };
  } catch {
    return { ...DEFAULT_MEMORY_SETTINGS };
  }
}

export function saveMemorySettings(
  settings: PersistedMemorySettings,
  storage: MemoryStorageAdapter = getDefaultStorage()
): void {
  try {
    storage.setItem(MEMORY_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
}

export function exportMemoryBundle(params: {
  entries: MemoryEntry[];
  sessions: MemorySessionRecord[];
  workspaceId?: string;
}): MemoryBundleExport {
  const entries = params.entries.filter(
    (e) =>
      !e.deletedAt &&
      !e.ownerNamespace &&
      (!params.workspaceId || e.scope === 'user' || e.scope === 'knowledge' || e.workspaceId === params.workspaceId)
  );
  const sessions = params.sessions.filter(
    (s) => !params.workspaceId || s.workspaceId === params.workspaceId
  );
  return {
    schemaVersion: MEMORY_STORE_VERSION,
    exportedAt: Date.now(),
    workspaceId: params.workspaceId,
    entries,
    sessions,
  };
}

export function importMemoryBundle(params: {
  rawJson: string;
  existingEntries: MemoryEntry[];
  existingSessions: MemorySessionRecord[];
  targetWorkspaceId?: string;
}): {
  ok: boolean;
  entries: MemoryEntry[];
  sessions: MemorySessionRecord[];
  importedCount: number;
  skippedDuplicates: number;
  redactedCount: number;
  injectionFlaggedCount: number;
  error?: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(params.rawJson);
  } catch (err) {
    return {
      ok: false,
      entries: params.existingEntries,
      sessions: params.existingSessions,
      importedCount: 0,
      skippedDuplicates: 0,
      redactedCount: 0,
      injectionFlaggedCount: 0,
      error: err instanceof Error ? `Invalid JSON: ${err.message}` : 'Invalid JSON backup.',
    };
  }

  const incomingEntries = migrateMemoryStore(parsed);
  const seenHashes = new Set(params.existingEntries.filter((e) => !e.deletedAt).map((e) => e.contentHash));
  const added: MemoryEntry[] = [];
  let skippedDuplicates = 0;
  let redactedCount = 0;
  let injectionFlaggedCount = 0;

  for (const item of incomingEntries) {
    const clean = createMemoryEntry({
      scope: item.scope,
      workspaceId: item.scope === 'project' || item.scope === 'session' || item.scope === 'task'
        ? params.targetWorkspaceId || item.workspaceId
        : undefined,
      category: item.category,
      title: item.title,
      content: item.content,
      tags: item.tags,
      source: 'import',
      sourceRef: item.sourceRef,
      origin: 'user',
      confidence: item.confidence,
      relevance: item.relevance,
      pinned: item.pinned,
      verificationStatus: item.injectionFlagged ? 'candidate' : item.verificationStatus,
    });
    if (clean.redactedSecrets) redactedCount++;
    if (clean.injectionFlagged) injectionFlaggedCount++;
    if (seenHashes.has(clean.contentHash)) {
      skippedDuplicates++;
      continue;
    }
    seenHashes.add(clean.contentHash);
    added.push(clean);
  }

  const rawSessions = (parsed as { sessions?: unknown[] })?.sessions;
  const existingSessionIds = new Set(params.existingSessions.map((s) => s.id));
  const addedSessions: MemorySessionRecord[] = Array.isArray(rawSessions)
    ? rawSessions
        .filter((s): s is MemorySessionRecord => Boolean(s && typeof s === 'object' && typeof (s as MemorySessionRecord).id === 'string'))
        .filter((s) => !existingSessionIds.has(s.id))
        .slice(0, 20)
    : [];

  return {
    ok: true,
    entries: [...added, ...params.existingEntries],
    sessions: [...addedSessions, ...params.existingSessions].slice(0, MAX_SESSIONS),
    importedCount: added.length,
    skippedDuplicates,
    redactedCount,
    injectionFlaggedCount,
  };
}
