import test from 'node:test';
import assert from 'node:assert/strict';

import {
  authorizeManualCheck,
  buildVerificationPackagePayload,
  buildVerificationSequencePlan,
  computeSequenceEligibilityCounts,
  EXPLICIT_VERIFICATION_METADATA,
  exportEvidenceManifestJson,
  exportVerificationHtml,
  exportVerificationJson,
  exportVerificationMarkdown,
  loadVerificationSessionDraft,
  prepareNextEligibleCheck,
  recordSequenceCheckResult,
  resetVerificationSessionDraft,
  saveVerificationSessionDraft,
  startVerificationSession,
  VERIFICATION_SESSION_STORAGE_KEY,
  type SafeStorageLike,
} from '../src/lib/operator/verificationCenter.js';
import {
  FINAL_VERIFICATION_REGISTRY,
  getFinalVerificationRegistry,
} from '../src/lib/operator/verificationRegistry.js';
import {
  buildCrossPhaseIntegrationMatrix,
  getFinalPolicyAndSafeguardsSummary,
} from '../src/lib/operator/integrationAudit.js';
import { BRIDGE_VERSION } from '../src/lib/companionTemplate.js';

function createMemoryStorage(): SafeStorageLike & { dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('Phase 24 [Explicit Eligibility]: Every one of the 60 checks has explicit metadata with zero keyword false positives', () => {
  const registry = getFinalVerificationRegistry();
  assert.equal(registry.length, 60);

  // Every single check ID MUST be explicitly defined
  for (const item of registry) {
    const meta = EXPLICIT_VERIFICATION_METADATA[item.id];
    assert.ok(meta, `missing explicit metadata for check ID: ${item.id}`);
    assert.ok(
      meta.eligibility === 'safe_read_only' ||
        meta.eligibility === 'interactive_guided' ||
        meta.eligibility === 'manual_authorized_only'
    );
    assert.equal(
      meta.eligibility === 'manual_authorized_only',
      meta.requiresManualAuthorization,
      `eligibility and requiresManualAuthorization must agree on ${item.id}`
    );
  }

  // Negated phrases must NOT trigger manual authorization
  const negatedCheckIds = [
    'ver_p23_verification_package_export',
    'ver_p21_free_only_enforcement',
    'ver_p21_zero_cost_e2e',
    'ver_p21_magpie_repo_compat',
    'ver_p21_magpie_model_discovery',
    'ver_p22_gui_permissions_recovery',
  ];
  for (const id of negatedCheckIds) {
    const meta = EXPLICIT_VERIFICATION_METADATA[id];
    assert.equal(meta.requiresManualAuthorization, false, `${id} should not require manual auth`);
    assert.equal(meta.eligibility, 'interactive_guided', `${id} should be interactive_guided`);
  }

  // Previously mismatched 4 physical_multidevice checks MUST agree completely
  const multiDeviceIds = [
    'ver_p13_multidevice_sync',
    'ver_p18_cross_device_sync',
    'ver_p19_account_sync',
    'ver_p20_firestore_sync_live',
  ];
  for (const id of multiDeviceIds) {
    const meta = EXPLICIT_VERIFICATION_METADATA[id];
    assert.equal(meta.requiresManualAuthorization, true, `${id} must require manual auth`);
    assert.equal(meta.eligibility, 'manual_authorized_only', `${id} must be manual_authorized_only`);
  }

  // Dynamic KPI counts match card badges and sum to 59 pending
  const plan = buildVerificationSequencePlan(registry);
  const kpi = computeSequenceEligibilityCounts(plan.steps);
  assert.equal(kpi.total, 59);
  assert.equal(kpi.safeReadOnly, 0);
  assert.equal(kpi.interactiveGuided, 39);
  assert.equal(kpi.manualAuthorizedOnly, 20);
  assert.equal(kpi.safeReadOnly + kpi.interactiveGuided + kpi.manualAuthorizedOnly, kpi.total);
  assert.equal(
    plan.steps.filter((s) => s.requiresManualAuthorization).length,
    kpi.manualAuthorizedOnly
  );
});

test('Phase 24 [Safety Gates & Evidence]: Manual auth cannot be bypassed, empty evidence rejected, skip allowed, secrets redacted', () => {
  const registry = getFinalVerificationRegistry();
  let session = buildVerificationSequencePlan(registry);

  // No execution without user action
  assert.equal(session.started, false);
  assert.equal(Object.keys(session.results).length, 0);
  assert.equal(Object.keys(session.authorizedIds).length, 0);
  assert.equal(session.persistentRegistryMutated, false);

  session = startVerificationSession(session);
  assert.equal(session.started, true);
  assert.equal(session.mode, 'interactive_session');

  // Cannot record Passed/Failed on manual_authorized_only step without authorization
  const manualStep = session.steps.find((s) => s.itemId === 'ver_p9_vault_roundtrip')!;
  assert.equal(manualStep.requiresManualAuthorization, true);
  assert.throws(
    () => recordSequenceCheckResult(session, manualStep.itemId, 'passed', 'attempted bypass'),
    /Manual authorization is required/
  );

  // Authorizing does NOT mark the step passed!
  session = authorizeManualCheck(session, manualStep.itemId);
  assert.ok(session.authorizedIds[manualStep.itemId]);
  assert.equal(session.results[manualStep.itemId], undefined);
  assert.equal(
    session.steps.find((s) => s.itemId === manualStep.itemId)?.actionState,
    'authorized_pending'
  );

  // Empty evidence note MUST be rejected for Passed and Failed
  assert.throws(
    () => recordSequenceCheckResult(session, manualStep.itemId, 'passed', '   '),
    /non-empty evidence note/
  );
  assert.throws(
    () => recordSequenceCheckResult(session, manualStep.itemId, 'failed', ''),
    /non-empty evidence note/
  );

  // Secret redaction on evidence note & optional checksum
  const secretKey = 'sk-test-secret-do-not-store-987654321';
  session = recordSequenceCheckResult(
    session,
    manualStep.itemId,
    'passed',
    `Verified vault round-trip cleanly using key=${secretKey}`,
    { artifactChecksum: `sha256:abc123-${secretKey}` }
  );
  assert.ok(!session.results[manualStep.itemId].evidenceNote!.includes(secretKey));
  assert.ok(!session.results[manualStep.itemId].artifactChecksum!.includes(secretKey));
  assert.equal(session.results[manualStep.itemId].executionMethod, 'manual_authorized');
  assert.equal(session.results[manualStep.itemId].baselineStatus, 'pending');
  assert.equal(session.results[manualStep.itemId].sessionStatus, 'passed');

  // Skip allowed without inventing evidence
  const guidedStep = prepareNextEligibleCheck(session)!;
  assert.equal(guidedStep.requiresManualAuthorization, false);
  session = recordSequenceCheckResult(session, guidedStep.itemId, 'skipped', '');
  assert.equal(session.results[guidedStep.itemId].sessionStatus, 'skipped');
  assert.equal(session.results[guidedStep.itemId].evidenceNote, null);
  assert.equal(session.results[guidedStep.itemId].executionMethod, 'skipped_manual');

  // Phase 10 historical reported_passed baseline is untouched and excluded from mutable steps
  assert.equal(
    FINAL_VERIFICATION_REGISTRY.find((r) => r.id === 'ver_p10_windows_tools')?.status,
    'reported_passed'
  );
  assert.throws(
    () => recordSequenceCheckResult(session, 'ver_p10_windows_tools', 'failed', 'should reject'),
    /Unknown sequence itemId/
  );
});

test('Phase 24 [Persistence, Reset & Exports]: Isolated localStorage overlay, baseline separation, consistent MD/JSON/HTML/Manifest', () => {
  const registry = getFinalVerificationRegistry();
  const storage = createMemoryStorage();
  const secret = 'AIzaSyDummySecretKeyForRedactionTest000';

  let session = buildVerificationSequencePlan(registry);
  const guided = prepareNextEligibleCheck(session)!;
  session = recordSequenceCheckResult(
    session,
    guided.itemId,
    'failed',
    `Observed timeout with token=${secret} <script>alert(9)</script>`,
    { artifactChecksum: 'deadbeef1234' }
  );

  // Persist to isolated localStorage key
  assert.equal(saveVerificationSessionDraft(session, storage), true);
  const rawSaved = storage.dump()[VERIFICATION_SESSION_STORAGE_KEY];
  assert.ok(rawSaved);
  assert.ok(!rawSaved.includes(secret), 'stored overlay must never contain secrets');

  // Reload overlay cleanly
  const reloaded = loadVerificationSessionDraft(registry, storage);
  assert.equal(reloaded.results[guided.itemId].sessionStatus, 'failed');
  assert.equal(reloaded.results[guided.itemId].baselineStatus, 'pending');
  assert.equal(reloaded.results[guided.itemId].artifactChecksum, 'deadbeef1234');
  assert.equal(reloaded.results[guided.itemId].executionMethod, 'guided_manual');
  assert.equal(reloaded.persistentRegistryMutated, false);

  // Exports & evidence manifest agree and preserve null for unexecuted checks
  const matrix = buildCrossPhaseIntegrationMatrix({
    bridgeConnected: false,
    userSignedIn: true,
    configuredProviderCount: 0,
    healthyProviderCount: 0,
  });
  assert.equal(matrix.find((r) => r.component.includes('Key Vault'))?.configurationStatus, 'configured');

  const payload = buildVerificationPackagePayload({
    registry,
    integrationMatrix: matrix,
    policySummary: getFinalPolicyAndSafeguardsSummary(),
    bridgeVersion: BRIDGE_VERSION,
    session: reloaded,
  });

  assert.equal(payload.sessionRecordedCounts.failed, 1);
  assert.equal(payload.sessionRecordedCounts.passed, 0);
  assert.equal(payload.pendingChecks, 59); // Baseline unchanged!
  assert.equal(payload.reportedPassedChecks, 1); // Phase 10 unchanged!

  const md = exportVerificationMarkdown(payload);
  assert.ok(md.includes('session: `failed`'));
  assert.ok(md.includes('deadbeef1234'));
  assert.ok(!md.includes(secret));

  const json = JSON.parse(exportVerificationJson(payload));
  assert.equal(json.sessionRecordedCounts.failed, 1);

  const manifest = JSON.parse(exportEvidenceManifestJson(payload));
  assert.equal(manifest.counts.sessionFailed, 1);
  const failedEntry = manifest.entries.find((e: { id: string }) => e.id === guided.itemId);
  assert.equal(failedEntry.baselineStatus, 'pending');
  assert.equal(failedEntry.sessionStatus, 'failed');
  assert.equal(failedEntry.artifactSha256, 'deadbeef1234');
  assert.equal(failedEntry.executionMethod, 'guided_manual');
  assert.ok(failedEntry.verifiedAt);

  const untouchedEntry = manifest.entries.find((e: { id: string }) => e.id === 'ver_p9_vault_roundtrip');
  assert.equal(untouchedEntry.baselineStatus, 'pending');
  assert.equal(untouchedEntry.sessionStatus, null);
  assert.equal(untouchedEntry.evidenceNote, null);
  assert.equal(untouchedEntry.verifiedAt, null);
  assert.equal(untouchedEntry.artifactSha256, null);
  assert.equal(untouchedEntry.executionMethod, 'unexecuted');

  const html = exportVerificationHtml(payload);
  assert.ok(!html.includes('<script>alert(9)</script>'), 'XSS script in evidence note must be escaped');
  assert.ok(!html.includes(secret), 'secret in evidence note must be redacted in HTML');

  // Reset clears localStorage overlay while keeping baseline registry untouched
  const reset = resetVerificationSessionDraft(registry, storage);
  assert.equal(Object.keys(reset.results).length, 0);
  assert.equal(storage.getItem(VERIFICATION_SESSION_STORAGE_KEY), null);
  assert.equal(getFinalVerificationRegistry().find((r) => r.id === guided.itemId)?.status, 'pending');
  assert.equal(
    getFinalVerificationRegistry().find((r) => r.id === 'ver_p10_windows_tools')?.status,
    'reported_passed'
  );
});
