/**
 * Phase 17 — Universal Deliverable Engine.
 *
 * Manages creation, versioning, checksum validation, approval, delivery,
 * archiving, and recovery of deliverables across all project domains.
 * Never reports a deliverable as delivered/complete until validation passes.
 */

import type { ProjectDeliverable } from '../projects/types.js';
import type {
  DeliverableCategory,
  DeliverableRecord,
  DeliverableVersionEntry,
} from './types.js';

/**
 * Deterministic SHA-256 hex digest using pure TypeScript so both Node tests
 * and browser views can verify checksums synchronously without extra deps.
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(n: number, b: number): number {
  return (n >>> b) | (n << (32 - b));
}

export function computeSha256Hex(input: string | Uint8Array): string {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const bitLen = data.length * 8;
  const padLen = ((data.length + 9 + 63) >> 6) << 6;
  const buf = new Uint8Array(padLen);
  buf.set(data);
  buf[data.length] = 0x80;
  const view = new DataView(buf.buffer);
  const hiLen = Math.floor(bitLen / 0x100000000);
  const loLen = bitLen >>> 0;
  view.setUint32(padLen - 8, hiLen, false);
  view.setUint32(padLen - 4, loLen, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let i = 0; i < padLen; i += 64) {
    for (let j = 0; j < 16; j++) {
      w[j] = view.getUint32(i + j * 4, false);
    }
    for (let j = 16; j < 64; j++) {
      const s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3);
      const s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
      w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let j = 0; j < 64; j++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[j] + w[j]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((x) => x.toString(16).padStart(8, '0'))
    .join('');
}

export function createDeliverable(params: {
  projectId: string;
  name: string;
  category: DeliverableCategory;
  version?: string;
  format: string;
  locationKind?: 'local' | 'cloud' | 'url';
  locationRef: string;
  sizeBytes?: number;
  checksumSha256?: string;
  sourceTaskId?: string;
  sourcePipelineRunId?: string;
  sourceArtifactId?: string;
  dependencies?: string[];
  note?: string;
}): DeliverableRecord {
  const now = Date.now();
  const version = (params.version || '1.0.0').trim();
  const locationKind = params.locationKind ?? 'local';
  const entry: DeliverableVersionEntry = {
    version,
    locationKind,
    locationRef: params.locationRef.trim(),
    sizeBytes: params.sizeBytes,
    checksumSha256: params.checksumSha256,
    note: params.note || 'Initial deliverable registered.',
    createdAt: now,
  };
  return {
    id: `dlv_${now}_${Math.random().toString(36).slice(2, 7)}`,
    projectId: params.projectId,
    name: params.name.trim(),
    category: params.category,
    version,
    format: params.format.trim().toLowerCase(),
    sourceTaskId: params.sourceTaskId,
    sourcePipelineRunId: params.sourcePipelineRunId,
    sourceArtifactId: params.sourceArtifactId,
    locationKind,
    locationRef: params.locationRef.trim(),
    sizeBytes: params.sizeBytes,
    checksumSha256: params.checksumSha256,
    validationStatus: 'unvalidated',
    approvalStatus: 'draft',
    deliveryStatus: 'packaged',
    dependencies: params.dependencies ? [...params.dependencies] : [],
    versionHistory: [entry],
    createdAt: now,
    updatedAt: now,
  };
}

export function updateDeliverableVersion(
  deliverable: DeliverableRecord,
  next: {
    version: string;
    locationKind?: 'local' | 'cloud' | 'url';
    locationRef: string;
    sizeBytes?: number;
    checksumSha256?: string;
    note: string;
  }
): DeliverableRecord {
  const now = Date.now();
  const locationKind = next.locationKind ?? deliverable.locationKind;
  const entry: DeliverableVersionEntry = {
    version: next.version.trim(),
    locationKind,
    locationRef: next.locationRef.trim(),
    sizeBytes: next.sizeBytes,
    checksumSha256: next.checksumSha256,
    note: next.note.trim() || `Updated to ${next.version}`,
    createdAt: now,
  };
  return {
    ...deliverable,
    version: entry.version,
    locationKind,
    locationRef: entry.locationRef,
    sizeBytes: entry.sizeBytes,
    checksumSha256: entry.checksumSha256,
    // Reset validation & approval on any new version so old approvals never carry forward!
    validationStatus: 'unvalidated',
    validationDetail: undefined,
    approvalStatus: 'draft',
    deliveryStatus: 'packaged',
    versionHistory: [...deliverable.versionHistory, entry],
    updatedAt: now,
  };
}

export function validateDeliverable(
  deliverable: DeliverableRecord,
  check: {
    expectedChecksumSha256?: string;
    actualContentForChecksum?: string | Uint8Array;
    minBytes?: number;
    requireLocation?: boolean;
    missingDependencies?: string[];
  } = {}
): DeliverableRecord {
  const issues: string[] = [];
  if ((check.requireLocation ?? true) && !deliverable.locationRef.trim()) {
    issues.push('Deliverable output location is empty.');
  }
  if (deliverable.locationRef.includes('..')) {
    issues.push('Unsafe path traversal sequence ("..") detected in location.');
  }
  const minBytes = check.minBytes ?? 1;
  if (deliverable.sizeBytes !== undefined && deliverable.sizeBytes < minBytes) {
    issues.push(`File size (${deliverable.sizeBytes} bytes) is below minimum (${minBytes} bytes).`);
  }
  let checksum = deliverable.checksumSha256;
  if (check.actualContentForChecksum !== undefined) {
    const computed = computeSha256Hex(check.actualContentForChecksum);
    if (check.expectedChecksumSha256 && computed !== check.expectedChecksumSha256.toLowerCase()) {
      issues.push('SHA-256 checksum mismatch against expected value.');
    }
    if (checksum && computed !== checksum.toLowerCase()) {
      issues.push('SHA-256 checksum mismatch against recorded deliverable checksum.');
    }
    checksum = computed;
  } else if (
    check.expectedChecksumSha256 &&
    (!checksum || checksum.toLowerCase() !== check.expectedChecksumSha256.toLowerCase())
  ) {
    issues.push('Recorded checksum missing or does not match expected SHA-256.');
  }
  if (check.missingDependencies && check.missingDependencies.length > 0) {
    issues.push(`Missing dependencies: ${check.missingDependencies.join(', ')}.`);
  }

  const passed = issues.length === 0;
  return {
    ...deliverable,
    checksumSha256: checksum,
    validationStatus: passed ? 'verified' : 'failed',
    validationDetail: passed ? 'Output location, integrity, and dependencies verified.' : issues.join(' '),
    deliveryStatus: passed ? 'ready_for_delivery' : deliverable.deliveryStatus,
    updatedAt: Date.now(),
  };
}

export function approveDeliverable(
  deliverable: DeliverableRecord,
  decision: 'approved' | 'rejected'
): { ok: boolean; deliverable: DeliverableRecord; error?: string } {
  if (decision === 'approved' && deliverable.validationStatus !== 'verified') {
    return {
      ok: false,
      deliverable,
      error: 'Cannot approve a deliverable before validationStatus is "verified".',
    };
  }
  return {
    ok: true,
    deliverable: {
      ...deliverable,
      approvalStatus: decision,
      updatedAt: Date.now(),
    },
  };
}

export function markDeliverableDelivered(
  deliverable: DeliverableRecord
): { ok: boolean; deliverable: DeliverableRecord; error?: string } {
  if (deliverable.validationStatus !== 'verified') {
    return {
      ok: false,
      deliverable,
      error: 'Deliverable cannot be marked delivered until its output is verified.',
    };
  }
  if (deliverable.approvalStatus !== 'approved') {
    return {
      ok: false,
      deliverable,
      error: 'Deliverable requires approval before final delivery.',
    };
  }
  return {
    ok: true,
    deliverable: {
      ...deliverable,
      deliveryStatus: 'delivered',
      updatedAt: Date.now(),
    },
  };
}

export function archiveDeliverable(deliverable: DeliverableRecord): DeliverableRecord {
  const now = Date.now();
  return {
    ...deliverable,
    deliveryStatus: 'archived',
    archivedAt: now,
    updatedAt: now,
  };
}

export function recoverArchivedDeliverable(deliverable: DeliverableRecord): DeliverableRecord {
  return {
    ...deliverable,
    deliveryStatus: deliverable.validationStatus === 'verified' ? 'ready_for_delivery' : 'packaged',
    archivedAt: undefined,
    updatedAt: Date.now(),
  };
}

export function projectDeliverableToRecord(
  projectId: string,
  pd: ProjectDeliverable
): DeliverableRecord {
  return {
    id: `dlv_proj_${pd.id}`,
    projectId,
    name: pd.title,
    category: 'custom',
    version: '1.0.0',
    format: pd.format || 'unknown',
    locationKind: 'local',
    locationRef: pd.assetIds[0] || '',
    validationStatus: pd.status === 'delivered' ? 'verified' : 'unvalidated',
    approvalStatus: pd.status === 'approved' || pd.status === 'delivered' ? 'approved' : 'draft',
    deliveryStatus:
      pd.status === 'delivered'
        ? 'delivered'
        : pd.status === 'ready_for_review'
        ? 'ready_for_delivery'
        : 'planned',
    dependencies: pd.assetIds,
    versionHistory: [],
    createdAt: pd.updatedAt,
    updatedAt: pd.updatedAt,
  };
}

export function sanitizeDeliverableForSync(d: DeliverableRecord): DeliverableRecord {
  const safeLocation = d.locationKind === 'local' ? '[device-local]' : d.locationRef;
  return {
    ...d,
    locationRef: safeLocation,
    versionHistory: d.versionHistory.map((v) => ({
      ...v,
      locationRef: v.locationKind === 'local' ? '[device-local]' : v.locationRef,
    })),
  };
}
