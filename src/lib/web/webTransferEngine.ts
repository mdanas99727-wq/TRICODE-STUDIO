/**
 * Phase 16 — Controlled File Download & Upload Transfer Ledger.
 */

import { validateFileDownload, validateFileUpload } from './webSecurity.js';
import type { WebTransferRecord } from './types.js';

export function registerValidatedDownload(params: {
  url: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  projectId?: string;
}): WebTransferRecord {
  const check = validateFileDownload(params);
  return {
    id: `trf_dl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    projectId: params.projectId,
    direction: 'download',
    urlOrDestination: params.url,
    filename: params.filename,
    safeFilename: check.safeFilename,
    mimeType: params.mimeType,
    sizeBytes: params.sizeBytes,
    status: check.ok ? 'validated' : 'blocked',
    reason: check.reason,
    createdAt: Date.now(),
  };
}

export function registerAuthorizedUpload(params: {
  destinationUrl: string;
  filePathOrName: string;
  mimeType: string;
  sizeBytes: number;
  isDirectory?: boolean;
  userApproved: boolean;
  projectId?: string;
}): WebTransferRecord {
  const check = validateFileUpload(params);
  return {
    id: `trf_ul_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    projectId: params.projectId,
    direction: 'upload',
    urlOrDestination: params.destinationUrl,
    filename: params.filePathOrName,
    safeFilename: check.safeFilename,
    mimeType: params.mimeType,
    sizeBytes: params.sizeBytes,
    status: check.ok ? 'validated' : check.requiresApproval && !params.userApproved ? 'pending_approval' : 'blocked',
    reason: check.reason,
    createdAt: Date.now(),
  };
}
