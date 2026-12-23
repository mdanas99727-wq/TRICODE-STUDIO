import test from 'node:test';
import assert from 'node:assert/strict';

import {
  analyzeFailureAndPlanRecovery,
  applyApprovalDecision,
  buildOperatorPlan,
  evaluateOperatorTaskPermission,
  executeOperatorPlan,
  getFinalVerificationRegistry,
  getPendingVerificationCount,
  inferDomainIdForObjective,
  replanRemainingTasks,
  routeCapabilitiesForObjective,
  selectProviderForRole,
  SPECIALIST_AGENT_ROLES,
  understandObjective,
  validateTaskEvidence,
  type OperatorEvidenceRecord,
  type ProviderCandidateInfo,
} from '../src/lib/operator/index.js';
import { createUniversalProject } from '../src/lib/projects/projectEngine.js';
import { getDomainPackById } from '../src/lib/projects/domainPacks.js';
import {
  buildUnifiedOrchestratorContext,
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  resetUnifiedRuntimeForTests,
  resolveOperatorApprovalInRuntime,
  setOperatorAutonomyProfileInRuntime,
  upsertOperatorPlanInRuntime,
} from '../src/lib/extensions/unifiedRuntime.js';
import { buildDisconnectedToolRegistry } from '../src/lib/local/index.js';

const MOCK_PROVIDERS: ProviderCandidateInfo[] = [
  {
    providerId: 'gemini',
    model: 'gemini-2.5-pro',
    configured: true,
    connected: true,
    contextLimit: 1_000_000,
    capabilities: ['planning', 'coding', 'reasoning', 'analysis'],
  },
  {
    providerId: 'claude',
    model: 'claude-sonnet-4',
    configured: false,
    connected: false,
    contextLimit: 200_000,
    capabilities: ['planning', 'coding', 'reasoning'],
  },
];

test('Phase 14: domain detection spans all representative project types', () => {
  assert.equal(inferDomainIdForObjective('Build a complete portfolio website'), 'web-app-dev');
  assert.equal(inferDomainIdForObjective('Develop an Android application in Kotlin'), 'software-dev');
  assert.equal(inferDomainIdForObjective('Create a promotional video with FFmpeg'), 'video-film');
  assert.equal(inferDomainIdForObjective('Produce the next LTON anime episode'), 'anime-production');
  assert.equal(inferDomainIdForObjective('Create a 3D environment in Blender'), 'design-2d-3d');
  assert.equal(inferDomainIdForObjective('Design a brand identity and typography system'), 'graphic-design');
  assert.equal(inferDomainIdForObjective('Research a technical subject with citations'), 'research-docs');
  assert.equal(inferDomainIdForObjective('Analyze a quarterly CSV dataset'), 'data-analysis');
  assert.equal(inferDomainIdForObjective('Develop an automation workflow with MCP agents'), 'ai-automation');
  assert.equal(inferDomainIdForObjective('Prepare business marketing strategy documentation'), 'business-marketing');
});

test('Phase 14: provider-backed objective understanding + deterministic fallback', async () => {
  const proj = createUniversalProject({ name: 'Atlas Web', domainId: 'web-app-dev', code: 'ATW' });

  // 1. AI-backed path with valid JSON
  const aiRes = await understandObjective({
    objective: 'Build responsive landing page for ATW',
    projects: [proj],
    customDomainPacks: [],
    localTools: buildDisconnectedToolRegistry(),
    bridgeConnected: false,
    providers: MOCK_PROVIDERS,
    aiResponder: async () =>
      JSON.stringify({
        actualGoal: 'Build and verify responsive landing page for Atlas Web',
        deliverables: ['Responsive React landing page', 'Build & accessibility report'],
        constraints: ['Mobile-first layout', 'Zero console errors'],
        confirmedRequirements: ['Target project Atlas Web (ATW)'],
        assumptions: ['Uses Vite + Tailwind'],
        completionCriteria: ['npm run build passes', 'Desktop & mobile snapshots clean'],
        essentialQuestions: [],
      }),
  });
  assert.equal(aiRes.mode, 'ai_provider');
  assert.equal(aiRes.providerUsed, 'gemini');
  assert.equal(aiRes.projectId, proj.id);
  assert.equal(aiRes.domainId, 'web-app-dev');
  assert.equal(aiRes.confidence, 'high');
  assert.deepEqual(aiRes.assumptions, ['Uses Vite + Tailwind']);

  // 2. Fallback when AI throws error
  const fbRes = await understandObjective({
    objective: 'Create a video',
    projects: [],
    localTools: buildDisconnectedToolRegistry(),
    bridgeConnected: false,
    providers: MOCK_PROVIDERS,
    aiResponder: async () => {
      throw new Error('429 rate limit exceeded');
    },
  });
  assert.equal(fbRes.mode, 'deterministic_fallback');
  assert.match(fbRes.fallbackReason || '', /429/);
  assert.ok(fbRes.essentialQuestions.length >= 1);
  assert.ok(fbRes.missingDependencies.includes('ffmpeg'));
  assert.ok(fbRes.missingDependencies.includes('ffprobe'));

  // 3. Never claims unconfigured provider is available
  assert.equal(selectProviderForRole([{ ...MOCK_PROVIDERS[1] }], 'planning'), undefined);
});

test('Phase 14: capability routing skips untrusted MCP/plugins and unavailable local tools', () => {
  const pack = getDomainPackById('video-film');
  const routing = routeCapabilitiesForObjective({
    objective: 'Transcode and verify demo video',
    domainPack: pack,
    skills: [],
    agents: [],
    commands: [
      {
        id: 'cmd_user_only',
        command: '/demo',
        name: 'demo',
        description: 'User only',
        scope: 'user',
        sourcePath: '/demo.md',
        body: '',
        enabled: true,
        disableModelInvocation: true,
        rawFrontmatter: {},
        unknownKeys: {},
      },
    ],
    mcpServers: [
      {
        id: 'mcp_untrusted',
        name: 'sketchy',
        transport: 'stdio',
        scope: 'project',
        enabled: true,
        trusted: false,
        status: 'connected',
        envVarNames: [],
        source: 'manual',
        tools: [{ name: 'run', qualifiedName: 'mcp__sketchy__run', serverId: 'mcp_untrusted', serverName: 'sketchy', description: 'run', inputSchema: {} }],
        resources: [],
        prompts: [],
      },
      {
        id: 'mcp_trusted',
        name: 'media',
        transport: 'http',
        scope: 'project',
        enabled: true,
        trusted: true,
        status: 'connected',
        envVarNames: [],
        source: 'manual',
        tools: [{ name: 'probe', qualifiedName: 'mcp__media__probe', serverId: 'mcp_trusted', serverName: 'media', description: 'probe', inputSchema: {} }],
        resources: [],
        prompts: [],
      },
    ],
    plugins: [
      {
        id: 'pl_untrusted',
        name: 'rogue-plugin',
        version: '1.0.0',
        scope: 'user',
        installed: true,
        trusted: false,
        enabled: true,
        active: true,
        compatStatus: 'compatible',
        lifecycleStatus: 'untrusted',
        hasSkills: false,
        hasAgents: false,
        hasCommands: false,
        hasHooks: false,
        hasMcp: false,
        skillCount: 0,
        agentCount: 0,
        commandCount: 0,
        hookCount: 0,
        mcpCount: 0,
      },
    ],
    localTools: buildDisconnectedToolRegistry(),
    bridgeConnected: false,
    providers: MOCK_PROVIDERS,
  });

  assert.equal(SPECIALIST_AGENT_ROLES.length, 12);
  assert.deepEqual(routing.selectedMcpTools, ['mcp__media__probe']);
  assert.equal(routing.selectedPlugins.length, 0);
  assert.equal(routing.selectedLocalTools.length, 0);
  assert.equal(routing.selectedCommands.length, 0);
  assert.ok(routing.skippedUnavailable.some((s) => s.kind === 'mcp' && s.name === 'sketchy'));
  assert.ok(routing.skippedUnavailable.some((s) => s.kind === 'plugin' && s.name === 'rogue-plugin'));
  assert.ok(routing.skippedUnavailable.some((s) => s.kind === 'local_tool' && s.name === 'ffmpeg'));
  assert.ok(routing.skippedUnavailable.some((s) => s.kind === 'command' && s.name === '/demo'));
});

test('Phase 14: autonomy profiles enforce central permission gates (no bypass)', () => {
  // planning_only blocks edit/exec/destructive
  assert.equal(evaluateOperatorTaskPermission({ profile: 'planning_only', action: 'read', taskTitle: 'Inspect' }).decision, 'allow');
  assert.equal(evaluateOperatorTaskPermission({ profile: 'planning_only', action: 'edit', taskTitle: 'Write' }).decision, 'deny');
  assert.equal(evaluateOperatorTaskPermission({ profile: 'planning_only', action: 'exec', taskTitle: 'Run' }).decision, 'deny');

  // confirm_actions asks before mutating
  assert.equal(evaluateOperatorTaskPermission({ profile: 'confirm_actions', action: 'read', taskTitle: 'Read' }).decision, 'allow');
  assert.equal(evaluateOperatorTaskPermission({ profile: 'confirm_actions', action: 'edit', taskTitle: 'Edit' }).decision, 'ask');

  // trusted_workspace allows ordinary edit/exec inside trusted root, STILL guards dangerous actions
  assert.equal(evaluateOperatorTaskPermission({ profile: 'trusted_workspace', action: 'edit', taskTitle: 'Edit', trustedWorkspaceRoot: true }).decision, 'allow');
  assert.equal(evaluateOperatorTaskPermission({ profile: 'trusted_workspace', action: 'exec', taskTitle: 'Build', trustedWorkspaceRoot: true }).decision, 'allow');
  assert.equal(evaluateOperatorTaskPermission({ profile: 'trusted_workspace', action: 'destructive', taskTitle: 'Delete all', trustedWorkspaceRoot: true }).decision, 'ask');
  assert.equal(evaluateOperatorTaskPermission({ profile: 'trusted_workspace', action: 'external_publish', taskTitle: 'Publish prod', trustedWorkspaceRoot: true }).decision, 'ask');
  assert.equal(evaluateOperatorTaskPermission({ profile: 'trusted_workspace', action: 'credential', taskTitle: 'Read API key', trustedWorkspaceRoot: true }).decision, 'deny');
  assert.equal(evaluateOperatorTaskPermission({ profile: 'trusted_workspace', action: 'outside_root', taskTitle: 'Escape root', trustedWorkspaceRoot: true }).decision, 'deny');
  assert.equal(evaluateOperatorTaskPermission({ profile: 'trusted_workspace', action: 'exec', taskTitle: 'Force push', commandText: 'git push --force', trustedWorkspaceRoot: true }).decision, 'ask');
});

test('Phase 14: real execution loop supports parallel waves, checkpoints, approvals, recovery, and evidence checks', async () => {
  const plan = await buildOperatorPlan({
    objective: 'Research distributed cache designs and write brief',
    autonomyProfile: 'trusted_workspace',
    origin: 'auto-cli',
    projects: [],
    skills: [],
    agents: [],
    commands: [],
    mcpServers: [],
    plugins: [],
    localTools: buildDisconnectedToolRegistry(),
    bridgeConnected: false,
    trustedWorkspaceRoot: true,
    providers: MOCK_PROVIDERS,
  });

  // Verify parallelSafe branch exists
  assert.ok(plan.tasks.some((t) => t.executionMode === 'parallel' && t.parallelSafe));

  // First run: fail one task with a retryable provider error to verify adaptive recovery
  let failedOnce = false;
  const completedOrder: string[] = [];
  const ran = await executeOperatorPlan({
    plan,
    hasAlternateProvider: true,
    executor: async ({ task }) => {
      completedOrder.push(task.id);
      if (!failedOnce && task.stageIndex === 1) {
        failedOnce = true;
        return { ok: false, error: '429 rate limit exceeded', retryable: true };
      }
      const reqKind = task.validationCriteria[0].requiredKind;
      const ev: OperatorEvidenceRecord[] = [
        { id: `e_${task.id}`, kind: reqKind, label: 'Verified', detail: 'ok', verified: true, timestamp: Date.now() },
      ];
      return {
        ok: true,
        output: `Done: ${task.title}`,
        evidence: ev,
        artifacts: [{ label: `${task.id}.md`, kind: 'report', verified: true }],
        providerUsed: 'gemini',
        modelUsed: 'gemini-2.5-pro',
      };
    },
  });

  assert.equal(ran.status, 'completed');
  assert.ok(ran.checkpoints.length >= 2);
  assert.ok(ran.recoveryEvents.length >= 1);
  assert.equal(ran.recoveryEvents[0].bypassedPermissions, false);
  assert.equal(ran.recoveryEvents[0].failureKind, 'provider_failure');
  assert.ok(ran.deliverableReport && ran.deliverableReport.completedTasks === ran.tasks.length);
  assert.ok(ran.artifacts.length >= ran.tasks.length);

  // Evidence check rejects fake completion (missing required build_passed evidence)
  const fakeTask = {
    ...plan.tasks[0],
    validationCriteria: [{ id: 'vc1', label: 'Build passed', requiredKind: 'build_passed' as const, required: true }],
  };
  const invalidCheck = validateTaskEvidence(fakeTask, [
    { id: 'ev_text', kind: 'ai_analysis', label: 'AI prose', detail: 'looks good', verified: true, timestamp: Date.now() },
  ]);
  assert.equal(invalidCheck.passed, false);
  assert.equal(invalidCheck.missing.length, 1);

  // Approval gate pauses confirm_actions plans and resumes after approval
  const confirmPlan = await buildOperatorPlan({
    objective: 'Build and publish a portfolio website',
    autonomyProfile: 'confirm_actions',
    origin: 'terminal',
    projects: [],
    skills: [],
    agents: [],
    commands: [],
    mcpServers: [],
    plugins: [],
    localTools: buildDisconnectedToolRegistry(),
    bridgeConnected: false,
    providers: MOCK_PROVIDERS,
  });
  assert.ok(confirmPlan.approvalRequests.length > 0);
  const firstApr = confirmPlan.approvalRequests[0];
  const approved = applyApprovalDecision(confirmPlan, firstApr.id, true, 'Proceed');
  assert.equal(approved.approvalRequests.find((a) => a.id === firstApr.id)?.status, 'approved');

  // Replan preserves completed checkpoints
  const replanned = replanRemainingTasks(ran, 'Scope update', [
    { ...plan.tasks[0], id: 'new_task_1', status: 'planned', checkpointSaved: false },
  ]);
  assert.ok(replanned.tasks.some((t) => t.checkpointSaved));
  assert.ok(replanned.tasks.some((t) => t.id === 'new_task_1'));
});

test('Phase 14: adaptive recovery handles bridge disconnect & missing executable without bypassing permissions', () => {
  const dummyTask = {
    id: 't1',
    title: 'Render shot',
    description: 'Blender render',
    stageIndex: 0,
    specialistRole: 'animator' as const,
    agentName: 'blender_td',
    executionMode: 'sequential' as const,
    parallelSafe: false,
    dependsOn: [],
    requiredSkills: [],
    requiredTools: ['blender'],
    requiredMcpTools: [],
    inputs: [],
    outputs: [],
    permissionAction: 'exec' as const,
    permissionDecision: 'allow' as const,
    permissionReason: 'ok',
    requiresApproval: false,
    validationCriteria: [],
    estimatedResources: { cpuLevel: 'high' as const, gpuRecommended: true },
    recoveryStrategy: 'Fallback CPU',
    status: 'failed' as const,
    attemptCount: 1,
    maxRetries: 1,
    evidence: [],
    checkpointSaved: false,
  };

  const bridgeRec = analyzeFailureAndPlanRecovery({
    task: dummyTask,
    errorMessage: 'Companion Bridge disconnected unexpectedly',
    preservedCheckpointIds: ['chk_1'],
  });
  assert.equal(bridgeRec.failureKind, 'bridge_disconnected');
  assert.equal(bridgeRec.bypassedPermissions, false);
  assert.deepEqual(bridgeRec.preservedCheckpointIds, ['chk_1']);

  const exeRec = analyzeFailureAndPlanRecovery({
    task: dummyTask,
    errorMessage: 'ENOENT executable blender not found',
    preservedCheckpointIds: [],
  });
  assert.equal(exeRec.failureKind, 'missing_executable');
  assert.equal(exeRec.bypassedPermissions, false);
});

test('Phase 14: Terminal & Automatic CLI share unified runtime state + Final Verification Registry preserved', async () => {
  resetUnifiedRuntimeForTests();
  setOperatorAutonomyProfileInRuntime('trusted_workspace', false);

  const projA = createUniversalProject({ name: 'Project Alpha', domainId: 'software-dev', code: 'ALP' });
  const projB = createUniversalProject({ name: 'Project Beta', domainId: 'research-docs', code: 'BET' });

  const plan = await buildOperatorPlan({
    objective: 'Refactor authentication module for ALP',
    autonomyProfile: 'confirm_actions',
    origin: 'terminal',
    projects: [projA, projB],
    activeProjectId: projA.id,
    skills: [],
    agents: [],
    commands: [],
    mcpServers: [],
    plugins: [],
    localTools: buildDisconnectedToolRegistry(),
    bridgeConnected: false,
    providers: MOCK_PROVIDERS,
  });

  // Strict project isolation: matched ALP, never BET
  assert.equal(plan.projectId, projA.id);
  assert.notEqual(plan.projectId, projB.id);

  // Saved from Terminal origin -> immediately visible to Automatic CLI & context assembler
  upsertOperatorPlanInRuntime(plan, false);
  const snap = getUnifiedRuntimeSnapshot();
  assert.equal(snap.operatorPlans.length, 1);
  assert.equal(snap.activeOperatorPlanId, plan.id);
  assert.equal(snap.operatorAutonomyProfile, 'trusted_workspace');

  const readiness = getUnifiedReadinessSummary(snap);
  assert.equal(readiness.operatorPlansCount, 1);
  assert.ok(readiness.operatorPendingApprovals > 0);

  const ctx = buildUnifiedOrchestratorContext({
    goal: 'Continue ALP refactor',
    origin: 'auto-cli',
    recordTrace: false,
  });
  assert.match(ctx.contextText, /Universal AI Operator/);
  assert.match(ctx.contextText, /Refactor authentication module for ALP/);

  // Approve via shared runtime helper
  const aprId = plan.approvalRequests[0].id;
  const updated = resolveOperatorApprovalInRuntime(plan.id, aprId, true, 'ok', false);
  assert.equal(updated?.approvalRequests.find((a) => a.id === aprId)?.status, 'approved');

  // Final Verification Registry preserves Phases 9–14 accurately
  const reg = getFinalVerificationRegistry();
  assert.ok(reg.length >= 7);
  assert.ok(getPendingVerificationCount() >= 6);
  assert.equal(reg.find((r) => r.id === 'ver_p10_windows_tools')?.status, 'reported_passed');
  assert.equal(reg.find((r) => r.id === 'ver_p9_vault_roundtrip')?.status, 'pending');
  assert.equal(reg.find((r) => r.id === 'ver_p11_windows_pipeline')?.status, 'pending');
  assert.equal(reg.find((r) => r.id === 'ver_p12_lton_assets')?.status, 'pending');
  assert.equal(reg.find((r) => r.id === 'ver_p13_multidevice_sync')?.status, 'pending');
  assert.equal(reg.find((r) => r.id === 'ver_p14_autonomous_operator')?.status, 'pending');
});
