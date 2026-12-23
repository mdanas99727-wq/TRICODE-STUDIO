/**
 * Phase 12 — Pure Deterministic Anime Production Engine.
 *
 * Covers:
 *  - Isolated project factory & optional LTON structural starter (zero fake renders/audio)
 *  - Character lock guards & versioning
 *  - Quantitative visual palette / dimension comparison (ΔRGB + aspect ratio)
 *  - Canon-aware contradiction checker & separate proposal workflow
 *  - Character / Scene / Story continuity engine
 *  - Storyboard shot ordering, dependency validation & scene-to-shot proposer
 *  - AI-assisted scene preparation planner (strictly planned_only, never fakes completion)
 *  - Animation dependency validation (rig, action, camera honesty)
 *  - Japanese dialogue / English SRT formatting, parsing, audio readiness & sync checks
 *  - Approval gates & production history
 *  - Project-scoped Memory Engine export & cloud-sync metadata sanitizer
 *  - Automatic CLI objective resolver
 */

import type { MemoryEntry } from '../../shared/types.js';
import { isProtectedBlendFile } from '../local/adapters/blenderAdapter.js';
import type {
  AnimationValidationResult,
  AnimeProject,
  ApprovalCategory,
  ApprovalRequestRecord,
  CharacterAsset,
  ContinuityIssue,
  EpisodeRecord,
  ProductionHistoryEntry,
  ReferenceImageRecord,
  ScenePreparationPlan,
  SceneRecord,
  ShotRecord,
  StoryBibleEntry,
  StoryCanonCategory,
  StoryProposal,
  SubtitleCueRecord,
  VisualComparisonRecord,
} from './types.js';

export const DEFAULT_APPROVAL_RULES: Record<ApprovalCategory, boolean> = {
  new_character_design: true,
  character_replacement: true,
  scene_change: true,
  new_environment: true,
  animation_batch: true,
  story_canon_change: true,
  protected_file_overwrite: true,
  final_episode_export: true,
};

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function appendHistory(
  project: AnimeProject,
  entry: Omit<ProductionHistoryEntry, 'id' | 'projectId' | 'timestamp'>
): AnimeProject {
  const rec: ProductionHistoryEntry = {
    id: makeId('ph'),
    projectId: project.id,
    timestamp: Date.now(),
    ...entry,
  };
  return {
    ...project,
    history: [rec, ...project.history].slice(0, 200),
    updatedAt: Date.now(),
  };
}

export function createAnimeProject(params: {
  name: string;
  code: string;
  description?: string;
  primaryLanguage?: string;
  subtitleLanguage?: string;
  localRootPath?: string;
}): AnimeProject {
  const now = Date.now();
  const cleanCode = params.code.trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '') || 'ANIME';
  const id = `anime_${cleanCode.toLowerCase()}_${now.toString(36)}`;
  const proj: AnimeProject = {
    id,
    name: params.name.trim() || 'Untitled Anime Project',
    code: cleanCode,
    description: params.description?.trim() || '',
    primaryLanguage: params.primaryLanguage || 'ja',
    subtitleLanguage: params.subtitleLanguage || 'en',
    localRootPath: params.localRootPath?.trim() || undefined,
    storyBible: [],
    storyProposals: [],
    characters: [],
    visualCanon: {
      artDirection: '',
      proportionGuidelines: '',
      colorPalettes: [],
      lightingConventions: '',
      backgroundStyle: '',
      cameraConventions: '',
      renderSettings: {
        targetWidth: 1920,
        targetHeight: 1080,
        fps: 24,
        preferredEngine: 'AUTO',
        aspectRatio: '16:9',
      },
      characterConstraints: {},
      environmentReferences: [],
      comparisons: [],
      locked: false,
      version: 1,
      updatedAt: now,
    },
    seasons: [
      {
        id: `s1_${cleanCode.toLowerCase()}`,
        seasonNumber: 1,
        title: 'Season 1',
        synopsis: '',
        episodes: [],
      },
    ],
    continuityIssues: [],
    blenderAssets: [],
    sceneTemplates: [],
    animationActions: [],
    dialogueLines: [],
    audioAssets: [],
    subtitleCues: [],
    approvals: [],
    history: [
      {
        id: makeId('ph'),
        projectId: id,
        timestamp: now,
        actor: 'user',
        category: 'project',
        action: 'created',
        detail: `Created isolated anime project "${params.name.trim()}" (${cleanCode}).`,
      },
    ],
    approvalRules: { ...DEFAULT_APPROVAL_RULES },
    createdAt: now,
    updatedAt: now,
  };
  return proj;
}

/**
 * Optional honest structural starter for LIGHT OF NIGHT (LTON).
 * Contains ONLY draft planning structure — zero fake rendered frames,
 * zero fake 3D models, zero fake generated audio.
 */
export function createLtonStarterProject(localRootPath?: string): AnimeProject {
  let proj = createAnimeProject({
    name: 'LIGHT OF NIGHT',
    code: 'LTON',
    description: 'Structural workspace template for LIGHT OF NIGHT (Japanese dialogue + English subtitles, local Blender workflow). All models, rigs, renders, and audio must be linked/verified locally.',
    primaryLanguage: 'ja',
    subtitleLanguage: 'en',
    localRootPath,
  });
  proj.visualCanon.artDirection = 'High-contrast nocturnal anime lighting with crisp cel shading and atmospheric moonlight accents (draft — lock after adding approved references).';
  proj.visualCanon.lightingConventions = 'Cool moonlight key, warm interior practicals, soft rim separation.';
  proj.visualCanon.cameraConventions = '24 fps, 16:9 1080p, deliberate slow push-ins for tension.';
  proj.visualCanon.colorPalettes = [
    { name: 'Night Core', hexColors: ['#0F172A', '#1E293B', '#38BDF8', '#E2E8F0'], usage: 'Nocturnal exteriors & moonlight' },
    { name: 'Lantern Accent', hexColors: ['#78350F', '#D97706', '#FDE68A'], usage: 'Warm interior contrast' },
  ];
  proj.seasons[0].episodes.push({
    id: `${proj.id}_ep01`,
    seasonId: proj.seasons[0].id,
    episodeNumber: 1,
    title: 'Episode 1 — Draft Outline',
    summary: 'Add approved Story Bible canon, character sheets, scenes, and shots before running production pipelines.',
    storyObjectives: ['Establish main setting and protagonist'],
    locationNames: [],
    characterIds: [],
    dialogueRequirements: 'Japanese dialogue script with English subtitles (.srt)',
    targetDurationSec: 1320,
    scenes: [],
    status: 'planned',
    approvalStatus: 'draft',
    updatedAt: Date.now(),
  });
  proj = appendHistory(proj, {
    actor: 'user',
    category: 'project',
    action: 'starter_initialized',
    detail: 'Initialized empty LTON structural template (no fake 3D models, renders, or audio assets created).',
  });
  return proj;
}

// ---------- Character Asset Library & Lock Protection ----------

export function createCharacterAsset(params: {
  projectId: string;
  name: string;
  storyAge?: string;
  role?: string;
  personality?: string;
  background?: string;
  appearanceDescription?: string;
  hairDescription?: string;
  eyeDescription?: string;
  accessories?: string[];
  colorPalette?: string[];
}): CharacterAsset {
  const now = Date.now();
  return {
    id: makeId('char'),
    projectId: params.projectId,
    name: params.name.trim() || 'Unnamed Character',
    storyAge: params.storyAge?.trim() || 'Unspecified',
    role: params.role?.trim() || 'Supporting',
    personality: params.personality?.trim() || '',
    background: params.background?.trim() || '',
    appearanceDescription: params.appearanceDescription?.trim() || '',
    hairDescription: params.hairDescription?.trim() || '',
    eyeDescription: params.eyeDescription?.trim() || '',
    accessories: params.accessories || [],
    colorPalette: params.colorPalette || [],
    outfits: [],
    relationships: [],
    expressions: [],
    poses: [],
    references: [],
    blenderModelPaths: [],
    hasVerifiedRig: false,
    animationActionIds: [],
    approvalStatus: 'draft',
    locked: false,
    version: 1,
    versionHistory: [
      {
        version: 1,
        changedAt: now,
        summary: 'Initial character draft created.',
        changedBy: 'user',
        wasLocked: false,
      },
    ],
    createdAt: now,
    updatedAt: now,
  };
}

export function updateCharacterWithLockGuard(
  character: CharacterAsset,
  patch: Partial<Omit<CharacterAsset, 'id' | 'projectId' | 'createdAt' | 'versionHistory'>>,
  options: { summary: string; changedBy?: string; allowLockedOverride?: boolean }
): { ok: boolean; character: CharacterAsset; error?: string } {
  if (character.locked && !options.allowLockedOverride) {
    return {
      ok: false,
      character,
      error: `Character "${character.name}" is approved and locked. Create a replacement approval request or explicitly unlock before modifying.`,
    };
  }
  const now = Date.now();
  const nextVersion = character.version + 1;
  const updated: CharacterAsset = {
    ...character,
    ...patch,
    version: nextVersion,
    updatedAt: now,
    versionHistory: [
      {
        version: nextVersion,
        changedAt: now,
        summary: options.summary,
        changedBy: options.changedBy || 'user',
        wasLocked: character.locked,
      },
      ...character.versionHistory,
    ].slice(0, 50),
  };
  return { ok: true, character: updated };
}

export function approveAndLockCharacter(character: CharacterAsset, changedBy = 'user'): CharacterAsset {
  const now = Date.now();
  const nextVersion = character.version + 1;
  return {
    ...character,
    approvalStatus: 'approved',
    locked: true,
    references: character.references.map((r) => ({ ...r, approvalStatus: 'approved', locked: true })),
    version: nextVersion,
    updatedAt: now,
    versionHistory: [
      {
        version: nextVersion,
        changedAt: now,
        summary: 'Character design approved and locked.',
        changedBy,
        wasLocked: true,
      },
      ...character.versionHistory,
    ].slice(0, 50),
  };
}

export function retrieveApprovedReferencesForCharacter(
  character: CharacterAsset,
  preferredKinds?: ReferenceImageRecord['kind'][]
): ReferenceImageRecord[] {
  const approved = character.references.filter((r) => r.approvalStatus === 'approved' || r.locked);
  const pool = approved.length > 0 ? approved : character.references;
  if (!preferredKinds || preferredKinds.length === 0) return pool;
  return pool.filter((r) => preferredKinds.includes(r.kind));
}

// ---------- Visual Canon Quantitative Comparison ----------

export function parseHexRgb(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

export function colorDistanceRgb(a: [number, number, number], b: [number, number, number]): number {
  return Math.sqrt((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2);
}

/**
 * Compares candidate hex palette & optional image dimensions against an approved reference.
 * Strictly distinguishes measured numeric deltas from subjective artistic review.
 */
export function compareVisualAssetAgainstReference(params: {
  targetId: string;
  targetKind: 'character' | 'environment' | 'shot';
  reference: ReferenceImageRecord;
  referencePalette: string[];
  candidatePalette: string[];
  candidateWidth?: number;
  candidateHeight?: number;
}): VisualComparisonRecord {
  const differences: string[] = [];
  let avgColorDistance: number | undefined;
  let aspectRatioDelta: number | undefined;

  const refRgb = params.referencePalette.map(parseHexRgb).filter((x): x is [number, number, number] => Boolean(x));
  const candRgb = params.candidatePalette.map(parseHexRgb).filter((x): x is [number, number, number] => Boolean(x));

  if (refRgb.length > 0 && candRgb.length > 0) {
    let totalMin = 0;
    for (const c of candRgb) {
      let best = Infinity;
      for (const r of refRgb) {
        const d = colorDistanceRgb(c, r);
        if (d < best) best = d;
      }
      totalMin += best;
    }
    avgColorDistance = Number((totalMin / candRgb.length).toFixed(1));
    if (avgColorDistance > 65) {
      differences.push(`Measured palette drift: average ΔRGB = ${avgColorDistance} (> 65 threshold).`);
    }
  } else {
    differences.push('No complete hex palettes provided for automated color measurement.');
  }

  if (
    params.reference.width &&
    params.reference.height &&
    params.candidateWidth &&
    params.candidateHeight
  ) {
    const refAspect = params.reference.width / params.reference.height;
    const candAspect = params.candidateWidth / params.candidateHeight;
    aspectRatioDelta = Number(Math.abs(refAspect - candAspect).toFixed(3));
    if (aspectRatioDelta > 0.05) {
      differences.push(
        `Aspect ratio mismatch: reference ${params.reference.width}x${params.reference.height} vs candidate ${params.candidateWidth}x${params.candidateHeight}.`
      );
    }
  }

  const hasMeasuredData = avgColorDistance !== undefined || aspectRatioDelta !== undefined;
  return {
    id: makeId('vc'),
    targetId: params.targetId,
    targetKind: params.targetKind,
    referenceId: params.reference.id,
    method: hasMeasuredData ? 'measured' : 'subjective_review',
    checkedAt: Date.now(),
    avgColorDistance,
    aspectRatioDelta,
    differences,
    summary: hasMeasuredData
      ? differences.length === 0
        ? `Measured check passed (ΔRGB=${avgColorDistance ?? 'n/a'}, aspect delta=${aspectRatioDelta ?? 'n/a'}). Manual visual review still recommended.`
        : `Measured check flagged ${differences.length} difference(s). Review before approving.`
      : 'Insufficient numeric data for automated image measurement — requires manual visual review.',
    reviewerStatus: differences.length === 0 && hasMeasuredData ? 'accepted' : 'pending',
  };
}

// ---------- Story Bible & Canon-Aware Contradiction Checker ----------

export function createStoryBibleEntry(params: {
  projectId: string;
  category: StoryCanonCategory;
  title: string;
  content: string;
  establishedFacts?: string[];
  tags?: string[];
  relatedCharacterIds?: string[];
}): StoryBibleEntry {
  const now = Date.now();
  const words = params.title
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3);
  return {
    id: makeId('sb'),
    projectId: params.projectId,
    category: params.category,
    title: params.title.trim(),
    content: params.content.trim(),
    tags: params.tags || [],
    relatedCharacterIds: params.relatedCharacterIds || [],
    keywords: Array.from(new Set(words)),
    establishedFacts: (params.establishedFacts || []).map((f) => f.trim()).filter(Boolean),
    approvalStatus: 'draft',
    locked: false,
    version: 1,
    history: [{ version: 1, at: now, note: 'Initial draft entry.' }],
    updatedAt: now,
  };
}

/**
 * Deterministic contradiction scanner comparing proposed text against locked Story Bible facts.
 * Flags negation flips & explicit uncertainty markers without rewriting canon.
 */
export function detectStoryContradictions(
  canonEntries: StoryBibleEntry[],
  proposedText: string
): { contradictions: string[]; uncertainDetails: string[] } {
  const contradictions: string[] = [];
  const uncertainDetails: string[] = [];
  const lower = String(proposedText || '').toLowerCase();

  if (/\b(maybe|perhaps|tbd|uncertain|might|possibly|placeholder|todo)\b/i.test(lower)) {
    uncertainDetails.push('Proposal contains uncertain or placeholder phrasing (TBD/maybe/possibly).');
  }

  const approvedFacts = canonEntries.filter((e) => e.approvalStatus === 'approved' || e.locked);
  for (const entry of approvedFacts) {
    for (const fact of entry.establishedFacts) {
      const fLower = fact.toLowerCase();
      // Heuristic negation flip check on shared rare keywords (>= 4 chars)
      const tokens = fLower.split(/[^a-z0-9]+/).filter((t) => t.length >= 4 && !['with', 'from', 'that', 'this', 'have', 'been', 'will', 'were', 'into', 'they', 'them', 'when', 'only', 'also', 'must', 'never'].includes(t));
      const matched = tokens.filter((t) => lower.includes(t));
      if (matched.length >= 2) {
        const factHasNeg = /\b(not|never|cannot|no|dead|destroyed|forbidden)\b/i.test(fLower);
        const propHasNeg = /\b(not|never|cannot|no|dead|destroyed|forbidden|alive|revived|allowed)\b/i.test(lower);
        const oppositePair =
          (/\bdead\b/.test(fLower) && /\balive\b/.test(lower)) ||
          (/\balive\b/.test(fLower) && /\bdead\b/.test(lower)) ||
          (/\bdestroyed\b/.test(fLower) && /\bintact\b/.test(lower)) ||
          (/\bforbidden\b/.test(fLower) && /\ballowed\b/.test(lower)) ||
          (/\bcannot\b/.test(fLower) && /\bcan\b/.test(lower) && !/\bcannot\b/.test(lower)) ||
          (factHasNeg !== propHasNeg && /\b(never|cannot|not)\b/.test(fLower) && !/\b(never|cannot|not)\b/.test(lower));
        if (oppositePair) {
          contradictions.push(
            `Potential contradiction with locked canon "${entry.title}": "${fact}" (matched: ${matched.slice(0, 4).join(', ')}).`
          );
        }
      }
    }
  }

  return { contradictions, uncertainDetails };
}

export function createStoryProposal(
  project: AnimeProject,
  params: {
    targetEntryId?: string;
    category: StoryCanonCategory;
    title: string;
    proposedContent: string;
    rationale: string;
  }
): StoryProposal {
  const analysis = detectStoryContradictions(project.storyBible, params.proposedContent);
  return {
    id: makeId('prop'),
    projectId: project.id,
    targetEntryId: params.targetEntryId,
    category: params.category,
    title: params.title.trim(),
    proposedContent: params.proposedContent.trim(),
    rationale: params.rationale.trim(),
    contradictions: analysis.contradictions,
    uncertainDetails: analysis.uncertainDetails,
    status: 'pending',
    createdAt: Date.now(),
  };
}

export function decideStoryProposal(
  project: AnimeProject,
  proposalId: string,
  decision: 'approved' | 'rejected'
): AnimeProject {
  const proposal = project.storyProposals.find((p) => p.id === proposalId);
  if (!proposal || proposal.status !== 'pending') return project;

  const now = Date.now();
  const nextProposals = project.storyProposals.map((p) =>
    p.id === proposalId ? { ...p, status: decision, decidedAt: now } : p
  );

  let nextBible = project.storyBible;
  if (decision === 'approved') {
    if (proposal.targetEntryId) {
      nextBible = project.storyBible.map((e) => {
        if (e.id !== proposal.targetEntryId) return e;
        return {
          ...e,
          title: proposal.title,
          content: proposal.proposedContent,
          approvalStatus: 'approved',
          version: e.version + 1,
          updatedAt: now,
          history: [
            {
              version: e.version + 1,
              at: now,
              note: `Updated via approved proposal "${proposal.title}".`,
              previousContent: e.content,
            },
            ...e.history,
          ],
        };
      });
    } else {
      const created = createStoryBibleEntry({
        projectId: project.id,
        category: proposal.category,
        title: proposal.title,
        content: proposal.proposedContent,
      });
      created.approvalStatus = 'approved';
      created.locked = true;
      nextBible = [...project.storyBible, created];
    }
  }

  return appendHistory(
    { ...project, storyBible: nextBible, storyProposals: nextProposals, updatedAt: now },
    {
      actor: 'user',
      category: 'canon',
      action: `proposal_${decision}`,
      detail: `${decision === 'approved' ? 'Approved' : 'Rejected'} story proposal "${proposal.title}".`,
    }
  );
}

// ---------- Continuity Engine ----------

export function detectContinuityIssues(project: AnimeProject): ContinuityIssue[] {
  const issues: ContinuityIssue[] = [];
  const charById = new Map(project.characters.map((c) => [c.id, c]));
  const allScenes: SceneRecord[] = project.seasons
    .flatMap((s) => s.episodes)
    .sort((a, b) => a.episodeNumber - b.episodeNumber)
    .flatMap((ep) => [...ep.scenes].sort((a, b) => a.orderIndex - b.orderIndex));

  const lastOutfit = new Map<string, { sceneId: string; sceneTitle: string; outfit: string }>();
  const lastState = new Map<string, { sceneId: string; sceneTitle: string; state: string }>();

  for (let i = 0; i < allScenes.length; i++) {
    const scene = allScenes[i];
    const prev = i > 0 ? allScenes[i - 1] : undefined;

    // Missing character links
    for (const cid of scene.characterIds) {
      if (!charById.has(cid)) {
        issues.push({
          id: `cont_missing_char_${scene.id}_${cid}`,
          projectId: project.id,
          domain: 'character',
          severity: 'conflict',
          title: `Unknown character ID in scene "${scene.title}"`,
          detail: `Scene references character ID "${cid}", which does not exist in this project's Character Library.`,
          sourceRefId: scene.id,
          targetRefId: cid,
          resolved: false,
          detectedAt: Date.now(),
        });
      }
    }

    // Character outfit & physical state continuity across sequential scenes
    for (const [cid, outfit] of Object.entries(scene.characterOutfits || {})) {
      const charName = charById.get(cid)?.name || cid;
      const prior = lastOutfit.get(cid);
      if (
        prior &&
        prev &&
        prior.sceneId === prev.id &&
        scene.timeOfDay === prev.timeOfDay &&
        scene.location === prev.location &&
        prior.outfit.toLowerCase() !== outfit.toLowerCase()
      ) {
        issues.push({
          id: `cont_outfit_${scene.id}_${cid}`,
          projectId: project.id,
          domain: 'character',
          severity: 'warning',
          title: `Outfit change without scene transition: ${charName}`,
          detail: `In "${prior.sceneTitle}" ${charName} wore "${prior.outfit}", but in immediate continuation "${scene.title}" (same time & location) wears "${outfit}".`,
          sourceRefId: prior.sceneId,
          targetRefId: scene.id,
          resolved: false,
          detectedAt: Date.now(),
        });
      }
      lastOutfit.set(cid, { sceneId: scene.id, sceneTitle: scene.title, outfit });
    }

    for (const [cid, state] of Object.entries(scene.characterStates || {})) {
      const charName = charById.get(cid)?.name || cid;
      const prior = lastState.get(cid);
      if (
        prior &&
        /deceased|dead/i.test(prior.state) &&
        !/flashback|spirit|ghost|memory/i.test(scene.continuityNotes + ' ' + state)
      ) {
        issues.push({
          id: `cont_state_${scene.id}_${cid}`,
          projectId: project.id,
          domain: 'story',
          severity: 'conflict',
          title: `Deceased character appears alive: ${charName}`,
          detail: `Marked "${prior.state}" in "${prior.sceneTitle}", then "${state}" in "${scene.title}" without flashback/spirit continuity note.`,
          sourceRefId: prior.sceneId,
          targetRefId: scene.id,
          resolved: false,
          detectedAt: Date.now(),
        });
      }
      lastState.set(cid, { sceneId: scene.id, sceneTitle: scene.title, state });
    }

    // Scene weather/time jump inside same episode without transition note
    if (
      prev &&
      prev.episodeId === scene.episodeId &&
      prev.location === scene.location &&
      prev.weather &&
      scene.weather &&
      prev.weather.toLowerCase() !== scene.weather.toLowerCase() &&
      !scene.continuityNotes.trim()
    ) {
      issues.push({
        id: `cont_weather_${scene.id}`,
        projectId: project.id,
        domain: 'scene',
        severity: 'warning',
        title: `Weather jump in "${scene.title}"`,
        detail: `Same location "${scene.location}" shifts from "${prev.weather}" (${prev.title}) to "${scene.weather}" without a continuity transition note.`,
        sourceRefId: prev.id,
        targetRefId: scene.id,
        resolved: false,
        detectedAt: Date.now(),
      });
    }
  }

  // Unresolved story plot threads flagged as info
  for (const entry of project.storyBible) {
    if (entry.category === 'plot_thread' && !entry.resolved) {
      issues.push({
        id: `cont_thread_${entry.id}`,
        projectId: project.id,
        domain: 'story',
        severity: 'info',
        title: `Unresolved plot thread: ${entry.title}`,
        detail: entry.content.slice(0, 180),
        sourceRefId: entry.id,
        targetRefId: entry.id,
        resolved: false,
        detectedAt: Date.now(),
      });
    }
  }

  return issues;
}

// ---------- Storyboard & Shot Planner ----------

export function reorderShots(shots: ShotRecord[], fromIndex: number, toIndex: number): ShotRecord[] {
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= shots.length || toIndex >= shots.length || fromIndex === toIndex) {
    return shots;
  }
  const copy = [...shots];
  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, moved);
  return copy.map((s, idx) => ({ ...s, orderIndex: idx }));
}

export function validateShotDependencies(shots: ShotRecord[]): { valid: boolean; errors: string[] } {
  const ids = new Set(shots.map((s) => s.id));
  const errors: string[] = [];
  for (const s of shots) {
    for (const dep of s.dependsOnShotIds) {
      if (dep === s.id) errors.push(`Shot "${s.id}" cannot depend on itself.`);
      else if (!ids.has(dep)) errors.push(`Shot "${s.id}" references missing dependency "${dep}".`);
    }
  }
  return { valid: errors.length === 0, errors };
}

export function proposeShotsFromScene(scene: SceneRecord): ShotRecord[] {
  const baseDur = 4;
  return [
    {
      id: `${scene.id}_sh01`,
      sceneId: scene.id,
      orderIndex: 0,
      description: `Establishing shot of ${scene.location} (${scene.timeOfDay}, ${scene.weather || 'clear'}).`,
      cameraFraming: 'Wide / Establishing',
      cameraMovement: 'Slow pan',
      subjectPositions: 'Environment focus',
      characterIds: [],
      characterActions: 'Atmosphere & lighting reveal',
      facialExpressions: {},
      environment: scene.location,
      lighting: scene.lightingDirection || 'Match visual canon',
      dialogueLineIds: [],
      soundEffects: [],
      estimatedDurationSec: baseDur,
      requiredBlenderAssetIds: scene.requiredAssetIds,
      animationActionIds: [],
      dependsOnShotIds: [],
      status: 'planned',
      approvalStatus: 'draft',
    },
    {
      id: `${scene.id}_sh02`,
      sceneId: scene.id,
      orderIndex: 1,
      description: scene.actionDescription || `Primary character beat: ${scene.objective}`,
      cameraFraming: 'Medium Two-Shot',
      cameraMovement: 'Subtle push-in',
      subjectPositions: scene.characterIds.join(', ') || 'Center frame',
      characterIds: [...scene.characterIds],
      characterActions: scene.actionDescription || scene.objective,
      facialExpressions: {},
      environment: scene.location,
      lighting: scene.lightingDirection || 'Key + rim separation',
      dialogueLineIds: [],
      soundEffects: [],
      estimatedDurationSec: 6,
      requiredBlenderAssetIds: scene.requiredAssetIds,
      animationActionIds: [],
      dependsOnShotIds: [`${scene.id}_sh01`],
      status: 'planned',
      approvalStatus: 'draft',
    },
    {
      id: `${scene.id}_sh03`,
      sceneId: scene.id,
      orderIndex: 2,
      description: `Reaction close-up concluding "${scene.objective}".`,
      cameraFraming: 'Close-Up',
      cameraMovement: 'Static hold',
      subjectPositions: scene.characterIds[0] || 'Lead subject',
      characterIds: scene.characterIds.slice(0, 1),
      characterActions: 'Emotional reaction hold',
      facialExpressions: {},
      environment: scene.location,
      lighting: scene.lightingDirection || 'Soft eye-light highlight',
      dialogueLineIds: [],
      soundEffects: [],
      estimatedDurationSec: 4,
      requiredBlenderAssetIds: scene.requiredAssetIds,
      animationActionIds: [],
      dependsOnShotIds: [`${scene.id}_sh02`],
      status: 'planned',
      approvalStatus: 'draft',
    },
  ];
}

// ---------- AI-Assisted Scene Preparation Planner (Strictly separated from Execution!) ----------

export function prepareSceneProductionPlan(
  project: AnimeProject,
  scene: SceneRecord
): ScenePreparationPlan {
  const canonFactsUsed = project.storyBible
    .filter((e) => e.approvalStatus === 'approved' || e.locked)
    .flatMap((e) => e.establishedFacts)
    .slice(0, 10);

  const characterRefsUsed = scene.characterIds.map((cid) => {
    const ch = project.characters.find((c) => c.id === cid);
    if (!ch) return { characterId: cid, name: 'Missing Character', refCount: 0, hasVerifiedRig: false };
    return {
      characterId: ch.id,
      name: ch.name,
      refCount: retrieveApprovedReferencesForCharacter(ch).length,
      hasVerifiedRig: ch.hasVerifiedRig,
    };
  });

  const requiredAssets = scene.requiredAssetIds.map((aid) => {
    const asset = project.blenderAssets.find((a) => a.id === aid);
    return {
      assetId: aid,
      name: asset?.name || aid,
      kind: asset?.kind || 'prop',
      available: Boolean(asset && asset.verifiedExists),
      isReal3dAsset: Boolean(asset && asset.isReal3dAsset),
    };
  });

  const missingAssets: string[] = [];
  for (const cr of characterRefsUsed) {
    if (!cr.hasVerifiedRig) missingAssets.push(`Rigged 3D model for character "${cr.name}" (2D references alone cannot be animated).`);
  }
  for (const ra of requiredAssets) {
    if (!ra.available) missingAssets.push(`Unverified Blender asset: "${ra.name}" (${ra.kind}).`);
  }

  const pyLines = [
    'import bpy, json',
    `# Planned scene preparation for ${project.code} — ${scene.title}`,
    '# NOTE: Script generation alone does NOT mark this scene complete.',
    'scene = bpy.context.scene',
    `scene.render.resolution_x = ${project.visualCanon.renderSettings.targetWidth}`,
    `scene.render.resolution_y = ${project.visualCanon.renderSettings.targetHeight}`,
    `scene.render.fps = ${project.visualCanon.renderSettings.fps}`,
    'if not scene.camera:',
    '    bpy.ops.object.camera_add(location=(7.0, -7.0, 3.2))',
    '    scene.camera = bpy.context.active_object',
    `print("TRICODE_SCENE_PLAN_READY:" + json.dumps({"scene": ${JSON.stringify(scene.title)}, "fps": scene.render.fps}))`,
  ];
  const pythonScriptPreview = pyLines.join('\n');

  const scriptValidationNotes: string[] = [];
  const hasDangerous = /\b(os\.system|subprocess\.|shutil\.rmtree|eval\(|exec\()\b/.test(pythonScriptPreview);
  if (hasDangerous) scriptValidationNotes.push('Blocked unsafe Python operation.');
  else scriptValidationNotes.push('Basic static check passed: no destructive OS/shell calls.');

  return {
    sceneId: scene.id,
    sceneTitle: scene.title,
    projectId: project.id,
    generatedAt: Date.now(),
    canonFactsUsed,
    characterRefsUsed,
    requiredAssets,
    missingAssets,
    proposedCamera: scene.cameraDirection || project.visualCanon.cameraConventions || '24mm establishing / 50mm dialogue',
    proposedLighting: scene.lightingDirection || project.visualCanon.lightingConventions || 'Three-point anime key/fill/rim',
    pythonScriptPreview,
    scriptValidated: !hasDangerous,
    scriptValidationNotes,
    executionSteps: [
      '1. Inspect target .blend file and verify protected-file backup.',
      '2. Verify required rigs and linked/appended environment assets.',
      '3. Run validated Python setup script on a working copy (requires explicit approval).',
      '4. Inspect rendered test frame & verify outputs via Phase 11 Quality Gates.',
    ],
    requiresApproval: true,
    stageStatus: 'planned_only',
  };
}

// ---------- Animation Dependency Validation ----------

export function validateAnimationDependencies(
  project: AnimeProject,
  shot: ShotRecord
): AnimationValidationResult {
  const missingRigs: string[] = [];
  const missingActions: string[] = [];
  const missingCameras: string[] = [];
  const warnings: string[] = [];

  for (const cid of shot.characterIds) {
    const ch = project.characters.find((c) => c.id === cid);
    if (!ch) {
      missingRigs.push(`Missing character record: ${cid}`);
    } else if (!ch.hasVerifiedRig || ch.blenderModelPaths.length === 0) {
      missingRigs.push(`${ch.name}: no verified Blender rig/model attached`);
    }
  }

  for (const actId of shot.animationActionIds) {
    const act = project.animationActions.find((a) => a.id === actId);
    if (!act) missingActions.push(`Missing animation action: ${actId}`);
    else if (!act.verified) warnings.push(`Action "${act.name}" has not been verified in Blender yet.`);
  }

  const hasCameraAsset = shot.requiredBlenderAssetIds.some(
    (aid) => project.blenderAssets.find((a) => a.id === aid)?.kind === 'camera'
  );
  if (!hasCameraAsset && !shot.cameraFraming.trim()) {
    missingCameras.push('No camera asset or framing direction specified.');
  }

  return {
    ready: missingRigs.length === 0 && missingActions.length === 0 && missingCameras.length === 0,
    missingRigs,
    missingActions,
    missingCameras,
    warnings,
  };
}

// ---------- Dialogue, Audio & Subtitles (Japanese + English .srt) ----------

function formatSrtTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const h = Math.floor(clamped / 3600);
  const m = Math.floor((clamped % 3600) / 60);
  const s = Math.floor(clamped % 60);
  const ms = Math.round((clamped - Math.floor(clamped)) * 1000);
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function formatSrtFromCues(cues: SubtitleCueRecord[]): string {
  return [...cues]
    .sort((a, b) => a.startSec - b.startSec)
    .map(
      (c, i) =>
        `${i + 1}\n${formatSrtTime(c.startSec)} --> ${formatSrtTime(c.endSec)}\n${c.text.trim()}`
    )
    .join('\n\n')
    .concat(cues.length > 0 ? '\n' : '');
}

function parseSrtTime(ts: string): number {
  const m = ts.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
  if (!m) return 0;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4]) / 1000;
}

export function parseSrtToCues(srtText: string, language: 'en' | 'ja' | 'other' = 'en'): SubtitleCueRecord[] {
  const blocks = String(srtText || '').replace(/\r\n/g, '\n').trim().split(/\n\n+/);
  const cues: SubtitleCueRecord[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split('\n').filter(Boolean);
    if (lines.length < 2) continue;
    const timeIdx = lines[0].includes('-->') ? 0 : 1;
    const parts = (lines[timeIdx] || '').split('-->');
    if (parts.length !== 2) continue;
    cues.push({
      id: `cue_${i + 1}_${Date.now().toString(36)}`,
      index: i + 1,
      startSec: parseSrtTime(parts[0]),
      endSec: parseSrtTime(parts[1]),
      text: lines.slice(timeIdx + 1).join('\n').trim(),
      language,
    });
  }
  return cues;
}

export function validateSubtitleSync(cues: SubtitleCueRecord[]): { valid: boolean; issues: string[] } {
  const sorted = [...cues].sort((a, b) => a.startSec - b.startSec);
  const issues: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    if (c.endSec <= c.startSec) {
      issues.push(`Cue #${i + 1} has invalid duration (${c.startSec}s → ${c.endSec}s).`);
    }
    if (!c.text.trim()) {
      issues.push(`Cue #${i + 1} is empty.`);
    }
    if (i > 0 && c.startSec < sorted[i - 1].endSec) {
      issues.push(`Cue #${i + 1} overlaps previous cue (${c.startSec}s < ${sorted[i - 1].endSec}s).`);
    }
  }
  return { valid: issues.length === 0, issues };
}

export function validateDialogueAudioReadiness(project: AnimeProject): {
  totalLines: number;
  withVerifiedAudio: number;
  scriptOnlyLines: string[];
} {
  const audioById = new Map(project.audioAssets.map((a) => [a.id, a]));
  let withVerifiedAudio = 0;
  const scriptOnlyLines: string[] = [];
  for (const line of project.dialogueLines) {
    const asset = line.audioAssetId ? audioById.get(line.audioAssetId) : undefined;
    if (line.audioGenerated && asset?.verifiedExists) {
      withVerifiedAudio++;
    } else {
      scriptOnlyLines.push(line.id);
    }
  }
  return {
    totalLines: project.dialogueLines.length,
    withVerifiedAudio,
    scriptOnlyLines,
  };
}

// ---------- Approval Gates ----------

export function createApprovalRequest(
  project: AnimeProject,
  params: {
    category: ApprovalCategory;
    title: string;
    summary: string;
    targetId?: string;
    requestedBy?: string;
  }
): AnimeProject {
  const req: ApprovalRequestRecord = {
    id: makeId('apr'),
    projectId: project.id,
    category: params.category,
    title: params.title,
    summary: params.summary,
    targetId: params.targetId,
    status: 'pending',
    requestedBy: params.requestedBy || 'auto-cli',
    requestedAt: Date.now(),
  };
  return appendHistory(
    { ...project, approvals: [req, ...project.approvals] },
    {
      actor: 'auto-cli',
      category: 'approval',
      action: 'requested',
      detail: `Approval requested: ${params.title} (${params.category}).`,
    }
  );
}

export function decideApprovalRequest(
  project: AnimeProject,
  approvalId: string,
  decision: 'approved' | 'rejected',
  decisionNote?: string
): AnimeProject {
  const target = project.approvals.find((a) => a.id === approvalId);
  if (!target || target.status !== 'pending') return project;
  const nextApprovals = project.approvals.map((a) =>
    a.id === approvalId
      ? { ...a, status: decision, decidedAt: Date.now(), decisionNote }
      : a
  );
  return appendHistory(
    { ...project, approvals: nextApprovals },
    {
      actor: 'user',
      category: 'approval',
      action: decision,
      detail: `${decision === 'approved' ? 'Approved' : 'Rejected'} "${target.title}".${decisionNote ? ` Note: ${decisionNote}` : ''}`,
    }
  );
}

// ---------- Memory Engine Bridge & Cloud-Sync Sanitizer ----------

export function buildAnimeMemoryEntries(project: AnimeProject): MemoryEntry[] {
  const now = Date.now();
  const entries: MemoryEntry[] = [];
  for (const sb of project.storyBible.filter((e) => e.approvalStatus === 'approved' || e.locked)) {
    const content = [sb.content, ...sb.establishedFacts.map((f) => `- FACT: ${f}`)].join('\n');
    let hash = 0;
    for (let i = 0; i < content.length; i++) {
      hash = ((hash << 5) - hash + content.charCodeAt(i)) | 0;
    }
    entries.push({
      id: `mem_anime_${project.id}_${sb.id}`,
      scope: 'project',
      workspaceId: project.id,
      category: 'instruction',
      title: `[${project.code} Canon] ${sb.title}`,
      content,
      tags: ['anime', project.code.toLowerCase(), sb.category, ...sb.tags],
      source: 'manual',
      sourceRef: `Anime Studio (${project.code})`,
      origin: 'user',
      confidence: 1,
      relevance: sb.locked ? 1 : 0.85,
      pinned: sb.locked,
      verificationStatus: 'verified',
      version: sb.version,
      history: [],
      contentHash: `anime_${(hash >>> 0).toString(16)}`,
      createdAt: sb.updatedAt || now,
      updatedAt: sb.updatedAt || now,
      accessCount: 0,
    });
  }
  return entries;
}

/**
 * Strips all local OS file paths, binary thumbnails, and protected asset paths
 * before optional metadata cloud sync. Large media stays local by default.
 */
export function sanitizeAnimeProjectForCloudSync(project: AnimeProject): Record<string, unknown> {
  return {
    id: project.id,
    name: project.name,
    code: project.code,
    description: project.description,
    primaryLanguage: project.primaryLanguage,
    subtitleLanguage: project.subtitleLanguage,
    characterCount: project.characters.length,
    characters: project.characters.map((c) => ({
      id: c.id,
      name: c.name,
      role: c.role,
      storyAge: c.storyAge,
      colorPalette: c.colorPalette,
      approvalStatus: c.approvalStatus,
      locked: c.locked,
      version: c.version,
      hasVerifiedRig: c.hasVerifiedRig,
      referenceCount: c.references.length,
    })),
    storyBible: project.storyBible.map((e) => ({
      id: e.id,
      category: e.category,
      title: e.title,
      content: e.content,
      establishedFacts: e.establishedFacts,
      approvalStatus: e.approvalStatus,
      locked: e.locked,
      version: e.version,
    })),
    seasonCount: project.seasons.length,
    episodeCount: project.seasons.reduce((acc, s) => acc + s.episodes.length, 0),
    updatedAt: project.updatedAt,
    // Explicitly strip localRootPath, blenderModelPaths, localBlendPath, thumbnailDataUrl, audio localPath
  };
}

// ---------- Automatic CLI Objective Resolver ----------

export function resolveAnimeObjectivePlan(params: {
  projects: AnimeProject[];
  activeProjectId?: string;
  goal: string;
}): {
  matchedProject?: AnimeProject;
  targetScene?: SceneRecord;
  recommendedTemplateId: string;
  plan?: ScenePreparationPlan;
  summary: string;
} {
  const g = params.goal.toLowerCase();
  const matchedProject =
    params.projects.find((p) => g.includes(p.code.toLowerCase()) || g.includes(p.name.toLowerCase())) ||
    params.projects.find((p) => p.id === params.activeProjectId) ||
    params.projects[0];

  if (!matchedProject) {
    return {
      recommendedTemplateId: 'anime-scene-prep',
      summary: 'No anime project created yet. Create a project in Anime Studio first.',
    };
  }

  let recommendedTemplateId = 'anime-scene-prep';
  if (/prepare.*scene|scene.*prep|next approved.*scene/.test(g)) recommendedTemplateId = 'anime-scene-prep';
  else if (/character.*import|import.*character/.test(g)) recommendedTemplateId = 'anime-character-import-validation';
  else if (/reference.*sheet|organize.*ref/.test(g)) recommendedTemplateId = 'anime-character-ref-organization';
  else if (/environment|location/.test(g)) recommendedTemplateId = 'anime-blender-env-prep';
  else if (/animat/.test(g)) recommendedTemplateId = 'anime-character-animation';
  else if (/render/.test(g)) recommendedTemplateId = 'anime-shot-rendering';
  else if (/audio|dialogue|voice/.test(g)) recommendedTemplateId = 'anime-dialogue-audio';
  else if (/subtitle|srt/.test(g)) recommendedTemplateId = 'anime-subtitle-gen-validation';
  else if (/qa|quality|verify.*episode/.test(g)) recommendedTemplateId = 'anime-episode-qa';
  else if (/export/.test(g)) recommendedTemplateId = 'anime-final-export';
  else if (/episode|assemble|concat/.test(g)) recommendedTemplateId = 'anime-episode-assembly';
  else if (/shot/.test(g)) recommendedTemplateId = 'anime-shot-production';

  const scenes: SceneRecord[] = matchedProject.seasons
    .flatMap((s) => s.episodes)
    .flatMap((e) => e.scenes);
  const targetScene = scenes.find((s) => s.approvalStatus === 'approved') || scenes[0];

  const plan = targetScene ? prepareSceneProductionPlan(matchedProject, targetScene) : undefined;
  return {
    matchedProject,
    targetScene,
    recommendedTemplateId,
    plan,
    summary: targetScene
      ? `Resolved project "${matchedProject.name}" (${matchedProject.code}), target scene "${targetScene.title}", template "${recommendedTemplateId}".`
      : `Resolved project "${matchedProject.name}" (${matchedProject.code}), template "${recommendedTemplateId}". No scenes added yet.`,
  };
}

export function isProtectedProductionAsset(localPath: string): boolean {
  return isProtectedBlendFile(localPath);
}
