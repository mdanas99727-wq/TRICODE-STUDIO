/**
 * Phase 13 — Modular Domain Pack Registry & Untrusted Custom Pack Validator.
 *
 * Provides 14 built-in Domain Packs sharing ONE universal engine (no 14 separate apps)
 * and safe import/export validation for user-defined custom packs.
 */

import type {
  BuiltinDomainPackId,
  CustomFieldDef,
  DashboardSectionId,
  DomainPackDefinition,
  DomainPackId,
  UniversalAssetCategory,
  ValidationRuleDef,
} from './types.js';

const ALL_SECTIONS: DashboardSectionId[] = [
  'overview',
  'goals',
  'tasks',
  'milestones',
  'assets',
  'docs',
  'decisions',
  'deliverables',
  'domain_panel',
  'activity',
  'verifications',
];

const ALL_ASSET_CATEGORIES: UniversalAssetCategory[] = [
  'document',
  'image',
  'video',
  'audio',
  'source_code',
  'design_file',
  'model_3d',
  'blender_project',
  'presentation',
  'data_file',
  'archive',
  'custom',
];

const DANGEROUS_KEY_SET = new Set(['__proto__', 'constructor', 'prototype']);
const DANGEROUS_CODE_RE = /(<script\b|javascript:|eval\s*\(|new\s+Function|child_process|os\.system|bypassPermissions|autoApprove)/i;

export const BUILTIN_DOMAIN_PACKS: DomainPackDefinition[] = [
  {
    id: 'software-dev',
    name: 'Software Development',
    shortLabel: 'Software',
    description: 'Architecture, source code, tests, builds, Git reviews, and release management.',
    category: 'engineering',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Feature', 'Bug Fix', 'Refactor', 'Test', 'Architecture', 'Release'],
    assetCategories: ['source_code', 'document', 'data_file', 'archive'],
    workflowStages: ['Plan', 'Code', 'Test', 'Review', 'Build'],
    pipelineTemplateIds: ['blender-ffmpeg-git'],
    requiredTools: ['git', 'node', 'npm'],
    specializedAgents: ['architect', 'coder', 'reviewer', 'tester'],
    contextInstructions: 'Follow strict TypeScript typing, run unit tests before marking done, never commit secrets.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'domain_panel', 'assets', 'decisions', 'deliverables', 'activity', 'verifications'],
    validationRules: [
      { id: 'sw_tests', label: 'Tests Passing', description: 'Verify automated tests pass before release.', severity: 'blocker' },
      { id: 'sw_lint', label: 'Type Check Clean', description: 'Ensure zero compiler/type errors.', severity: 'warning' },
    ],
    customFields: [
      { key: 'repoUrl', label: 'Repository URL', type: 'text' },
      { key: 'branch', label: 'Default Branch', type: 'text' },
    ],
    supportedOperations: ['plan', 'code', 'test', 'review', 'build', 'git_status'],
  },
  {
    id: 'web-app-dev',
    name: 'Web & App Development',
    shortLabel: 'Web & App',
    description: 'Full-stack websites, SPAs, mobile-ready web apps, UI systems, and deployment checklists.',
    category: 'engineering',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['UI Component', 'API Route', 'State Logic', 'Responsive Check', 'Accessibility', 'Deploy Prep'],
    assetCategories: ['source_code', 'image', 'design_file', 'document'],
    workflowStages: ['Design', 'Build', 'Test', 'Verify UI', 'Package'],
    pipelineTemplateIds: [],
    requiredTools: ['node', 'npm', 'git'],
    specializedAgents: ['frontend', 'backend', 'qa'],
    contextInstructions: 'Validate responsiveness across desktop & mobile, verify console has zero errors.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'milestones', 'domain_panel', 'assets', 'deliverables', 'activity', 'verifications'],
    validationRules: [
      { id: 'web_build', label: 'Production Build', description: 'App bundles cleanly without missing imports.', severity: 'blocker' },
      { id: 'web_a11y', label: 'Accessibility Check', description: 'Interactive controls have clear labels.', severity: 'warning' },
    ],
    customFields: [
      { key: 'framework', label: 'Framework', type: 'select', options: ['React/Vite', 'Next.js', 'Vue', 'Svelte', 'Other'] },
    ],
    supportedOperations: ['plan', 'code', 'build', 'ui_verify', 'git_status'],
  },
  {
    id: 'ai-automation',
    name: 'AI & Automation',
    shortLabel: 'AI & Auto',
    description: 'Agent workflows, prompts, MCP integrations, evaluation rubrics, and automated pipelines.',
    category: 'engineering',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Prompt Design', 'Agent Flow', 'MCP Integration', 'Evaluation', 'Guardrail', 'Pipeline'],
    assetCategories: ['source_code', 'data_file', 'document'],
    workflowStages: ['Scope', 'Prototype', 'Evaluate', 'Harden', 'Deploy'],
    pipelineTemplateIds: [],
    requiredTools: ['node', 'python'],
    specializedAgents: ['orchestrator', 'evaluator', 'security'],
    contextInstructions: 'Keep API keys strictly server-side; validate outputs deterministically.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'docs', 'decisions', 'assets', 'deliverables', 'activity', 'verifications'],
    validationRules: [
      { id: 'ai_secrets', label: 'No Hardcoded Keys', description: 'Credentials stay in server secrets/vault.', severity: 'blocker' },
    ],
    customFields: [
      { key: 'targetModel', label: 'Primary Model', type: 'text' },
    ],
    supportedOperations: ['plan', 'prompt_design', 'evaluate', 'pipeline', 'code'],
  },
  {
    id: 'video-film',
    name: 'Video & Film Production',
    shortLabel: 'Video & Film',
    description: 'Footage organization, timelines, FFmpeg encoding, audio/subtitles, QA, and final exports.',
    category: 'media',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Script', 'Ingest Footage', 'Edit', 'Audio Mix', 'Subtitle', 'Render', 'QA Verify'],
    assetCategories: ['video', 'audio', 'image', 'document'],
    workflowStages: ['Plan', 'Process Media', 'Edit', 'Render', 'Verify'],
    pipelineTemplateIds: ['ffmpeg-video-processing', 'video-quality-verification', 'blender-to-ffmpeg'],
    requiredTools: ['ffmpeg', 'ffprobe'],
    specializedAgents: ['editor', 'audio_engineer', 'qa'],
    contextInstructions: 'Keep large raw footage local; run FFprobe verification before approving deliverables.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'domain_panel', 'assets', 'milestones', 'deliverables', 'activity', 'verifications'],
    validationRules: [
      { id: 'vid_ffprobe', label: 'FFprobe Verified', description: 'Final exports must pass resolution/codec/stream checks.', severity: 'blocker' },
    ],
    customFields: [
      { key: 'resolution', label: 'Target Resolution', type: 'select', options: ['1920x1080', '3840x2160', '1280x720', '1080x1920'] },
      { key: 'fps', label: 'FPS', type: 'number' },
    ],
    supportedOperations: ['plan', 'transcode', 'mux_audio', 'mux_subtitles', 'verify_media'],
  },
  {
    id: 'anime-production',
    name: 'Anime Production',
    shortLabel: 'Anime',
    description: 'Connects directly to Phase 12 Anime Studio: Story Bible, Character Visual Canon, Continuity, Storyboards & Blender pipelines.',
    category: 'media',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Story Canon', 'Character Sheet', 'Storyboard', 'Blender Scene', 'Animation', 'Dialogue/SRT', 'Render', 'Episode QA'],
    assetCategories: ['blender_project', 'model_3d', 'image', 'video', 'audio', 'document'],
    workflowStages: ['Story', 'Character Assets', 'Storyboard', 'Blender', 'Render', 'Episode Assembly'],
    pipelineTemplateIds: [
      'anime-scene-prep',
      'anime-shot-production',
      'anime-character-import-validation',
      'anime-character-animation',
      'anime-shot-rendering',
      'anime-dialogue-audio',
      'anime-subtitle-gen-validation',
      'anime-episode-assembly',
      'anime-episode-qa',
      'anime-final-export',
    ],
    requiredTools: ['blender', 'python', 'ffmpeg', 'ffprobe', 'git'],
    specializedAgents: ['showrunner', 'continuity_checker', 'blender_td', 'qa'],
    contextInstructions: 'Preserve locked Phase 12 Story Bible canon & character designs. Never fake renders, rigs, or generated audio.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'domain_panel', 'assets', 'milestones', 'deliverables', 'activity', 'verifications'],
    validationRules: [
      { id: 'anime_canon', label: 'Canon & Lock Guard', description: 'Locked characters and Story Bible entries require explicit approval to alter.', severity: 'blocker' },
      { id: 'anime_rigs', label: 'Verified Rigs', description: '2D references alone cannot substitute for rigged 3D models.', severity: 'warning' },
    ],
    customFields: [
      { key: 'primaryLanguage', label: 'Primary Dialogue Language', type: 'text' },
      { key: 'subtitleLanguage', label: 'Subtitle Language', type: 'text' },
    ],
    supportedOperations: ['plan', 'anime_studio', 'blender_prep', 'render', 'audio_prep', 'subtitle_mux', 'verify_media'],
  },
  {
    id: 'graphic-design',
    name: 'Graphic Design & Branding',
    shortLabel: 'Design',
    description: 'Brand kits, palettes, typography, references, layouts, revision history, and export specs.',
    category: 'design',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Brief', 'Moodboard', 'Logo/Mark', 'Color System', 'Typography', 'Revision', 'Export'],
    assetCategories: ['design_file', 'image', 'document', 'presentation'],
    workflowStages: ['Brief', 'Create Assets', 'Review', 'Revise', 'Export'],
    pipelineTemplateIds: [],
    requiredTools: [],
    specializedAgents: ['art_director', 'brand_designer'],
    contextInstructions: 'Track exact hex color palettes, typography pairings, and export formats consistently.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'domain_panel', 'assets', 'decisions', 'deliverables', 'activity'],
    validationRules: [
      { id: 'gd_exports', label: 'Export Formats Confirmed', description: 'List required SVG/PNG/PDF variants before handoff.', severity: 'warning' },
    ],
    customFields: [
      { key: 'primaryHex', label: 'Primary Brand Hex', type: 'text' },
    ],
    supportedOperations: ['plan', 'brief', 'palette_check', 'review', 'document'],
  },
  {
    id: 'design-2d-3d',
    name: '2D & 3D Design',
    shortLabel: '2D/3D',
    description: 'Concept art, 3D modeling, materials, lighting setups, Blender files, and asset audits.',
    category: 'design',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Concept', 'Blockout', 'Modeling', 'Materials', 'Lighting', 'Audit', 'Export'],
    assetCategories: ['model_3d', 'blender_project', 'design_file', 'image'],
    workflowStages: ['Concept', 'Model', 'Shade & Light', 'Audit', 'Export'],
    pipelineTemplateIds: ['blender-scene-render', 'anime-blender-env-prep'],
    requiredTools: ['blender', 'python'],
    specializedAgents: ['blender_td', 'lookdev'],
    contextInstructions: 'Always back up protected master .blend files before running automated Blender scripts.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'domain_panel', 'assets', 'deliverables', 'activity', 'verifications'],
    validationRules: [
      { id: 'd3_backup', label: 'Protected .blend Guard', description: 'Work on copies rather than overwriting master scenes.', severity: 'blocker' },
    ],
    customFields: [
      { key: 'renderEngine', label: 'Render Engine', type: 'select', options: ['AUTO', 'CYCLES_CPU', 'CYCLES_OPTIX', 'EEVEE'] },
    ],
    supportedOperations: ['plan', 'blender_inspect', 'blender_render', 'asset_audit'],
  },
  {
    id: 'animation',
    name: 'Animation',
    shortLabel: 'Animation',
    description: 'Character rigs, blocking, keyframes, animation actions, playblasts, and frame renders.',
    category: 'media',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Rig Check', 'Blocking', 'Spline Pass', 'Playblast', 'Render Frames', 'Composite'],
    assetCategories: ['blender_project', 'model_3d', 'video', 'image'],
    workflowStages: ['Rig Verify', 'Blocking', 'Polish', 'Render Sequence', 'Verify'],
    pipelineTemplateIds: ['blender-animation-render', 'anime-character-animation'],
    requiredTools: ['blender', 'ffmpeg', 'ffprobe'],
    specializedAgents: ['animator', 'blender_td'],
    contextInstructions: 'Confirm armature rigs and action datablocks exist in Blender before scheduling renders.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'domain_panel', 'assets', 'deliverables', 'activity', 'verifications'],
    validationRules: [
      { id: 'anim_rig', label: 'Armature Verified', description: 'Character shots require verified rigs.', severity: 'blocker' },
    ],
    customFields: [
      { key: 'frameRate', label: 'Frame Rate (FPS)', type: 'number' },
    ],
    supportedOperations: ['plan', 'blender_inspect', 'animation_audit', 'render_sequence'],
  },
  {
    id: 'audio-production',
    name: 'Audio & Music Production',
    shortLabel: 'Audio',
    description: 'Voiceovers, stems, SFX, mastering checklists, FFmpeg loudness normalization, and delivery.',
    category: 'media',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Record', 'Clean/Edit', 'Mix Stems', 'Normalize', 'Master', 'Verify'],
    assetCategories: ['audio', 'document', 'data_file'],
    workflowStages: ['Capture', 'Edit', 'Mix', 'Normalize', 'Verify'],
    pipelineTemplateIds: ['anime-dialogue-audio'],
    requiredTools: ['ffmpeg', 'ffprobe'],
    specializedAgents: ['audio_engineer'],
    contextInstructions: 'Verify sample rate, channels, and clipping via FFprobe before marking masters approved.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'domain_panel', 'assets', 'deliverables', 'activity'],
    validationRules: [
      { id: 'aud_probe', label: 'Stream Check', description: 'Verify final audio container and loudness metadata.', severity: 'warning' },
    ],
    customFields: [
      { key: 'sampleRate', label: 'Sample Rate (Hz)', type: 'select', options: ['44100', '48000', '96000'] },
    ],
    supportedOperations: ['plan', 'audio_normalize', 'verify_media'],
  },
  {
    id: 'research-docs',
    name: 'Research & Documentation',
    shortLabel: 'Research',
    description: 'Sources, citations, structured notes, evidence synthesis, technical reports, and reviews.',
    category: 'knowledge',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Source Gathering', 'Reading Notes', 'Synthesis', 'Citation Check', 'Draft Report', 'Review'],
    assetCategories: ['document', 'data_file', 'presentation', 'image'],
    workflowStages: ['Research', 'Collect Sources', 'Analyze', 'Draft', 'Review'],
    pipelineTemplateIds: [],
    requiredTools: [],
    specializedAgents: ['researcher', 'technical_writer', 'reviewer'],
    contextInstructions: 'Distinguish verified cited facts from hypotheses; keep source links intact.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'domain_panel', 'docs', 'assets', 'decisions', 'deliverables', 'activity'],
    validationRules: [
      { id: 'res_cite', label: 'Sources Cited', description: 'Key claims should link back to recorded sources.', severity: 'warning' },
    ],
    customFields: [
      { key: 'citationStyle', label: 'Citation Style', type: 'select', options: ['APA', 'MLA', 'IEEE', 'Chicago', 'Markdown Links'] },
    ],
    supportedOperations: ['plan', 'research', 'document', 'review'],
  },
  {
    id: 'business-marketing',
    name: 'Business & Marketing',
    shortLabel: 'Business',
    description: 'Campaigns, strategies, content calendars, brand positioning, deliverables, and KPI logs.',
    category: 'business',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Strategy', 'Campaign Plan', 'Copywriting', 'Content Piece', 'Launch Prep', 'Review KPIs'],
    assetCategories: ['presentation', 'document', 'image', 'video', 'data_file'],
    workflowStages: ['Strategy', 'Brief', 'Produce', 'Approve', 'Launch & Measure'],
    pipelineTemplateIds: [],
    requiredTools: [],
    specializedAgents: ['strategist', 'copywriter'],
    contextInstructions: 'Align deliverables with audience, channel constraints, and launch milestones.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'milestones', 'domain_panel', 'assets', 'decisions', 'deliverables', 'activity'],
    validationRules: [
      { id: 'biz_approval', label: 'Launch Sign-Off', description: 'External campaigns require explicit approval before release.', severity: 'warning' },
    ],
    customFields: [
      { key: 'targetAudience', label: 'Target Audience', type: 'text' },
    ],
    supportedOperations: ['plan', 'strategy', 'copywriting', 'document'],
  },
  {
    id: 'education-learning',
    name: 'Education & Learning',
    shortLabel: 'Education',
    description: 'Courses, curricula, lesson plans, study notes, exercises, and progress tracking.',
    category: 'knowledge',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Curriculum', 'Lesson Plan', 'Exercise', 'Reading', 'Quiz/Review', 'Capstone'],
    assetCategories: ['document', 'presentation', 'video', 'audio', 'data_file'],
    workflowStages: ['Outline', 'Author', 'Practice', 'Assess', 'Refine'],
    pipelineTemplateIds: [],
    requiredTools: [],
    specializedAgents: ['tutor', 'curriculum_designer'],
    contextInstructions: 'Sequence concepts from prerequisites to mastery with clear completion criteria.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'milestones', 'domain_panel', 'docs', 'assets', 'deliverables', 'activity'],
    validationRules: [
      { id: 'edu_obj', label: 'Learning Outcomes Defined', description: 'Each module needs measurable objectives.', severity: 'info' },
    ],
    customFields: [
      { key: 'difficultyLevel', label: 'Level', type: 'select', options: ['Beginner', 'Intermediate', 'Advanced'] },
    ],
    supportedOperations: ['plan', 'outline', 'document', 'review'],
  },
  {
    id: 'data-analysis',
    name: 'Data Analysis',
    shortLabel: 'Data',
    description: 'Datasets, cleaning scripts, notebooks, charts, statistical findings, and reports.',
    category: 'knowledge',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Ingest Data', 'Clean/Validate', 'Analyze', 'Visualize', 'Interpret', 'Report'],
    assetCategories: ['data_file', 'source_code', 'document', 'presentation', 'image'],
    workflowStages: ['Ingest', 'Clean', 'Analyze', 'Visualize', 'Report'],
    pipelineTemplateIds: [],
    requiredTools: ['python', 'node'],
    specializedAgents: ['analyst', 'reviewer'],
    contextInstructions: 'Document data provenance, assumptions, and units; never fabricate metrics.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'domain_panel', 'assets', 'docs', 'deliverables', 'activity'],
    validationRules: [
      { id: 'data_prov', label: 'Data Provenance', description: 'Record source and date for every dataset.', severity: 'warning' },
    ],
    customFields: [
      { key: 'primaryFormat', label: 'Format', type: 'select', options: ['CSV', 'JSON', 'Parquet', 'Excel', 'SQL'] },
    ],
    supportedOperations: ['plan', 'analyze', 'script', 'document'],
  },
  {
    id: 'custom',
    name: 'General Custom Project',
    shortLabel: 'Custom',
    description: 'Flexible universal workspace for any personal, creative, operational, or hybrid initiative.',
    category: 'general',
    isBuiltin: true,
    isTrusted: true,
    version: '1.0.0',
    taskTypes: ['Task', 'Milestone Prep', 'Review', 'Deliverable'],
    assetCategories: ALL_ASSET_CATEGORIES,
    workflowStages: ['Plan', 'Execute', 'Review', 'Complete'],
    pipelineTemplateIds: [],
    requiredTools: [],
    specializedAgents: ['orchestrator'],
    contextInstructions: 'Keep goals, decisions, tasks, and deliverables updated clearly.',
    defaultDashboardSections: ['overview', 'goals', 'tasks', 'milestones', 'assets', 'docs', 'decisions', 'deliverables', 'activity'],
    validationRules: [],
    customFields: [],
    supportedOperations: ['plan', 'document', 'review'],
  },
];

export function getAllDomainPacks(customPacks: DomainPackDefinition[] = []): DomainPackDefinition[] {
  return [...BUILTIN_DOMAIN_PACKS, ...customPacks];
}

export function getDomainPackById(
  id: DomainPackId,
  customPacks: DomainPackDefinition[] = []
): DomainPackDefinition {
  return (
    customPacks.find((p) => p.id === id) ||
    BUILTIN_DOMAIN_PACKS.find((p) => p.id === id) ||
    BUILTIN_DOMAIN_PACKS.find((p) => p.id === 'custom')!
  );
}

export function isBuiltinDomainPackId(id: string): id is BuiltinDomainPackId {
  return BUILTIN_DOMAIN_PACKS.some((p) => p.id === id);
}

function hasUnsafeContent(value: unknown, depth = 0): boolean {
  if (depth > 6) return true;
  if (typeof value === 'string') return DANGEROUS_CODE_RE.test(value);
  if (Array.isArray(value)) return value.some((item) => hasUnsafeContent(item, depth + 1));
  if (value && typeof value === 'object') {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (DANGEROUS_KEY_SET.has(key)) return true;
      if (hasUnsafeContent((value as Record<string, unknown>)[key], depth + 1)) return true;
    }
  }
  return false;
}

export interface DomainPackValidationResult {
  valid: boolean;
  errors: string[];
  pack?: DomainPackDefinition;
}

/**
 * Strictly validates an untrusted custom domain pack definition (e.g. JSON import).
 * Blocks arbitrary code patterns, prototype pollution, and permission bypass flags.
 */
export function validateDomainPackConfig(raw: unknown): DomainPackValidationResult {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['Domain pack config must be a JSON object.'] };
  }
  if (hasUnsafeContent(raw)) {
    return {
      valid: false,
      errors: ['Domain pack rejected: contains unsafe script/code pattern, prototype key, or permission-bypass directive.'],
    };
  }

  const obj = raw as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  const rawId = typeof obj.id === 'string' ? obj.id.trim().toLowerCase() : '';
  const id = rawId.replace(/[^a-z0-9_-]/g, '');

  if (name.length < 2 || name.length > 80) {
    errors.push('Pack "name" must be 2–80 characters.');
  }
  if (id.length < 2 || id.length > 64) {
    errors.push('Pack "id" must be 2–64 characters (a-z, 0-9, -, _).');
  }
  if (isBuiltinDomainPackId(id)) {
    errors.push(`Pack id "${id}" collides with a built-in domain pack.`);
  }

  const toStringList = (val: unknown, max: number): string[] => {
    if (!Array.isArray(val)) return [];
    return val
      .filter((x): x is string => typeof x === 'string')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s.length <= 80)
      .slice(0, max);
  };

  const taskTypes = toStringList(obj.taskTypes, 20);
  const workflowStages = toStringList(obj.workflowStages, 12);
  const assetCategories = toStringList(obj.assetCategories, 12).filter((c): c is UniversalAssetCategory =>
    ALL_ASSET_CATEGORIES.includes(c as UniversalAssetCategory)
  );
  const dashboardSections = toStringList(obj.defaultDashboardSections, 11).filter((s): s is DashboardSectionId =>
    ALL_SECTIONS.includes(s as DashboardSectionId)
  );

  const customFields: CustomFieldDef[] = Array.isArray(obj.customFields)
    ? obj.customFields
        .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
        .slice(0, 15)
        .map((f) => ({
          key: String(f.key || '').replace(/[^a-zA-Z0-9_]/g, '').slice(0, 40),
          label: String(f.label || '').trim().slice(0, 60),
          type: (['text', 'number', 'select', 'boolean', 'date'].includes(String(f.type))
            ? String(f.type)
            : 'text') as CustomFieldDef['type'],
          options: toStringList(f.options, 12),
          required: Boolean(f.required),
        }))
        .filter((f) => f.key.length > 0 && f.label.length > 0)
    : [];

  const validationRules: ValidationRuleDef[] = Array.isArray(obj.validationRules)
    ? obj.validationRules
        .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
        .slice(0, 12)
        .map((r, idx) => ({
          id: String(r.id || `rule_${idx}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40),
          label: String(r.label || '').trim().slice(0, 80),
          description: String(r.description || '').trim().slice(0, 240),
          severity: (['info', 'warning', 'blocker'].includes(String(r.severity))
            ? String(r.severity)
            : 'warning') as ValidationRuleDef['severity'],
        }))
        .filter((r) => r.label.length > 0)
    : [];

  if (errors.length > 0) return { valid: false, errors };

  const now = Date.now();
  const pack: DomainPackDefinition = {
    id,
    name,
    shortLabel: typeof obj.shortLabel === 'string' && obj.shortLabel.trim() ? obj.shortLabel.trim().slice(0, 24) : name.slice(0, 18),
    description: typeof obj.description === 'string' ? obj.description.trim().slice(0, 320) : '',
    category: (['engineering', 'media', 'design', 'knowledge', 'business', 'general'].includes(String(obj.category))
      ? String(obj.category)
      : 'general') as DomainPackDefinition['category'],
    isBuiltin: false,
    // Imported packs are always marked untrusted until explicitly reviewed by user
    isTrusted: false,
    version: typeof obj.version === 'string' ? obj.version.trim().slice(0, 20) : '1.0.0',
    taskTypes: taskTypes.length > 0 ? taskTypes : ['Task', 'Review', 'Deliverable'],
    assetCategories: assetCategories.length > 0 ? assetCategories : ['document', 'image', 'custom'],
    workflowStages: workflowStages.length > 0 ? workflowStages : ['Plan', 'Execute', 'Review', 'Done'],
    pipelineTemplateIds: [],
    requiredTools: toStringList(obj.requiredTools, 8),
    specializedAgents: toStringList(obj.specializedAgents, 6),
    contextInstructions: typeof obj.contextInstructions === 'string' ? obj.contextInstructions.trim().slice(0, 1200) : '',
    defaultDashboardSections:
      dashboardSections.length > 0
        ? dashboardSections
        : ['overview', 'goals', 'tasks', 'assets', 'docs', 'deliverables', 'activity'],
    validationRules,
    customFields,
    supportedOperations: ['plan', 'document', 'review'],
    createdAt: now,
    updatedAt: now,
  };

  return { valid: true, errors: [], pack };
}

export function createCustomDomainPack(params: {
  id: string;
  name: string;
  shortLabel?: string;
  description?: string;
  category?: DomainPackDefinition['category'];
  taskTypes: string[];
  assetCategories: UniversalAssetCategory[];
  workflowStages: string[];
  contextInstructions?: string;
  customFields?: CustomFieldDef[];
  validationRules?: ValidationRuleDef[];
}): DomainPackValidationResult {
  const res = validateDomainPackConfig(params);
  if (res.valid && res.pack) {
    // User-created directly inside the studio UI
    res.pack.isTrusted = true;
  }
  return res;
}

export function exportDomainPackJson(pack: DomainPackDefinition): string {
  const clean = {
    schemaVersion: 1,
    id: pack.id,
    name: pack.name,
    shortLabel: pack.shortLabel,
    description: pack.description,
    category: pack.category,
    version: pack.version,
    taskTypes: pack.taskTypes,
    assetCategories: pack.assetCategories,
    workflowStages: pack.workflowStages,
    requiredTools: pack.requiredTools,
    specializedAgents: pack.specializedAgents,
    contextInstructions: pack.contextInstructions,
    defaultDashboardSections: pack.defaultDashboardSections,
    validationRules: pack.validationRules,
    customFields: pack.customFields,
  };
  return JSON.stringify(clean, null, 2);
}

export function importCustomDomainPackJson(jsonText: string): DomainPackValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return { valid: false, errors: [`Invalid JSON: ${(err as Error).message}`] };
  }
  return validateDomainPackConfig(parsed);
}
