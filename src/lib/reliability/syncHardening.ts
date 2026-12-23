/**
 * Phase 15 — Cloud Sync Hardening Helpers.
 *
 * Extends Phase 9 & Phase 13 synchronization without rotating VAULT_MASTER_KEY
 * or altering existing encryption semantics.
 */

import { redactSecrets } from '../security.js';
import { computeRetryBackoffMs } from './providerReliability.js';

const SEEN_SYNC_EVENTS_MAX = 200;

export class SyncEventDeduplicator {
  private seen = new Set<string>();
  private order: string[] = [];
  private dedupedCount = 0;

  recordAndCheckDuplicate(eventId: string): boolean {
    if (!eventId) return false;
    if (this.seen.has(eventId)) {
      this.dedupedCount += 1;
      return true;
    }
    this.seen.add(eventId);
    this.order.push(eventId);
    if (this.order.length > SEEN_SYNC_EVENTS_MAX) {
      const oldest = this.order.shift();
      if (oldest) this.seen.delete(oldest);
    }
    return false;
  }

  getDedupedCount(): number {
    return this.dedupedCount;
  }

  clear(): void {
    this.seen.clear();
    this.order = [];
    this.dedupedCount = 0;
  }
}

export function assertSameAccountScope(expectedUid: string, recordUid: string | undefined): {
  ok: boolean;
  reason?: string;
} {
  const exp = (expectedUid || '').trim();
  const rec = (recordUid || '').trim();
  if (!exp) return { ok: false, reason: 'Missing authenticated account UID.' };
  if (!rec) return { ok: false, reason: 'Record missing owner UID.' };
  if (exp !== rec) return { ok: false, reason: 'Cross-account data access blocked.' };
  return { ok: true };
}

/**
 * Prevents silently overwriting a newer cloud record with an older local version.
 */
export function evaluateVersionedSyncWrite(params: {
  localVersion: number;
  cloudVersion: number;
  localUpdatedAt: number;
  cloudUpdatedAt: number;
}): 'write' | 'skip_equal' | 'conflict_cloud_newer' {
  if (params.cloudVersion > params.localVersion) return 'conflict_cloud_newer';
  if (params.cloudVersion === params.localVersion) {
    if (params.cloudUpdatedAt > params.localUpdatedAt) return 'conflict_cloud_newer';
    if (params.cloudUpdatedAt === params.localUpdatedAt) return 'skip_equal';
  }
  return 'write';
}

export function computeSyncRetryDelayMs(consecutiveFailures: number): number {
  return computeRetryBackoffMs(consecutiveFailures, 1500, 60_000);
}

const DEVICE_ONLY_KEYS = new Set([
  'bridgeToken',
  'pairingToken',
  'localFolderPath',
  'cwd',
  'approvedRoots',
  'executablePath',
  'librarySources',
  'trustState',
  'trusted',
]);

/**
 * Strips device-local fields and scrubs obvious secret strings before cloud sync writes.
 */
export function sanitizeSyncPayload<T extends Record<string, unknown>>(payload: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    if (DEVICE_ONLY_KEYS.has(k)) continue;
    if (typeof v === 'string') {
      out[k] = redactSecrets(v);
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? sanitizeSyncPayload(item as Record<string, unknown>)
          : typeof item === 'string'
          ? redactSecrets(item)
          : item
      );
    } else if (v && typeof v === 'object') {
      out[k] = sanitizeSyncPayload(v as Record<string, unknown>);
    } else {
      out[k] = v;
    }
  }
  return out;
}
