/**
 * Phase 13 — Pure Deterministic Universal Project Engine.
 *
 * Powers all 14 built-in domain packs + validated custom packs using ONE shared engine:
 *  - Isolated project CRUD & soft-delete/restore
 *  - Task engine with subtasks, checklists, cycle-detecting dependency checks & pipeline links
 *  - Universal Asset Library with versioning, tagging, filtering & local-only binary guard
 *  - Milestones, documentation, decisions, deliverables & activity history
 *  - Universal project- & account-isolated keyword search (no fake semantic search)
 *  - AI Project Assistant planner (explicitly refuses unsupported operations)
 *  - Memory Engine bridge (Phase 8 exact MemoryEntry schema)
 *  - Cloud-sync sanitizer (strips OS paths/thumbnails) & conflict-detecting merger
 */

import type { MemoryEntry } from '../../shared/types.js';
import type { AnimeProject } from '../anime/types.js';
import { getDomainPackById } from './domainPacks.js';
import type {
  DomainPackDefinition,
  DomainPackId,
  ObjectivePlanResult,
  ProjectActivityEntry,
  ProjectConflictRecord,
  ProjectDecision,
  ProjectDeliverable,
  ProjectDocument,
  ProjectMilestone,
  UniversalAsset,
  UniversalAssetCategory,
  UniversalSearchResult,
  UniversalTask,
  UniversalTaskPriority,
  UniversalTaskStatus,
  UniversalProject,
} from './types.js';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function appendProjectActivity(
  project: UniversalProject,
  entry: Omit<ProjectActivityEntry, 'id' | 'timestamp'>
): UniversalProject {
  const now = Date.now();
  const next: ProjectActivityEntry = {
    id: makeId('act'),
    timestamp: now,
    ...entry,
  };
  return {
    ...project,
    activityHistory: [next, ...project.activityHistory].slice(0, 250),
    version: project.version + 1,
    syncStatus: project.ownerId ? 'pending_sync' : 'local_only',
    updatedAt: now,
  };
}

export function createUniversalProject(params: {
  name: string;
  code?: string;
  description?: string;
  domainId: DomainPackId;
  customPackId?: string;
  customPacks?: DomainPackDefinition[];
  ownerId?: string;
  goals?: string[];
  requirements?: string[];
  localWorkspacePath?: string;
  linkedAnimeProjectId?: string;
}): UniversalProject {
  const pack = getDomainPackById(params.customPackId || params.domainId, params.customPacks);
  const now = Date.now();
  const cleanCode =
    (params.code || params.name)
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '')
      .slice(0, 10) || 'PRJ';
  const id = `proj_${cleanCode.toLowerCase()}_${now.toString(36)}_${Math.random().toString(36).slice(2, 4)}`;

  const project: UniversalProject = {
    id,
    ownerId: params.ownerId,
    name: params.name.trim() || 'Untitled Project',
    code: cleanCode,
    description: params.description?.trim() || '',
    domainId: pack.id,
    customPackId: pack.isBuiltin ? undefined : pack.id,
    goals: (params.goals || []).map((g) => g.trim()).filter(Boolean),
    requirements: (params.requirements || []).map((r) => r.trim()).filter(Boolean),
    contextInstructions: pack.contextInstructions,
    dependencies: [...pack.requiredTools],
    tasks: [],
    milestones: [],
    documents: [],
    assets: [],
    decisions: [],
    deliverables: [],
    activityHistory: [
      {
        id: makeId('act'),
        timestamp: now,
        actor: 'user',
        category: 'project',
        action: 'created',
        detail: `Created ${pack.name} project "${params.name.trim() || 'Untitled Project'}" (${cleanCode}).`,
      },
    ],
    domainData: {
      ...(params.linkedAnimeProjectId ? { linkedAnimeProjectId: params.linkedAnimeProjectId } : {}),
    },
    approvalStatus: 'draft',
    version: 1,
    syncStatus: params.ownerId ? 'pending_sync' : 'local_only',
    conflicts: [],
    localWorkspacePath: params.localWorkspacePath?.trim() || undefined,
    createdAt: now,
    updatedAt: now,
  };
  return project;
}

export function softDeleteUniversalProject(project: UniversalProject): UniversalProject {
  return appendProjectActivity(
    { ...project, deletedAt: Date.now() },
    { actor: 'user', category: 'project', action: 'deleted', detail: `Archived/deleted project "${project.name}".` }
  );
}

export function restoreUniversalProject(project: UniversalProject): UniversalProject {
  return appendProjectActivity(
    { ...project, deletedAt: undefined },
    { actor: 'user', category: 'project', action: 'restored', detail: `Restored project "${project.name}".` }
  );
}

// ---------- Task & Workflow Engine ----------

export function addTaskToProject(
  project: UniversalProject,
  params: {
    title: string;
    description?: string;
    taskType?: string;
    priority?: UniversalTaskPriority;
    assignee?: string;
    dependsOnTaskIds?: string[];
    deadline?: string;
    approvalRequired?: boolean;
    completionCriteria?: string;
    linkedPipelineTemplateId?: string;
    subtasks?: string[];
    checklist?: string[];
  }
): UniversalProject {
  const now = Date.now();
  const task: UniversalTask = {
    id: makeId('task'),
    projectId: project.id,
    title: params.title.trim() || 'Untitled Task',
    description: params.description?.trim() || '',
    taskType: params.taskType || 'Task',
    status: 'todo',
    priority: params.priority || 'medium',
    assignee: params.assignee?.trim() || undefined,
    subtasks: (params.subtasks || []).filter(Boolean).map((t) => ({ id: makeId('sub'), title: t.trim(), done: false })),
    checklist: (params.checklist || []).filter(Boolean).map((l) => ({ id: makeId('chk'), label: l.trim(), checked: false })),
    dependsOnTaskIds: params.dependsOnTaskIds || [],
    attachments: [],
    notes: '',
    deadline: params.deadline,
    approvalRequired: Boolean(params.approvalRequired),
    approvalStatus: params.approvalRequired ? 'pending_review' : 'draft',
    completionCriteria: params.completionCriteria?.trim() || '',
    linkedPipelineTemplateId: params.linkedPipelineTemplateId,
    createdAt: now,
    updatedAt: now,
  };
  return appendProjectActivity(
    { ...project, tasks: [...project.tasks, task] },
    { actor: 'user', category: 'task', action: 'task_added', detail: `Added task "${task.title}" (${task.priority}).` }
  );
}

export function updateTaskInProject(
  project: UniversalProject,
  taskId: string,
  patch: Partial<Omit<UniversalTask, 'id' | 'projectId' | 'createdAt'>>
): UniversalProject {
  const now = Date.now();
  const target = project.tasks.find((t) => t.id === taskId);
  if (!target) return project;
  const tasks = project.tasks.map((t) => (t.id === taskId ? { ...t, ...patch, updatedAt: now } : t));
  return appendProjectActivity(
    { ...project, tasks },
    {
      actor: 'user',
      category: 'task',
      action: 'task_updated',
      detail: `Updated task "${target.title}"${patch.status ? ` → ${patch.status}` : ''}.`,
    }
  );
}

export function toggleSubtaskInProject(
  project: UniversalProject,
  taskId: string,
  subtaskId: string
): UniversalProject {
  const tasks = project.tasks.map((t) =>
    t.id === taskId
      ? {
          ...t,
          subtasks: t.subtasks.map((s) => (s.id === subtaskId ? { ...s, done: !s.done } : s)),
          updatedAt: Date.now(),
        }
      : t
  );
  return { ...project, tasks, version: project.version + 1, updatedAt: Date.now() };
}

export function validateTaskDependencies(tasks: UniversalTask[]): {
  valid: boolean;
  errors: string[];
  cycles: string[];
} {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const errors: string[] = [];
  const cycles: string[] = [];

  for (const t of tasks) {
    for (const dep of t.dependsOnTaskIds) {
      if (dep === t.id) errors.push(`Task "${t.title}" cannot depend on itself.`);
      else if (!byId.has(dep)) errors.push(`Task "${t.title}" depends on missing task ID "${dep}".`);
    }
  }

  // DFS cycle detection
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const dfs = (id: string, trail: string[]) => {
    if (visiting.has(id)) {
      cycles.push(`Cycle detected: ${[...trail.slice(trail.indexOf(id)), id].join(' → ')}`);
      return;
    }
    if (visited.has(id)) return;
    visiting.add(id);
    const task = byId.get(id);
    if (task) {
      for (const dep of task.dependsOnTaskIds) {
        if (byId.has(dep)) dfs(dep, [...trail, id]);
      }
    }
    visiting.delete(id);
    visited.add(id);
  };

  for (const t of tasks) {
    if (!visited.has(t.id)) dfs(t.id, []);
  }

  return { valid: errors.length === 0 && cycles.length === 0, errors, cycles };
}

export function computeProjectProgress(project: UniversalProject): {
  totalTasks: number;
  doneTasks: number;
  inProgressTasks: number;
  blockedTasks: number;
  pendingApprovals: number;
  percentComplete: number;
} {
  const totalTasks = project.tasks.length;
  const doneTasks = project.tasks.filter((t) => t.status === 'done').length;
  const inProgressTasks = project.tasks.filter((t) => t.status === 'in_progress').length;
  const blockedTasks = project.tasks.filter((t) => t.status === 'blocked').length;
  const pendingApprovals = project.tasks.filter(
    (t) => t.approvalRequired && t.approvalStatus === 'pending_review'
  ).length;
  const percentComplete = totalTasks === 0 ? 0 : Math.round((doneTasks / totalTasks) * 100);
  return { totalTasks, doneTasks, inProgressTasks, blockedTasks, pendingApprovals, percentComplete };
}

export function resolveWorkflowTemplateForTask(
  project: UniversalProject,
  task: UniversalTask,
  customPacks: DomainPackDefinition[] = []
): string | undefined {
  if (task.linkedPipelineTemplateId) return task.linkedPipelineTemplateId;
  const pack = getDomainPackById(project.customPackId || project.domainId, customPacks);
  const text = `${task.title} ${task.taskType} ${task.description}`.toLowerCase();
  if (/anime|lton/.test(text) && /scene/.test(text)) return 'anime-scene-prep';
  if (/subtitle|srt/.test(text)) return 'anime-subtitle-gen-validation';
  if (/audio|dialogue|voice/.test(text)) return 'anime-dialogue-audio';
  if (/render/.test(text) && /blender|3d|shot/.test(text)) return 'blender-scene-render';
  if (/animat/.test(text)) return 'blender-animation-render';
  if (/encode|transcode|ffmpeg|video/.test(text)) return 'ffmpeg-video-processing';
  if (/verify|qa|ffprobe/.test(text)) return 'video-quality-verification';
  return pack.pipelineTemplateIds[0];
}

// ---------- Universal Asset Library ----------

const LARGE_BINARY_CATEGORIES = new Set<UniversalAssetCategory>([
  'video',
  'audio',
  'model_3d',
  'blender_project',
  'archive',
]);

export function addAssetToProject(
  project: UniversalProject,
  params: {
    name: string;
    category: UniversalAssetCategory;
    source?: UniversalAsset['source'];
    localLocation?: string;
    mimeType?: string;
    sizeBytes?: number;
    tags?: string[];
    dependencies?: string[];
    previewSummary?: string;
  }
): UniversalProject {
  const now = Date.now();
  const isLargeBinary =
    LARGE_BINARY_CATEGORIES.has(params.category) || Boolean(params.sizeBytes && params.sizeBytes > 2 * 1024 * 1024);
  const asset: UniversalAsset = {
    id: makeId('ast'),
    projectId: project.id,
    name: params.name.trim() || 'Untitled Asset',
    category: params.category,
    source: params.source || 'local',
    version: 1,
    versionHistory: [
      {
        version: 1,
        localLocation: params.localLocation?.trim() || undefined,
        note: 'Initial asset registered.',
        createdAt: now,
        createdBy: 'user',
      },
    ],
    localLocation: params.localLocation?.trim() || undefined,
    mimeType: params.mimeType,
    sizeBytes: params.sizeBytes,
    isLargeBinary,
    tags: (params.tags || []).map((t) => t.trim()).filter(Boolean),
    dependencies: params.dependencies || [],
    approvalStatus: 'draft',
    previewSummary: params.previewSummary?.trim() || undefined,
    createdAt: now,
    updatedAt: now,
  };
  return appendProjectActivity(
    { ...project, assets: [asset, ...project.assets] },
    {
      actor: 'user',
      category: 'asset',
      action: 'asset_registered',
      detail: `Registered ${asset.category} asset "${asset.name}"${isLargeBinary ? ' (kept local)' : ''}.`,
    }
  );
}

export function addAssetVersion(
  project: UniversalProject,
  assetId: string,
  params: { note: string; localLocation?: string; createdBy?: string }
): UniversalProject {
  const now = Date.now();
  const target = project.assets.find((a) => a.id === assetId);
  if (!target) return project;
  const nextVer = target.version + 1;
  const assets = project.assets.map((a) =>
    a.id === assetId
      ? {
          ...a,
          version: nextVer,
          localLocation: params.localLocation?.trim() || a.localLocation,
          versionHistory: [
            {
              version: nextVer,
              localLocation: params.localLocation?.trim() || a.localLocation,
              note: params.note.trim() || `Version ${nextVer}`,
              createdAt: now,
              createdBy: params.createdBy || 'user',
            },
            ...a.versionHistory,
          ].slice(0, 50),
          updatedAt: now,
        }
      : a
  );
  return appendProjectActivity(
    { ...project, assets },
    {
      actor: 'user',
      category: 'asset',
      action: 'asset_versioned',
      detail: `Added v${nextVer} for asset "${target.name}".`,
    }
  );
}

export function searchProjectAssets(
  project: UniversalProject,
  query: string,
  filters?: { category?: UniversalAssetCategory; tag?: string }
): UniversalAsset[] {
  const q = query.trim().toLowerCase();
  return project.assets.filter((a) => {
    if (filters?.category && a.category !== filters.category) return false;
    if (filters?.tag && !a.tags.some((t) => t.toLowerCase() === filters.tag!.toLowerCase())) return false;
    if (!q) return true;
    const hay = `${a.name} ${a.category} ${a.tags.join(' ')} ${a.previewSummary || ''}`.toLowerCase();
    return hay.includes(q);
  });
}

// ---------- Milestones, Docs, Decisions & Deliverables ----------

export function addMilestoneToProject(
  project: UniversalProject,
  params: { title: string; description?: string; dueDate?: string }
): UniversalProject {
  const m: ProjectMilestone = {
    id: makeId('ms'),
    title: params.title.trim() || 'Untitled Milestone',
    description: params.description?.trim() || '',
    dueDate: params.dueDate,
    status: 'planned',
    linkedTaskIds: [],
    updatedAt: Date.now(),
  };
  return appendProjectActivity(
    { ...project, milestones: [...project.milestones, m] },
    { actor: 'user', category: 'project', action: 'milestone_added', detail: `Added milestone "${m.title}".` }
  );
}

export function addDocumentToProject(
  project: UniversalProject,
  params: { title: string; kind?: ProjectDocument['kind']; content: string; tags?: string[] }
): UniversalProject {
  const d: ProjectDocument = {
    id: makeId('doc'),
    title: params.title.trim() || 'Untitled Document',
    kind: params.kind || 'spec',
    content: params.content,
    tags: (params.tags || []).map((t) => t.trim()).filter(Boolean),
    version: 1,
    updatedAt: Date.now(),
  };
  return appendProjectActivity(
    { ...project, documents: [d, ...project.documents] },
    { actor: 'user', category: 'doc', action: 'document_added', detail: `Added document "${d.title}".` }
  );
}

export function addDecisionToProject(
  project: UniversalProject,
  params: { title: string; decision: string; rationale?: string }
): UniversalProject {
  const dec: ProjectDecision = {
    id: makeId('dec'),
    title: params.title.trim() || 'Decision',
    decision: params.decision.trim(),
    rationale: params.rationale?.trim() || '',
    status: 'accepted',
    decidedAt: Date.now(),
  };
  return appendProjectActivity(
    { ...project, decisions: [dec, ...project.decisions] },
    { actor: 'user', category: 'decision', action: 'decision_recorded', detail: `Recorded decision "${dec.title}".` }
  );
}

export function addDeliverableToProject(
  project: UniversalProject,
  params: { title: string; format: string; dueDate?: string; notes?: string }
): UniversalProject {
  const del: ProjectDeliverable = {
    id: makeId('del'),
    title: params.title.trim() || 'Deliverable',
    format: params.format.trim() || 'Unspecified',
    status: 'planned',
    assetIds: [],
    dueDate: params.dueDate,
    notes: params.notes?.trim() || '',
    updatedAt: Date.now(),
  };
  return appendProjectActivity(
    { ...project, deliverables: [del, ...project.deliverables] },
    { actor: 'user', category: 'deliverable', action: 'deliverable_added', detail: `Added deliverable "${del.title}".` }
  );
}

// ---------- Memory Engine Bridge (Phase 8 Compatible) ----------

export function buildProjectMemoryEntries(project: UniversalProject): MemoryEntry[] {
  const now = Date.now();
  const content = [
    `Project: ${project.name} (${project.code}) — Domain: ${project.domainId}`,
    project.description ? `Description: ${project.description}` : '',
    project.contextInstructions ? `Instructions: ${project.contextInstructions}` : '',
    ...project.goals.map((g) => `- GOAL: ${g}`),
    ...project.decisions.filter((d) => d.status === 'accepted').slice(0, 6).map((d) => `- DECISION: ${d.title} — ${d.decision}`),
  ]
    .filter(Boolean)
    .join('\n');

  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    hash = ((hash << 5) - hash + content.charCodeAt(i)) | 0;
  }

  return [
    {
      id: `mem_proj_${project.id}_context`,
      scope: 'project',
      workspaceId: project.id,
      category: 'instruction',
      title: `[${project.code}] Project Context & Goals`,
      content,
      tags: ['project', project.domainId, project.code.toLowerCase()],
      source: 'manual',
      sourceRef: `Universal Projects (${project.code})`,
      origin: 'user',
      confidence: 1,
      relevance: 0.95,
      pinned: true,
      verificationStatus: 'verified',
      version: project.version,
      history: [],
      contentHash: `proj_${(hash >>> 0).toString(16)}`,
      createdAt: project.createdAt || now,
      updatedAt: project.updatedAt || now,
      accessCount: 0,
    },
  ];
}

// ---------- Universal AI Project Assistant Planner ----------

export function planUniversalObjective(params: {
  goal: string;
  projects: UniversalProject[];
  activeProjectId?: string;
  customPacks?: DomainPackDefinition[];
  availableLocalTools?: string[];
  animeProjects?: AnimeProject[];
}): ObjectivePlanResult {
  const g = params.goal.trim().toLowerCase();
  if (!g) {
    return {
      supported: false,
      unsupportedReason: 'Objective is empty.',
      summary: 'Provide an objective to plan.',
      plannedTasks: [],
      selectedAgents: [],
      missingDependencies: [],
      requiresApproval: false,
      stageStatus: 'unsupported',
    };
  }

  // Flag explicitly unsupported external proprietary actions honestly
  if (/\b(generate.*midjourney|runway.*gen|sora.*video|purchase.*domain|send.*wire.*transfer)\b/i.test(g)) {
    return {
      supported: false,
      unsupportedReason: 'Requested operation depends on an unsupported external service or real-world financial transaction.',
      summary: 'Cannot plan unsupported external operation; TriCode uses local/connected tools only.',
      plannedTasks: [],
      selectedAgents: [],
      missingDependencies: [],
      requiresApproval: true,
      stageStatus: 'unsupported',
    };
  }

  // Identify matching project or infer domain from objective
  let matched =
    params.projects.find((p) => !p.deletedAt && (g.includes(p.code.toLowerCase()) || g.includes(p.name.toLowerCase()))) ||
    params.projects.find((p) => !p.deletedAt && p.id === params.activeProjectId);

  let inferredDomain: DomainPackId = matched?.customPackId || matched?.domainId || 'custom';
  if (!matched) {
    if (/\b(lton|anime|episode|storyboard)\b/.test(g)) inferredDomain = 'anime-production';
    else if (/\b(portfolio|website|web app|landing page|react|next\.js)\b/.test(g)) inferredDomain = 'web-app-dev';
    else if (/\b(marketing|campaign|launch|brand strategy|calendar)\b/.test(g)) inferredDomain = 'business-marketing';
    else if (/\b(video|edit|publication|youtube|encode|subtitle|ffmpeg)\b/.test(g)) inferredDomain = 'video-film';
    else if (/\b(research|report|citation|literature)\b/.test(g)) inferredDomain = 'research-docs';
    else if (/\b(blender|environment|3d|model|material)\b/.test(g)) inferredDomain = 'design-2d-3d';
    else if (/\b(logo|brand|typography|palette|poster)\b/.test(g)) inferredDomain = 'graphic-design';
    else if (/\b(audio|podcast|master|stem|voiceover)\b/.test(g)) inferredDomain = 'audio-production';
    else if (/\b(dataset|csv|analysis|chart|statistics)\b/.test(g)) inferredDomain = 'data-analysis';
    else if (/\b(course|lesson|curriculum|study)\b/.test(g)) inferredDomain = 'education-learning';
    else if (/\b(agent|prompt|mcp|eval|automation)\b/.test(g)) inferredDomain = 'ai-automation';
    else if (/\b(code|api|bug|refactor|cli|software)\b/.test(g)) inferredDomain = 'software-dev';
  }

  const pack = getDomainPackById(inferredDomain, params.customPacks);
  const avail = new Set((params.availableLocalTools || []).map((t) => t.toLowerCase()));
  const missingDependencies =
    params.availableLocalTools !== undefined
      ? pack.requiredTools.filter((tool) => !avail.has(tool.toLowerCase()))
      : [];

  let selectedPipelineTemplateId = pack.pipelineTemplateIds[0];
  if (pack.id === 'anime-production' && /scene|lton/.test(g)) selectedPipelineTemplateId = 'anime-scene-prep';
  else if (pack.id === 'video-film' && /verify|publish|publication|qa/.test(g)) selectedPipelineTemplateId = 'video-quality-verification';
  else if (pack.id === 'design-2d-3d' && /environment/.test(g)) selectedPipelineTemplateId = 'anime-blender-env-prep';

  const plannedTasks = pack.workflowStages.map((stage, idx) => ({
    title: `${stage}: ${params.goal.trim().slice(0, 60)}`,
    taskType: pack.taskTypes[Math.min(idx, pack.taskTypes.length - 1)] || stage,
    priority: (idx === 0 ? 'high' : 'medium') as UniversalTaskPriority,
    linkedPipelineTemplateId: idx === pack.workflowStages.length - 2 || idx === 1 ? selectedPipelineTemplateId : undefined,
    approvalRequired: idx === pack.workflowStages.length - 1 || pack.id === 'anime-production',
  }));

  return {
    projectId: matched?.id,
    projectName: matched?.name,
    domainId: pack.id,
    supported: true,
    summary: matched
      ? `Planned ${plannedTasks.length} stage(s) for "${matched.name}" (${pack.name}). Strictly planned_only until approved.`
      : `Inferred domain "${pack.name}" and drafted ${plannedTasks.length} stage(s). Create or select a project to save this plan.`,
    plannedTasks,
    selectedPipelineTemplateId,
    selectedAgents: [...pack.specializedAgents],
    missingDependencies,
    requiresApproval: true,
    stageStatus: 'planned_only',
  };
}

// ---------- Universal Project- & Account-Isolated Search ----------

export function searchUniversalWorkspace(params: {
  query: string;
  projects: UniversalProject[];
  memories?: MemoryEntry[];
  animeProjects?: AnimeProject[];
  /** Strict account scope: only returns matching ownerId (or unscoped local records when undefined). */
  ownerId?: string;
  /** Strict project scope: when provided, NEVER exposes records from other projects. */
  restrictToProjectId?: string;
  filters?: {
    domainId?: DomainPackId;
    kind?: UniversalSearchResult['kind'];
  };
  limit?: number;
}): UniversalSearchResult[] {
  const terms = params.query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const results: UniversalSearchResult[] = [];
  const cap = params.limit || 50;

  const scoreText = (text: string): { score: number; matched: string[] } => {
    if (terms.length === 0) return { score: 1, matched: [] };
    const hay = text.toLowerCase();
    let score = 0;
    const matched: string[] = [];
    for (const term of terms) {
      if (hay.includes(term)) {
        score += 1;
        matched.push(term);
      }
    }
    return { score, matched };
  };

  for (const proj of params.projects) {
    if (proj.deletedAt) continue;
    // Account isolation
    if (params.ownerId && proj.ownerId && proj.ownerId !== params.ownerId) continue;
    // Project isolation
    if (params.restrictToProjectId && proj.id !== params.restrictToProjectId) continue;
    if (params.filters?.domainId && proj.domainId !== params.filters.domainId) continue;

    if (!params.filters?.kind || params.filters.kind === 'project') {
      const s = scoreText(`${proj.name} ${proj.code} ${proj.description} ${proj.goals.join(' ')}`);
      if (s.score > 0) {
        results.push({
          id: proj.id,
          projectId: proj.id,
          projectName: proj.name,
          domainId: proj.domainId,
          kind: 'project',
          title: `${proj.name} (${proj.code})`,
          snippet: proj.description || proj.goals[0] || proj.domainId,
          tags: [proj.domainId],
          matchedTerms: s.matched,
          score: s.score + 0.5,
          updatedAt: proj.updatedAt,
        });
      }
    }

    if (!params.filters?.kind || params.filters.kind === 'task') {
      for (const t of proj.tasks) {
        const s = scoreText(`${t.title} ${t.description} ${t.taskType} ${t.notes}`);
        if (s.score > 0) {
          results.push({
            id: t.id,
            projectId: proj.id,
            projectName: proj.name,
            domainId: proj.domainId,
            kind: 'task',
            title: t.title,
            snippet: `[${t.status}] ${t.description || t.taskType}`,
            tags: [t.priority, t.taskType],
            matchedTerms: s.matched,
            score: s.score,
            updatedAt: t.updatedAt,
          });
        }
      }
    }

    if (!params.filters?.kind || params.filters.kind === 'asset') {
      for (const a of proj.assets) {
        const s = scoreText(`${a.name} ${a.category} ${a.tags.join(' ')} ${a.previewSummary || ''}`);
        if (s.score > 0) {
          results.push({
            id: a.id,
            projectId: proj.id,
            projectName: proj.name,
            domainId: proj.domainId,
            kind: 'asset',
            title: `${a.name} (v${a.version})`,
            snippet: `${a.category}${a.previewSummary ? ` — ${a.previewSummary}` : ''}`,
            tags: a.tags,
            matchedTerms: s.matched,
            score: s.score,
            updatedAt: a.updatedAt,
          });
        }
      }
    }

    if (!params.filters?.kind || params.filters.kind === 'document') {
      for (const d of proj.documents) {
        const s = scoreText(`${d.title} ${d.content} ${d.tags.join(' ')}`);
        if (s.score > 0) {
          results.push({
            id: d.id,
            projectId: proj.id,
            projectName: proj.name,
            domainId: proj.domainId,
            kind: 'document',
            title: d.title,
            snippet: d.content.slice(0, 140),
            tags: d.tags,
            matchedTerms: s.matched,
            score: s.score,
            updatedAt: d.updatedAt,
          });
        }
      }
    }

    if (!params.filters?.kind || params.filters.kind === 'decision') {
      for (const dec of proj.decisions) {
        const s = scoreText(`${dec.title} ${dec.decision} ${dec.rationale}`);
        if (s.score > 0) {
          results.push({
            id: dec.id,
            projectId: proj.id,
            projectName: proj.name,
            domainId: proj.domainId,
            kind: 'decision',
            title: dec.title,
            snippet: dec.decision.slice(0, 140),
            tags: [dec.status],
            matchedTerms: s.matched,
            score: s.score,
            updatedAt: dec.decidedAt,
          });
        }
      }
    }

    if (!params.filters?.kind || params.filters.kind === 'deliverable') {
      for (const del of proj.deliverables) {
        const s = scoreText(`${del.title} ${del.format} ${del.notes}`);
        if (s.score > 0) {
          results.push({
            id: del.id,
            projectId: proj.id,
            projectName: proj.name,
            domainId: proj.domainId,
            kind: 'deliverable',
            title: del.title,
            snippet: `[${del.status}] ${del.format}`,
            tags: [del.status],
            matchedTerms: s.matched,
            score: s.score,
            updatedAt: del.updatedAt,
          });
        }
      }
    }
  }

  // Optional Phase 8 Memory search respecting project scope
  if ((!params.filters?.kind || params.filters.kind === 'memory') && params.memories) {
    for (const mem of params.memories) {
      if (mem.deletedAt) continue;
      if (params.restrictToProjectId && mem.workspaceId && mem.workspaceId !== params.restrictToProjectId) continue;
      const s = scoreText(`${mem.title} ${mem.content} ${mem.tags.join(' ')}`);
      if (s.score > 0) {
        results.push({
          id: mem.id,
          projectId: mem.workspaceId || 'global',
          projectName: mem.workspaceId || 'Global Memory',
          domainId: 'custom',
          kind: 'memory',
          title: mem.title,
          snippet: mem.content.slice(0, 140),
          tags: mem.tags,
          matchedTerms: s.matched,
          score: s.score,
          updatedAt: mem.updatedAt,
        });
      }
    }
  }

  // Optional Phase 12 Anime Studio cross-search respecting project scope
  if (
    (!params.filters?.kind || params.filters.kind === 'anime') &&
    (!params.filters?.domainId || params.filters.domainId === 'anime-production') &&
    params.animeProjects
  ) {
    for (const ap of params.animeProjects) {
      if (params.restrictToProjectId) {
        const linked = params.projects.find((p) => p.id === params.restrictToProjectId)?.domainData.linkedAnimeProjectId;
        if (linked !== ap.id && params.restrictToProjectId !== ap.id) continue;
      }
      for (const ch of ap.characters) {
        const s = scoreText(`${ch.name} ${ch.role} ${ch.appearanceDescription}`);
        if (s.score > 0) {
          results.push({
            id: ch.id,
            projectId: ap.id,
            projectName: ap.name,
            domainId: 'anime-production',
            kind: 'anime',
            title: `[Character] ${ch.name}`,
            snippet: `${ch.role}${ch.locked ? ' · Locked' : ''}`,
            tags: ['anime', 'character'],
            matchedTerms: s.matched,
            score: s.score,
            updatedAt: ch.updatedAt,
          });
        }
      }
      for (const sb of ap.storyBible) {
        const s = scoreText(`${sb.title} ${sb.content}`);
        if (s.score > 0) {
          results.push({
            id: sb.id,
            projectId: ap.id,
            projectName: ap.name,
            domainId: 'anime-production',
            kind: 'anime',
            title: `[Canon] ${sb.title}`,
            snippet: sb.content.slice(0, 140),
            tags: ['anime', sb.category],
            matchedTerms: s.matched,
            score: s.score,
            updatedAt: sb.updatedAt,
          });
        }
      }
    }
  }

  return results
    .sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
    .slice(0, cap);
}

// ---------- Cloud Sync Sanitizer & Conflict-Detecting Merger ----------

/**
 * Strips all device-local paths and binary thumbnails before account metadata sync.
 * Large local assets NEVER upload automatically.
 */
export function sanitizeProjectForCloudSync(
  project: UniversalProject,
  ownerId: string,
  sourceDeviceId: string
): Record<string, unknown> {
  const cleanAssets = project.assets.map((a) => ({
    id: a.id,
    projectId: a.projectId,
    name: a.name,
    category: a.category,
    source: a.source,
    version: a.version,
    isLargeBinary: a.isLargeBinary,
    tags: a.tags,
    dependencies: a.dependencies,
    approvalStatus: a.approvalStatus,
    previewSummary: a.previewSummary,
    sizeBytes: a.sizeBytes,
    mimeType: a.mimeType,
    createdAt: a.createdAt,
    updatedAt: a.updatedAt,
    versionHistory: a.versionHistory.slice(0, 15).map((v) => ({
      version: v.version,
      note: v.note,
      createdAt: v.createdAt,
      createdBy: v.createdBy,
    })),
    // Explicitly omitted: localLocation, thumbnailDataUrl
  }));

  const payload = {
    id: project.id,
    ownerId,
    name: project.name.slice(0, 160),
    code: project.code.slice(0, 24),
    description: project.description.slice(0, 2000),
    domainId: project.domainId,
    customPackId: project.customPackId,
    goals: project.goals.slice(0, 30),
    requirements: project.requirements.slice(0, 40),
    contextInstructions: project.contextInstructions.slice(0, 4000),
    dependencies: project.dependencies.slice(0, 30),
    tasks: project.tasks.slice(0, 120),
    milestones: project.milestones.slice(0, 40),
    documents: project.documents.slice(0, 40),
    assets: cleanAssets.slice(0, 120),
    decisions: project.decisions.slice(0, 60),
    deliverables: project.deliverables.slice(0, 60),
    activityHistory: project.activityHistory.slice(0, 50),
    domainData: project.domainData,
    approvalStatus: project.approvalStatus,
    version: Math.max(1, Math.round(project.version || 1)),
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    deletedAt: project.deletedAt,
    // Explicitly omitted: localWorkspacePath
  };

  return {
    id: project.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
    ownerId,
    name: project.name.slice(0, 160),
    domainId: project.domainId.slice(0, 64),
    version: Math.max(1, Math.round(project.version || 1)),
    payloadJson: JSON.stringify(payload).slice(0, 440000),
    sourceDeviceId: sourceDeviceId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
    ...(project.deletedAt ? { deletedAt: new Date(project.deletedAt).toISOString() } : {}),
    updatedAt: new Date(project.updatedAt || Date.now()).toISOString(),
  };
}

/**
 * Version-aware merge preserving local OS paths & flagging divergent concurrent edits
 * instead of silently overwriting user work.
 */
export function mergeUniversalProjects(
  localList: UniversalProject[],
  remoteList: UniversalProject[]
): { merged: UniversalProject[]; conflicts: Array<{ projectId: string; conflict: ProjectConflictRecord }> } {
  const byId = new Map<string, UniversalProject>();
  const conflicts: Array<{ projectId: string; conflict: ProjectConflictRecord }> = [];

  for (const lp of localList) byId.set(lp.id, lp);

  for (const rp of remoteList) {
    const lp = byId.get(rp.id);
    if (!lp) {
      byId.set(rp.id, { ...rp, syncStatus: 'synced' });
      continue;
    }
    // Preserve device-local paths & thumbnails regardless of winner
    const localAssetsById = new Map(lp.assets.map((a) => [a.id, a]));
    const preserveLocalAssetPaths = (assets: UniversalAsset[]) =>
      assets.map((a) => {
        const prev = localAssetsById.get(a.id);
        return prev
          ? {
              ...a,
              localLocation: prev.localLocation || a.localLocation,
              thumbnailDataUrl: prev.thumbnailDataUrl || a.thumbnailDataUrl,
            }
          : a;
      });

    if (rp.version === lp.version && rp.updatedAt !== lp.updatedAt) {
      const conflict: ProjectConflictRecord = {
        id: makeId('cnf'),
        detectedAt: Date.now(),
        field: 'project_snapshot',
        localSummary: `Local v${lp.version} (${lp.tasks.length} tasks, updated ${new Date(lp.updatedAt).toISOString()})`,
        remoteSummary: `Remote v${rp.version} (${rp.tasks.length} tasks, updated ${new Date(rp.updatedAt).toISOString()})`,
        resolution: 'pending',
      };
      conflicts.push({ projectId: lp.id, conflict });
      byId.set(rp.id, {
        ...lp,
        syncStatus: 'conflict',
        conflicts: [conflict, ...lp.conflicts].slice(0, 20),
      });
    } else if (rp.version > lp.version) {
      byId.set(rp.id, {
        ...rp,
        localWorkspacePath: lp.localWorkspacePath,
        assets: preserveLocalAssetPaths(rp.assets),
        syncStatus: 'synced',
      });
    }
  }

  return {
    merged: Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt),
    conflicts,
  };
}
