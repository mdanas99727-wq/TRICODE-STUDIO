import assert from 'node:assert/strict';
import test from 'node:test';
import {
  approveAndLockCharacter,
  buildAnimeMemoryEntries,
  compareVisualAssetAgainstReference,
  createAnimeProject,
  createApprovalRequest,
  createCharacterAsset,
  createLtonStarterProject,
  createStoryBibleEntry,
  createStoryProposal,
  decideApprovalRequest,
  decideStoryProposal,
  detectContinuityIssues,
  detectStoryContradictions,
  formatSrtFromCues,
  isProtectedProductionAsset,
  parseSrtToCues,
  prepareSceneProductionPlan,
  proposeShotsFromScene,
  reorderShots,
  resolveAnimeObjectivePlan,
  retrieveApprovedReferencesForCharacter,
  sanitizeAnimeProjectForCloudSync,
  updateCharacterWithLockGuard,
  validateAnimationDependencies,
  validateDialogueAudioReadiness,
  validateShotDependencies,
  validateSubtitleSync,
} from '../src/lib/anime/index.js';
import {
  buildBlenderAnimationAuditScript,
  buildBlenderAssetAuditScript,
  buildBlenderBackupScript,
  buildBlenderLinkOrAppendScript,
} from '../src/lib/local/adapters/blenderAdapter.js';
import {
  BUILTIN_PIPELINE_TEMPLATES,
  selectPipelineTemplateForGoal,
  validatePipelineGraph,
} from '../src/lib/pipeline/index.js';
import {
  buildUnifiedOrchestratorContext,
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  resetUnifiedRuntimeForTests,
  setActiveAnimeProjectInRuntime,
  syncAnimeCanonIntoMemory,
  syncAnimeProjectsInRuntime,
} from '../src/lib/extensions/unifiedRuntime.js';

const PHASE_12_TEMPLATE_IDS = [
  'anime-character-import-validation',
  'anime-character-ref-organization',
  'anime-blender-env-prep',
  'anime-scene-prep',
  'anime-shot-production',
  'anime-character-animation',
  'anime-shot-rendering',
  'anime-dialogue-audio',
  'anime-subtitle-gen-validation',
  'anime-episode-assembly',
  'anime-episode-qa',
  'anime-final-export',
];

test('Phase 12: isolated anime projects & honest LTON starter', () => {
  const lton = createLtonStarterProject('D:\\Anime\\LTON');
  const other = createAnimeProject({ name: 'Second Show', code: 'SHW2' });

  assert.equal(lton.code, 'LTON');
  assert.equal(lton.primaryLanguage, 'ja');
  assert.equal(lton.subtitleLanguage, 'en');
  assert.equal(lton.characters.length, 0);
  assert.equal(lton.blenderAssets.length, 0);
  assert.equal(lton.audioAssets.length, 0);
  assert.equal(lton.seasons[0].episodes.length, 1);
  assert.equal(lton.seasons[0].episodes[0].scenes.length, 0);
  assert.notEqual(lton.id, other.id);

  // Project isolation: adding a character to LTON never affects other project
  const ch = createCharacterAsset({ projectId: lton.id, name: 'Ren' });
  lton.characters.push(ch);
  assert.equal(lton.characters.length, 1);
  assert.equal(other.characters.length, 0);
  assert.equal(ch.hasVerifiedRig, false);
});

test('Phase 12: character lock guard, versioning, and approved reference retrieval', () => {
  const proj = createAnimeProject({ name: 'Test Show', code: 'TST' });
  let ch = createCharacterAsset({
    projectId: proj.id,
    name: 'Akira',
    colorPalette: ['#0F172A', '#38BDF8'],
  });
  ch.references.push(
    {
      id: 'ref_draft',
      kind: 'other',
      label: 'Draft sketch',
      localPath: 'D:\\Refs\\akira_draft.png',
      approvalStatus: 'draft',
      locked: false,
      version: 1,
      addedAt: Date.now(),
    },
    {
      id: 'ref_sheet',
      kind: 'front',
      label: 'Approved turnaround',
      localPath: 'D:\\Refs\\akira_front.png',
      width: 1920,
      height: 1080,
      approvalStatus: 'approved',
      locked: true,
      version: 1,
      addedAt: Date.now(),
    }
  );

  // Editing draft character succeeds & increments version
  const draftEdit = updateCharacterWithLockGuard(ch, { role: 'Protagonist' }, { summary: 'Set lead role' });
  assert.equal(draftEdit.ok, true);
  assert.equal(draftEdit.character.version, 2);
  ch = approveAndLockCharacter(draftEdit.character);
  assert.equal(ch.locked, true);
  assert.equal(ch.approvalStatus, 'approved');

  // Silent edit on locked character must be blocked
  const blocked = updateCharacterWithLockGuard(ch, { name: 'Replaced' }, { summary: 'Silent overwrite' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.character.name, 'Akira');
  assert.ok(blocked.error && blocked.error.includes('locked'));

  // Explicit override succeeds and records version history
  const overridden = updateCharacterWithLockGuard(
    ch,
    { role: 'Lead Protagonist' },
    { summary: 'Approved unlock update', allowLockedOverride: true }
  );
  assert.equal(overridden.ok, true);
  assert.equal(overridden.character.version, ch.version + 1);
  assert.ok(overridden.character.versionHistory.length >= 4);

  const refs = retrieveApprovedReferencesForCharacter(ch, ['front']);
  assert.equal(refs.length, 1);
  assert.equal(refs[0].id, 'ref_sheet');
});

test('Phase 12: visual canon quantitative comparison (measured vs subjective_review)', () => {
  const ref = {
    id: 'ref_1',
    kind: 'front' as const,
    label: 'Canonical Front',
    localPath: 'D:\\Refs\\canon_front.png',
    width: 1920,
    height: 1080,
    approvalStatus: 'approved' as const,
    locked: true,
    version: 1,
    addedAt: Date.now(),
  };

  // Exact match
  const exact = compareVisualAssetAgainstReference({
    targetId: 'char_1',
    targetKind: 'character',
    reference: ref,
    referencePalette: ['#0F172A', '#38BDF8'],
    candidatePalette: ['#0F172A', '#38BDF8'],
    candidateWidth: 1920,
    candidateHeight: 1080,
  });
  assert.equal(exact.method, 'measured');
  assert.equal(exact.avgColorDistance, 0);
  assert.equal(exact.aspectRatioDelta, 0);
  assert.equal(exact.reviewerStatus, 'accepted');

  // Palette + aspect drift
  const drift = compareVisualAssetAgainstReference({
    targetId: 'char_1',
    targetKind: 'character',
    reference: ref,
    referencePalette: ['#0F172A', '#38BDF8'],
    candidatePalette: ['#FF0000', '#FFFF00'],
    candidateWidth: 1080,
    candidateHeight: 1080,
  });
  assert.equal(drift.method, 'measured');
  assert.ok((drift.avgColorDistance ?? 0) > 65);
  assert.ok((drift.aspectRatioDelta ?? 0) > 0.05);
  assert.equal(drift.reviewerStatus, 'pending');
  assert.equal(drift.differences.length, 2);

  // Missing palette & dimensions falls back honestly to subjective_review
  const subjective = compareVisualAssetAgainstReference({
    targetId: 'char_1',
    targetKind: 'character',
    reference: { ...ref, width: undefined, height: undefined },
    referencePalette: [],
    candidatePalette: [],
  });
  assert.equal(subjective.method, 'subjective_review');
  assert.equal(subjective.reviewerStatus, 'pending');
});

test('Phase 12: Story Bible locking, contradiction detection, and proposal workflow', () => {
  let proj = createAnimeProject({ name: 'LIGHT OF NIGHT', code: 'LTON' });
  const canon = createStoryBibleEntry({
    projectId: proj.id,
    category: 'world_history',
    title: 'Eclipse Rule',
    content: 'Lantern magic is strictly forbidden inside the silver citadel.',
    establishedFacts: ['Lantern magic is forbidden inside the silver citadel.'],
  });
  canon.approvalStatus = 'approved';
  canon.locked = true;
  proj.storyBible.push(canon);

  const check = detectStoryContradictions(
    proj.storyBible,
    'Maybe lantern magic is allowed inside the silver citadel during festivals.'
  );
  assert.ok(check.contradictions.length >= 1);
  assert.ok(check.uncertainDetails.length >= 1);

  const prop = createStoryProposal(proj, {
    targetEntryId: canon.id,
    category: 'world_history',
    title: 'Eclipse Rule',
    proposedContent: 'Lantern magic is allowed inside the silver citadel only at dawn.',
    rationale: 'Plot twist test',
  });
  proj.storyProposals.push(prop);
  assert.ok(prop.contradictions.length >= 1);

  // Rejected proposal leaves canon untouched
  const afterReject = decideStoryProposal(proj, prop.id, 'rejected');
  assert.equal(afterReject.storyBible[0].content, canon.content);
  assert.equal(afterReject.storyBible[0].version, 1);

  // Approved proposal updates canon & preserves history
  const afterApprove = decideStoryProposal(proj, prop.id, 'approved');
  assert.equal(afterApprove.storyBible[0].version, 2);
  assert.equal(afterApprove.storyBible[0].history[0].previousContent, canon.content);
  assert.ok(afterApprove.storyBible[0].content.includes('only at dawn'));
});

test('Phase 12: Continuity Engine, storyboard shots & dependency checks', () => {
  const proj = createAnimeProject({ name: 'LTON', code: 'LTON' });
  const hero = createCharacterAsset({ projectId: proj.id, name: 'Sora' });
  proj.characters.push(hero);
  proj.storyBible.push(
    createStoryBibleEntry({
      projectId: proj.id,
      category: 'plot_thread',
      title: 'Missing Lantern Key',
      content: 'Unresolved hook from Episode 1.',
    })
  );

  const scene1 = {
    id: 'sc_1',
    episodeId: 'ep_1',
    orderIndex: 0,
    title: 'Alley Confrontation',
    objective: 'Discover the sealed gate',
    location: 'Old District',
    timeOfDay: 'night',
    weather: 'rain',
    environmentNotes: 'Narrow stone alley with wet reflections.',
    actionDescription: 'Sora checks the gate.',
    characterIds: [hero.id, 'ghost_unknown_id'],
    characterOutfits: { [hero.id]: 'Blue Coat' },
    characterStates: { [hero.id]: 'deceased' },
    characterKnowledgeNotes: {},
    dialogueSummary: 'Quiet warning.',
    cameraDirection: '24mm wide',
    lightingDirection: 'Cool moonlight rim',
    requiredAssetIds: [],
    continuityNotes: '',
    shots: [],
    status: 'planned' as const,
    approvalStatus: 'approved' as const,
  };
  const scene2 = {
    ...scene1,
    id: 'sc_2',
    orderIndex: 1,
    title: 'Alley Escape',
    weather: 'clear',
    characterIds: [hero.id],
    characterOutfits: { [hero.id]: 'Red Suit' },
    characterStates: { [hero.id]: 'alive' },
  };
  proj.seasons[0].episodes.push({
    id: 'ep_1',
    seasonId: proj.seasons[0].id,
    episodeNumber: 1,
    title: 'Ep 1',
    summary: '',
    storyObjectives: [],
    locationNames: ['Old District'],
    characterIds: [hero.id],
    dialogueRequirements: '',
    targetDurationSec: 1200,
    scenes: [scene1, scene2],
    status: 'planned',
    approvalStatus: 'draft',
    updatedAt: Date.now(),
  });

  const issues = detectContinuityIssues(proj);
  assert.ok(issues.some((i) => i.title.includes('Unknown character ID')));
  assert.ok(issues.some((i) => i.title.includes('Outfit change without scene transition')));
  assert.ok(issues.some((i) => i.title.includes('Deceased character appears alive')));
  assert.ok(issues.some((i) => i.title.includes('Weather jump')));
  assert.ok(issues.some((i) => i.title.includes('Unresolved plot thread')));

  // Storyboard shot proposer, reorder & dependency validator
  const shots = proposeShotsFromScene(scene1);
  assert.equal(shots.length, 3);
  const reordered = reorderShots(shots, 0, 2);
  assert.equal(reordered[2].id, shots[0].id);
  assert.equal(reordered[0].orderIndex, 0);
  assert.equal(reordered[2].orderIndex, 2);
  assert.equal(validateShotDependencies(shots).valid, true);
  assert.equal(
    validateShotDependencies([{ ...shots[0], dependsOnShotIds: ['missing_sh'] }]).valid,
    false
  );
});

test('Phase 12: Blender adapter scripts & protected asset detection', () => {
  const audit = buildBlenderAssetAuditScript();
  assert.ok(audit.includes('TRICODE_ASSET_AUDIT'));
  assert.ok(audit.includes('armatures'));

  const linkPy = buildBlenderLinkOrAppendScript({
    sourceBlendPath: 'D:\\Assets\\Sora.blend',
    datablockType: 'Collection',
    datablockName: 'COL_Sora',
    linkMode: 'link',
    saveToPath: 'D:\\Scenes\\ep01_sc01.blend',
  });
  assert.ok(linkPy.includes('link=True'));
  assert.ok(linkPy.includes('bpy.context.scene.collection.children.link'));

  const appendPy = buildBlenderLinkOrAppendScript({
    sourceBlendPath: 'D:\\Assets\\Lantern.blend',
    datablockType: 'Object',
    datablockName: 'LanternProp',
    linkMode: 'append',
  });
  assert.ok(appendPy.includes('link=False'));

  const backupPy = buildBlenderBackupScript('D:\\Backups\\ep01_sc01_bak.blend');
  assert.ok(backupPy.includes('copy=True'));
  assert.ok(backupPy.includes('TRICODE_BACKUP_SAVED'));

  const animPy = buildBlenderAnimationAuditScript({
    requiredRigNames: ['RIG_Sora'],
    requiredActionNames: ['ACT_Walk'],
  });
  assert.ok(animPy.includes('TRICODE_ANIM_AUDIT'));
  assert.ok(animPy.includes('RIG_Sora'));

  assert.equal(isProtectedProductionAsset('D:\\LTON\\production\\master.blend'), true);
});

test('Phase 12: AI Scene Preparation is strictly planned_only & Animation validates rigs', () => {
  const proj = createLtonStarterProject('D:\\Anime\\LTON');
  const sora = createCharacterAsset({ projectId: proj.id, name: 'Sora' });
  proj.characters.push(sora);

  const scene = {
    id: 'sc_prep',
    episodeId: proj.seasons[0].episodes[0].id,
    orderIndex: 0,
    title: 'Rooftop Lantern',
    objective: 'Sora lights the lantern',
    location: 'Rooftop',
    timeOfDay: 'night',
    weather: 'clear',
    environmentNotes: 'Open rooftop with city lights below.',
    actionDescription: 'Holds lantern toward moon.',
    characterIds: [sora.id],
    characterOutfits: {},
    characterStates: {},
    characterKnowledgeNotes: {},
    dialogueSummary: '',
    cameraDirection: '35mm slow push-in',
    lightingDirection: 'Moonlight key + lantern practical',
    requiredAssetIds: ['missing_asset_1'],
    continuityNotes: '',
    shots: [],
    status: 'planned' as const,
    approvalStatus: 'approved' as const,
  };
  proj.seasons[0].episodes[0].scenes.push(scene);

  const plan = prepareSceneProductionPlan(proj, scene);
  assert.equal(plan.stageStatus, 'planned_only');
  assert.equal(plan.requiresApproval, true);
  assert.equal(plan.scriptValidated, true);
  assert.ok(plan.missingAssets.some((m) => m.includes('Rigged 3D model')));
  assert.ok(plan.missingAssets.some((m) => m.includes('missing_asset_1')));

  const shots = proposeShotsFromScene(scene);
  const animCheck = validateAnimationDependencies(proj, shots[1]);
  assert.equal(animCheck.ready, false);
  assert.ok(animCheck.missingRigs.length >= 1);
});

test('Phase 12: Japanese dialogue & English .srt round-trip, sync checks & audio honesty', () => {
  const cues = [
    { id: 'c1', index: 1, startSec: 0, endSec: 2.5, text: 'The night is quiet.', language: 'en' as const },
    { id: 'c2', index: 2, startSec: 3.0, endSec: 5.5, text: 'Hold the lantern steady.', language: 'en' as const },
  ];
  const srt = formatSrtFromCues(cues);
  assert.ok(srt.includes('00:00:00,000 --> 00:00:02,500'));
  const parsed = parseSrtToCues(srt, 'en');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].text, 'The night is quiet.');
  assert.equal(validateSubtitleSync(parsed).valid, true);

  // Overlapping and zero-duration cues fail validation
  const bad = validateSubtitleSync([
    { id: 'b1', index: 1, startSec: 2, endSec: 4, text: 'First', language: 'en' },
    { id: 'b2', index: 2, startSec: 3, endSec: 3, text: '', language: 'en' },
  ]);
  assert.equal(bad.valid, false);
  assert.ok(bad.issues.length >= 2);

  // Script-only dialogue never claims audio exists
  const proj = createAnimeProject({ name: 'LTON', code: 'LTON' });
  proj.dialogueLines.push({
    id: 'dl_1',
    episodeId: 'ep_1',
    sceneId: 'sc_1',
    orderIndex: 0,
    characterId: 'char_sora',
    japaneseText: '静かな夜だ。',
    englishSubtitle: 'The night is quiet.',
    startSec: 0,
    endSec: 2.5,
    audioGenerated: false,
  });
  const readiness = validateDialogueAudioReadiness(proj);
  assert.equal(readiness.totalLines, 1);
  assert.equal(readiness.withVerifiedAudio, 0);
  assert.deepEqual(readiness.scriptOnlyLines, ['dl_1']);
});

test('Phase 12: all 12 Anime Production Pipeline templates exist & pass DAG validation', () => {
  assert.ok(BUILTIN_PIPELINE_TEMPLATES.length >= 20);
  for (const id of PHASE_12_TEMPLATE_IDS) {
    const tpl = BUILTIN_PIPELINE_TEMPLATES.find((t) => t.id === id);
    assert.ok(tpl, `Missing Phase 12 pipeline template: ${id}`);
    const graphCheck = validatePipelineGraph(tpl.tasks);
    assert.equal(graphCheck.valid, true, `Template ${id} failed DAG check: ${graphCheck.errors.join(', ')}`);
  }

  const picked = selectPipelineTemplateForGoal(
    'Prepare the next approved LTON scene for production using its existing character references and Blender assets.'
  );
  assert.ok(picked);
  assert.equal(picked.id, 'anime-scene-prep');
});

test('Phase 12: Approval gates, Memory Engine bridge, Cloud Sync sanitizer & cross-mode runtime parity', () => {
  resetUnifiedRuntimeForTests();
  let proj = createLtonStarterProject('C:\\Private\\Anime\\LTON');
  const ch = createCharacterAsset({ projectId: proj.id, name: 'Sora' });
  ch.blenderModelPaths.push('C:\\Private\\Anime\\LTON\\rigs\\sora.blend');
  ch.references.push({
    id: 'ref_thumb',
    kind: 'front',
    label: 'Thumb',
    localPath: 'C:\\Private\\ref.png',
    thumbnailDataUrl: 'data:image/png;base64,AAAA',
    approvalStatus: 'approved',
    locked: true,
    version: 1,
    addedAt: Date.now(),
  });
  proj.characters.push(approveAndLockCharacter(ch));

  const canon = createStoryBibleEntry({
    projectId: proj.id,
    category: 'story_rule',
    title: 'Moonlight Limit',
    content: 'Lantern energy recharges only under direct moonlight.',
    establishedFacts: ['Lantern energy recharges only under moonlight.'],
  });
  canon.approvalStatus = 'approved';
  canon.locked = true;
  proj.storyBible.push(canon);

  // Add an approved scene so resolveAnimeObjectivePlan produces a planned_only scene plan
  proj.seasons[0].episodes[0].scenes.push({
    id: 'sc_lton_1',
    episodeId: proj.seasons[0].episodes[0].id,
    orderIndex: 0,
    title: 'Moonlit Gate',
    objective: 'Enter the outer ward',
    location: 'Outer Gate',
    timeOfDay: 'night',
    weather: 'clear',
    environmentNotes: 'Tall iron gate under moonlight.',
    actionDescription: 'Sora approaches the gate.',
    characterIds: [ch.id],
    characterOutfits: {},
    characterStates: {},
    characterKnowledgeNotes: {},
    dialogueSummary: '',
    cameraDirection: '24mm establishing',
    lightingDirection: 'Cool moonlight',
    requiredAssetIds: [],
    continuityNotes: '',
    shots: [],
    status: 'planned',
    approvalStatus: 'approved',
  });

  // Approval gate lifecycle
  proj = createApprovalRequest(proj, {
    category: 'scene_change',
    title: 'Approve Moonlit Gate setup',
    summary: 'Apply planned lighting & camera on working copy.',
  });
  assert.equal(proj.approvals.length, 1);
  assert.equal(proj.approvals[0].status, 'pending');

  // Sync into shared unified runtime BEFORE deciding approval to check readiness count
  syncAnimeProjectsInRuntime([proj]);
  setActiveAnimeProjectInRuntime(proj.id);
  const summary = getUnifiedReadinessSummary(getUnifiedRuntimeSnapshot());
  assert.equal(summary.animeProjectsCount, 1);
  assert.equal(summary.animeCharactersApproved, 1);
  assert.equal(summary.animePendingApprovals, 1);

  // Both Terminal & Automatic CLI read identical Anime context from unifiedRuntime
  const terminalCtx = buildUnifiedOrchestratorContext({
    origin: 'terminal',
    goal: 'Prepare the next approved LTON scene for production',
  });
  const autoCliCtx = buildUnifiedOrchestratorContext({
    origin: 'auto-cli',
    goal: 'Prepare the next approved LTON scene for production',
  });
  assert.ok(terminalCtx.contextText.includes('LIGHT OF NIGHT'));
  assert.ok(autoCliCtx.contextText.includes('LIGHT OF NIGHT'));
  assert.ok(terminalCtx.contextText.includes('1 character(s) (1 locked)'));
  assert.ok(autoCliCtx.contextText.includes('1 character(s) (1 locked)'));

  // Memory Engine sync creates project-scoped canon entries
  const memEntries = buildAnimeMemoryEntries(proj);
  assert.equal(memEntries.length, 1);
  assert.equal(memEntries[0].workspaceId, proj.id);
  const syncedCount = syncAnimeCanonIntoMemory(proj);
  assert.equal(syncedCount, 1);

  // Decide approval
  proj = decideApprovalRequest(proj, proj.approvals[0].id, 'approved', 'Looks good');
  assert.equal(proj.approvals[0].status, 'approved');
  assert.ok(proj.history.some((h) => h.category === 'approval' && h.action === 'approved'));

  // Cloud sync sanitizer strips all OS paths & binary thumbnails
  const sanitized = sanitizeAnimeProjectForCloudSync(proj);
  const raw = JSON.stringify(sanitized);
  assert.equal(raw.includes('C:\\\\Private'), false);
  assert.equal(raw.includes('data:image/png;base64'), false);
  assert.equal(raw.includes('sora.blend'), false);

  // Automatic CLI objective resolver
  const resolution = resolveAnimeObjectivePlan({
    projects: [proj],
    activeProjectId: proj.id,
    goal: 'Prepare the next approved LTON scene for production using its existing character references and Blender assets.',
  });
  assert.equal(resolution.matchedProject?.code, 'LTON');
  assert.equal(resolution.recommendedTemplateId, 'anime-scene-prep');
  assert.equal(resolution.plan?.stageStatus, 'planned_only');
});
