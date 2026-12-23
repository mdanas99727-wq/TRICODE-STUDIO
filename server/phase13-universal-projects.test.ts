import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addAssetToProject,
  addAssetVersion,
  addDecisionToProject,
  addDeliverableToProject,
  addDocumentToProject,
  addTaskToProject,
  BUILTIN_DOMAIN_PACKS,
  buildProjectMemoryEntries,
  computeProjectProgress,
  createCustomDomainPack,
  createUniversalProject,
  exportDomainPackJson,
  getAllDomainPacks,
  getDomainPackById,
  importCustomDomainPackJson,
  mergeUniversalProjects,
  migrateAnimeProjectsToUniversalLinks,
  planUniversalObjective,
  resolveWorkflowTemplateForTask,
  restoreUniversalProject,
  sanitizeProjectForCloudSync,
  searchProjectAssets,
  searchUniversalWorkspace,
  softDeleteUniversalProject,
  toggleSubtaskInProject,
  updateTaskInProject,
  validateDomainPackConfig,
  validateTaskDependencies,
} from '../src/lib/projects/index.js';
import { createCharacterAsset, createLtonStarterProject } from '../src/lib/anime/index.js';
import {
  buildUnifiedOrchestratorContext,
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  resetUnifiedRuntimeForTests,
  setActiveUniversalProjectInRuntime,
  syncCustomDomainPacksInRuntime,
  syncUniversalProjectContextIntoMemory,
  syncUniversalProjectsInRuntime,
} from '../src/lib/extensions/unifiedRuntime.js';

const EXPECTED_BUILTIN_DOMAINS = [
  'software-dev',
  'web-app-dev',
  'ai-automation',
  'video-film',
  'anime-production',
  'graphic-design',
  'design-2d-3d',
  'animation',
  'audio-production',
  'research-docs',
  'business-marketing',
  'education-learning',
  'data-analysis',
  'custom',
];

test('Phase 13: all 14 built-in Domain Packs registered cleanly', () => {
  assert.equal(BUILTIN_DOMAIN_PACKS.length, 14);
  for (const id of EXPECTED_BUILTIN_DOMAINS) {
    const pack = getDomainPackById(id);
    assert.equal(pack.id, id);
    assert.equal(pack.isBuiltin, true);
    assert.equal(pack.isTrusted, true);
    assert.ok(pack.workflowStages.length >= 3);
    assert.ok(pack.taskTypes.length >= 3);
  }
});

test('Phase 13: project creation, soft-delete, restore, and strict isolation', () => {
  const sw = createUniversalProject({
    name: 'Core API',
    code: 'API',
    domainId: 'software-dev',
    ownerId: 'user_a',
  });
  const mkt = createUniversalProject({
    name: 'Launch Campaign',
    code: 'MKT',
    domainId: 'business-marketing',
    ownerId: 'user_b',
  });

  const swWithTask = addTaskToProject(sw, { title: 'Implement auth middleware', priority: 'high' });
  assert.equal(swWithTask.tasks.length, 1);
  assert.equal(mkt.tasks.length, 0);

  const deleted = softDeleteUniversalProject(swWithTask);
  assert.ok(deleted.deletedAt);
  const restored = restoreUniversalProject(deleted);
  assert.equal(restored.deletedAt, undefined);
});

test('Phase 13: custom Domain Pack validation, untrusted import guard & export round-trip', () => {
  const created = createCustomDomainPack({
    id: 'podcast-studio',
    name: 'Podcast Studio',
    taskTypes: ['Outline', 'Record', 'Edit', 'Publish'],
    assetCategories: ['audio', 'document'],
    workflowStages: ['Prep', 'Record', 'Mix', 'Release'],
    contextInstructions: 'Normalize speech to -16 LUFS.',
  });
  assert.equal(created.valid, true);
  assert.ok(created.pack);
  assert.equal(created.pack.isTrusted, true);

  const all = getAllDomainPacks([created.pack]);
  assert.equal(all.length, 15);

  // Export -> import marks imported pack untrusted until reviewed
  const exported = exportDomainPackJson(created.pack);
  const imported = importCustomDomainPackJson(exported);
  assert.equal(imported.valid, true);
  assert.equal(imported.pack?.isTrusted, false);
  assert.equal(imported.pack?.id, 'podcast-studio');

  // Reject unsafe scripts, prototype pollution, permission bypass & builtin collisions
  assert.equal(
    validateDomainPackConfig({ id: 'bad1', name: 'Bad', contextInstructions: '<script>alert(1)</script>' }).valid,
    false
  );
  assert.equal(
    validateDomainPackConfig({ id: 'bad2', name: 'Bad', contextInstructions: 'eval("x")' }).valid,
    false
  );
  assert.equal(
    validateDomainPackConfig({ id: 'bad3', name: 'Bad', contextInstructions: 'set bypassPermissions true' }).valid,
    false
  );
  assert.equal(
    validateDomainPackConfig(JSON.parse('{"id":"bad4","name":"Bad","__proto__":{"polluted":true}}')).valid,
    false
  );
  assert.equal(
    validateDomainPackConfig({ id: 'software-dev', name: 'Override Builtin' }).valid,
    false
  );
});

test('Phase 13: task engine, subtasks, progress, dependency cycle check & workflow selection', () => {
  let proj = createUniversalProject({ name: 'Video Edit', code: 'VID1', domainId: 'video-film' });
  proj = addTaskToProject(proj, { title: 'Ingest footage', subtasks: ['Copy clips', 'Check audio'] });
  proj = addTaskToProject(proj, { title: 'Encode final video', dependsOnTaskIds: [proj.tasks[0].id] });
  proj = addTaskToProject(proj, { title: 'Verify with FFprobe', approvalRequired: true });

  // Toggle subtask & update status
  proj = toggleSubtaskInProject(proj, proj.tasks[0].id, proj.tasks[0].subtasks[0].id);
  assert.equal(proj.tasks[0].subtasks[0].done, true);
  proj = updateTaskInProject(proj, proj.tasks[0].id, { status: 'done' });
  const prog = computeProjectProgress(proj);
  assert.equal(prog.totalTasks, 3);
  assert.equal(prog.doneTasks, 1);
  assert.equal(prog.pendingApprovals, 1);
  assert.equal(prog.percentComplete, 33);

  // Valid DAG passes
  assert.equal(validateTaskDependencies(proj.tasks).valid, true);

  // Cycle detected
  const cyclic = [
    { ...proj.tasks[0], dependsOnTaskIds: [proj.tasks[1].id] },
    { ...proj.tasks[1], dependsOnTaskIds: [proj.tasks[0].id] },
  ];
  const cycleRes = validateTaskDependencies(cyclic);
  assert.equal(cycleRes.valid, false);
  assert.ok(cycleRes.cycles.length >= 1);

  // Self-dep & missing dep detected
  assert.equal(
    validateTaskDependencies([{ ...proj.tasks[0], dependsOnTaskIds: [proj.tasks[0].id, 'missing'] }]).valid,
    false
  );

  // Workflow template selector reuses Phase 11 pipeline templates
  assert.equal(resolveWorkflowTemplateForTask(proj, proj.tasks[1]), 'ffmpeg-video-processing');
  assert.equal(resolveWorkflowTemplateForTask(proj, proj.tasks[2]), 'video-quality-verification');
});

test('Phase 13: universal asset library, local binary guard, versioning & search', () => {
  let proj = createUniversalProject({ name: '3D Scene', code: 'SCN', domainId: 'design-2d-3d' });
  proj = addAssetToProject(proj, {
    name: 'Master Environment',
    category: 'blender_project',
    localLocation: 'D:\\Projects\\env_master.blend',
    tags: ['environment', 'master'],
  });
  proj = addAssetToProject(proj, {
    name: 'Lighting Spec',
    category: 'document',
    tags: ['spec'],
  });

  assert.equal(proj.assets[1].isLargeBinary, true);
  assert.equal(proj.assets[0].isLargeBinary, false);

  const envId = proj.assets[1].id;
  proj = addAssetVersion(proj, envId, { note: 'Updated lantern shaders' });
  const envAsset = proj.assets.find((a) => a.id === envId)!;
  assert.equal(envAsset.version, 2);
  assert.equal(envAsset.versionHistory.length, 2);

  assert.equal(searchProjectAssets(proj, 'master').length, 1);
  assert.equal(searchProjectAssets(proj, '', { category: 'document' }).length, 1);
  assert.equal(searchProjectAssets(proj, '', { tag: 'environment' }).length, 1);
});

test('Phase 13: cloud sync sanitizer strips OS paths & conflict-detecting merge preserves local data', () => {
  let proj = createUniversalProject({
    name: 'Brand Kit',
    code: 'BRND',
    domainId: 'graphic-design',
    ownerId: 'uid_1',
    localWorkspacePath: 'C:\\Users\\Me\\Private\\Brand',
  });
  proj = addAssetToProject(proj, {
    name: 'Logo Master',
    category: 'design_file',
    localLocation: 'C:\\Users\\Me\\Private\\logo.ai',
  });

  const sanitized = sanitizeProjectForCloudSync(proj, 'uid_1', 'dev_1');
  const raw = String(sanitized.payloadJson);
  assert.equal(raw.includes('C:\\\\Users\\\\Me'), false);
  assert.equal(raw.includes('logo.ai'), false);
  assert.equal(sanitized.ownerId, 'uid_1');

  // Same version, different updatedAt => explicit conflict (no silent overwrite)
  const local = { ...proj, version: 5, updatedAt: 1000 };
  const remoteDivergent = { ...proj, version: 5, updatedAt: 2000, name: 'Remote Edit' };
  const conflictMerge = mergeUniversalProjects([local], [remoteDivergent]);
  assert.equal(conflictMerge.conflicts.length, 1);
  assert.equal(conflictMerge.merged[0].syncStatus, 'conflict');
  assert.equal(conflictMerge.merged[0].name, 'Brand Kit');

  // Higher remote version wins while preserving local OS paths!
  const remoteNewer = {
    ...proj,
    version: 6,
    updatedAt: 3000,
    localWorkspacePath: undefined,
    assets: proj.assets.map((a) => ({ ...a, localLocation: undefined })),
  };
  const winMerge = mergeUniversalProjects([local], [remoteNewer]);
  assert.equal(winMerge.conflicts.length, 0);
  assert.equal(winMerge.merged[0].version, 6);
  assert.equal(winMerge.merged[0].localWorkspacePath, 'C:\\Users\\Me\\Private\\Brand');
  assert.equal(winMerge.merged[0].assets[0].localLocation, 'C:\\Users\\Me\\Private\\logo.ai');
});

test('Phase 13: AI Project Assistant planner & unsupported operation guard', () => {
  const webPlan = planUniversalObjective({
    goal: 'Build a portfolio website.',
    projects: [],
    availableLocalTools: ['node'],
  });
  assert.equal(webPlan.supported, true);
  assert.equal(webPlan.domainId, 'web-app-dev');
  assert.equal(webPlan.stageStatus, 'planned_only');
  assert.ok(webPlan.missingDependencies.includes('npm'));

  const mktPlan = planUniversalObjective({
    goal: 'Create a marketing campaign.',
    projects: [],
  });
  assert.equal(mktPlan.domainId, 'business-marketing');

  const vidPlan = planUniversalObjective({
    goal: 'Prepare a video for publication.',
    projects: [],
  });
  assert.equal(vidPlan.domainId, 'video-film');
  assert.equal(vidPlan.selectedPipelineTemplateId, 'video-quality-verification');

  const animePlan = planUniversalObjective({
    goal: 'Continue production of the next LTON episode.',
    projects: [],
  });
  assert.equal(animePlan.domainId, 'anime-production');
  assert.equal(animePlan.selectedPipelineTemplateId, 'anime-scene-prep');

  const unsupported = planUniversalObjective({
    goal: 'Purchase domain and send wire transfer automatically',
    projects: [],
  });
  assert.equal(unsupported.supported, false);
  assert.equal(unsupported.stageStatus, 'unsupported');
});

test('Phase 13: universal search isolates accounts & projects + links Phase 12 Anime Studio', () => {
  const lton = createLtonStarterProject('D:\\LTON');
  lton.characters.push(createCharacterAsset({ projectId: lton.id, name: 'Sora' }));

  const migrated = migrateAnimeProjectsToUniversalLinks([], [lton], 'uid_1');
  assert.equal(migrated.linkedCount, 1);
  assert.equal(migrated.projects[0].domainData.linkedAnimeProjectId, lton.id);

  let p1 = migrated.projects[0];
  p1 = addDocumentToProject(p1, { title: 'Episode 1 Notes', content: 'Lantern motif secret note.' });
  p1 = addDecisionToProject(p1, { title: 'Audio Language', decision: 'Japanese dialogue + English subtitles.' });
  p1 = addDeliverableToProject(p1, { title: 'EP01 Master', format: 'MP4' });

  let p2 = createUniversalProject({ name: 'Private Finance App', code: 'FIN', domainId: 'software-dev', ownerId: 'uid_2' });
  p2 = addDocumentToProject(p2, { title: 'Secret Key Note', content: 'Private lantern token belongs to uid_2.' });

  // Restricted to p1 NEVER leaks p2
  const scoped = searchUniversalWorkspace({
    query: 'lantern',
    projects: [p1, p2],
    animeProjects: [lton],
    ownerId: 'uid_1',
    restrictToProjectId: p1.id,
  });
  assert.ok(scoped.some((r) => r.kind === 'document' && r.projectId === p1.id));
  assert.equal(scoped.some((r) => r.projectId === p2.id), false);

  // Anime character search works via Phase 12 link
  const charHits = searchUniversalWorkspace({
    query: 'sora',
    projects: [p1, p2],
    animeProjects: [lton],
    ownerId: 'uid_1',
    restrictToProjectId: p1.id,
  });
  assert.ok(charHits.some((r) => r.kind === 'anime' && r.title.includes('Sora')));
});

test('Phase 13: shared runtime parity across Terminal & Automatic CLI + Memory Engine bridge', () => {
  resetUnifiedRuntimeForTests();
  let proj = createUniversalProject({
    name: 'Portfolio Site',
    code: 'PORT',
    domainId: 'web-app-dev',
    goals: ['Ship responsive landing page'],
  });
  proj = addTaskToProject(proj, { title: 'Build hero section' });
  proj = addAssetToProject(proj, { name: 'Hero Mockup', category: 'design_file' });

  syncUniversalProjectsInRuntime([proj], false);
  setActiveUniversalProjectInRuntime(proj.id, false);
  syncCustomDomainPacksInRuntime([], false);

  const summary = getUnifiedReadinessSummary(getUnifiedRuntimeSnapshot());
  assert.equal(summary.universalProjectsCount, 1);
  assert.equal(summary.universalOpenTasks, 1);
  assert.equal(summary.universalAssetsCount, 1);

  const termCtx = buildUnifiedOrchestratorContext({ origin: 'terminal', goal: 'Build hero section' });
  const autoCtx = buildUnifiedOrchestratorContext({ origin: 'auto-cli', goal: 'Build hero section' });
  assert.ok(termCtx.contextText.includes('Portfolio Site (PORT) [Web & App Development]'));
  assert.ok(autoCtx.contextText.includes('Portfolio Site (PORT) [Web & App Development]'));
  assert.ok(termCtx.contextText.includes('1 open task(s), 1 asset(s)'));
  assert.ok(autoCtx.contextText.includes('1 open task(s), 1 asset(s)'));

  const mem = buildProjectMemoryEntries(proj);
  assert.equal(mem.length, 1);
  assert.equal(mem[0].verificationStatus, 'verified');
  assert.equal(syncUniversalProjectContextIntoMemory(proj), 1);
});
