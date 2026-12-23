/**
 * Phase 15 — Sanitized Exportable Diagnostics Report Builder.
 *
 * Guarantees zero secrets, API keys, vault master keys, or tokens ever appear in exported JSON.
 */

import { redactSecrets } from '../security.js';
import type { VerificationRegistryItem } from '../operator/types.js';
import { summarizeQueue } from './executionQueue.js';
import type {
  DiagnosticsReport,
  DurableExecutionJob,
  IntegrityReport,
  ObservabilitySpan,
  ProviderHealthRecord,
  SecurityDiagnosticSummary,
  SyncReliabilityStatus,
  SystemHealthSnapshot,
} from './types.js';

export function buildDiagnosticsReport(params: {
  appVersion?: string;
  health: SystemHealthSnapshot;
  providers: ProviderHealthRecord[];
  queue: DurableExecutionJob[];
  recentTraces: readonly ObservabilitySpan[];
  storageIntegrity: IntegrityReport;
  syncStatus: SyncReliabilityStatus;
  security: SecurityDiagnosticSummary;
  verificationRegistry: readonly VerificationRegistryItem[];
  extraSecrets?: readonly (string | undefined | null)[];
}): DiagnosticsReport {
  const verificationSummary = {
    total: params.verificationRegistry.length,
    pending: params.verificationRegistry.filter((v) => v.status === 'pending').length,
    reportedPassed: params.verificationRegistry.filter((v) => v.status === 'reported_passed').length,
    verified: params.verificationRegistry.filter((v) => v.status === 'verified').length,
    failed: params.verificationRegistry.filter((v) => v.status === 'failed').length,
    deferred: params.verificationRegistry.filter((v) => v.status === 'deferred').length,
  };

  const report: DiagnosticsReport = {
    schemaVersion: 1,
    generatedAt: Date.now(),
    appVersion: params.appVersion || '1.0.0',
    health: params.health,
    providers: params.providers,
    queueSummary: summarizeQueue(params.queue),
    recentTraces: [...params.recentTraces].slice(-60),
    storageIntegrity: params.storageIntegrity,
    syncStatus: params.syncStatus,
    security: params.security,
    verificationSummary,
    notes: [
      'Secrets, API keys, vault master keys, and auth tokens are stripped prior to export.',
      'Real-world Windows, cloud vault round-trip, and multi-device checks remain tracked in the Final Verification Registry.',
    ],
  };

  // Final defense-in-depth redaction pass across serialized JSON.
  const scrubbed = redactSecrets(JSON.stringify(report), params.extraSecrets);
  return JSON.parse(scrubbed) as DiagnosticsReport;
}
