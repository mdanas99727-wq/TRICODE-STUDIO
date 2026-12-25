import React, { useMemo, useState } from 'react';
import {
  Activity,
  Archive,
  CheckCircle2,
  CloudUpload,
  Compass,
  Download,
  FileText,
  Film,
  FolderKanban,
  Layers,
  ListTodo,
  Package,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Sparkles,
  ArrowUpRight,
  Clock,
  FileCode2,
  FolderOpen,
  Terminal,
  Trash2,
  Upload,
  Workflow,
} from 'lucide-react';
import {
  addAssetToProject,
  addAssetVersion,
  addDecisionToProject,
  addDeliverableToProject,
  addDocumentToProject,
  addMilestoneToProject,
  addTaskToProject,
  BUILTIN_DOMAIN_PACKS,
  computeProjectProgress,
  createCustomDomainPack,
  createUniversalProject,
  exportDomainPackJson,
  getAllDomainPacks,
  getDomainPackById,
  importCustomDomainPackJson,
  migrateAnimeProjectsToUniversalLinks,
  planUniversalObjective,
  recoverUniversalProjectsBackup,
  resolveWorkflowTemplateForTask,
  restoreUniversalProject,
  searchProjectAssets,
  searchUniversalWorkspace,
  softDeleteUniversalProject,
  toggleSubtaskInProject,
  updateTaskInProject,
  validateTaskDependencies,
  type DomainPackDefinition,
  type DomainPackId,
  type ObjectivePlanResult,
  type UniversalAssetCategory,
  type UniversalProject,
  type UniversalTaskPriority,
  type UniversalTaskStatus,
} from '../lib/projects/index';
import {
  setActiveUniversalProjectInRuntime,
  syncCustomDomainPacksInRuntime,
  syncUniversalProjectContextIntoMemory,
  syncUniversalProjectsInRuntime,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions/unifiedRuntime';
import {
  pushCustomDomainPacksToCloud,
  pushUniversalProjectsToCloud,
} from '../lib/sync/cloudSyncEngine';
import type { WorkspaceProject } from '../shared/types';

type WorkspaceTab =
  | 'dashboard'
  | 'tasks'
  | 'assets'
  | 'docs'
  | 'domain'
  | 'search'
  | 'packs'
  | 'settings';

interface ProjectsWorkspaceViewProps {
  unifiedSnap: UnifiedRuntimeSnapshot;
  userId?: string;
  localWorkspacePath?: string;
  workspaces?: WorkspaceProject[];
  activeWorkspace?: WorkspaceProject;
  onSelectWorkspace?: (id: string) => void;
  onOpenTerminal?: () => void;
  onOpenLocalFolder?: () => void;
  onLaunchPipelineTemplate: (templateId: string) => void;
  onOpenAnimeStudio: () => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const ASSET_CATEGORIES: UniversalAssetCategory[] = [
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

export const ProjectsWorkspaceView: React.FC<ProjectsWorkspaceViewProps> = ({
  unifiedSnap,
  userId,
  localWorkspacePath,
  workspaces = [],
  activeWorkspace,
  onSelectWorkspace,
  onOpenTerminal,
  onOpenLocalFolder,
  onLaunchPipelineTemplate,
  onOpenAnimeStudio,
  onToast,
}) => {
  const [tab, setTab] = useState<WorkspaceTab>('dashboard');
  const [showNewModal, setShowNewModal] = useState(false);
  const [newName, setNewName] = useState('');
  const [newCode, setNewCode] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newDomain, setNewDomain] = useState<DomainPackId>('software-dev');
  const [domainFilter, setDomainFilter] = useState<string>('all');
  const [packSearch, setPackSearch] = useState('');

  // Task form
  const [taskTitle, setTaskTitle] = useState('');
  const [taskType, setTaskType] = useState('');
  const [taskPriority, setTaskPriority] = useState<UniversalTaskPriority>('medium');
  const [taskApprovalReq, setTaskApprovalReq] = useState(false);

  // Asset form
  const [assetName, setAssetName] = useState('');
  const [assetCategory, setAssetCategory] = useState<UniversalAssetCategory>('document');
  const [assetLocalPath, setAssetLocalPath] = useState('');
  const [assetTags, setAssetTags] = useState('');
  const [assetQuery, setAssetQuery] = useState('');
  const [assetCatFilter, setAssetCatFilter] = useState<string>('all');

  // Docs / Decisions / Deliverables / Milestones
  const [docTitle, setDocTitle] = useState('');
  const [docContent, setDocContent] = useState('');
  const [decTitle, setDecTitle] = useState('');
  const [decText, setDecText] = useState('');
  const [delTitle, setDelTitle] = useState('');
  const [delFormat, setDelFormat] = useState('');
  const [msTitle, setMsTitle] = useState('');
  const [goalInput, setGoalInput] = useState('');

  // AI Objective Planner
  const [aiGoal, setAiGoal] = useState('');
  const [aiPlan, setAiPlan] = useState<ObjectivePlanResult | null>(null);

  // Search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchScope, setSearchScope] = useState<'project' | 'all'>('project');
  const [searchKind, setSearchKind] = useState<string>('all');

  // Custom Domain Pack Creator / Importer
  const [cpName, setCpName] = useState('');
  const [cpId, setCpId] = useState('');
  const [cpStages, setCpStages] = useState('Brief, Create, Review, Deliver');
  const [cpTaskTypes, setCpTaskTypes] = useState('Task, Review, Deliverable');
  const [cpInstructions, setCpInstructions] = useState('');
  const [cpImportText, setCpImportText] = useState('');
  const [syncBusy, setSyncBusy] = useState(false);

  const allPacks = useMemo(
    () => getAllDomainPacks(unifiedSnap.customDomainPacks),
    [unifiedSnap.customDomainPacks]
  );

  const liveProjects = useMemo(
    () =>
      unifiedSnap.universalProjects
        .filter((p) => !p.deletedAt)
        .filter((p) => domainFilter === 'all' || p.domainId === domainFilter),
    [unifiedSnap.universalProjects, domainFilter]
  );

  const archivedProjects = useMemo(
    () => unifiedSnap.universalProjects.filter((p) => Boolean(p.deletedAt)),
    [unifiedSnap.universalProjects]
  );

  const activeProject = useMemo(
    () =>
      unifiedSnap.universalProjects.find(
        (p) => !p.deletedAt && p.id === unifiedSnap.activeUniversalProjectId
      ) || liveProjects[0],
    [unifiedSnap.universalProjects, unifiedSnap.activeUniversalProjectId, liveProjects]
  );

  const activePack = useMemo(
    () =>
      activeProject
        ? getDomainPackById(activeProject.customPackId || activeProject.domainId, unifiedSnap.customDomainPacks)
        : undefined,
    [activeProject, unifiedSnap.customDomainPacks]
  );

  const commitProject = (next: UniversalProject) => {
    const updated = unifiedSnap.universalProjects.map((p) => (p.id === next.id ? next : p));
    syncUniversalProjectsInRuntime(updated, true, userId);
  };

  const handleCreateProject = () => {
    if (!newName.trim()) {
      onToast('Enter a project name.', 'error');
      return;
    }
    const created = createUniversalProject({
      name: newName,
      code: newCode || undefined,
      description: newDesc,
      domainId: newDomain,
      customPacks: unifiedSnap.customDomainPacks,
      ownerId: userId,
      localWorkspacePath,
    });
    const nextList = [created, ...unifiedSnap.universalProjects];
    syncUniversalProjectsInRuntime(nextList, true, userId);
    setActiveUniversalProjectInRuntime(created.id, true, userId);
    setNewName('');
    setNewCode('');
    setNewDesc('');
    setShowNewModal(false);
    setTab('dashboard');
    onToast(`Created ${getDomainPackById(newDomain, unifiedSnap.customDomainPacks).name} project "${created.name}".`, 'success');
  };

  const handleLinkAnimeProjects = () => {
    const res = migrateAnimeProjectsToUniversalLinks(
      unifiedSnap.universalProjects,
      unifiedSnap.animeProjects,
      userId
    );
    if (res.linkedCount === 0) {
      onToast('No unlinked Phase 12 Anime Studio projects found.', 'info');
      return;
    }
    syncUniversalProjectsInRuntime(res.projects, true, userId);
    setActiveUniversalProjectInRuntime(res.projects[0].id, true, userId);
    onToast(`Linked ${res.linkedCount} Phase 12 Anime Studio project(s).`, 'success');
  };

  const handleSyncToCloud = async () => {
    if (!userId) {
      onToast('Sign in with Google to sync project metadata to your account.', 'info');
      return;
    }
    setSyncBusy(true);
    try {
      const pCount = await pushUniversalProjectsToCloud(userId, unifiedSnap.universalProjects);
      const dCount = await pushCustomDomainPacksToCloud(userId, unifiedSnap.customDomainPacks);
      onToast(`Synced ${pCount} project(s) & ${dCount} custom pack(s) (local binaries stayed on device).`, 'success');
    } catch (err) {
      onToast(`Cloud sync failed: ${(err as Error).message}`, 'error');
    } finally {
      setSyncBusy(false);
    }
  };

  const handleAddTask = () => {
    if (!activeProject || !taskTitle.trim()) return;
    const next = addTaskToProject(activeProject, {
      title: taskTitle,
      taskType: taskType || activePack?.taskTypes[0] || 'Task',
      priority: taskPriority,
      approvalRequired: taskApprovalReq,
      linkedPipelineTemplateId: activePack?.pipelineTemplateIds[0],
    });
    commitProject(next);
    setTaskTitle('');
    onToast('Task added to project.', 'success');
  };

  const handlePlanObjective = () => {
    const plan = planUniversalObjective({
      goal: aiGoal,
      projects: unifiedSnap.universalProjects,
      activeProjectId: activeProject?.id,
      customPacks: unifiedSnap.customDomainPacks,
      availableLocalTools: unifiedSnap.localTools
        .filter((t) => t.status === 'installed_verified')
        .map((t) => t.id),
      animeProjects: unifiedSnap.animeProjects,
    });
    setAiPlan(plan);
    onToast(plan.supported ? 'Drafted planned_only task plan.' : 'Objective marked unsupported.', plan.supported ? 'success' : 'error');
  };

  const handleApplyAiPlanTasks = () => {
    if (!activeProject || !aiPlan || !aiPlan.supported) return;
    let next = activeProject;
    for (const pt of aiPlan.plannedTasks) {
      next = addTaskToProject(next, {
        title: pt.title,
        taskType: pt.taskType,
        priority: pt.priority,
        approvalRequired: pt.approvalRequired,
        linkedPipelineTemplateId: pt.linkedPipelineTemplateId,
      });
    }
    commitProject(next);
    setAiPlan(null);
    setAiGoal('');
    setTab('tasks');
    onToast(`Added ${aiPlan.plannedTasks.length} planned task(s) to "${activeProject.name}".`, 'success');
  };

  const handleCreateCustomPack = () => {
    const res = createCustomDomainPack({
      id: cpId || cpName.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      name: cpName,
      taskTypes: cpTaskTypes.split(',').map((s) => s.trim()).filter(Boolean),
      workflowStages: cpStages.split(',').map((s) => s.trim()).filter(Boolean),
      assetCategories: ['document', 'image', 'data_file', 'custom'],
      contextInstructions: cpInstructions,
    });
    if (!res.valid || !res.pack) {
      onToast(res.errors[0] || 'Invalid domain pack.', 'error');
      return;
    }
    const next = [res.pack, ...unifiedSnap.customDomainPacks.filter((p) => p.id !== res.pack!.id)];
    syncCustomDomainPacksInRuntime(next, true, userId);
    setCpName('');
    setCpId('');
    setCpInstructions('');
    onToast(`Created custom domain pack "${res.pack.name}".`, 'success');
  };

  const handleImportPack = () => {
    const res = importCustomDomainPackJson(cpImportText);
    if (!res.valid || !res.pack) {
      onToast(res.errors.join(' '), 'error');
      return;
    }
    const next = [res.pack, ...unifiedSnap.customDomainPacks.filter((p) => p.id !== res.pack!.id)];
    syncCustomDomainPacksInRuntime(next, true, userId);
    setCpImportText('');
    onToast(`Imported untrusted pack "${res.pack.name}" (validated safe, no code execution).`, 'success');
  };

  const handleExportPack = (pack: DomainPackDefinition) => {
    const json = exportDomainPackJson(pack);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${pack.id}-domain-pack.json`;
    a.click();
    URL.revokeObjectURL(url);
    onToast(`Exported ${pack.id}-domain-pack.json`, 'success');
  };

  const progress = activeProject ? computeProjectProgress(activeProject) : undefined;
  const depCheck = activeProject ? validateTaskDependencies(activeProject.tasks) : undefined;

  const filteredAssets = useMemo(() => {
    if (!activeProject) return [];
    return searchProjectAssets(activeProject, assetQuery, {
      category: assetCatFilter === 'all' ? undefined : (assetCatFilter as UniversalAssetCategory),
    });
  }, [activeProject, assetQuery, assetCatFilter]);

  const searchResults = useMemo(
    () =>
      searchUniversalWorkspace({
        query: searchQuery,
        projects: unifiedSnap.universalProjects,
        memories: unifiedSnap.memoryEntries,
        animeProjects: unifiedSnap.animeProjects,
        ownerId: userId,
        restrictToProjectId: searchScope === 'project' ? activeProject?.id : undefined,
        filters: {
          kind: searchKind === 'all' ? undefined : (searchKind as 'project' | 'task' | 'asset' | 'document' | 'decision' | 'deliverable' | 'memory' | 'anime'),
        },
      }),
    [searchQuery, unifiedSnap.universalProjects, unifiedSnap.memoryEntries, unifiedSnap.animeProjects, userId, searchScope, activeProject?.id, searchKind]
  );

  // ---------- Obsidian Atelier Projects Hub (Zero Fake Projects, Accurate Workspace Context) ----------
  if (liveProjects.length === 0 && !showNewModal) {
    const categories = Array.from(new Set(allPacks.map((p) => p.category)));
    const normalizedSearch = packSearch.trim().toLowerCase();
    const visiblePacks = allPacks.filter((p) => {
      if (domainFilter !== 'all' && p.category !== domainFilter) return false;
      if (!normalizedSearch) return true;
      return (
        p.name.toLowerCase().includes(normalizedSearch) ||
        p.description.toLowerCase().includes(normalizedSearch) ||
        p.category.toLowerCase().includes(normalizedSearch) ||
        p.workflowStages.some((st) => st.toLowerCase().includes(normalizedSearch))
      );
    });

    const activeFileNames = activeWorkspace ? Object.keys(activeWorkspace.files || {}) : [];
    const previewFiles = activeFileNames.slice(0, 6);
    const recentWorkspaces = [...workspaces]
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 4);

    return (
      <div className="h-full overflow-y-auto bg-tc-canvas text-tc-text">
        <div className="mx-auto flex w-full max-w-6xl flex-col gap-9 px-5 py-7 sm:px-8 sm:py-10">
          {/* Editorial Hub Header */}
          <div className="flex flex-wrap items-end justify-between gap-6">
            <div className="max-w-2xl">
              <p className="font-mono text-[11px] tracking-wide text-tc-accent-text">
                Project Hub &amp; Active Workspace
              </p>
              <h1 className="font-display mt-2 text-2xl sm:text-3xl font-semibold tracking-tight text-tc-text [text-wrap:balance]">
                One hub for your workspaces and structured projects.
              </h1>
              <p className="mt-2 text-[13.5px] leading-relaxed text-tc-muted">
                Coding workspaces hold files for Terminal and Auto CLI. Universal Projects layer structured tasks, docs, milestones, assets, and domain workflows on top.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {onOpenLocalFolder && (
                <button
                  type="button"
                  onClick={onOpenLocalFolder}
                  className="flex items-center gap-1.5 rounded-xl border border-tc-border-strong bg-tc-surface px-3.5 py-2 text-[12.5px] font-medium text-tc-text transition-colors hover:bg-tc-elevated whitespace-nowrap"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-tc-muted" />
                  <span>Open Folder</span>
                </button>
              )}
              {unifiedSnap.animeProjects.length > 0 && (
                <button
                  type="button"
                  onClick={handleLinkAnimeProjects}
                  className="flex items-center gap-1.5 rounded-xl border border-tc-border-strong bg-tc-surface px-3.5 py-2 text-[12.5px] font-medium text-tc-text transition-colors hover:bg-tc-elevated whitespace-nowrap"
                >
                  <Film className="h-3.5 w-3.5 text-tc-violet-text" />
                  <span>Link Anime ({unifiedSnap.animeProjects.length})</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowNewModal(true)}
                className="tc-accent-gradient flex items-center gap-1.5 rounded-xl px-4 py-2 text-[12.5px] font-semibold text-white transition-all hover:brightness-110 tc-shadow-sm whitespace-nowrap"
              >
                <Plus className="h-4 w-4" />
                <span>New Project</span>
              </button>
            </div>
          </div>

          {/* Active Coding Workspace Spotlight (REAL state — resolves tricode-demo-app clarity) */}
          {activeWorkspace && (
            <section className="grid gap-4 lg:grid-cols-[1.45fr_0.55fr]">
              <div className="tc-atelier-plate tc-card-lift flex flex-col justify-between gap-5 rounded-2xl p-6">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-tc-subtle">
                      <span className="font-mono text-tc-accent-text">
                        {activeWorkspace.source === 'local' ? 'Local folder workspace' : 'Virtual browser workspace'}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">{activeFileNames.length} {activeFileNames.length === 1 ? 'file' : 'files'}</span>
                      {activeWorkspace.updatedAt ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <Clock className="h-3 w-3" />
                            {new Date(activeWorkspace.updatedAt).toLocaleDateString()}
                          </span>
                        </>
                      ) : null}
                    </div>
                    <h2 className="font-display mt-2 truncate text-xl font-semibold tracking-tight text-tc-text">
                      {activeWorkspace.name}
                    </h2>
                    <p className="mt-1 text-[13px] leading-relaxed text-tc-muted">
                      {activeWorkspace.source === 'local' && activeWorkspace.localPath
                        ? activeWorkspace.localPath
                        : activeWorkspace.description || 'Active coding workspace ready in Terminal and Auto CLI.'}
                    </p>
                  </div>
                  {onOpenTerminal && (
                    <button
                      type="button"
                      onClick={onOpenTerminal}
                      className="flex shrink-0 items-center gap-1.5 rounded-xl border border-tc-border-strong bg-tc-surface px-3.5 py-2 text-[12px] font-semibold text-tc-text transition-colors hover:border-tc-accent/50 hover:text-tc-accent-text whitespace-nowrap"
                    >
                      <Terminal className="h-3.5 w-3.5" />
                      <span>Open in Terminal</span>
                    </button>
                  )}
                </div>

                {/* Real File Preview Strip */}
                {previewFiles.length > 0 && (
                  <div className="border-t border-tc-border-subtle pt-4">
                    <div className="mb-2 text-[11px] font-medium text-tc-subtle">
                      Files in active workspace
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3">
                      {previewFiles.map((filePath) => (
                        <button
                          key={filePath}
                          type="button"
                          onClick={onOpenTerminal}
                          className="flex items-center gap-2 rounded-lg border border-tc-border-subtle bg-tc-inset px-2.5 py-1.5 text-left font-mono text-[11px] text-tc-text-2 transition-colors hover:border-tc-border-strong hover:text-tc-text truncate"
                          title={filePath}
                        >
                          <FileCode2 className="h-3.5 w-3.5 shrink-0 text-tc-subtle" />
                          <span className="truncate">{filePath}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Recent Workspaces / Universal Projects Status */}
              <div className="tc-atelier-plate flex flex-col justify-between gap-4 rounded-2xl p-6">
                <div>
                  <h3 className="text-[12.5px] font-semibold text-tc-text">
                    Universal Projects
                  </h3>
                  <p className="mt-1.5 text-[12.5px] leading-relaxed text-tc-muted">
                    No structured Universal Projects created yet. Pick a domain pack below to track tasks, assets, docs, and milestones alongside <span className="font-mono text-tc-text-2">{activeWorkspace.name}</span>.
                  </p>
                </div>

                {recentWorkspaces.length > 1 && onSelectWorkspace && (
                  <div className="border-t border-tc-border-subtle pt-3">
                    <div className="mb-1.5 text-[11px] text-tc-subtle">Recent workspaces</div>
                    <div className="space-y-1">
                      {recentWorkspaces.map((w) => (
                        <button
                          key={w.id}
                          type="button"
                          onClick={() => onSelectWorkspace(w.id)}
                          className={`flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-[11.5px] transition-colors ${
                            w.id === activeWorkspace.id
                              ? 'bg-tc-accent-soft text-tc-text font-medium'
                              : 'text-tc-muted hover:bg-tc-hover hover:text-tc-text'
                          }`}
                        >
                          <span className="truncate font-mono">{w.name}</span>
                          <span className="shrink-0 text-[10px] text-tc-subtle">
                            {w.source === 'local' ? 'Local' : 'Virtual'}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setShowNewModal(true)}
                  className="flex w-full items-center justify-between rounded-xl border border-tc-border bg-tc-surface px-3.5 py-2 text-[12px] font-medium text-tc-text transition-colors hover:border-tc-accent/45 hover:bg-tc-elevated"
                >
                  <span>Create first Universal Project</span>
                  <ArrowUpRight className="h-3.5 w-3.5 text-tc-accent-text" />
                </button>
              </div>
            </section>
          )}

          {/* Separate Searchable & Filterable Domain Pack Library (no duplicate Quick Start row) */}
          <section className="space-y-4">
            <div className="flex flex-col gap-3 border-b border-tc-border-subtle pb-4 lg:flex-row lg:items-end lg:justify-between">
              <div>
                <h2 className="font-display text-lg font-semibold tracking-tight text-tc-text">
                  Domain Pack Library
                </h2>
                <p className="mt-0.5 text-[12.5px] text-tc-muted">
                  <span className="tabular-nums">{visiblePacks.length}</span> of{' '}
                  <span className="tabular-nums">{allPacks.length}</span> workflow blueprints ready to launch a new project.
                </p>
              </div>

              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-tc-subtle" />
                  <input
                    type="search"
                    value={packSearch}
                    onChange={(e) => setPackSearch(e.target.value)}
                    placeholder="Search domain packs…"
                    aria-label="Search domain packs"
                    className="w-full sm:w-52 rounded-lg border border-tc-border bg-tc-surface py-1.5 pl-8 pr-3 text-[12px] text-tc-text placeholder:text-tc-subtle outline-none transition-colors focus:border-tc-accent"
                  />
                </div>
                <div className="flex items-center gap-1 overflow-x-auto rounded-lg border border-tc-border bg-tc-panel p-0.5">
                  <button
                    type="button"
                    onClick={() => setDomainFilter('all')}
                    className={`rounded-md px-2.5 py-1 text-[11.5px] font-medium capitalize transition-colors whitespace-nowrap ${
                      domainFilter === 'all'
                        ? 'bg-tc-surface text-tc-text tc-shadow-sm'
                        : 'text-tc-muted hover:text-tc-text'
                    }`}
                  >
                    All
                  </button>
                  {categories.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setDomainFilter(cat)}
                      className={`rounded-md px-2.5 py-1 text-[11.5px] font-medium capitalize transition-colors whitespace-nowrap ${
                        domainFilter === cat
                          ? 'bg-tc-surface text-tc-text tc-shadow-sm'
                          : 'text-tc-muted hover:text-tc-text'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {visiblePacks.length === 0 ? (
              <div className="rounded-2xl border border-tc-border bg-tc-panel p-8 text-center">
                <p className="text-[13px] text-tc-muted">No domain packs match &ldquo;{packSearch}&rdquo;.</p>
                <button
                  type="button"
                  onClick={() => {
                    setPackSearch('');
                    setDomainFilter('all');
                  }}
                  className="mt-3 text-[12px] font-medium text-tc-accent-text hover:underline"
                >
                  Clear filters
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {visiblePacks.map((pack) => (
                  <button
                    key={pack.id}
                    type="button"
                    onClick={() => {
                      setNewDomain(pack.id);
                      setShowNewModal(true);
                    }}
                    className="tc-card-lift group flex flex-col items-start gap-2.5 rounded-xl border border-tc-border bg-tc-panel p-4.5 text-left hover:bg-tc-surface"
                  >
                    <div className="flex w-full items-baseline justify-between gap-2">
                      <span className="text-[13.5px] font-semibold text-tc-text group-hover:text-tc-accent-text transition-colors">
                        {pack.name}
                      </span>
                      <span className="shrink-0 text-[11px] text-tc-subtle capitalize">
                        {pack.category}
                      </span>
                    </div>
                    <p className="line-clamp-2 text-[12px] leading-relaxed text-tc-muted">
                      {pack.description}
                    </p>
                    <div className="mt-auto flex w-full items-center justify-between gap-2 border-t border-tc-border-subtle pt-2.5">
                      <span className="truncate font-mono text-[10.5px] text-tc-subtle">
                        {pack.workflowStages.slice(0, 3).join(' → ')}
                        {pack.workflowStages.length > 3 ? ` +${pack.workflowStages.length - 3}` : ''}
                      </span>
                      <span className="shrink-0 text-[11px] font-medium text-tc-accent-text opacity-0 transition-opacity group-hover:opacity-100">
                        Use
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </section>

          {/* Compact Collapsible Verification Disclosure */}
          <details className="rounded-xl border border-tc-border bg-tc-panel px-4 py-3 text-[12px]">
            <summary className="flex cursor-pointer items-center gap-2 font-medium text-tc-muted hover:text-tc-text">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>Preserved verification status notes (Phases 9–12)</span>
            </summary>
            <ul className="mt-3 space-y-1.5 border-t border-tc-border-subtle pt-3 text-[11.5px] leading-relaxed text-tc-muted">
              <li><strong className="text-tc-text-2">Phase 10 (Windows):</strong> Local tool discovery &amp; execution tests reported passed; evidence retained.</li>
              <li><strong className="text-tc-text-2">Phase 11 (Windows):</strong> Actual Windows Blender → FFmpeg → FFprobe → Git execution pending.</li>
              <li><strong className="text-tc-text-2">Phase 12 (Anime):</strong> Real production asset &amp; Blender integration verification pending.</li>
              <li><strong className="text-tc-text-2">Phase 9 (Vault):</strong> Live authenticated credential round-trip &amp; real second-device unlock pending.</li>
            </ul>
          </details>
        </div>
      </div>
    );
  }

  const tabs: Array<{ id: WorkspaceTab; label: string; Icon: React.ElementType; count?: number }> = [
    { id: 'dashboard', label: 'Dashboard', Icon: Compass },
    { id: 'tasks', label: 'Tasks & Workflows', Icon: ListTodo, count: activeProject?.tasks.length || 0 },
    { id: 'assets', label: 'Assets', Icon: Package, count: activeProject?.assets.length || 0 },
    { id: 'docs', label: 'Docs & Decisions', Icon: FileText, count: activeProject?.documents.length || 0 },
    { id: 'domain', label: activePack?.shortLabel || 'Domain', Icon: Layers },
    { id: 'search', label: 'Search', Icon: Search },
    { id: 'packs', label: 'Domain Packs', Icon: FolderKanban, count: allPacks.length },
    { id: 'settings', label: 'Activity & Settings', Icon: Activity },
  ];

  return (
    <div className="flex h-full flex-col overflow-hidden bg-tc-canvas text-tc-text">
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-tc-border bg-tc-panel px-4 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <select
            aria-label="Filter projects by domain"
            value={domainFilter}
            onChange={(e) => setDomainFilter(e.target.value)}
            className="rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2 outline-none"
          >
            <option value="all">All domains</option>
            {allPacks.map((p) => (
              <option key={p.id} value={p.id}>{p.shortLabel}</option>
            ))}
          </select>
          <select
            aria-label="Switch active universal project"
            value={activeProject?.id || ''}
            onChange={(e) => setActiveUniversalProjectInRuntime(e.target.value || undefined, true, userId)}
            className="min-w-[180px] rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-xs font-medium text-tc-text outline-none"
          >
            {liveProjects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.code})
              </option>
            ))}
          </select>
          {activePack && (
            <span className="rounded border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-300">
              {activePack.name}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {activeProject?.domainId === 'anime-production' && (
            <button
              type="button"
              onClick={onOpenAnimeStudio}
              className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[11px] text-emerald-700 dark:text-emerald-300 hover:bg-tc-elevated"
            >
              <Film className="h-3 w-3" />
              Anime Studio
            </button>
          )}
          {activeProject && (
            <button
              type="button"
              onClick={() => {
                const n = syncUniversalProjectContextIntoMemory(activeProject);
                onToast(`Synced ${n} context entry to shared Memory Engine.`, 'success');
              }}
              className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[11px] text-tc-text-2 hover:bg-tc-elevated"
            >
              <RefreshCw className="h-3 w-3" />
              Sync → Memory
            </button>
          )}
          <button
            type="button"
            disabled={syncBusy}
            onClick={handleSyncToCloud}
            className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[11px] text-tc-text-2 hover:bg-tc-elevated disabled:opacity-50"
          >
            <CloudUpload className="h-3 w-3" />
            {userId ? (syncBusy ? 'Syncing…' : 'Sync Cloud') : 'Local Only'}
          </button>
          <button
            type="button"
            onClick={() => setShowNewModal(true)}
            className="tc-accent-gradient flex items-center gap-1 rounded-lg px-3 py-1 text-[11px] font-semibold text-white hover:brightness-110 transition-all whitespace-nowrap"
          >
            <Plus className="h-3 w-3" />
            New Project
          </button>
        </div>
      </div>

      {/* Sub Navigation Tabs */}
      <div
        role="tablist"
        aria-label="Project workspace sections"
        className="flex items-center gap-1 overflow-x-auto border-b border-tc-border bg-tc-panel px-4"
      >
        {tabs.map(({ id, label, Icon, count }) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(id)}
              className={`flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2 text-xs font-medium whitespace-nowrap transition-colors ${
                active
                  ? 'border-tc-accent text-tc-text'
                  : 'border-transparent text-tc-muted hover:text-tc-text-2'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
              {count !== undefined && (
                <span className="font-mono text-[10px] text-tc-subtle">{count}</span>
              )}
            </button>
          );
        })}
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-5">
        {showNewModal && (
          <div className="mx-auto mb-5 max-w-2xl rounded-lg border border-emerald-500/40 bg-tc-panel p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-tc-text">Create Universal Project</h2>
              <button
                type="button"
                onClick={() => setShowNewModal(false)}
                className="text-xs text-tc-muted hover:text-tc-text-2"
              >
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                aria-label="Project name"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="Project name"
                className="rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text outline-none focus:border-emerald-500"
              />
              <input
                aria-label="Project code"
                value={newCode}
                onChange={(e) => setNewCode(e.target.value)}
                placeholder="Code (optional, e.g. WEB1)"
                className="rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text outline-none focus:border-emerald-500"
              />
              <select
                aria-label="Select domain pack"
                value={newDomain}
                onChange={(e) => setNewDomain(e.target.value)}
                className="rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text outline-none sm:col-span-2"
              >
                {allPacks.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.isBuiltin ? 'Built-in' : p.isTrusted ? 'Custom' : 'Imported / Untrusted'})
                  </option>
                ))}
              </select>
              <textarea
                aria-label="Project description"
                value={newDesc}
                onChange={(e) => setNewDesc(e.target.value)}
                rows={2}
                placeholder="Short description / scope"
                className="rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text outline-none focus:border-emerald-500 sm:col-span-2"
              />
            </div>
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={handleCreateProject}
                className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                Create Project
              </button>
            </div>
          </div>
        )}

        {/* TAB 1: DASHBOARD */}
        {tab === 'dashboard' && activeProject && activePack && progress && (
          <div className="mx-auto flex max-w-6xl flex-col gap-5">
            {/* KPI Row */}
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <div className="rounded-lg border border-tc-border bg-tc-panel p-3.5">
                <div className="font-mono text-[10px] uppercase text-tc-subtle">Progress</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums text-tc-text">{progress.percentComplete}%</div>
                <div className="text-[11px] text-tc-muted">{progress.doneTasks} / {progress.totalTasks} tasks done</div>
              </div>
              <div className="rounded-lg border border-tc-border bg-tc-panel p-3.5">
                <div className="font-mono text-[10px] uppercase text-tc-subtle">Active / Blocked</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums text-tc-text">{progress.inProgressTasks}</div>
                <div className="text-[11px] text-tc-muted">{progress.blockedTasks} blocked · {progress.pendingApprovals} approval</div>
              </div>
              <div className="rounded-lg border border-tc-border bg-tc-panel p-3.5">
                <div className="font-mono text-[10px] uppercase text-tc-subtle">Assets / Docs</div>
                <div className="mt-1 text-2xl font-semibold tabular-nums text-tc-text">{activeProject.assets.length}</div>
                <div className="text-[11px] text-tc-muted">{activeProject.documents.length} doc(s) · {activeProject.deliverables.length} deliverable(s)</div>
              </div>
              <div className="rounded-lg border border-tc-border bg-tc-panel p-3.5">
                <div className="font-mono text-[10px] uppercase text-tc-subtle">Sync & Version</div>
                <div className="mt-1 text-lg font-semibold text-tc-text">v{activeProject.version}</div>
                <div className="text-[11px] text-tc-muted">{activeProject.syncStatus}</div>
              </div>
            </div>

            {/* AI Objective Planner */}
            <div className="rounded-lg border border-tc-border bg-tc-panel p-4">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-tc-text">
                <Sparkles className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                Universal AI Project Assistant (Plan Only)
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  aria-label="Describe project objective to plan"
                  value={aiGoal}
                  onChange={(e) => setAiGoal(e.target.value)}
                  placeholder='e.g. "Build a portfolio website", "Create a marketing campaign", "Prepare a video for publication"'
                  className="min-w-[260px] flex-1 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={handlePlanObjective}
                  className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  Generate Plan
                </button>
              </div>
              {aiPlan && (
                <div className="mt-3 rounded border border-tc-border bg-tc-canvas p-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className={aiPlan.supported ? 'font-medium text-emerald-700 dark:text-emerald-300' : 'font-medium text-red-700 dark:text-red-300'}>
                      {aiPlan.summary}
                    </span>
                    <span className="font-mono text-[10px] uppercase text-tc-subtle">{aiPlan.stageStatus}</span>
                  </div>
                  {aiPlan.unsupportedReason && (
                    <p className="mt-1 text-[11px] text-red-700 dark:text-red-300">{aiPlan.unsupportedReason}</p>
                  )}
                  {aiPlan.missingDependencies.length > 0 && (
                    <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">
                      Missing local tools: {aiPlan.missingDependencies.join(', ')}
                    </p>
                  )}
                  {aiPlan.plannedTasks.length > 0 && (
                    <ul className="mt-2 space-y-1 text-[11px] text-tc-text-2">
                      {aiPlan.plannedTasks.map((pt, i) => (
                        <li key={i}>• [{pt.taskType}] {pt.title} {pt.approvalRequired ? '(approval)' : ''}</li>
                      ))}
                    </ul>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {aiPlan.supported && (
                      <button
                        type="button"
                        onClick={handleApplyAiPlanTasks}
                        className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
                      >
                        Add Planned Tasks
                      </button>
                    )}
                    {aiPlan.selectedPipelineTemplateId && (
                      <button
                        type="button"
                        onClick={() => onLaunchPipelineTemplate(aiPlan.selectedPipelineTemplateId!)}
                        className="rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[11px] text-emerald-700 dark:text-emerald-300 hover:bg-tc-elevated"
                      >
                        Open Pipeline ({aiPlan.selectedPipelineTemplateId})
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {/* Goals & Milestones */}
              <div className="rounded-lg border border-tc-border bg-tc-panel p-4">
                <h3 className="text-xs font-semibold text-tc-text">Goals & Milestones</h3>
                <div className="mt-2 flex gap-2">
                  <input
                    value={goalInput}
                    onChange={(e) => setGoalInput(e.target.value)}
                    placeholder="Add project goal"
                    className="flex-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 text-xs outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!goalInput.trim()) return;
                      commitProject({
                        ...activeProject,
                        goals: [...activeProject.goals, goalInput.trim()],
                        version: activeProject.version + 1,
                        updatedAt: Date.now(),
                      });
                      setGoalInput('');
                    }}
                    className="rounded border border-tc-border bg-tc-elevated px-2.5 py-1 text-xs text-tc-text-2 hover:bg-tc-elevated"
                  >
                    Add
                  </button>
                </div>
                <ul className="mt-2 space-y-1 text-xs text-tc-text-2">
                  {activeProject.goals.length === 0 ? (
                    <li className="text-tc-subtle">No goals added yet.</li>
                  ) : (
                    activeProject.goals.map((g, i) => <li key={i}>• {g}</li>)
                  )}
                </ul>
                <div className="mt-3 flex gap-2 border-t border-tc-border pt-3">
                  <input
                    value={msTitle}
                    onChange={(e) => setMsTitle(e.target.value)}
                    placeholder="Add milestone"
                    className="flex-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 text-xs outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!msTitle.trim()) return;
                      commitProject(addMilestoneToProject(activeProject, { title: msTitle }));
                      setMsTitle('');
                    }}
                    className="rounded border border-tc-border bg-tc-elevated px-2.5 py-1 text-xs text-tc-text-2 hover:bg-tc-elevated"
                  >
                    Add
                  </button>
                </div>
                <ul className="mt-2 space-y-1 text-xs text-tc-text-2">
                  {activeProject.milestones.map((m) => (
                    <li key={m.id} className="flex items-center justify-between">
                      <span>{m.title}</span>
                      <span className="font-mono text-[10px] text-tc-subtle">{m.status}</span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Preserved Verification Dashboard */}
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-4">
                <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
                  <ShieldAlert className="h-4 w-4 shrink-0" />
                  Preserved Verification Dashboard (Phases 9–12)
                </div>
                <ul className="mt-2 space-y-1.5 text-[11px] text-amber-800 dark:text-amber-100/85">
                  <li>• <strong>Phase 10 (Reported Passed):</strong> Windows local tool discovery & execution tests passed — evidence retained.</li>
                  <li>• <strong>Phase 11 (Pending):</strong> Actual Windows Blender → FFmpeg → FFprobe → Git execution.</li>
                  <li>• <strong>Phase 12 (Pending):</strong> Real production asset & Blender integration verification.</li>
                  <li>• <strong>Phase 9 (Pending):</strong> Authenticated live fake-credential encryption/decryption round-trip.</li>
                  <li>• <strong>Phase 9 (Pending):</strong> Real second-device vault unlock verification.</li>
                </ul>
                <div className="mt-3 border-t border-amber-500/20 pt-2.5 font-mono text-[10px] text-tc-muted">
                  Workflow Stages: {activePack.workflowStages.join(' → ')}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: TASKS & WORKFLOWS */}
        {tab === 'tasks' && activeProject && activePack && (
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            {depCheck && !depCheck.valid && (
              <div className="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-800 dark:text-red-200">
                Dependency issue: {[...depCheck.errors, ...depCheck.cycles].join(' · ')}
              </div>
            )}
            <div className="flex flex-wrap gap-2 rounded-lg border border-tc-border bg-tc-panel p-3">
              <input
                aria-label="New task title"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
                placeholder="Task title"
                className="min-w-[200px] flex-1 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs outline-none"
              />
              <select
                value={taskType}
                onChange={(e) => setTaskType(e.target.value)}
                className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-xs outline-none"
              >
                {activePack.taskTypes.map((tt) => (
                  <option key={tt} value={tt}>{tt}</option>
                ))}
              </select>
              <select
                value={taskPriority}
                onChange={(e) => setTaskPriority(e.target.value as UniversalTaskPriority)}
                className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-xs outline-none"
              >
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
                <option value="critical">critical</option>
              </select>
              <label className="flex items-center gap-1.5 text-[11px] text-tc-text-2">
                <input
                  type="checkbox"
                  checked={taskApprovalReq}
                  onChange={(e) => setTaskApprovalReq(e.target.checked)}
                />
                Approval
              </label>
              <button
                type="button"
                onClick={handleAddTask}
                className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
              >
                Add Task
              </button>
            </div>
            <div className="space-y-2">
              {activeProject.tasks.length === 0 ? (
                <div className="rounded-lg border border-tc-border bg-tc-panel p-6 text-center text-xs text-tc-subtle">
                  No tasks yet. Add one above or generate a plan from the Dashboard AI Assistant.
                </div>
              ) : (
                activeProject.tasks.map((task) => {
                  const pipeId = resolveWorkflowTemplateForTask(activeProject, task, unifiedSnap.customDomainPacks);
                  return (
                    <div key={task.id} className="rounded-lg border border-tc-border bg-tc-panel p-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-semibold text-tc-text">{task.title}</span>
                          <span className="rounded border border-tc-border bg-tc-elevated px-1.5 py-0.5 font-mono text-[10px] text-tc-muted">
                            {task.taskType}
                          </span>
                          <span className="font-mono text-[10px] uppercase text-tc-muted">{task.priority}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {pipeId && (
                            <button
                              type="button"
                              onClick={() => onLaunchPipelineTemplate(pipeId)}
                              className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10px] text-emerald-700 dark:text-emerald-300 hover:bg-tc-elevated"
                            >
                              <Workflow className="h-3 w-3" />
                              Run Pipeline
                            </button>
                          )}
                          <select
                            value={task.status}
                            onChange={(e) =>
                              commitProject(updateTaskInProject(activeProject, task.id, { status: e.target.value as UniversalTaskStatus }))
                            }
                            className="rounded border border-tc-border bg-tc-canvas px-2 py-1 text-[11px] outline-none"
                          >
                            <option value="todo">todo</option>
                            <option value="in_progress">in_progress</option>
                            <option value="blocked">blocked</option>
                            <option value="in_review">in_review</option>
                            <option value="done">done</option>
                          </select>
                        </div>
                      </div>
                      {task.subtasks.length > 0 && (
                        <div className="mt-2 space-y-1 pl-2">
                          {task.subtasks.map((s) => (
                            <label key={s.id} className="flex items-center gap-2 text-[11px] text-tc-text-2">
                              <input
                                type="checkbox"
                                checked={s.done}
                                onChange={() => commitProject(toggleSubtaskInProject(activeProject, task.id, s.id))}
                              />
                              <span className={s.done ? 'line-through text-tc-subtle' : ''}>{s.title}</span>
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* TAB 3: UNIVERSAL ASSET LIBRARY */}
        {tab === 'assets' && activeProject && (
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            <div className="rounded-lg border border-tc-border bg-tc-panel p-3.5">
              <div className="mb-2 text-xs font-semibold text-tc-text-2">
                Register Asset Metadata <span className="font-normal text-tc-subtle">(large binaries stay local — never auto-uploaded)</span>
              </div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                <input
                  value={assetName}
                  onChange={(e) => setAssetName(e.target.value)}
                  placeholder="Asset name"
                  className="rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs outline-none"
                />
                <select
                  value={assetCategory}
                  onChange={(e) => setAssetCategory(e.target.value as UniversalAssetCategory)}
                  className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-xs outline-none"
                >
                  {ASSET_CATEGORIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                </select>
                <input
                  value={assetLocalPath}
                  onChange={(e) => setAssetLocalPath(e.target.value)}
                  placeholder="Local path (device-only)"
                  className="rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs outline-none"
                />
                <div className="flex gap-2">
                  <input
                    value={assetTags}
                    onChange={(e) => setAssetTags(e.target.value)}
                    placeholder="tags,comma"
                    className="min-w-0 flex-1 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (!assetName.trim()) return;
                      commitProject(
                        addAssetToProject(activeProject, {
                          name: assetName,
                          category: assetCategory,
                          localLocation: assetLocalPath,
                          tags: assetTags.split(','),
                        })
                      );
                      setAssetName('');
                      setAssetLocalPath('');
                      setAssetTags('');
                      onToast('Asset registered locally.', 'success');
                    }}
                    className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    Add
                  </button>
                </div>
              </div>
            </div>

            <div className="flex gap-2">
              <input
                value={assetQuery}
                onChange={(e) => setAssetQuery(e.target.value)}
                placeholder="Filter assets by name or tag…"
                className="flex-1 rounded border border-tc-border bg-tc-panel px-2.5 py-1.5 text-xs outline-none"
              />
              <select
                value={assetCatFilter}
                onChange={(e) => setAssetCatFilter(e.target.value)}
                className="rounded border border-tc-border bg-tc-panel px-2 py-1.5 text-xs outline-none"
              >
                <option value="all">All categories</option>
                {ASSET_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
              {filteredAssets.map((a) => (
                <div key={a.id} className="rounded-lg border border-tc-border bg-tc-panel p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-tc-text">{a.name}</span>
                    <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400">v{a.version} · {a.category}</span>
                  </div>
                  {a.localLocation && (
                    <div className="mt-1 truncate font-mono text-[10px] text-tc-subtle">{a.localLocation}</div>
                  )}
                  <div className="mt-2 flex items-center justify-between">
                    <span className="text-[10px] text-tc-muted">
                      {a.isLargeBinary ? 'Local binary (never auto-synced)' : 'Metadata eligible for sync'}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        commitProject(addAssetVersion(activeProject, a.id, { note: `Manual checkpoint v${a.version + 1}` }))
                      }
                      className="rounded border border-tc-border bg-tc-elevated px-2 py-0.5 text-[10px] text-tc-text-2 hover:bg-tc-elevated"
                    >
                      + Bump Version
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 4: DOCS, DECISIONS & DELIVERABLES */}
        {tab === 'docs' && activeProject && (
          <div className="mx-auto grid max-w-5xl grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="rounded-lg border border-tc-border bg-tc-panel p-3.5">
              <h3 className="text-xs font-semibold text-tc-text">Documents</h3>
              <input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="Title" className="mt-2 w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 text-xs outline-none" />
              <textarea value={docContent} onChange={(e) => setDocContent(e.target.value)} rows={3} placeholder="Markdown notes / spec" className="mt-2 w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 text-xs outline-none" />
              <button
                type="button"
                onClick={() => {
                  if (!docTitle.trim()) return;
                  commitProject(addDocumentToProject(activeProject, { title: docTitle, content: docContent }));
                  setDocTitle('');
                  setDocContent('');
                }}
                className="mt-2 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
              >
                Save Document
              </button>
              <div className="mt-3 space-y-2">
                {activeProject.documents.map((d) => (
                  <div key={d.id} className="rounded border border-tc-border bg-tc-canvas p-2">
                    <div className="text-xs font-medium text-tc-text">{d.title}</div>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-tc-muted">{d.content}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-tc-border bg-tc-panel p-3.5">
              <h3 className="text-xs font-semibold text-tc-text">Decisions</h3>
              <input value={decTitle} onChange={(e) => setDecTitle(e.target.value)} placeholder="Decision topic" className="mt-2 w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 text-xs outline-none" />
              <textarea value={decText} onChange={(e) => setDecText(e.target.value)} rows={3} placeholder="Decision & rationale" className="mt-2 w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 text-xs outline-none" />
              <button
                type="button"
                onClick={() => {
                  if (!decTitle.trim() || !decText.trim()) return;
                  commitProject(addDecisionToProject(activeProject, { title: decTitle, decision: decText }));
                  setDecTitle('');
                  setDecText('');
                }}
                className="mt-2 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
              >
                Record Decision
              </button>
              <div className="mt-3 space-y-2">
                {activeProject.decisions.map((d) => (
                  <div key={d.id} className="rounded border border-tc-border bg-tc-canvas p-2">
                    <div className="text-xs font-medium text-tc-text">{d.title}</div>
                    <p className="mt-0.5 text-[11px] text-tc-muted">{d.decision}</p>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-tc-border bg-tc-panel p-3.5">
              <h3 className="text-xs font-semibold text-tc-text">Deliverables</h3>
              <input value={delTitle} onChange={(e) => setDelTitle(e.target.value)} placeholder="Deliverable name" className="mt-2 w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 text-xs outline-none" />
              <input value={delFormat} onChange={(e) => setDelFormat(e.target.value)} placeholder="Format (e.g. MP4, ZIP, PDF)" className="mt-2 w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 text-xs outline-none" />
              <button
                type="button"
                onClick={() => {
                  if (!delTitle.trim()) return;
                  commitProject(addDeliverableToProject(activeProject, { title: delTitle, format: delFormat || 'Unspecified' }));
                  setDelTitle('');
                  setDelFormat('');
                }}
                className="mt-2 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
              >
                Add Deliverable
              </button>
              <div className="mt-3 space-y-2">
                {activeProject.deliverables.map((d) => (
                  <div key={d.id} className="flex items-center justify-between rounded border border-tc-border bg-tc-canvas p-2">
                    <div>
                      <div className="text-xs font-medium text-tc-text">{d.title}</div>
                      <div className="font-mono text-[10px] text-tc-subtle">{d.format}</div>
                    </div>
                    <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400">{d.status}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: DOMAIN-SPECIFIC WORKSPACE */}
        {tab === 'domain' && activeProject && activePack && (
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            <div className="rounded-lg border border-tc-border bg-tc-panel p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-tc-text">{activePack.name} Workspace</h2>
                  <p className="mt-0.5 text-xs text-tc-muted">{activePack.description}</p>
                </div>
                {activePack.id === 'anime-production' && (
                  <button
                    type="button"
                    onClick={onOpenAnimeStudio}
                    className="flex items-center gap-1.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <Film className="h-3.5 w-3.5" />
                    Open Full Phase 12 Anime Studio
                  </button>
                )}
              </div>
              <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded border border-tc-border bg-tc-canvas p-3">
                  <div className="font-mono text-[10px] uppercase text-tc-subtle">Workflow Stages</div>
                  <div className="mt-1 text-xs text-emerald-700 dark:text-emerald-300">{activePack.workflowStages.join(' → ')}</div>
                  <div className="mt-3 font-mono text-[10px] uppercase text-tc-subtle">Specialized Agents</div>
                  <div className="mt-1 text-xs text-tc-text-2">{activePack.specializedAgents.join(', ') || 'orchestrator'}</div>
                  <div className="mt-3 font-mono text-[10px] uppercase text-tc-subtle">Required Local Tools</div>
                  <div className="mt-1 text-xs text-tc-text-2">{activePack.requiredTools.join(', ') || 'None required'}</div>
                </div>
                <div className="rounded border border-tc-border bg-tc-canvas p-3">
                  <div className="font-mono text-[10px] uppercase text-tc-subtle">Context Instructions</div>
                  <p className="mt-1 text-xs text-tc-text-2">{activePack.contextInstructions || 'No domain instructions set.'}</p>
                  <div className="mt-3 font-mono text-[10px] uppercase text-tc-subtle">Validation Rules</div>
                  <ul className="mt-1 space-y-1 text-[11px] text-tc-muted">
                    {activePack.validationRules.length === 0 ? (
                      <li>No custom validation blockers.</li>
                    ) : (
                      activePack.validationRules.map((r) => (
                        <li key={r.id}>• [{r.severity}] {r.label}: {r.description}</li>
                      ))
                    )}
                  </ul>
                </div>
              </div>
              {activePack.pipelineTemplateIds.length > 0 && (
                <div className="mt-4">
                  <div className="mb-2 font-mono text-[10px] uppercase text-tc-subtle">Connected Phase 11 Production Pipelines</div>
                  <div className="flex flex-wrap gap-2">
                    {activePack.pipelineTemplateIds.map((pid) => (
                      <button
                        key={pid}
                        type="button"
                        onClick={() => onLaunchPipelineTemplate(pid)}
                        className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] text-emerald-700 dark:text-emerald-300 hover:bg-tc-elevated"
                      >
                        <Workflow className="h-3 w-3" />
                        {pid}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 6: UNIVERSAL SEARCH */}
        {tab === 'search' && (
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            <div className="flex flex-wrap gap-2 rounded-lg border border-tc-border bg-tc-panel p-3">
              <input
                aria-label="Universal workspace search query"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Keyword search across projects, tasks, assets, docs, decisions, memories, anime…"
                className="min-w-[240px] flex-1 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs outline-none focus:border-emerald-500"
              />
              <select value={searchScope} onChange={(e) => setSearchScope(e.target.value as 'project' | 'all')} className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-xs outline-none">
                <option value="project">Active project only (isolated)</option>
                <option value="all">All my projects</option>
              </select>
              <select value={searchKind} onChange={(e) => setSearchKind(e.target.value)} className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-xs outline-none">
                <option value="all">All types</option>
                <option value="project">Projects</option>
                <option value="task">Tasks</option>
                <option value="asset">Assets</option>
                <option value="document">Documents</option>
                <option value="decision">Decisions</option>
                <option value="deliverable">Deliverables</option>
                <option value="memory">Memories</option>
                <option value="anime">Anime Studio</option>
              </select>
            </div>
            <div className="text-[11px] text-tc-subtle">
              Mode: Deterministic keyword search (respects project & account isolation; semantic search activates only when an embedding provider is configured).
            </div>
            <div className="space-y-2">
              {searchResults.map((r) => (
                <div key={`${r.kind}_${r.id}`} className="rounded-lg border border-tc-border bg-tc-panel p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-tc-text">{r.title}</span>
                    <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400">{r.kind} · {r.projectName}</span>
                  </div>
                  <p className="mt-1 text-[11px] text-tc-muted">{r.snippet}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* TAB 7: DOMAIN PACKS & CUSTOM CREATOR */}
        {tab === 'packs' && (
          <div className="mx-auto flex max-w-6xl flex-col gap-5">
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-lg border border-tc-border bg-tc-panel p-4">
                <h3 className="text-xs font-semibold text-tc-text">Create Custom Domain Pack</h3>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <input value={cpName} onChange={(e) => setCpName(e.target.value)} placeholder="Pack name" className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-xs outline-none" />
                  <input value={cpId} onChange={(e) => setCpId(e.target.value)} placeholder="pack-id" className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-xs outline-none" />
                  <input value={cpStages} onChange={(e) => setCpStages(e.target.value)} placeholder="Stages (comma-separated)" className="col-span-2 rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-xs outline-none" />
                  <input value={cpTaskTypes} onChange={(e) => setCpTaskTypes(e.target.value)} placeholder="Task types (comma-separated)" className="col-span-2 rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-xs outline-none" />
                  <textarea value={cpInstructions} onChange={(e) => setCpInstructions(e.target.value)} rows={2} placeholder="Context instructions" className="col-span-2 rounded border border-tc-border bg-tc-canvas px-2 py-1.5 text-xs outline-none" />
                </div>
                <button type="button" onClick={handleCreateCustomPack} className="mt-2.5 rounded bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500">
                  Save Custom Pack
                </button>
              </div>

              <div className="rounded-lg border border-tc-border bg-tc-panel p-4">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold text-tc-text">
                  <Upload className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" />
                  Import Domain Pack JSON (Untrusted Validation)
                </h3>
                <textarea
                  value={cpImportText}
                  onChange={(e) => setCpImportText(e.target.value)}
                  rows={6}
                  placeholder='{"id":"my-pack","name":"My Pack","workflowStages":["Plan","Ship"]}'
                  className="mt-2 w-full rounded border border-tc-border bg-tc-canvas p-2 font-mono text-[11px] outline-none"
                />
                <button type="button" onClick={handleImportPack} className="mt-2 rounded border border-tc-border bg-tc-elevated px-3 py-1.5 text-xs font-medium text-tc-text-2 hover:bg-tc-elevated">
                  Validate & Import
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {allPacks.map((pack) => (
                <div key={pack.id} className="flex flex-col justify-between rounded-lg border border-tc-border bg-tc-panel p-3">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-tc-text">{pack.name}</span>
                      <span className="font-mono text-[9px] text-tc-muted">
                        {pack.isBuiltin ? 'builtin' : pack.isTrusted ? 'custom' : 'untrusted'}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-tc-muted">{pack.description || 'User-defined pack'}</p>
                  </div>
                  <div className="mt-2 flex items-center justify-between border-t border-tc-border pt-2">
                    <span className="truncate font-mono text-[9px] text-emerald-700 dark:text-emerald-400">{pack.workflowStages.join(' → ')}</span>
                    <button
                      type="button"
                      onClick={() => handleExportPack(pack)}
                      className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] text-tc-text-2 hover:bg-tc-elevated"
                    >
                      <Download className="h-3 w-3" />
                      Export
                    </button>
                  </div>
                </div>
              ))}
            </div>
            <div className="text-[11px] text-tc-subtle">
              {BUILTIN_DOMAIN_PACKS.length} built-in packs + {unifiedSnap.customDomainPacks.length} custom pack(s). Imported configs cannot execute code or bypass permissions.
            </div>
          </div>
        )}

        {/* TAB 8: ACTIVITY, RECOVERY & SETTINGS */}
        {tab === 'settings' && activeProject && (
          <div className="mx-auto flex max-w-5xl flex-col gap-4">
            <div className="rounded-lg border border-tc-border bg-tc-panel p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-tc-text">Project Recovery & Lifecycle</h3>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const recovered = recoverUniversalProjectsBackup(userId);
                      if (recovered.length === 0) {
                        onToast('No local backup snapshot found.', 'info');
                        return;
                      }
                      syncUniversalProjectsInRuntime(recovered, true, userId);
                      onToast(`Recovered ${recovered.length} project(s) from local backup.`, 'success');
                    }}
                    className="flex items-center gap-1 rounded border border-tc-border bg-tc-elevated px-2.5 py-1 text-[11px] text-tc-text-2 hover:bg-tc-elevated"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Restore Last Backup
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      commitProject(softDeleteUniversalProject(activeProject));
                      onToast(`Archived "${activeProject.name}".`, 'info');
                    }}
                    className="flex items-center gap-1 rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-[11px] text-red-800 dark:text-red-200 hover:bg-red-500/20"
                  >
                    <Trash2 className="h-3 w-3" />
                    Archive Project
                  </button>
                </div>
              </div>
              {archivedProjects.length > 0 && (
                <div className="mt-3 border-t border-tc-border pt-3">
                  <div className="mb-1 flex items-center gap-1 text-[11px] text-tc-muted">
                    <Archive className="h-3 w-3" />
                    Archived Projects ({archivedProjects.length})
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {archivedProjects.map((ap) => (
                      <button
                        key={ap.id}
                        type="button"
                        onClick={() => commitProject(restoreUniversalProject(ap))}
                        className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-emerald-700 dark:text-emerald-300"
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        Restore {ap.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="rounded-lg border border-tc-border bg-tc-panel p-4">
              <h3 className="text-xs font-semibold text-tc-text">Activity History</h3>
              <div className="mt-2 space-y-1.5">
                {activeProject.activityHistory.map((act) => (
                  <div key={act.id} className="flex items-center justify-between gap-2 border-b border-tc-border pb-1.5 text-[11px]">
                    <span className="text-tc-text-2">
                      <span className="mr-1.5 font-mono text-[10px] text-emerald-700 dark:text-emerald-400">[{act.category}]</span>
                      {act.detail}
                    </span>
                    <span className="shrink-0 font-mono text-[10px] text-tc-subtle">{act.actor}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
