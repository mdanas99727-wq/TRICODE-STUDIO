/**
 * Audit Inventory Reconciliation Engine (Phase 2).
 *
 * Compares live recursive SKILL.md scan results against an imported audit inventory
 * (e.g. a 111-record Hermes audit JSON or path list) WITHOUT forcing counts to match.
 *
 * Clearly distinguishes:
 * - Skill directories vs SKILL.md files
 * - Unique skill names vs unique content hashes
 * - Imported skill records
 * - Matching, new, missing, changed, duplicate content, path differences, and invalid records
 */

import type {
  AuditChangedFile,
  AuditDuplicateGroup,
  AuditInventoryRecord,
  AuditPathDiff,
  AuditReconciliationResult,
  SkillRecord,
} from '../../shared/types.js';

export function normalizeAuditPath(raw?: string): string {
  if (!raw) return '';
  return String(raw)
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/$/, '')
    .toLowerCase();
}

function suffixMatch(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  return a.endsWith('/' + b) || b.endsWith('/' + a);
}

function extractHash(rec: { sha256?: string; contentHash?: string }): string {
  return String(rec.sha256 || rec.contentHash || '').trim().toLowerCase();
}

function hashesEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  // Support comparing a 64-char SHA-256 against a 16-char prefix from earlier scans
  const minLen = Math.min(a.length, b.length);
  if (minLen >= 16) {
    return a.slice(0, minLen) === b.slice(0, minLen);
  }
  return false;
}

export interface ParsedAuditInventory {
  records: AuditInventoryRecord[];
  invalid: Array<{ index: number; raw: unknown; reason: string }>;
}

/**
 * Parses an audit inventory from JSON text (array or wrapper object with records/skills/files/items/inventory)
 * OR from a plain newline-separated list of SKILL.md paths.
 */
export function parseAuditInventoryText(input: string): ParsedAuditInventory {
  const trimmed = String(input || '').trim();
  if (!trimmed) return { records: [], invalid: [] };

  const records: AuditInventoryRecord[] = [];
  const invalid: Array<{ index: number; raw: unknown; reason: string }> = [];

  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return {
        records: [],
        invalid: [{ index: 0, raw: trimmed.slice(0, 120), reason: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}` }],
      };
    }

    let list: unknown[] = [];
    if (Array.isArray(parsed)) {
      list = parsed;
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      for (const key of ['records', 'skills', 'files', 'items', 'inventory', 'entries']) {
        if (Array.isArray(obj[key])) {
          list = obj[key] as unknown[];
          break;
        }
      }
      if (list.length === 0) {
        invalid.push({ index: 0, raw: Object.keys(obj), reason: 'JSON object has no records/skills/files/items array.' });
        return { records, invalid };
      }
    }

    list.forEach((item, index) => {
      if (typeof item === 'string') {
        const clean = item.trim();
        if (!clean) {
          invalid.push({ index, raw: item, reason: 'Empty path entry.' });
          return;
        }
        records.push({ path: clean });
        return;
      }
      if (!item || typeof item !== 'object') {
        invalid.push({ index, raw: item, reason: 'Entry is not an object or path string.' });
        return;
      }
      const rec = item as Record<string, unknown>;
      const pathVal = String(rec.filePath ?? rec.path ?? rec.relativePath ?? rec.relative_path ?? rec.fullPath ?? rec.full_path ?? '').trim();
      const relVal = String(rec.relativePath ?? rec.relative_path ?? '').trim();
      const dirVal = String(rec.dirPath ?? rec.dir_path ?? rec.directory ?? '').trim();
      const nameVal = String(rec.name ?? rec.skillName ?? rec.slug ?? '').trim();
      const shaVal = String(rec.sha256 ?? rec.sha_256 ?? rec.hash ?? '').trim();
      const contentHashVal = String(rec.contentHash ?? rec.content_hash ?? '').trim();
      const sourceVal = String(rec.source ?? rec.sourceLibrary ?? rec.library ?? '').trim();

      if (!pathVal && !relVal && !dirVal && !nameVal) {
        invalid.push({ index, raw: item, reason: 'Record missing path, relativePath, dirPath, and name.' });
        return;
      }
      records.push({
        ...(nameVal ? { name: nameVal } : {}),
        ...(pathVal ? { path: pathVal } : {}),
        ...(relVal ? { relativePath: relVal } : {}),
        ...(dirVal ? { dirPath: dirVal } : {}),
        ...(shaVal ? { sha256: shaVal } : {}),
        ...(contentHashVal ? { contentHash: contentHashVal } : {}),
        ...(sourceVal ? { source: sourceVal } : {}),
      });
    });

    return { records, invalid };
  }

  // Plain newline-separated path list
  trimmed.split(/\r?\n/).forEach((line, index) => {
    const clean = line.trim();
    if (!clean || clean.startsWith('#')) return;
    records.push({ path: clean });
  });
  return { records, invalid };
}

/**
 * Reconciles live scanned SkillRecord[] against parsed AuditInventoryRecord[].
 */
export function reconcileSkillsWithAudit(
  liveSkills: SkillRecord[],
  auditRecords: AuditInventoryRecord[],
  invalidAuditRecords: Array<{ index: number; raw: unknown; reason: string }> = []
): AuditReconciliationResult {
  const uniqueDirs = new Set<string>();
  const uniqueNames = new Set<string>();
  const uniqueHashes = new Set<string>();
  let importedRecords = 0;

  const invalidLiveRecords: SkillRecord[] = [];
  const byHash = new Map<string, SkillRecord[]>();

  for (const s of liveSkills) {
    if (s.dirPath) uniqueDirs.add(normalizeAuditPath(s.dirPath));
    if (s.slug || s.name) uniqueNames.add((s.slug || s.name).trim().toLowerCase());
    const h = extractHash(s);
    if (h) {
      uniqueHashes.add(h);
      const grp = byHash.get(h) || [];
      grp.push(s);
      byHash.set(h, grp);
    }
    if (s.imported) importedRecords++;
    if (s.inaccessible || s.parseErrors.length > 0 || s.compatStatus === 'error') {
      invalidLiveRecords.push(s);
    }
  }

  const duplicateGroups: AuditDuplicateGroup[] = [];
  for (const [hash, skills] of byHash.entries()) {
    if (skills.length > 1) {
      duplicateGroups.push({ hash, skills });
    }
  }

  const matching: Array<{ auditRecord: AuditInventoryRecord; liveSkill: SkillRecord }> = [];
  const changedFiles: AuditChangedFile[] = [];
  const missingFiles: AuditInventoryRecord[] = [];
  const pathDifferences: AuditPathDiff[] = [];

  const matchedLiveIds = new Set<string>();
  const matchedAuditIndexes = new Set<number>();

  // Pass 1: exact or normalized suffix path match
  auditRecords.forEach((audit, idx) => {
    const aPath = normalizeAuditPath(audit.path || audit.relativePath);
    const aRel = normalizeAuditPath(audit.relativePath);
    if (!aPath && !aRel) return;

    const hit = liveSkills.find((s) => {
      if (matchedLiveIds.has(s.id)) return false;
      const sFile = normalizeAuditPath(s.filePath);
      const sRel = normalizeAuditPath(s.relativePath);
      if (aPath && (sFile === aPath || sRel === aPath || suffixMatch(sFile, aPath))) return true;
      if (aRel && (sRel === aRel || suffixMatch(sFile, aRel))) return true;
      return false;
    });

    if (!hit) return;
    matchedLiveIds.add(hit.id);
    matchedAuditIndexes.add(idx);

    const aHash = extractHash(audit);
    const lHash = extractHash(hit);
    if (aHash && lHash && !hashesEqual(aHash, lHash)) {
      changedFiles.push({ auditRecord: audit, liveSkill: hit, auditHash: aHash, liveHash: lHash });
    } else {
      matching.push({ auditRecord: audit, liveSkill: hit });
    }
  });

  // Pass 2: unmatched audit records checked for same-hash or same-name path differences
  auditRecords.forEach((audit, idx) => {
    if (matchedAuditIndexes.has(idx)) return;
    const aHash = extractHash(audit);
    const aName = String(audit.name || '').trim().toLowerCase();

    if (aHash) {
      const hashHit = liveSkills.find(
        (s) => !matchedLiveIds.has(s.id) && hashesEqual(aHash, extractHash(s))
      );
      if (hashHit) {
        matchedLiveIds.add(hashHit.id);
        matchedAuditIndexes.add(idx);
        pathDifferences.push({ reason: 'same-hash', auditRecord: audit, liveSkill: hashHit });
        return;
      }
    }

    if (aName) {
      const nameHit = liveSkills.find(
        (s) =>
          !matchedLiveIds.has(s.id) &&
          (s.name.trim().toLowerCase() === aName || s.slug.trim().toLowerCase() === aName)
      );
      if (nameHit) {
        matchedLiveIds.add(nameHit.id);
        matchedAuditIndexes.add(idx);
        pathDifferences.push({ reason: 'same-name', auditRecord: audit, liveSkill: nameHit });
        return;
      }
    }

    missingFiles.push(audit);
  });

  const newFiles = liveSkills.filter((s) => !matchedLiveIds.has(s.id));

  return {
    reconciledAt: Date.now(),
    auditTotal: auditRecords.length,
    liveSummary: {
      skillDirectories: uniqueDirs.size,
      skillFiles: liveSkills.length,
      uniqueSkillNames: uniqueNames.size,
      uniqueContentHashes: uniqueHashes.size,
      importedRecords,
    },
    matching,
    newFiles,
    missingFiles,
    changedFiles,
    duplicateGroups,
    pathDifferences,
    invalidAuditRecords,
    invalidLiveRecords,
  };
}

export function exportReconciliationReport(result: AuditReconciliationResult): string {
  return JSON.stringify(
    {
      format: 'tricode-skill-audit-reconciliation-v1',
      reconciledAt: new Date(result.reconciledAt).toISOString(),
      auditTotal: result.auditTotal,
      liveSummary: result.liveSummary,
      counts: {
        matching: result.matching.length,
        newFiles: result.newFiles.length,
        missingFiles: result.missingFiles.length,
        changedFiles: result.changedFiles.length,
        duplicateGroups: result.duplicateGroups.length,
        pathDifferences: result.pathDifferences.length,
        invalidAuditRecords: result.invalidAuditRecords.length,
        invalidLiveRecords: result.invalidLiveRecords.length,
      },
      matching: result.matching.map((m) => ({
        path: m.liveSkill.relativePath,
        filePath: m.liveSkill.filePath,
        sha256: m.liveSkill.sha256 || m.liveSkill.contentHash,
      })),
      newFiles: result.newFiles.map((s) => ({
        name: s.name,
        relativePath: s.relativePath,
        filePath: s.filePath,
        sha256: s.sha256 || s.contentHash,
      })),
      missingFiles: result.missingFiles,
      changedFiles: result.changedFiles.map((c) => ({
        relativePath: c.liveSkill.relativePath,
        filePath: c.liveSkill.filePath,
        auditHash: c.auditHash,
        liveHash: c.liveHash,
      })),
      duplicateGroups: result.duplicateGroups.map((g) => ({
        hash: g.hash,
        paths: g.skills.map((s) => s.relativePath),
      })),
      pathDifferences: result.pathDifferences.map((d) => ({
        reason: d.reason,
        auditPath: d.auditRecord.path || d.auditRecord.relativePath || d.auditRecord.name,
        livePath: d.liveSkill.relativePath,
      })),
      invalidAuditRecords: result.invalidAuditRecords,
      invalidLiveRecords: result.invalidLiveRecords.map((s) => ({
        name: s.name,
        relativePath: s.relativePath,
        parseErrors: s.parseErrors,
        inaccessible: s.inaccessible,
      })),
    },
    null,
    2
  );
}
