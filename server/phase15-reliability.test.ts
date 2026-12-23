import test from 'node:test';
import assert from 'node:assert/strict';

import { redactSecrets } from '../src/lib/security.js';
import {
  buildDiagnosticsReport,
  buildFailureExplanation,
  checkpointDurableJob,
  claimDurableJob,
  classifyReliabilityError,
  clearObservabilitySpans,
  completeDurableJob,
  computeRetryBackoffMs,
  computeSyncRetryDelayMs,
  createCorrelationId,
  createIntegrityBackup,
  enqueueDurableJob,
  evaluateSystemHealth,
  evaluateVersionedSyncWrite,
  evaluateWorkloadResources,
  failDurableJob,
  finishOperationSpan,
  getObservabilitySpans,
  getTraceByCorrelationId,
  recordProviderOutcome,
  recoverStaleRunningJobs,
  restoreIntegrityBackup,
  runDataIntegrityCheck,
  runSafeMigration,
  sanitizeSyncPayload,
  selectConfiguredFallbackProvider,
  sortWorkloadsByPriority,
  startOperationSpan,
  summarizeQueue,
  SyncEventDeduplicator,
  assertSameAccountScope,
  validateProviderTextResponse,
} from '../src/lib/reliability/index.js';
import {
  getFinalVerificationRegistry,
  getPendingVerificationCount,
} from '../src/lib/operator/verificationRegistry.js';
import {
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  recordProviderHealthOutcomeInRuntime,
  recoverInterruptedJobsInRuntime,
  resetUnifiedRuntimeForTests,
  setActiveCorrelationIdInRuntime,
  setSystemHealthSnapshotInRuntime,
  upsertQueueJobInRuntime,
} from '../src/lib/extensions/unifiedRuntime.js';

test('Phase 15: secret redaction strips vault master key, JWT, GitHub, AWS, PEM, and bridge tokens', () => {
  const fakeKey = 'AIzaSyFakeKeyValue1234567890abcdef';
  const fakeGh = 'ghp_1234567890abcdefghij1234567890';
  const fakeAws = 'AKIAIOSFODNN7EXAMPLE';
  const fakeJwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzIn0.signaturepart1234';
  const fakePem = '-----BEGIN PRIVATE KEY-----\nMIIEvgIBADAN\n-----END PRIVATE KEY-----';
  const raw = `VAULT_MASTER_KEY=abcdef0123456789 pairingToken=tok_secret999 ${fakeKey} ${fakeGh} ${fakeAws} ${fakeJwt} ${fakePem}`;
  const clean = redactSecrets(raw);

  assert.ok(!clean.includes(fakeKey));
  assert.ok(!clean.includes(fakeGh));
  assert.ok(!clean.includes(fakeAws));
  assert.ok(!clean.includes(fakeJwt));
  assert.ok(!clean.includes('MIIEvgIBADAN'));
  assert.ok(!clean.includes('abcdef0123456789'));
  assert.ok(!clean.includes('tok_secret999'));
  assert.match(clean, /\[REDACTED/);
});

test('Phase 15: System Health Engine never fakes healthy state and distinguishes cached vs live probes', () => {
  const now = Date.now();
  const snap = evaluateSystemHealth({
    now,
    staleAfterMs: 60_000,
    appOnline: true,
    authSignedIn: false,
    cloudDbConfigured: true,
    cloudDbReachable: undefined,
    providersConfiguredCount: 2,
    providersConnectedCount: 1,
    providersLastCheckedAt: now - 120_000, // stale probe!
    bridgeConnected: false,
    localToolsDiscoveredCount: 0,
    localToolsAvailableCount: 0,
    mcpTotalCount: 1,
    mcpTrustedConnectedCount: 0,
    pluginsInstalledCount: 0,
    pluginsActiveCount: 0,
    executionEngineReady: true,
    pipelineRunsCount: 0,
    memoryEntryCount: 5,
    memoryStorageOk: true,
    projectsCount: 1,
    projectStorageOk: true,
    operatorPlansCount: 0,
    operatorActiveCount: 0,
    operatorPendingApprovals: 0,
  });

  const byId = new Map(snap.components.map((c) => [c.id, c]));
  assert.equal(byId.get('authentication')?.state, 'auth_required');
  assert.equal(byId.get('cloud_database')?.state, 'auth_required');
  assert.equal(byId.get('vault')?.state, 'unknown');
  assert.equal(byId.get('vault')?.cachedOnly, true);
  assert.equal(byId.get('providers')?.state, 'degraded');
  assert.equal(byId.get('providers')?.stale, true);
  assert.equal(byId.get('companion_bridge')?.state, 'unavailable');
  assert.equal(byId.get('mcp_servers')?.state, 'permission_denied');
  assert.equal(byId.get('pipeline_engine')?.state, 'unconfigured');
  assert.equal(byId.get('memory_persistence')?.state, 'healthy');
  assert.equal(snap.overall, 'degraded');
});

test('Phase 15: Observability traces full correlation chain and redacts secrets', () => {
  clearObservabilitySpans();
  const corr = createCorrelationId('obj');
  const s1 = startOperationSpan({
    correlationId: corr,
    executionMode: 'operator',
    component: 'planner',
    stage: 'plan_objective',
    message: 'Using key sk-secret1234567890abcdef',
  });
  const s2 = startOperationSpan({
    correlationId: corr,
    parentOperationId: s1.operationId,
    executionMode: 'pipeline',
    component: 'blender',
    stage: 'render_scene',
  });
  finishOperationSpan(s1.operationId, { status: 'completed', outputRefs: ['plan.json'] });
  finishOperationSpan(s2.operationId, {
    status: 'failed',
    errorCode: 'ERR_RENDER_FAILURE',
    errorCategory: 'render_failure',
    message: 'Blender exit code 1',
  });

  const trace = getTraceByCorrelationId(corr);
  assert.equal(trace.length, 2);
  assert.equal(trace[1].parentOperationId, s1.operationId);
  assert.ok(!JSON.stringify(getObservabilitySpans()).includes('sk-secret1234567890abcdef'));
  assert.equal(trace[0].status, 'completed');
  assert.equal(trace[1].status, 'failed');
});

test('Phase 15: Error classification covers safety invariants and blocks destructive auto-retries', () => {
  const auth = classifyReliabilityError('HTTP 401 unauthorized token', { source: 'provider', httpStatus: 401 });
  assert.equal(auth.category, 'authentication');
  assert.equal(auth.retrySafe, false);
  assert.equal(auth.requiresAuth, true);
  assert.equal(auth.bypassedPermissions, false);

  const perm = classifyReliabilityError('path traversal outside root', { source: 'fs' });
  assert.equal(perm.category, 'permission_denied');
  assert.equal(perm.retrySafe, false);
  assert.equal(perm.requiresPermission, true);
  assert.equal(perm.bypassedPermissions, false);

  const rate = classifyReliabilityError('Too many requests (429)', { source: 'gemini', httpStatus: 429 });
  assert.equal(rate.category, 'rate_limit');
  assert.equal(rate.retrySafe, true);

  // Destructive override: even a retryable timeout MUST NOT auto-retry if destructive!
  const destructiveTimeout = classifyReliabilityError('network timeout', {
    source: 'fs_delete',
    destructive: true,
  });
  assert.equal(destructiveTimeout.retrySafe, false);
  assert.equal(destructiveTimeout.maxRecommendedRetries, 0);
  assert.equal(destructiveTimeout.bypassedPermissions, false);

  const exp = buildFailureExplanation({
    classified: destructiveTimeout,
    whatFailed: 'Delete temporary renders',
    completedOperations: ['plan', 'render'],
    remainingOperations: ['cleanup'],
  });
  assert.equal(exp.recoverySafe, false);
  assert.equal(exp.completedOperations.length, 2);
  assert.equal(exp.remainingOperations.length, 1);

  assert.equal(classifyReliabilityError('ENOENT: ffmpeg not found', { source: 'local' }).category, 'missing_executable');
  assert.equal(classifyReliabilityError('cycle detected in DAG', { source: 'pipeline' }).category, 'invalid_pipeline_graph');
  assert.equal(classifyReliabilityError('QuotaExceededError: localStorage full', { source: 'store' }).category, 'storage_error');
  assert.equal(classifyReliabilityError('sync conflict 409', { source: 'sync', httpStatus: 409 }).category, 'sync_conflict');
  assert.equal(classifyReliabilityError('stale lease after page reloaded', { source: 'queue' }).category, 'unexpected_termination');
});

test('Phase 15: Durable execution queue supports idempotency, dependencies, lease conflicts, checkpoints, and reload recovery', () => {
  const t0 = 1_000_000;
  let q = enqueueDurableJob([], {
    id: 'j1',
    correlationId: 'c1',
    idempotencyKey: 'idem_step_1',
    ownerDeviceId: 'devA',
    executionMode: 'operator',
    kind: 'operator_task',
    title: 'Design scene',
  });
  assert.equal(q.deduplicated, false);

  // Duplicate idempotency key is prevented
  const dup = enqueueDurableJob(q.queue, {
    correlationId: 'c1',
    idempotencyKey: 'idem_step_1',
    ownerDeviceId: 'devA',
    executionMode: 'operator',
    kind: 'operator_task',
    title: 'Design scene duplicate',
  });
  assert.equal(dup.deduplicated, true);
  assert.equal(dup.queue.length, 1);

  // Add dependent job j2 -> blocked until j1 completes
  const enq2 = enqueueDurableJob(q.queue, {
    id: 'j2',
    correlationId: 'c1',
    ownerDeviceId: 'devA',
    executionMode: 'pipeline',
    kind: 'pipeline_step',
    title: 'Render scene',
    dependsOn: ['j1'],
  });
  const blockedClaim = claimDurableJob(enq2.queue, 'j2', 'devA', t0);
  assert.equal(blockedClaim.ok, false);
  assert.equal(blockedClaim.job?.status, 'blocked');

  // Claim j1 on devA, save checkpoint, block concurrent claim by devB while lease valid
  const claim1 = claimDurableJob(blockedClaim.queue, 'j1', 'devA', t0, 60_000);
  assert.equal(claim1.ok, true);
  const devBConflict = claimDurableJob(claim1.queue, 'j1', 'devB', t0 + 1000, 60_000);
  assert.equal(devBConflict.ok, false);
  assert.match(devBConflict.reason || '', /leased by device devA/);

  const cpQueue = checkpointDurableJob(claim1.queue, 'j1', { frame: 42 }, t0 + 5000);
  assert.equal(cpQueue.find((j) => j.id === 'j1')?.checkpoint?.frame, 42);

  // Simulate reload with expired lease -> NEVER assume running job is still alive!
  const recovered = recoverStaleRunningJobs(cpQueue, { now: t0 + 120_000 });
  assert.deepEqual(recovered.recoveredIds, ['j1']);
  assert.equal(recovered.queue.find((j) => j.id === 'j1')?.status, 'recovery_required');

  // Complete j1 -> now j2 can be claimed and fail safely
  const done1 = completeDurableJob(recovered.queue, 'j1', { done: true }, t0 + 125_000);
  const claim2 = claimDurableJob(done1, 'j2', 'devA', t0 + 130_000);
  assert.equal(claim2.ok, true);
  const failed2 = failDurableJob(claim2.queue, 'j2', new Error('network timeout'), 'pipeline', t0 + 135_000);
  assert.equal(failed2.queue.find((j) => j.id === 'j2')?.status, 'recovery_required');

  const summary = summarizeQueue(failed2.queue);
  assert.equal(summary.completed, 1);
  assert.equal(summary.recovery_required, 1);
});

test('Phase 15: Cloud sync hardening enforces account isolation, version protection, deduplication, and payload sanitization', () => {
  const dedup = new SyncEventDeduplicator();
  assert.equal(dedup.recordAndCheckDuplicate('evt_1'), false);
  assert.equal(dedup.recordAndCheckDuplicate('evt_1'), true);
  assert.equal(dedup.getDedupedCount(), 1);

  assert.equal(assertSameAccountScope('uid_1', 'uid_1').ok, true);
  assert.equal(assertSameAccountScope('uid_1', 'uid_2').ok, false);
  assert.equal(assertSameAccountScope('', 'uid_1').ok, false);

  assert.equal(evaluateVersionedSyncWrite({ localVersion: 1, cloudVersion: 2, localUpdatedAt: 100, cloudUpdatedAt: 90 }), 'conflict_cloud_newer');
  assert.equal(evaluateVersionedSyncWrite({ localVersion: 2, cloudVersion: 2, localUpdatedAt: 50, cloudUpdatedAt: 100 }), 'conflict_cloud_newer');
  assert.equal(evaluateVersionedSyncWrite({ localVersion: 2, cloudVersion: 2, localUpdatedAt: 100, cloudUpdatedAt: 100 }), 'skip_equal');
  assert.equal(evaluateVersionedSyncWrite({ localVersion: 3, cloudVersion: 2, localUpdatedAt: 100, cloudUpdatedAt: 100 }), 'write');

  assert.ok(computeSyncRetryDelayMs(2) > computeSyncRetryDelayMs(0));

  const clean = sanitizeSyncPayload({
    title: 'Project Alpha',
    bridgeToken: 'secret-bridge',
    localFolderPath: 'C:\\secret\\dir',
    note: 'key=AIzaSyFakeKeyValue1234567890abcdef',
    trusted: true,
  });
  assert.equal('bridgeToken' in clean, false);
  assert.equal('localFolderPath' in clean, false);
  assert.equal('trusted' in clean, false);
  assert.ok(!String(clean.note).includes('AIzaSyFakeKeyValue1234567890abcdef'));
});

test('Phase 15: Data integrity checks detect duplicates/secret leaks and migrations stay non-destructive', () => {
  const report = runDataIntegrityCheck({
    projects: [{ id: 'p1', name: 'A' }, { id: 'p1', name: 'Dup' }],
    memory: [{ id: 'm1', body: 'leaked AIzaSyFakeKeyValue1234567890abcdef' }],
  });
  assert.equal(report.ok, false);
  assert.ok(report.issues.some((i) => i.kind === 'duplicate_id'));
  assert.ok(report.issues.some((i) => i.kind === 'secret_leak'));

  const original = [{ id: '1', v: 1 }];
  const badMigration = runSafeMigration({
    entity: 'projects',
    input: original,
    fromVersion: 1,
    toVersion: 2,
    migrate: () => {
      throw new Error('boom');
    },
  });
  assert.equal(badMigration.ok, false);
  assert.equal(badMigration.version, 1);
  assert.deepEqual(badMigration.data, original);

  const backup = createIntegrityBackup('projects', original, { persist: false });
  assert.equal(restoreIntegrityBackup(backup).ok, true);
  assert.equal(restoreIntegrityBackup({ ...backup, checksum: 'fnv1a_00000000' }).ok, false);
});

test('Phase 15: Resource scheduler enforces conservative Blender/FFmpeg limits without assuming GPU', () => {
  const lowMemSnap = {
    collectedAt: Date.now(),
    source: 'bridge' as const,
    cpuCount: 4,
    totalMemoryMb: 8192,
    freeMemoryMb: 512,
    diskFreeMb: 1024, // 1 GB < 2 GB minimum
    cudaDetected: false,
    optixDetected: false,
    integratedOrLowMemory: true,
  };

  const diskReject = evaluateWorkloadResources({
    request: { id: 'r1', kind: 'blender', priority: 'normal' },
    activeWorkloads: [],
    snapshot: { ...lowMemSnap, freeMemoryMb: 4096 },
  });
  assert.equal(diskReject.allowed, false);
  assert.equal(diskReject.action, 'reject');

  const ramPostpone = evaluateWorkloadResources({
    request: { id: 'r2', kind: 'ffmpeg', priority: 'normal' },
    activeWorkloads: [],
    snapshot: { ...lowMemSnap, diskFreeMb: 10_000 },
  });
  assert.equal(ramPostpone.allowed, false);
  assert.equal(ramPostpone.action, 'postpone');

  const serialized = evaluateWorkloadResources({
    request: { id: 'r3', kind: 'blender', priority: 'normal' },
    activeWorkloads: [{ id: 'a1', kind: 'ffmpeg', priority: 'normal' }],
  });
  assert.equal(serialized.allowed, false);
  assert.equal(serialized.action, 'queue_behind_heavy');

  const sorted = sortWorkloadsByPriority([
    { id: 'l', kind: 'light', priority: 'low' },
    { id: 'h', kind: 'blender', priority: 'high' },
    { id: 'n', kind: 'test', priority: 'normal' },
  ]);
  assert.deepEqual(sorted.map((s) => s.id), ['h', 'n', 'l']);
});

test('Phase 15: Provider reliability separates ping from execution and only uses configured fallbacks', () => {
  const now = Date.now();
  const pingOk = recordProviderOutcome(undefined, {
    providerId: 'gemini',
    configured: true,
    ok: true,
    latencyMs: 120,
    now,
  });
  assert.equal(pingOk.connectivity, 'connected');
  assert.equal(pingOk.lastExecutionSucceeded, undefined); // ping != execution!

  const rateLimited = recordProviderOutcome(pingOk, {
    providerId: 'gemini',
    configured: true,
    ok: false,
    httpStatus: 429,
    error: 'Rate limit exceeded',
    now,
  });
  assert.equal(rateLimited.connectivity, 'degraded');
  assert.ok((rateLimited.rateLimitUntil ?? 0) > now);

  const fallback = selectConfiguredFallbackProvider({
    preferredProviderId: 'gemini',
    configuredFallbackIds: ['openai', 'openrouter'],
    healthById: {
      gemini: rateLimited,
      openai: {
        providerId: 'openai',
        configured: false, // unconfigured -> MUST skip!
        authState: 'unconfigured',
        connectivity: 'unknown',
        consecutiveFailures: 0,
        lastCheckedAt: 0,
        history: [],
      },
      openrouter: {
        providerId: 'openrouter',
        configured: true,
        authState: 'authenticated',
        connectivity: 'connected',
        consecutiveFailures: 0,
        lastCheckedAt: now,
        history: [],
      },
    },
    now,
  });
  assert.equal(fallback.usedFallback, true);
  assert.equal(fallback.providerId, 'openrouter');

  assert.equal(validateProviderTextResponse('<html>502 Bad Gateway</html>').ok, false);
  assert.equal(validateProviderTextResponse('').ok, false);
  assert.equal(validateProviderTextResponse('valid answer').ok, true);
  assert.ok(computeRetryBackoffMs(3) > computeRetryBackoffMs(1));
});

test('Phase 15: Diagnostics report scrubbing, Verification Registry upgrade (Phases 9–15), and shared runtime parity', () => {
  resetUnifiedRuntimeForTests();
  const corr = createCorrelationId('rt');
  const enq = enqueueDurableJob([], {
    id: 'rt_job_1',
    correlationId: corr,
    ownerDeviceId: 'dev_test',
    executionMode: 'claude-code',
    kind: 'operator_task',
    title: 'Shared runtime job',
  });
  const running = claimDurableJob(enq.queue, 'rt_job_1', 'dev_test', Date.now() - 500_000, 1000).queue[0];
  upsertQueueJobInRuntime(running, false);
  setActiveCorrelationIdInRuntime(corr);
  recordProviderHealthOutcomeInRuntime({
    providerId: 'gemini',
    configured: true,
    ok: true,
    executionCompleted: true,
  });

  const recovered = recoverInterruptedJobsInRuntime(false);
  assert.deepEqual(recovered, ['rt_job_1']);

  const snap = getUnifiedRuntimeSnapshot();
  const readiness = getUnifiedReadinessSummary(snap);
  assert.equal(readiness.queueRecoveryRequiredCount, 1);
  assert.equal(snap.activeCorrelationId, corr);

  const registry = getFinalVerificationRegistry();
  assert.ok(registry.length >= 8);
  assert.ok(getPendingVerificationCount() >= 7);
  assert.equal(registry.find((r) => r.id === 'ver_p10_windows_tools')?.status, 'reported_passed');
  assert.equal(registry.find((r) => r.id === 'ver_p15_reliability_live')?.status, 'pending');
  for (const item of registry) {
    assert.ok(item.verificationLayer);
    assert.ok(item.lastUpdatedAt);
  }

  const health = evaluateSystemHealth({
    authSignedIn: false,
    cloudDbConfigured: true,
    providersConfiguredCount: 1,
    providersConnectedCount: 1,
    bridgeConnected: false,
    localToolsDiscoveredCount: 0,
    localToolsAvailableCount: 0,
    mcpTotalCount: 0,
    mcpTrustedConnectedCount: 0,
    pluginsInstalledCount: 0,
    pluginsActiveCount: 0,
    executionEngineReady: true,
    pipelineRunsCount: 0,
    memoryEntryCount: 0,
    memoryStorageOk: true,
    projectsCount: 0,
    projectStorageOk: true,
    operatorPlansCount: 0,
    operatorActiveCount: 0,
    operatorPendingApprovals: 0,
  });
  setSystemHealthSnapshotInRuntime(health);

  const report = buildDiagnosticsReport({
    health,
    providers: [
      {
        providerId: 'gemini',
        configured: true,
        authState: 'authenticated',
        connectivity: 'connected',
        consecutiveFailures: 0,
        lastCheckedAt: Date.now(),
        lastError: 'leak test AIzaSyFakeKeyValue1234567890abcdef',
        history: [],
      },
    ],
    queue: snap.executionQueue,
    recentTraces: [],
    storageIntegrity: runDataIntegrityCheck({}),
    syncStatus: {
      online: true,
      pendingOfflineWrites: 0,
      conflictCount: 0,
      dedupedEvents: 0,
      consecutiveFailures: 0,
    },
    security: {
      authSignedIn: false,
      vaultConfigured: false,
      trustedMcpCount: 0,
      untrustedMcpBlocked: 0,
      trustedPluginCount: 0,
      untrustedPluginBlocked: 0,
      secretRedactionActive: true,
      permissionEngineEnforced: true,
      recoveryBypassAllowed: false,
      warnings: [],
    },
    verificationRegistry: registry,
  });
  assert.ok(!JSON.stringify(report).includes('AIzaSyFakeKeyValue1234567890abcdef'));
  assert.ok(report.verificationSummary.pending >= 7);
  assert.equal(report.verificationSummary.reportedPassed, 1);
  assert.equal(report.security.recoveryBypassAllowed, false);
});
