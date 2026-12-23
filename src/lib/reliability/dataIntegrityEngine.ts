/**
 * Phase 15 — Data Integrity, Backup, Non-Destructive Migration & Export Engine.
 *
 * Covers memory, projects, assets, domain packs, extensions, pipeline runs,
 * operator plans, execution history, sync records, and device configs.
 *
 * Guarantees:
 * - Failed migrations NEVER destroy or overwrite the previous valid payload.
 * - Large local media assets remain local references only.
 * - Secret values detected inside records are flagged.
 */

import { redactSecrets, safeStorageGet, safeStorageSet } from '../security.js';
import type {
  IntegrityBackupSnapshot,
  IntegrityEntityKind,
  IntegrityIssue,
  IntegrityReport,
} from './types.js';

const BACKUP_KEY_PREFIX = 'tricode_integrity_backup_v1:';
const SECRET_LEAK_RE = /(AIza[a-zA-Z0-9\-_]{20,}|sk-[a-zA-Z0-9\-_]{20,}|ghp_[a-zA-Z0-9]{20,}|-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----)/;

function computeSimpleChecksum(text: string): string {
  // Deterministic FNV-1a 32-bit hash for tamper/corruption detection (not cryptographic).
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `fnv1a_${(h >>> 0).toString(16).padStart(8, '0')}`;
}

export function createIntegrityBackup<T>(
  entity: IntegrityEntityKind,
  data: T,
  options: { ownerId?: string; schemaVersion?: number; persist?: boolean } = {}
): IntegrityBackupSnapshot<T> {
  const ownerId = (options.ownerId || 'local').trim();
  const serialized = JSON.stringify(data ?? null);
  const snapshot: IntegrityBackupSnapshot<T> = {
    id: `bak_${entity}_${Date.now()}`,
    entity,
    schemaVersion: options.schemaVersion ?? 1,
    ownerId,
    createdAt: Date.now(),
    itemCount: Array.isArray(data) ? data.length : data ? 1 : 0,
    checksum: computeSimpleChecksum(serialized),
    data,
  };
  if (options.persist !== false) {
    safeStorageSet(`${BACKUP_KEY_PREFIX}${ownerId}:${entity}`, snapshot);
  }
  return snapshot;
}

export function restoreIntegrityBackup<T>(
  snapshot: IntegrityBackupSnapshot<T>
): { ok: boolean; data?: T; error?: string } {
  if (!snapshot || typeof snapshot !== 'object') {
    return { ok: false, error: 'Backup snapshot missing or invalid.' };
  }
  const serialized = JSON.stringify(snapshot.data ?? null);
  const actualChecksum = computeSimpleChecksum(serialized);
  if (snapshot.checksum && actualChecksum !== snapshot.checksum) {
    return { ok: false, error: `Checksum mismatch (expected ${snapshot.checksum}, got ${actualChecksum}).` };
  }
  return { ok: true, data: snapshot.data };
}

export function loadPersistedBackup<T>(
  entity: IntegrityEntityKind,
  ownerId?: string
): IntegrityBackupSnapshot<T> | null {
  const scope = (ownerId || 'local').trim();
  return safeStorageGet<IntegrityBackupSnapshot<T> | null>(`${BACKUP_KEY_PREFIX}${scope}:${entity}`, null);
}

/**
 * Non-destructive versioned migration runner.
 * Preserves `input` untouched via backup snapshot if any migration step throws or fails validation.
 */
export function runSafeMigration<TInput, TOutput>(params: {
  entity: IntegrityEntityKind;
  input: TInput;
  fromVersion: number;
  toVersion: number;
  ownerId?: string;
  migrate: (copy: TInput) => TOutput;
  validate?: (candidate: TOutput) => boolean;
}): {
  ok: boolean;
  data: TOutput | TInput;
  version: number;
  backup: IntegrityBackupSnapshot<TInput>;
  error?: string;
} {
  const backup = createIntegrityBackup(params.entity, params.input, {
    ownerId: params.ownerId,
    schemaVersion: params.fromVersion,
    persist: false,
  });

  let cloned: TInput;
  try {
    cloned = JSON.parse(JSON.stringify(params.input)) as TInput;
  } catch (err) {
    return {
      ok: false,
      data: params.input,
      version: params.fromVersion,
      backup,
      error: `Failed to snapshot input before migration: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  try {
    const migrated = params.migrate(cloned);
    if (params.validate && !params.validate(migrated)) {
      return {
        ok: false,
        data: params.input,
        version: params.fromVersion,
        backup,
        error: `Migrated ${params.entity} payload failed schema validation; original data preserved.`,
      };
    }
    return { ok: true, data: migrated, version: params.toVersion, backup };
  } catch (err) {
    return {
      ok: false,
      data: params.input,
      version: params.fromVersion,
      backup,
      error: `Migration failed (${redactSecrets(err)}); original data preserved.`,
    };
  }
}

export function runDataIntegrityCheck(
  collections: Partial<Record<IntegrityEntityKind, unknown>>
): IntegrityReport {
  const issues: IntegrityIssue[] = [];
  const counts: Partial<Record<IntegrityEntityKind, number>> = {};

  for (const [entityKey, raw] of Object.entries(collections) as Array<[IntegrityEntityKind, unknown]>) {
    if (raw === undefined || raw === null) continue;
    if (!Array.isArray(raw)) {
      counts[entityKey] = 1;
      const str = JSON.stringify(raw);
      if (SECRET_LEAK_RE.test(str)) {
        issues.push({
          id: `sec_${entityKey}`,
          entity: entityKey,
          severity: 'error',
          kind: 'secret_leak',
          detail: `Potential raw secret pattern detected inside ${entityKey}.`,
          recoverable: true,
        });
      }
      continue;
    }

    counts[entityKey] = raw.length;
    const seenIds = new Set<string>();
    for (let i = 0; i < raw.length; i++) {
      const rec = raw[i];
      if (!rec || typeof rec !== 'object') {
        issues.push({
          id: `schema_${entityKey}_${i}`,
          entity: entityKey,
          severity: 'error',
          kind: 'schema_invalid',
          detail: `Entry #${i} in ${entityKey} is not a valid object.`,
          recoverable: true,
        });
        continue;
      }
      const id = (rec as { id?: unknown }).id;
      if (typeof id === 'string' && id.trim()) {
        if (seenIds.has(id)) {
          issues.push({
            id: `dup_${entityKey}_${id}`,
            entity: entityKey,
            recordId: id,
            severity: 'warning',
            kind: 'duplicate_id',
            detail: `Duplicate ID "${id}" detected in ${entityKey}.`,
            recoverable: true,
          });
        } else {
          seenIds.add(id);
        }
      }
      // Flag embedded large base64 media payloads (media should remain local references)
      if (entityKey === 'assets') {
        const serialized = JSON.stringify(rec);
        if (serialized.length > 512_000) {
          issues.push({
            id: `asset_size_${String(id || i)}`,
            entity: 'assets',
            recordId: typeof id === 'string' ? id : undefined,
            severity: 'warning',
            kind: 'large_local_asset',
            detail: 'Asset metadata exceeds 512KB; keep large media files on local disk.',
            recoverable: true,
          });
        }
      }
      const recText = JSON.stringify(rec);
      if (SECRET_LEAK_RE.test(recText)) {
        issues.push({
          id: `sec_${entityKey}_${String(id || i)}`,
          entity: entityKey,
          recordId: typeof id === 'string' ? id : undefined,
          severity: 'error',
          kind: 'secret_leak',
          detail: `Potential raw secret detected in ${entityKey} record "${String(id || i)}".`,
          recoverable: true,
        });
      }
    }
  }

  return {
    checkedAt: Date.now(),
    ok: !issues.some((i) => i.severity === 'error'),
    counts,
    issues,
    backupAvailable: false,
  };
}
