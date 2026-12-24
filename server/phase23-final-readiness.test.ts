import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  emitOperatorEvent,
  getLatestOperatorEventSeq,
  getOperatorEventsSince,
  listOperatorEvents,
  MAX_OPERATOR_EVENTS,
  resetOperatorEventsForTests,
  subscribeOperatorEvents,
  type OperatorEventType,
} from '../src/lib/operator/operatorEventBus.js';
import {
  buildCrossPhaseIntegrationMatrix,
  getFinalPolicyAndSafeguardsSummary,
} from '../src/lib/operator/integrationAudit.js';
import {
  buildVerificationPackagePayload,
  buildVerificationSequencePlan,
  escapeHtml,
  exportEvidenceManifestJson,
  exportVerificationHtml,
  exportVerificationJson,
  exportVerificationMarkdown,
  groupVerificationRegistry,
  prepareNextEligibleCheck,
  recordSequenceCheckResult,
  VERIFICATION_GROUPS,
} from '../src/lib/operator/verificationCenter.js';
import {
  getFinalVerificationRegistry,
  getPendingVerificationCount,
} from '../src/lib/operator/verificationRegistry.js';
import {
  clearObservabilitySpans,
  getObservabilitySpans,
} from '../src/lib/reliability/observabilityEngine.js';
import {
  BRIDGE_VERSION,
  generateCompanionBridgeScript,
} from '../src/lib/companionTemplate.js';

const ALL_16_EVENT_TYPES: OperatorEventType[] = [
  'objective_understanding',
  'planning',
  'agent_assignment',
  'skill_activation',
  'model_routing',
  'provider_call',
  'mcp_execution',
  'browser_activity',
  'desktop_interaction',
  'local_process',
  'pipeline_stage',
  'artifact_generation',
  'quality_gate',
  'approval_request',
  'recovery_operation',
  'final_delivery',
];

test('Phase 23 [Event Bus]: Supports all 16 lifecycle types, monotonic seq, dedupe, replay, AbortSignal, secret redaction, bounded storage, and backpressure', () => {
  resetOperatorEventsForTests();
  clearObservabilitySpans();

  const received: number[] = [];
  const ac = new AbortController();

  // Backpressure-safe: throwing subscriber must not break other listeners or emitter
  subscribeOperatorEvents(() => {
    throw new Error('simulated slow/failing UI subscriber');
  });
  subscribeOperatorEvents(
    (ev) => {
      received.push(ev.seq);
    },
    { signal: ac.signal }
  );

  // Emit all 16 event types
  for (let i = 0; i < ALL_16_EVENT_TYPES.length; i++) {
    const type = ALL_16_EVENT_TYPES[i];
    const ev = emitOperatorEvent(
      {
        eventId: `evt_${i}`,
        executionMode: 'auto-cli',
        component: 'test-harness',
        eventType: type,
        status: i === 15 ? 'verified' : 'completed',
        details: `Ran ${type} with token=sk-super-secret-value-12345`,
        milestone: i === 0 || i === 15,
        mirrorToObservability: i === 15,
      },
      ['sk-super-secret-value-12345']
    );
    assert.ok(ev, `expected event emitted for ${type}`);
    assert.equal(ev!.seq, i + 1);
    assert.ok(!ev!.details.includes('sk-super-secret-value-12345'), 'secret must be redacted');
  }

  // Duplicate prevention
  const dup = emitOperatorEvent({
    eventId: 'evt_0',
    executionMode: 'auto-cli',
    component: 'test-harness',
    eventType: 'planning',
    status: 'completed',
    details: 'duplicate event',
  });
  assert.equal(dup, null);
  assert.equal(getLatestOperatorEventSeq(), 16);
  assert.deepEqual(
    received,
    Array.from({ length: 16 }, (_, idx) => idx + 1)
  );

  // Reconnection replay
  const replayed: number[] = [];
  const unsubReplay = subscribeOperatorEvents((ev) => replayed.push(ev.seq), {
    replaySinceSeq: 12,
  });
  assert.deepEqual(replayed, [13, 14, 15, 16]);
  unsubReplay();

  // AbortSignal unsubscription
  ac.abort();
  emitOperatorEvent({
    eventId: 'evt_after_abort',
    executionMode: 'system',
    component: 'test-harness',
    eventType: 'quality_gate',
    status: 'completed',
    details: 'post abort event',
  });
  assert.equal(received.length, 16);

  // Mirroring into Phase 15 observabilityEngine
  const spans = getObservabilitySpans();
  assert.ok(spans.some((s) => s.stage === 'final_delivery'));

  // Bounded ring storage (MAX_OPERATOR_EVENTS = 400)
  for (let k = 0; k < MAX_OPERATOR_EVENTS + 25; k++) {
    emitOperatorEvent({
      eventId: `ring_${k}`,
      executionMode: 'system',
      component: 'ring-test',
      eventType: 'local_process',
      status: 'running',
      details: `item ${k}`,
    });
  }
  const stored = listOperatorEvents();
  assert.equal(stored.length, MAX_OPERATOR_EVENTS);
  assert.ok(getOperatorEventsSince(0).length === MAX_OPERATOR_EVENTS);

  resetOperatorEventsForTests();
  clearObservabilitySpans();
});

test('Phase 23 [Bridge v3.3.0]: Valid ESM syntax and env-parameterized full Windows UIA handler suite', () => {
  const [major, minor] = BRIDGE_VERSION.split('.').map(Number);
  assert.ok(major === 3 && minor >= 3, `expected BRIDGE_VERSION >= 3.3.0, got ${BRIDGE_VERSION}`);
  const script = generateCompanionBridgeScript('http://localhost:3000');

  // Verify valid ESM syntax via node --check
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-p23-bridge-'));
  const tmpFile = path.join(tmpDir, 'companion-bridge.mjs');
  try {
    fs.writeFileSync(tmpFile, script, 'utf8');
    execFileSync(process.execPath, ['--check', tmpFile]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Verify complete UIA patterns & safety guards
  const requiredTokens = [
    `BRIDGE_VERSION = '${BRIDGE_VERSION}'`,
    'InvokePattern',
    'TogglePattern',
    'ValuePattern',
    'SelectionItemPattern',
    'ScrollPattern',
    'WindowPattern',
    'SendKeys',
    'IsPassword',
    'allowCoordinateFallback',
    'TRICODE_HWND',
    'TRICODE_TEXT',
    'TRICODE_KEYS',
    'unsupported: true',
  ];
  for (const token of requiredTokens) {
    assert.ok(script.includes(token), `expected bridge script to include ${token}`);
  }
});

test('Phase 23 [Audit Matrix & Safeguards]: Honest status classifications and Free-Only / backup invariants', () => {
  const disconnectedMatrix = buildCrossPhaseIntegrationMatrix({
    bridgeConnected: false,
    userSignedIn: false,
    configuredProviderCount: 0,
    healthyProviderCount: 0,
    magpieConnected: false,
  });
  assert.ok(disconnectedMatrix.length >= 12);

  const magpieRow = disconnectedMatrix.find((r) => r.component.includes('Magpie'));
  assert.ok(magpieRow);
  assert.equal(magpieRow!.configurationStatus, 'unconfigured');
  assert.notEqual(magpieRow!.connectionStatus, 'connected');
  assert.notEqual(magpieRow!.connectionStatus, 'verified');

  const bridgeRow = disconnectedMatrix.find((r) => r.component.includes('Companion Bridge'));
  assert.ok(bridgeRow);
  assert.equal(bridgeRow!.connectionStatus, 'unavailable');

  const vaultRow = disconnectedMatrix.find((r) => r.component.includes('Key Vault'));
  assert.ok(vaultRow);
  assert.equal(vaultRow!.configurationStatus, 'unconfigured');
  assert.equal(vaultRow!.connectionStatus, 'unconfigured');

  const policy = getFinalPolicyAndSafeguardsSummary();
  assert.equal(policy.freeOnlyDefaultEnforced, true);
  assert.equal(policy.noSilentPaidFallback, true);
  assert.ok(policy.cardRequiredProvidersDisabledByDefault.includes('brave'));
  assert.equal(policy.firestoreRulesUntouched, true);
  assert.equal(policy.vaultKeyUntouched, true);
  assert.equal(policy.bridgeTokensDeviceLocalOnly, true);
  assert.equal(policy.ltonProductionAssetsProtected, true);
  assert.ok(policy.backupGuidance.length >= 5);
});

test('Phase 23 [Verification Center, Sequencer & XSS-Safe Exports]: 12 groups, 60 checks, non-destructive sequencer, escaped HTML', () => {
  const registry = getFinalVerificationRegistry();
  assert.equal(registry.length, 60);
  assert.equal(getPendingVerificationCount(), 59);
  assert.equal(registry.filter((r) => r.status === 'pending').length, 59);
  assert.equal(registry.filter((r) => r.status === 'reported_passed').length, 1);
  assert.equal(registry.find((r) => r.id === 'ver_p10_windows_tools')?.status, 'reported_passed');

  const p23 = registry.filter((r) => r.phase === 'Phase 23');
  assert.equal(p23.length, 6);
  assert.ok(p23.every((r) => r.status === 'pending'));

  // All 12 groups present and every check mapped exactly once
  const groups = groupVerificationRegistry(registry);
  assert.equal(groups.length, 12);
  assert.equal(VERIFICATION_GROUPS.length, 12);
  const totalGrouped = groups.reduce((acc, g) => acc + g.totalCount, 0);
  assert.equal(totalGrouped, 60);
  for (const g of groups) {
    assert.ok(g.totalCount >= 1, `group ${g.group.id} should contain at least 1 check`);
    for (const item of g.items) {
      assert.ok(item.prerequisites.length >= 1);
      assert.ok(item.procedure.length >= 2);
      assert.ok(item.safetyPrecautions.length >= 1);
      assert.ok(item.evidenceToCapture.length >= 1);
    }
  }

  // Non-destructive Sequencer refuses manual-auth checks unless explicitly authorized
  let session = buildVerificationSequencePlan(registry);
  assert.equal(session.persistentRegistryMutated, false);
  assert.equal(session.mode, 'non_destructive_dry_run');
  assert.equal(session.steps.length, 59);
  assert.ok(session.steps.some((s) => s.requiresManualAuthorization));

  const nextSafe = prepareNextEligibleCheck(session);
  assert.ok(nextSafe);
  assert.equal(nextSafe!.requiresManualAuthorization, false);

  session = recordSequenceCheckResult(session, nextSafe!.itemId, 'skipped', 'deferred for Windows session');
  assert.equal(session.persistentRegistryMutated, false);
  assert.equal(session.results[nextSafe!.itemId].sessionStatus, 'skipped');
  // Underlying persistent registry MUST remain untouched
  assert.equal(getFinalVerificationRegistry().find((r) => r.id === nextSafe!.itemId)?.status, 'pending');

  // Exporters (MD / JSON / Manifest / XSS-safe HTML)
  const matrix = buildCrossPhaseIntegrationMatrix({
    bridgeConnected: false,
    userSignedIn: false,
    configuredProviderCount: 0,
    healthyProviderCount: 0,
  });
  const policy = getFinalPolicyAndSafeguardsSummary();

  // Inject hostile script string to verify HTML escaping
  const hostileRegistry = [
    ...registry,
    {
      id: 'ver_xss_probe',
      phase: 'Phase 23' as const,
      title: 'XSS Probe <script>alert(1)</script>',
      status: 'pending' as const,
      detail: 'Untrusted note <img src=x onerror=alert(2)> & "quotes" \'single\'',
      category: 'delivery' as const,
      verificationLayer: 'browser_ui' as const,
      lastUpdatedAt: '2026-12-23',
    },
  ];
  const payload = buildVerificationPackagePayload({
    registry: hostileRegistry,
    integrationMatrix: matrix,
    policySummary: policy,
    bridgeVersion: BRIDGE_VERSION,
  });

  const md = exportVerificationMarkdown(payload);
  assert.ok(md.includes('Final Verification Package'));
  assert.ok(md.includes('12-Group Final Verification Checklist'));

  const json = JSON.parse(exportVerificationJson(payload));
  assert.equal(json.totalChecks, 61);

  const manifest = JSON.parse(exportEvidenceManifestJson(payload));
  assert.equal(manifest.schema, 'tricode.final-verification.evidence-manifest/v1');
  assert.equal(manifest.entries.length, 61);

  const html = exportVerificationHtml(payload);
  assert.ok(!html.includes('<script>alert(1)</script>'), 'raw script tag must be escaped');
  assert.ok(!html.includes('<img src=x onerror=alert(2)>'), 'raw img tag must be escaped');
  assert.ok(html.includes(escapeHtml('<script>alert(1)</script>')));
  assert.ok(html.includes('&lt;img src=x onerror=alert(2)&gt;'));
});
