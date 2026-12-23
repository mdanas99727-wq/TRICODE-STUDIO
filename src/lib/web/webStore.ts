/**
 * Phase 16 — Account-scoped persistence for Web Research, Sources, and Transfer Ledger.
 * Note: Browser cookies and session tokens are NEVER stored here or cloud-synced.
 */

import { safeStorageGet, safeStorageSet } from '../security.js';
import type { WebResearchSession, WebSourceRecord, WebTransferRecord } from './types.js';

const RESEARCH_PREFIX = 'tricode_web_research_v1:';
const SOURCES_PREFIX = 'tricode_web_sources_v1:';
const TRANSFERS_PREFIX = 'tricode_web_transfers_v1:';

function scopedKey(prefix: string, ownerId?: string): string {
  const scope = (ownerId || 'local').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${prefix}${scope}`;
}

export function loadWebResearchSessions(ownerId?: string): WebResearchSession[] {
  const raw = safeStorageGet<unknown>(scopedKey(RESEARCH_PREFIX, ownerId), []);
  return Array.isArray(raw) ? raw.slice(0, 40) : [];
}

export function saveWebResearchSessions(items: WebResearchSession[], ownerId?: string): void {
  safeStorageSet(scopedKey(RESEARCH_PREFIX, ownerId), items.slice(0, 40));
}

export function loadWebSources(ownerId?: string): WebSourceRecord[] {
  const raw = safeStorageGet<unknown>(scopedKey(SOURCES_PREFIX, ownerId), []);
  return Array.isArray(raw) ? raw.slice(0, 200) : [];
}

export function saveWebSources(items: WebSourceRecord[], ownerId?: string): void {
  safeStorageSet(scopedKey(SOURCES_PREFIX, ownerId), items.slice(0, 200));
}

export function loadWebTransfers(ownerId?: string): WebTransferRecord[] {
  const raw = safeStorageGet<unknown>(scopedKey(TRANSFERS_PREFIX, ownerId), []);
  return Array.isArray(raw) ? raw.slice(0, 100) : [];
}

export function saveWebTransfers(items: WebTransferRecord[], ownerId?: string): void {
  safeStorageSet(scopedKey(TRANSFERS_PREFIX, ownerId), items.slice(0, 100));
}
