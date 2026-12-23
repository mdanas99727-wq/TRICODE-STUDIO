/**
 * Phase 12 — AI Anime Production Studio, Asset Library & Visual Continuity Engine Types.
 *
 * ONE shared, project-isolated schema consumed identically by:
 *   - Anime Studio UI
 *   - Claude Code Terminal (`origin: 'terminal'`)
 *   - Automatic CLI / Brain Orchestrator (`origin: 'auto-cli'`)
 *   - Shared Phase 11 Pipeline Engine
 */

export type ApprovalStatus = 'draft' | 'pending_review' | 'approved' | 'rejected' | 'superseded';

export type ReferenceSheetKind =
  | 'front'
  | 'side'
  | 'back'
  | 'expression_sheet'
  | 'outfit_sheet'
  | 'pose'
  | 'environment'
  | 'storyboard'
  | 'other';

export interface ReferenceImageRecord {
  id: string;
  label: string;
  kind: ReferenceSheetKind;
  /** Local filesystem path (stripped on cloud metadata sync). */
  localPath: string;
  /** Optional small data-URL thumbnail for lazy local preview. */
  thumbnailDataUrl?: string;
  width?: number;
  height?: number;
  mimeType?: string;
  sizeBytes?: number;
  dominantColors?: string[];
  approvalStatus: ApprovalStatus;
  locked: boolean;
  version: number;
  addedAt: number;
  notes?: string;
}

export interface CharacterVersionEntry {
  version: number;
  changedAt: number;
  summary: string;
  changedBy: string;
  wasLocked: boolean;
}

export interface CharacterRelationship {
  targetCharacterId: string;
  relationType: string;
  description: string;
}

export interface CharacterOutfit {
  id: string;
  name: string;
  description: string;
  colors: string[];
  referenceIds: string[];
  approved: boolean;
}

export interface CharacterAsset {
  id: string;
  projectId: string;
  name: string;
  storyAge: string;
  role: string;
  personality: string;
  background: string;
  appearanceDescription: string;
  hairDescription: string;
  eyeDescription: string;
  accessories: string[];
  colorPalette: string[];
  outfits: CharacterOutfit[];
  relationships: CharacterRelationship[];
  expressions: string[];
  poses: string[];
  references: ReferenceImageRecord[];
  /** Explicit Blender 3D asset paths — never assumes 2D images are 3D models. */
  blenderModelPaths: string[];
  /** True only when a real verified rig/armature exists in a registered Blender asset. */
  hasVerifiedRig: boolean;
  rigNotes?: string;
  animationActionIds: string[];
  voiceProfile?: {
    language: string;
    actorOrProfileName?: string;
    toneNotes?: string;
    localVoiceModelPath?: string;
    verified: boolean;
  };
  approvalStatus: ApprovalStatus;
  locked: boolean;
  version: number;
  versionHistory: CharacterVersionEntry[];
  createdAt: number;
  updatedAt: number;
}

export interface VisualComparisonRecord {
  id: string;
  targetId: string;
  targetKind: 'character' | 'environment' | 'shot';
  referenceId: string;
  method: 'measured' | 'subjective_review';
  checkedAt: number;
  /** Quantitative average RGB Euclidean distance (0 = identical, 441 = opposite). */
  avgColorDistance?: number;
  aspectRatioDelta?: number;
  differences: string[];
  summary: string;
  reviewerStatus: 'pending' | 'accepted' | 'flagged';
}

export interface VisualCanon {
  artDirection: string;
  proportionGuidelines: string;
  colorPalettes: Array<{ name: string; hexColors: string[]; usage: string }>;
  lightingConventions: string;
  backgroundStyle: string;
  cameraConventions: string;
  renderSettings: {
    targetWidth: number;
    targetHeight: number;
    fps: number;
    preferredEngine: 'AUTO' | 'CYCLES' | 'BLENDER_EEVEE_NEXT' | 'BLENDER_EEVEE';
    aspectRatio: string;
  };
  characterConstraints: Record<string, string[]>;
  environmentReferences: ReferenceImageRecord[];
  comparisons: VisualComparisonRecord[];
  locked: boolean;
  version: number;
  updatedAt: number;
}

export type StoryCanonCategory =
  | 'world_history'
  | 'geography'
  | 'kingdoms_cities'
  | 'magic_system'
  | 'organizations'
  | 'historical_event'
  | 'character_bio'
  | 'relationship'
  | 'story_rule'
  | 'episode_event'
  | 'plot_thread';

export interface StoryBibleEntry {
  id: string;
  projectId: string;
  category: StoryCanonCategory;
  title: string;
  content: string;
  tags: string[];
  relatedCharacterIds: string[];
  keywords: string[];
  /** Facts that MUST be preserved by AI assistance & contradiction checks. */
  establishedFacts: string[];
  approvalStatus: ApprovalStatus;
  locked: boolean;
  resolved?: boolean;
  version: number;
  history: Array<{ version: number; at: number; note: string; previousContent?: string }>;
  updatedAt: number;
}

export interface StoryProposal {
  id: string;
  projectId: string;
  targetEntryId?: string;
  category: StoryCanonCategory;
  title: string;
  proposedContent: string;
  rationale: string;
  contradictions: string[];
  uncertainDetails: string[];
  status: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  decidedAt?: number;
}

export type ProductionStatus =
  | 'planned'
  | 'scripted'
  | 'storyboarded'
  | 'assets_ready'
  | 'animating'
  | 'rendering'
  | 'audio_pending'
  | 'qa'
  | 'approved'
  | 'exported';

export interface ShotRecord {
  id: string;
  sceneId: string;
  orderIndex: number;
  description: string;
  cameraFraming: string;
  cameraMovement: string;
  subjectPositions: string;
  characterIds: string[];
  characterActions: string;
  facialExpressions: Record<string, string>;
  environment: string;
  lighting: string;
  dialogueLineIds: string[];
  soundEffects: string[];
  estimatedDurationSec: number;
  storyboardImagePath?: string;
  storyboardThumbnailUrl?: string;
  requiredBlenderAssetIds: string[];
  animationActionIds: string[];
  dependsOnShotIds: string[];
  status: ProductionStatus;
  approvalStatus: ApprovalStatus;
}

export interface SceneRecord {
  id: string;
  episodeId: string;
  orderIndex: number;
  title: string;
  location: string;
  timeOfDay: string;
  weather: string;
  environmentNotes: string;
  characterIds: string[];
  characterOutfits: Record<string, string>;
  characterStates: Record<string, string>;
  characterKnowledgeNotes: Record<string, string>;
  objective: string;
  dialogueSummary: string;
  actionDescription: string;
  cameraDirection: string;
  lightingDirection: string;
  requiredAssetIds: string[];
  previousSceneId?: string;
  nextSceneId?: string;
  continuityNotes: string;
  shots: ShotRecord[];
  status: ProductionStatus;
  approvalStatus: ApprovalStatus;
}

export interface EpisodeRecord {
  id: string;
  seasonId: string;
  episodeNumber: number;
  title: string;
  summary: string;
  storyObjectives: string[];
  locationNames: string[];
  characterIds: string[];
  dialogueRequirements: string;
  targetDurationSec: number;
  scenes: SceneRecord[];
  status: ProductionStatus;
  approvalStatus: ApprovalStatus;
  updatedAt: number;
}

export interface SeasonRecord {
  id: string;
  seasonNumber: number;
  title: string;
  synopsis: string;
  episodes: EpisodeRecord[];
}

export type ContinuityDomain = 'character' | 'scene' | 'story';

export interface ContinuityIssue {
  id: string;
  projectId: string;
  domain: ContinuityDomain;
  severity: 'info' | 'warning' | 'conflict';
  title: string;
  detail: string;
  sourceRefId: string;
  targetRefId: string;
  resolved: boolean;
  detectedAt: number;
}

export type BlenderAssetKind =
  | 'project'
  | 'character_model'
  | 'environment'
  | 'prop'
  | 'material'
  | 'camera'
  | 'light'
  | 'animation_action'
  | 'collection';

export interface BlenderProductionAsset {
  id: string;
  projectId: string;
  name: string;
  kind: BlenderAssetKind;
  localBlendPath: string;
  collectionName?: string;
  datablockName?: string;
  /** Distinguish genuine 3D assets from 2D reference-only records. */
  isReal3dAsset: boolean;
  hasArmatureRig?: boolean;
  linkMode: 'link' | 'append' | 'direct';
  protectedFile: boolean;
  dependencies: string[];
  linkedCharacterId?: string;
  verifiedExists: boolean;
  version: number;
  approvalStatus: ApprovalStatus;
  lastInspectedAt?: number;
  notes?: string;
}

export interface SceneTemplateRecord {
  id: string;
  name: string;
  description: string;
  localBlendPath: string;
  cameraSetup: string;
  lightingSetup: string;
  requiredCollectionNames: string[];
  defaultFps: number;
  defaultResolution: [number, number];
}

export interface AnimationActionRecord {
  id: string;
  name: string;
  localBlendPath: string;
  actionName: string;
  targetRigName?: string;
  characterId?: string;
  frameStart: number;
  frameEnd: number;
  fps: number;
  category: 'idle' | 'walk' | 'run' | 'dialogue' | 'action' | 'camera' | 'expression' | 'transition';
  verified: boolean;
}

export interface AnimationValidationResult {
  ready: boolean;
  missingRigs: string[];
  missingActions: string[];
  missingCameras: string[];
  warnings: string[];
}

export interface DialogueLineRecord {
  id: string;
  episodeId: string;
  sceneId: string;
  shotId?: string;
  orderIndex: number;
  characterId: string;
  /** Japanese dialogue text (primary spoken format). */
  japaneseText: string;
  /** English subtitle translation. */
  englishSubtitle: string;
  startSec: number;
  endSec: number;
  emotion?: string;
  audioAssetId?: string;
  audioGenerated: boolean;
  notes?: string;
}

export interface AudioAssetRecord {
  id: string;
  label: string;
  kind: 'dialogue_jp' | 'sfx' | 'bgm' | 'ambient';
  localPath: string;
  durationSec?: number;
  language?: string;
  characterId?: string;
  verifiedExists: boolean;
  sizeBytes?: number;
  addedAt: number;
}

export interface SubtitleCueRecord {
  id: string;
  index: number;
  startSec: number;
  endSec: number;
  text: string;
  language: 'en' | 'ja' | 'other';
  linkedDialogueId?: string;
}

export type ApprovalCategory =
  | 'new_character_design'
  | 'character_replacement'
  | 'scene_change'
  | 'new_environment'
  | 'animation_batch'
  | 'story_canon_change'
  | 'protected_file_overwrite'
  | 'final_episode_export';

export interface ApprovalRequestRecord {
  id: string;
  projectId: string;
  category: ApprovalCategory;
  title: string;
  summary: string;
  targetId?: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedBy: string;
  requestedAt: number;
  decidedAt?: number;
  decisionNote?: string;
}

export interface ProductionHistoryEntry {
  id: string;
  projectId: string;
  timestamp: number;
  actor: 'user' | 'auto-cli' | 'terminal' | 'pipeline';
  category: 'project' | 'character' | 'canon' | 'episode' | 'storyboard' | 'blender' | 'audio' | 'approval' | 'continuity' | 'pipeline';
  action: string;
  detail: string;
}

export interface ScenePreparationPlan {
  sceneId: string;
  sceneTitle: string;
  projectId: string;
  generatedAt: number;
  canonFactsUsed: string[];
  characterRefsUsed: Array<{ characterId: string; name: string; refCount: number; hasVerifiedRig: boolean }>;
  requiredAssets: Array<{ assetId: string; name: string; kind: BlenderAssetKind; available: boolean; isReal3dAsset: boolean }>;
  missingAssets: string[];
  proposedCamera: string;
  proposedLighting: string;
  pythonScriptPreview: string;
  scriptValidated: boolean;
  scriptValidationNotes: string[];
  executionSteps: string[];
  requiresApproval: boolean;
  /** Strictly separates planning from real Blender execution/verification. */
  stageStatus: 'planned_only';
}

export interface AnimeProject {
  id: string;
  name: string;
  code: string;
  description: string;
  primaryLanguage: string;
  subtitleLanguage: string;
  localRootPath?: string;
  storyBible: StoryBibleEntry[];
  storyProposals: StoryProposal[];
  characters: CharacterAsset[];
  visualCanon: VisualCanon;
  seasons: SeasonRecord[];
  continuityIssues: ContinuityIssue[];
  blenderAssets: BlenderProductionAsset[];
  sceneTemplates: SceneTemplateRecord[];
  animationActions: AnimationActionRecord[];
  dialogueLines: DialogueLineRecord[];
  audioAssets: AudioAssetRecord[];
  subtitleCues: SubtitleCueRecord[];
  approvals: ApprovalRequestRecord[];
  history: ProductionHistoryEntry[];
  approvalRules: Record<ApprovalCategory, boolean>;
  createdAt: number;
  updatedAt: number;
}
