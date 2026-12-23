/**
 * Phase 13 — Universal Project Workspace & Domain Engine Types.
 *
 * One shared schema powering all 14 built-in domain packs plus validated
 * user-created custom domain packs. Integrates cleanly with Phase 12 Anime Studio,
 * Phase 11 DAG Pipelines, Phase 9 Cloud Sync, and Phase 8 Memory Engine.
 */

export type BuiltinDomainPackId =
  | 'software-dev'
  | 'web-app-dev'
  | 'ai-automation'
  | 'video-film'
  | 'anime-production'
  | 'graphic-design'
  | 'design-2d-3d'
  | 'animation'
  | 'audio-production'
  | 'research-docs'
  | 'business-marketing'
  | 'education-learning'
  | 'data-analysis'
  | 'custom';

export type DomainPackId = BuiltinDomainPackId | (string & {});

export type ProjectApprovalStatus = 'draft' | 'pending_review' | 'approved' | 'changes_requested';

export type UniversalTaskStatus = 'todo' | 'in_progress' | 'blocked' | 'in_review' | 'done';

export type UniversalTaskPriority = 'low' | 'medium' | 'high' | 'critical';

export type UniversalAssetCategory =
  | 'document'
  | 'image'
  | 'video'
  | 'audio'
  | 'source_code'
  | 'design_file'
  | 'model_3d'
  | 'blender_project'
  | 'presentation'
  | 'data_file'
  | 'archive'
  | 'custom';

export type DashboardSectionId =
  | 'overview'
  | 'goals'
  | 'tasks'
  | 'milestones'
  | 'assets'
  | 'docs'
  | 'decisions'
  | 'deliverables'
  | 'domain_panel'
  | 'activity'
  | 'verifications';

export interface CustomFieldDef {
  key: string;
  label: string;
  type: 'text' | 'number' | 'select' | 'boolean' | 'date';
  options?: string[];
  required?: boolean;
}

export interface ValidationRuleDef {
  id: string;
  label: string;
  description: string;
  severity: 'info' | 'warning' | 'blocker';
}

export interface DomainPackDefinition {
  id: DomainPackId;
  name: string;
  shortLabel: string;
  description: string;
  category:
    | 'engineering'
    | 'media'
    | 'design'
    | 'knowledge'
    | 'business'
    | 'general';
  isBuiltin: boolean;
  isTrusted: boolean;
  version: string;
  taskTypes: string[];
  assetCategories: UniversalAssetCategory[];
  workflowStages: string[];
  pipelineTemplateIds: string[];
  requiredTools: string[];
  specializedAgents: string[];
  contextInstructions: string;
  defaultDashboardSections: DashboardSectionId[];
  validationRules: ValidationRuleDef[];
  customFields: CustomFieldDef[];
  supportedOperations: string[];
  createdAt?: number;
  updatedAt?: number;
}

export interface ProjectSubtask {
  id: string;
  title: string;
  done: boolean;
}

export interface ProjectChecklistItem {
  id: string;
  label: string;
  checked: boolean;
}

export interface UniversalTask {
  id: string;
  projectId: string;
  title: string;
  description: string;
  taskType: string;
  status: UniversalTaskStatus;
  priority: UniversalTaskPriority;
  assignee?: string;
  subtasks: ProjectSubtask[];
  checklist: ProjectChecklistItem[];
  dependsOnTaskIds: string[];
  attachments: string[]; // Asset IDs
  notes: string;
  deadline?: string;
  approvalRequired: boolean;
  approvalStatus: ProjectApprovalStatus;
  completionCriteria: string;
  linkedPipelineTemplateId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectMilestone {
  id: string;
  title: string;
  description: string;
  dueDate?: string;
  status: 'planned' | 'active' | 'reached' | 'missed';
  linkedTaskIds: string[];
  updatedAt: number;
}

export interface ProjectDocument {
  id: string;
  title: string;
  kind: 'spec' | 'readme' | 'research_note' | 'brief' | 'meeting_note' | 'report' | 'other';
  content: string;
  tags: string[];
  version: number;
  updatedAt: number;
}

export interface UniversalAssetVersion {
  version: number;
  localLocation?: string;
  note: string;
  createdAt: number;
  createdBy: string;
}

export interface UniversalAsset {
  id: string;
  projectId: string;
  name: string;
  category: UniversalAssetCategory;
  source: 'local' | 'created' | 'imported' | 'generated_plan';
  version: number;
  versionHistory: UniversalAssetVersion[];
  /** Machine-local path — ALWAYS stripped before cloud metadata sync. */
  localLocation?: string;
  mimeType?: string;
  sizeBytes?: number;
  isLargeBinary: boolean;
  tags: string[];
  dependencies: string[];
  approvalStatus: ProjectApprovalStatus;
  previewSummary?: string;
  /** Optional thumbnail data URL — stripped before cloud sync. */
  thumbnailDataUrl?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectDecision {
  id: string;
  title: string;
  decision: string;
  rationale: string;
  status: 'proposed' | 'accepted' | 'superseded' | 'rejected';
  decidedAt: number;
}

export interface ProjectDeliverable {
  id: string;
  title: string;
  format: string;
  status: 'planned' | 'in_progress' | 'ready_for_review' | 'approved' | 'delivered';
  assetIds: string[];
  dueDate?: string;
  notes: string;
  updatedAt: number;
}

export interface ProjectActivityEntry {
  id: string;
  timestamp: number;
  actor: 'user' | 'terminal' | 'auto-cli' | 'system';
  action: string;
  category: 'project' | 'task' | 'asset' | 'doc' | 'decision' | 'deliverable' | 'workflow' | 'sync';
  detail: string;
}

export interface ProjectConflictRecord {
  id: string;
  detectedAt: number;
  field: string;
  localSummary: string;
  remoteSummary: string;
  resolution: 'pending' | 'kept_local' | 'accepted_remote';
}

export interface DomainSpecificData {
  // Software & Web/App
  repoUrl?: string;
  branch?: string;
  architectureSummary?: string;
  buildTarget?: string;
  // Video & Film
  resolution?: string;
  fps?: number;
  aspectRatio?: string;
  timelineNotes?: string;
  // Graphic Design & Branding
  brandColors?: string[];
  typography?: string[];
  exportFormats?: string[];
  // 2D / 3D & Animation
  primaryTool?: string;
  rigNotes?: string;
  renderEngine?: string;
  // Research & Docs
  sources?: Array<{ id: string; title: string; url?: string; citation?: string }>;
  findings?: string[];
  // Business & Marketing
  campaigns?: Array<{ id: string; name: string; channel: string; status: string; goal: string }>;
  contentCalendar?: Array<{ id: string; title: string; date: string; channel: string }>;
  // Audio
  sampleRate?: number;
  stems?: string[];
  // Data Analysis
  datasetNotes?: string;
  // Education
  modules?: Array<{ id: string; title: string; completed: boolean }>;
  // Anime Production (links cleanly to Phase 12 Anime Studio without duplicating it!)
  linkedAnimeProjectId?: string;
  // Custom fields
  customValues?: Record<string, string | number | boolean>;
}

export interface UniversalProject {
  id: string;
  ownerId?: string;
  name: string;
  code: string;
  description: string;
  domainId: DomainPackId;
  customPackId?: string;
  goals: string[];
  requirements: string[];
  contextInstructions: string;
  dependencies: string[];
  tasks: UniversalTask[];
  milestones: ProjectMilestone[];
  documents: ProjectDocument[];
  assets: UniversalAsset[];
  decisions: ProjectDecision[];
  deliverables: ProjectDeliverable[];
  activityHistory: ProjectActivityEntry[];
  domainData: DomainSpecificData;
  approvalStatus: ProjectApprovalStatus;
  version: number;
  sourceDeviceId?: string;
  syncStatus: 'local_only' | 'pending_sync' | 'synced' | 'conflict';
  conflicts: ProjectConflictRecord[];
  /** Device-local workspace folder (ALWAYS stripped before cloud sync). */
  localWorkspacePath?: string;
  deletedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface UniversalSearchResult {
  id: string;
  projectId: string;
  projectName: string;
  domainId: DomainPackId;
  kind: 'project' | 'task' | 'asset' | 'document' | 'decision' | 'deliverable' | 'activity' | 'memory' | 'anime';
  title: string;
  snippet: string;
  tags: string[];
  matchedTerms: string[];
  score: number;
  updatedAt: number;
}

export interface ObjectivePlanResult {
  projectId?: string;
  projectName?: string;
  domainId?: DomainPackId;
  supported: boolean;
  unsupportedReason?: string;
  summary: string;
  plannedTasks: Array<{
    title: string;
    taskType: string;
    priority: UniversalTaskPriority;
    linkedPipelineTemplateId?: string;
    approvalRequired: boolean;
  }>;
  selectedPipelineTemplateId?: string;
  selectedAgents: string[];
  missingDependencies: string[];
  requiresApproval: boolean;
  stageStatus: 'planned_only' | 'unsupported';
}
