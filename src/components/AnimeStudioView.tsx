import React, { useMemo, useState } from 'react';
import animeFrameImg from '../assets/images/atelier_anime_frame_1798211928732.jpg';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BookOpen,
  CheckCircle2,
  Clapperboard,
  Download,
  FileCode2,
  Film,
  Layers,
  Lock,
  Mic,
  Palette,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Users,
  Workflow,
  XCircle,
} from 'lucide-react';
import {
  appendHistory,
  approveAndLockCharacter,
  compareVisualAssetAgainstReference,
  createAnimeProject,
  createApprovalRequest,
  createCharacterAsset,
  createLtonStarterProject,
  createStoryBibleEntry,
  createStoryProposal,
  decideApprovalRequest,
  decideStoryProposal,
  deleteAnimeProjectFromList,
  detectContinuityIssues,
  formatSrtFromCues,
  isProtectedProductionAsset,
  parseSrtToCues,
  prepareSceneProductionPlan,
  proposeShotsFromScene,
  reorderShots,
  updateCharacterWithLockGuard,
  upsertAnimeProjectInList,
  validateAnimationDependencies,
  validateDialogueAudioReadiness,
  validateSubtitleSync,
  type AnimeProject,
  type BlenderAssetKind,
  type ReferenceSheetKind,
  type ScenePreparationPlan,
  type StoryCanonCategory,
} from '../lib/anime/index';
import {
  setActiveAnimeProjectInRuntime,
  syncAnimeCanonIntoMemory,
  syncAnimeProjectsInRuntime,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions';
import { BUILTIN_PIPELINE_TEMPLATES } from '../lib/pipeline/index';

type StudioTab =
  | 'overview'
  | 'characters'
  | 'canon'
  | 'bible'
  | 'episodes'
  | 'assets'
  | 'approvals';

interface AnimeStudioViewProps {
  unifiedSnap: UnifiedRuntimeSnapshot;
  localWorkspacePath?: string;
  onLaunchPipelineTemplate: (templateId: string) => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

const STORY_CATEGORIES: Array<{ id: StoryCanonCategory; label: string }> = [
  { id: 'world_history', label: 'World History' },
  { id: 'geography', label: 'Geography' },
  { id: 'kingdoms_cities', label: 'Kingdoms & Cities' },
  { id: 'magic_system', label: 'Magic System' },
  { id: 'organizations', label: 'Organizations' },
  { id: 'historical_event', label: 'Historical Event' },
  { id: 'character_bio', label: 'Character Bio' },
  { id: 'relationship', label: 'Relationship' },
  { id: 'story_rule', label: 'Story Rule' },
  { id: 'episode_event', label: 'Episode Event' },
  { id: 'plot_thread', label: 'Plot Thread' },
];

const ANIME_PIPELINE_IDS = [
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

export const AnimeStudioView: React.FC<AnimeStudioViewProps> = ({
  unifiedSnap,
  localWorkspacePath,
  onLaunchPipelineTemplate,
  onToast,
}) => {
  const projects = unifiedSnap.animeProjects;
  const activeProject = useMemo(
    () =>
      projects.find((p) => p.id === unifiedSnap.activeAnimeProjectId) ||
      projects[0] ||
      null,
    [projects, unifiedSnap.activeAnimeProjectId]
  );

  const [tab, setTab] = useState<StudioTab>('overview');

  // Create project modal/inline form
  const [newProjName, setNewProjName] = useState('');
  const [newProjCode, setNewProjCode] = useState('');
  const [showNewProj, setShowNewProj] = useState(false);

  // Character form state
  const [selectedCharId, setSelectedCharId] = useState<string | null>(null);
  const [charName, setCharName] = useState('');
  const [charAge, setCharAge] = useState('');
  const [charRole, setCharRole] = useState('Lead');
  const [charHair, setCharHair] = useState('');
  const [charEyes, setCharEyes] = useState('');
  const [charPaletteInput, setCharPaletteInput] = useState('#1E293B, #38BDF8, #E2E8F0');
  const [refLabel, setRefLabel] = useState('');
  const [refPath, setRefPath] = useState('');
  const [refKind, setRefKind] = useState<ReferenceSheetKind>('front');
  const [blendPathInput, setBlendPathInput] = useState('');

  // Visual canon comparison tool
  const [comparePalette, setComparePalette] = useState('#1E293B, #38BDF8');

  // Story bible & proposal state
  const [sbTitle, setSbTitle] = useState('');
  const [sbCategory, setSbCategory] = useState<StoryCanonCategory>('story_rule');
  const [sbContent, setSbContent] = useState('');
  const [sbFacts, setSbFacts] = useState('');
  const [propTitle, setPropTitle] = useState('');
  const [propContent, setPropContent] = useState('');
  const [propTargetId, setPropTargetId] = useState('');

  // Episode / Scene / Shot state
  const [selectedEpId, setSelectedEpId] = useState<string | null>(null);
  const [selectedSceneId, setSelectedSceneId] = useState<string | null>(null);
  const [epTitle, setEpTitle] = useState('');
  const [scTitle, setScTitle] = useState('');
  const [scLocation, setScLocation] = useState('');
  const [scTime, setScTime] = useState('Night');
  const [scWeather, setScWeather] = useState('Clear');
  const [scObjective, setScObjective] = useState('');

  // Blender asset & AI scene prep
  const [assetName, setAssetName] = useState('');
  const [assetKind, setAssetKind] = useState<BlenderAssetKind>('environment');
  const [assetPath, setAssetPath] = useState('');
  const [assetIs3d, setAssetIs3d] = useState(true);
  const [assetHasRig, setAssetHasRig] = useState(false);
  const [scenePlan, setScenePlan] = useState<ScenePreparationPlan | null>(null);

  // Dialogue & SRT state
  const [dlgCharId, setDlgCharId] = useState('');
  const [dlgJp, setDlgJp] = useState('');
  const [dlgEn, setDlgEn] = useState('');
  const [dlgStart, setDlgStart] = useState(0);
  const [dlgEnd, setDlgEnd] = useState(3);
  const [srtImport, setSrtImport] = useState('');

  const updateProject = (next: AnimeProject) => {
    const updatedList = upsertAnimeProjectInList(projects, next);
    syncAnimeProjectsInRuntime(updatedList, true);
  };

  const handleCreateProject = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProjName.trim() || !newProjCode.trim()) return;
    const proj = createAnimeProject({
      name: newProjName,
      code: newProjCode,
      localRootPath: localWorkspacePath,
    });
    const list = upsertAnimeProjectInList(projects, proj);
    syncAnimeProjectsInRuntime(list, true);
    setActiveAnimeProjectInRuntime(proj.id, true);
    setNewProjName('');
    setNewProjCode('');
    setShowNewProj(false);
    onToast(`Created anime project "${proj.name}" (${proj.code}).`, 'success');
  };

  const handleInitLtonStarter = () => {
    const existing = projects.find((p) => p.code === 'LTON');
    if (existing) {
      setActiveAnimeProjectInRuntime(existing.id, true);
      onToast('Switched to existing LTON project.', 'info');
      return;
    }
    const proj = createLtonStarterProject(localWorkspacePath);
    const list = upsertAnimeProjectInList(projects, proj);
    syncAnimeProjectsInRuntime(list, true);
    setActiveAnimeProjectInRuntime(proj.id, true);
    onToast('Initialized empty LTON structural workspace (no fake renders/audio).', 'success');
  };

  const handleDeleteProject = (id: string) => {
    const nextList = deleteAnimeProjectFromList(projects, id);
    syncAnimeProjectsInRuntime(nextList, true);
    setActiveAnimeProjectInRuntime(nextList[0]?.id, true);
    onToast('Removed anime project from local workspace.', 'info');
  };

  const handleSyncCanonMemory = () => {
    if (!activeProject) return;
    const count = syncAnimeCanonIntoMemory(activeProject);
    onToast(
      count > 0
        ? `Synced ${count} approved canon entry(s) into shared Memory Engine.`
        : 'No approved/locked Story Bible entries to sync yet.',
      count > 0 ? 'success' : 'info'
    );
  };

  const selectedChar = activeProject?.characters.find((c) => c.id === selectedCharId) || activeProject?.characters[0] || null;
  const allEpisodes = activeProject?.seasons.flatMap((s) => s.episodes) || [];
  const selectedEp = allEpisodes.find((e) => e.id === selectedEpId) || allEpisodes[0] || null;
  const selectedScene = selectedEp?.scenes.find((s) => s.id === selectedSceneId) || selectedEp?.scenes[0] || null;

  const audioReadiness = activeProject ? validateDialogueAudioReadiness(activeProject) : null;
  const subtitleCheck = activeProject ? validateSubtitleSync(activeProject.subtitleCues) : null;

  const animePipelineTemplates = useMemo(
    () =>
      ANIME_PIPELINE_IDS.map((id) => BUILTIN_PIPELINE_TEMPLATES.find((t) => t.id === id)).filter(
        (t): t is NonNullable<typeof t> => Boolean(t)
      ),
    []
  );

  // Empty state when no project has been created yet
  if (!activeProject) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center overflow-y-auto bg-tc-canvas p-6 text-tc-text">
        <div className="tc-atelier-stage w-full max-w-2xl overflow-hidden rounded-2xl">
          <div className="relative h-44 w-full overflow-hidden border-b border-tc-border">
            <img
              src={animeFrameImg}
              alt="Twilight rooftop anime production horizon"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent" />
            <div className="absolute bottom-4 left-5 right-5 flex items-end justify-between text-white">
              <div>
                <p className="font-mono text-[10.5px] text-cyan-200/90">Production Workspace</p>
                <h1 className="font-display mt-0.5 text-xl font-semibold tracking-tight">Anime Production Studio</h1>
              </div>
              <Film className="h-5 w-5 text-white/80 shrink-0" />
            </div>
          </div>

          <div className="bg-tc-panel p-6 space-y-5">
            <p className="text-[13px] leading-relaxed text-tc-muted">
              Manage isolated anime projects from Story Bible and Character Asset Library through Episodes, Storyboards, Continuity checks, Blender asset prep, Japanese dialogue + English subtitles, and Phase 11 local production pipelines. Zero fake renders, models, or generated audio.
            </p>

            <form onSubmit={handleCreateProject} className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="text"
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                placeholder="Project name"
                aria-label="New anime project name"
                className="sm:col-span-2 rounded-xl border border-tc-border bg-tc-surface px-3 py-2 text-[12.5px] outline-none focus:border-tc-accent"
              />
              <input
                type="text"
                value={newProjCode}
                onChange={(e) => setNewProjCode(e.target.value)}
                placeholder="Code (e.g. PROJ)"
                aria-label="New anime project code"
                className="rounded-xl border border-tc-border bg-tc-surface px-3 py-2 font-mono text-[12px] uppercase outline-none focus:border-tc-accent"
              />
              <button
                type="submit"
                disabled={!newProjName.trim() || !newProjCode.trim()}
                className="tc-accent-gradient sm:col-span-3 rounded-xl px-4 py-2.5 text-[12.5px] font-semibold text-white transition-all hover:brightness-110 disabled:opacity-40"
              >
                Create Anime Project
              </button>
            </form>

            <div className="border-t border-tc-border-subtle pt-4 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11.5px] text-tc-muted">Or initialize an empty structural workspace for LIGHT OF NIGHT:</span>
              <button
                type="button"
                onClick={handleInitLtonStarter}
                className="rounded-lg border border-tc-violet/40 bg-tc-violet-soft px-3 py-1.5 text-[11.5px] font-medium text-tc-violet-text hover:brightness-110 transition-all"
              >
                Init LTON Structure (Empty)
              </button>
            </div>

            <details className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] px-3.5 py-2.5 text-[11px] text-amber-800 dark:text-amber-200">
              <summary className="cursor-pointer font-medium">Outstanding verification items preserved</summary>
              <p className="mt-1.5 leading-relaxed text-amber-800/90 dark:text-amber-200/80">
                Phase 11: Real Windows Blender → FFmpeg → FFprobe → Git execution test pending.
                <br />Phase 9: Live authenticated vault round-trip &amp; real second-device unlock pending.
              </p>
            </details>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full w-full min-h-0 min-w-0 flex-col bg-tc-canvas text-tc-text overflow-hidden">
      {/* Studio Top Bar */}
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-tc-border bg-tc-panel px-4 py-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <Film className="h-4 w-4 shrink-0 text-emerald-700 dark:text-emerald-400" />
          <select
            aria-label="Switch active anime project"
            value={activeProject.id}
            onChange={(e) => setActiveAnimeProjectInRuntime(e.target.value, true)}
            className="rounded border border-tc-border bg-tc-canvas px-2 py-1 text-xs font-semibold text-tc-text outline-none"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id} className="bg-tc-surface">
                {p.name} ({p.code})
              </option>
            ))}
          </select>
          <span className="hidden md:inline font-mono text-[10px] text-tc-subtle">
            {activeProject.primaryLanguage.toUpperCase()} audio · {activeProject.subtitleLanguage.toUpperCase()} subs
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handleSyncCanonMemory}
            className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[11px] text-tc-text-2 hover:bg-tc-elevated"
          >
            <RefreshCw className="h-3 w-3" />
            <span>Sync Canon → Memory</span>
          </button>
          <button
            type="button"
            onClick={() => setShowNewProj((v) => !v)}
            className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
          >
            <Plus className="h-3 w-3" />
            <span>New Project</span>
          </button>
          <button
            type="button"
            onClick={() => handleDeleteProject(activeProject.id)}
            title="Delete current anime project metadata"
            className="rounded border border-tc-border p-1.5 text-tc-muted hover:border-red-500/50 hover:text-red-300"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {showNewProj && (
        <form onSubmit={handleCreateProject} className="flex flex-wrap items-center gap-2 border-b border-tc-border bg-tc-panel px-4 py-2">
          <input
            type="text"
            value={newProjName}
            onChange={(e) => setNewProjName(e.target.value)}
            placeholder="Project Name"
            className="rounded border border-tc-border bg-tc-canvas px-2 py-1 text-xs outline-none"
          />
          <input
            type="text"
            value={newProjCode}
            onChange={(e) => setNewProjCode(e.target.value)}
            placeholder="Code"
            className="w-24 rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-xs uppercase outline-none"
          />
          <button type="submit" className="rounded bg-emerald-500 px-2.5 py-1 text-xs font-semibold text-zinc-950">
            Create
          </button>
          <button type="button" onClick={handleInitLtonStarter} className="rounded border border-violet-500/40 bg-violet-500/15 px-2.5 py-1 text-xs text-violet-800 dark:text-violet-200">
            Init LTON
          </button>
        </form>
      )}

      {/* Section Tabs */}
      <div
        role="tablist"
        aria-label="Anime Studio sections"
        className="flex items-center gap-1 border-b border-tc-border bg-tc-panel px-4 pt-1.5 overflow-x-auto shrink-0"
      >
        {(
          [
            { id: 'overview', label: 'Overview', icon: Layers },
            { id: 'characters', label: 'Characters', icon: Users, count: activeProject.characters.length },
            { id: 'canon', label: 'Visual Canon', icon: Palette },
            { id: 'bible', label: 'Story Bible', icon: BookOpen, count: activeProject.storyBible.length },
            { id: 'episodes', label: 'Episodes & Storyboard', icon: Clapperboard, count: allEpisodes.length },
            { id: 'assets', label: 'Assets & Audio', icon: Mic, count: activeProject.blenderAssets.length },
            { id: 'approvals', label: 'Approvals & Pipelines', icon: Workflow, count: activeProject.approvals.filter((a) => a.status === 'pending').length },
          ] as Array<{ id: StudioTab; label: string; icon: React.ComponentType<{ className?: string }>; count?: number }>
        ).map(({ id, label, icon: Icon, count }) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`flex shrink-0 items-center gap-1.5 border-b-2 px-3 py-1.5 text-[11.5px] font-medium transition-colors ${
              tab === id ? 'border-emerald-400 text-tc-text' : 'border-transparent text-tc-muted hover:text-tc-text-2'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span>{label}</span>
            {typeof count === 'number' && <span className="font-mono text-[10px] text-tc-subtle tabular-nums">{count}</span>}
          </button>
        ))}
      </div>

      {/* Main Content Body */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
        {/* TAB 1: OVERVIEW */}
        {tab === 'overview' && (
          <div className="space-y-4">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              {[
                { label: 'Characters', value: activeProject.characters.length, sub: `${activeProject.characters.filter((c) => c.locked).length} locked` },
                { label: 'Approved Canon', value: activeProject.storyBible.filter((e) => e.approvalStatus === 'approved' || e.locked).length, sub: `${activeProject.storyProposals.filter((p) => p.status === 'pending').length} pending proposals` },
                { label: 'Episodes / Scenes', value: allEpisodes.length, sub: `${allEpisodes.reduce((a, e) => a + e.scenes.length, 0)} scenes` },
                { label: 'Open Continuity Flags', value: activeProject.continuityIssues.filter((i) => !i.resolved).length, sub: `${activeProject.approvals.filter((a) => a.status === 'pending').length} approvals pending` },
              ].map((stat) => (
                <div key={stat.label} className="rounded border border-tc-border bg-tc-panel p-3">
                  <div className="font-mono text-[10px] uppercase text-tc-subtle">{stat.label}</div>
                  <div className="mt-1 text-xl font-semibold text-tc-text tabular-nums">{stat.value}</div>
                  <div className="mt-0.5 text-[10.5px] text-tc-muted">{stat.sub}</div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2">
                <div className="text-xs font-semibold text-tc-text">Project Readiness (Honest Local State)</div>
                <div className="space-y-1.5 text-[11px] font-mono">
                  <div className="flex justify-between"><span className="text-tc-muted">Verified 3D Character Rigs</span><span className="text-tc-text-2">{activeProject.characters.filter((c) => c.hasVerifiedRig).length} / {activeProject.characters.length}</span></div>
                  <div className="flex justify-between"><span className="text-tc-muted">Verified Blender Assets</span><span className="text-tc-text-2">{activeProject.blenderAssets.filter((a) => a.verifiedExists).length} / {activeProject.blenderAssets.length}</span></div>
                  <div className="flex justify-between"><span className="text-tc-muted">Japanese Dialogue Lines w/ Verified Audio</span><span className="text-tc-text-2">{audioReadiness?.withVerifiedAudio ?? 0} / {audioReadiness?.totalLines ?? 0}</span></div>
                  <div className="flex justify-between"><span className="text-tc-muted">English Subtitle Cues</span><span className="text-tc-text-2">{activeProject.subtitleCues.length} ({subtitleCheck?.valid ? 'valid sync' : 'issues'})</span></div>
                  <div className="flex justify-between"><span className="text-tc-muted">Shared Runtime Pipelines Run</span><span className="text-tc-text-2">{unifiedSnap.pipelineRuns.length}</span></div>
                </div>
              </section>

              <section className="rounded border border-amber-500/35 bg-tc-panel p-3 space-y-2 text-[11px]">
                <div className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-200">
                  <ShieldAlert className="h-4 w-4 text-amber-700 dark:text-amber-400" />
                  <span>Preserved Pending Verifications</span>
                </div>
                <ul className="space-y-1 text-amber-800 dark:text-amber-100/85">
                  <li>• <strong>Phase 11 (Windows):</strong> Actual Windows Blender → FFmpeg → FFprobe → Git pipeline run pending.</li>
                  <li>• <strong>Phase 9 (Vault):</strong> Authenticated live fake-credential encrypt/decrypt round-trip pending.</li>
                  <li>• <strong>Phase 9 (Vault):</strong> Real second-device vault unlock verification pending.</li>
                </ul>
              </section>
            </div>
          </div>
        )}

        {/* TAB 2: CHARACTER ASSET LIBRARY */}
        {tab === 'characters' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-3">
              <div className="text-xs font-semibold text-tc-text">Add Character</div>
              <div className="space-y-2 text-[11px]">
                <input type="text" value={charName} onChange={(e) => setCharName(e.target.value)} placeholder="Character name" className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1.5 outline-none" />
                <div className="grid grid-cols-2 gap-2">
                  <input type="text" value={charAge} onChange={(e) => setCharAge(e.target.value)} placeholder="Story age" className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 outline-none" />
                  <input type="text" value={charRole} onChange={(e) => setCharRole(e.target.value)} placeholder="Role" className="rounded border border-tc-border bg-tc-canvas px-2 py-1.5 outline-none" />
                </div>
                <input type="text" value={charHair} onChange={(e) => setCharHair(e.target.value)} placeholder="Hair description" className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1.5 outline-none" />
                <input type="text" value={charEyes} onChange={(e) => setCharEyes(e.target.value)} placeholder="Eye description" className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1.5 outline-none" />
                <input type="text" value={charPaletteInput} onChange={(e) => setCharPaletteInput(e.target.value)} placeholder="Hex palette (#1E293B, #38BDF8)" className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1.5 font-mono text-[10.5px] outline-none" />
                <button
                  type="button"
                  onClick={() => {
                    if (!charName.trim()) return;
                    const created = createCharacterAsset({
                      projectId: activeProject.id,
                      name: charName,
                      storyAge: charAge,
                      role: charRole,
                      hairDescription: charHair,
                      eyeDescription: charEyes,
                      colorPalette: charPaletteInput.split(',').map((s) => s.trim()).filter(Boolean),
                    });
                    const next = appendHistory(
                      { ...activeProject, characters: [created, ...activeProject.characters] },
                      { actor: 'user', category: 'character', action: 'created', detail: `Created character "${created.name}".` }
                    );
                    updateProject(next);
                    setSelectedCharId(created.id);
                    setCharName('');
                    setCharAge('');
                    setCharHair('');
                    setCharEyes('');
                    onToast(`Added character "${created.name}".`, 'success');
                  }}
                  className="w-full rounded bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400"
                >
                  Create Character Draft
                </button>
              </div>
              <div className="border-t border-tc-border pt-2 space-y-1.5">
                {activeProject.characters.length === 0 ? (
                  <p className="text-[11px] text-tc-subtle">No characters created yet.</p>
                ) : (
                  activeProject.characters.map((ch) => (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => setSelectedCharId(ch.id)}
                      className={`flex w-full items-center justify-between rounded border px-2.5 py-2 text-left text-[11px] ${
                        selectedChar?.id === ch.id ? 'border-emerald-500/60 bg-emerald-500/10' : 'border-tc-border bg-tc-canvas'
                      }`}
                    >
                      <span className="truncate font-medium text-tc-text">{ch.name}</span>
                      <span className="flex items-center gap-1 font-mono text-[9.5px] text-tc-muted">
                        {ch.locked && <Lock className="h-3 w-3 text-violet-700 dark:text-violet-300" />}
                        v{ch.version}
                      </span>
                    </button>
                  ))
                )}
              </div>
            </section>

            <section className="lg:col-span-2 rounded border border-tc-border bg-tc-panel p-3 space-y-3">
              {selectedChar ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-tc-border pb-2">
                    <div>
                      <h3 className="text-sm font-semibold text-tc-text flex items-center gap-1.5">
                        <span>{selectedChar.name}</span>
                        {selectedChar.locked && (
                          <span className="inline-flex items-center gap-1 rounded border border-violet-500/45 bg-violet-500/15 px-1.5 py-0.5 font-mono text-[9.5px] text-violet-800 dark:text-violet-200">
                            <Lock className="h-2.5 w-2.5" /> Locked Canon
                          </span>
                        )}
                      </h3>
                      <div className="text-[11px] text-tc-muted">
                        Age: {selectedChar.storyAge} · Role: {selectedChar.role} · {selectedChar.hasVerifiedRig ? 'Verified 3D Rig' : '2D Reference Only (No 3D Rig Yet)'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!selectedChar.locked ? (
                        <button
                          type="button"
                          onClick={() => {
                            const locked = approveAndLockCharacter(selectedChar);
                            updateProject(
                              appendHistory(
                                { ...activeProject, characters: activeProject.characters.map((c) => (c.id === locked.id ? locked : c)) },
                                { actor: 'user', category: 'character', action: 'approved_locked', detail: `Approved & locked "${locked.name}" v${locked.version}.` }
                              )
                            );
                            onToast(`Character "${locked.name}" approved and locked.`, 'success');
                          }}
                          className="rounded bg-violet-500 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-violet-400"
                        >
                          Approve & Lock
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            const next = createApprovalRequest(activeProject, {
                              category: 'character_replacement',
                              title: `Replace locked design: ${selectedChar.name}`,
                              summary: 'Explicit authorization required before modifying approved locked character references.',
                              targetId: selectedChar.id,
                            });
                            updateProject(next);
                            onToast('Created replacement approval request.', 'info');
                          }}
                          className="rounded border border-amber-500/45 bg-amber-500/15 px-2.5 py-1 text-[11px] text-amber-800 dark:text-amber-200 hover:bg-amber-500/25"
                        >
                          Request Design Replacement
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Color Palette Swatches */}
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedChar.colorPalette.map((hex) => (
                      <span key={hex} className="inline-flex items-center gap-1.5 rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[10px]">
                        <span className="h-3 w-3 rounded-sm border border-tc-border-strong" style={{ backgroundColor: hex }} />
                        {hex}
                      </span>
                    ))}
                  </div>

                  {/* Add Reference Sheet */}
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 rounded border border-tc-border bg-tc-canvas p-2.5">
                    <input type="text" value={refLabel} onChange={(e) => setRefLabel(e.target.value)} placeholder="Ref label" className="rounded border border-tc-border bg-tc-panel px-2 py-1 text-[11px] outline-none" />
                    <select value={refKind} onChange={(e) => setRefKind(e.target.value as ReferenceSheetKind)} className="rounded border border-tc-border bg-tc-panel px-2 py-1 text-[11px] outline-none">
                      <option value="front">Front</option>
                      <option value="side">Side</option>
                      <option value="back">Back</option>
                      <option value="expression_sheet">Expression Sheet</option>
                      <option value="outfit_sheet">Outfit Sheet</option>
                      <option value="pose">Pose</option>
                    </select>
                    <input type="text" value={refPath} onChange={(e) => setRefPath(e.target.value)} placeholder="Local image path" className="rounded border border-tc-border bg-tc-panel px-2 py-1 font-mono text-[10.5px] outline-none" />
                    <button
                      type="button"
                      onClick={() => {
                        if (!refLabel.trim() || !refPath.trim()) return;
                        const guard = updateCharacterWithLockGuard(
                          selectedChar,
                          {
                            references: [
                              ...selectedChar.references,
                              {
                                id: `ref_${Date.now().toString(36)}`,
                                label: refLabel.trim(),
                                kind: refKind,
                                localPath: refPath.trim(),
                                approvalStatus: 'draft',
                                locked: false,
                                version: 1,
                                addedAt: Date.now(),
                              },
                            ],
                          },
                          { summary: `Added ${refKind} reference "${refLabel.trim()}".` }
                        );
                        if (!guard.ok) {
                          onToast(guard.error || 'Character is locked.', 'error');
                          return;
                        }
                        updateProject({
                          ...activeProject,
                          characters: activeProject.characters.map((c) => (c.id === selectedChar.id ? guard.character : c)),
                        });
                        setRefLabel('');
                        setRefPath('');
                        onToast('Reference image registered (kept local).', 'success');
                      }}
                      className="rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
                    >
                      Add Ref
                    </button>
                  </div>

                  {/* Link Blender .blend Model Path */}
                  <div className="flex flex-wrap items-center gap-2">
                    <input type="text" value={blendPathInput} onChange={(e) => setBlendPathInput(e.target.value)} placeholder="Local character .blend model path" className="flex-1 min-w-[200px] rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[10.5px] outline-none" />
                    <button
                      type="button"
                      onClick={() => {
                        if (!blendPathInput.trim()) return;
                        const guard = updateCharacterWithLockGuard(
                          selectedChar,
                          { blenderModelPaths: [...selectedChar.blenderModelPaths, blendPathInput.trim()] },
                          { summary: `Linked Blender model path "${blendPathInput.trim()}".` }
                        );
                        if (!guard.ok) {
                          onToast(guard.error || 'Locked character.', 'error');
                          return;
                        }
                        updateProject({ ...activeProject, characters: activeProject.characters.map((c) => (c.id === selectedChar.id ? guard.character : c)) });
                        setBlendPathInput('');
                        onToast('Linked Blender path (verify rig in Blender before animating).', 'info');
                      }}
                      className="rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[11px] text-tc-text-2 hover:bg-tc-elevated"
                    >
                      Attach .blend
                    </button>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px]">
                    <div className="rounded border border-tc-border bg-tc-canvas p-2.5 space-y-1">
                      <div className="font-mono text-[10px] uppercase text-tc-subtle">Registered References ({selectedChar.references.length})</div>
                      {selectedChar.references.length === 0 ? (
                        <div className="text-tc-subtle">No references attached yet.</div>
                      ) : (
                        selectedChar.references.map((r) => (
                          <div key={r.id} className="flex justify-between gap-2 font-mono text-[10px]">
                            <span className="truncate text-tc-text-2">{r.label} ({r.kind})</span>
                            <span className={r.locked ? 'text-violet-700 dark:text-violet-300' : 'text-tc-muted'}>{r.locked ? 'LOCKED' : 'draft'}</span>
                          </div>
                        ))
                      )}
                    </div>
                    <div className="rounded border border-tc-border bg-tc-canvas p-2.5 space-y-1">
                      <div className="font-mono text-[10px] uppercase text-tc-subtle">Version History</div>
                      {selectedChar.versionHistory.slice(0, 5).map((vh, i) => (
                        <div key={i} className="text-[10.5px] text-tc-text-2">
                          <span className="font-mono text-tc-subtle">v{vh.version}</span> · {vh.summary}
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <p className="text-xs text-tc-subtle">Create or select a character to manage references, palette, models, and approval lock.</p>
              )}
            </section>
          </div>
        )}

        {/* TAB 3: VISUAL CANON */}
        {tab === 'canon' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5 text-[11px]">
              <div className="text-xs font-semibold text-tc-text">Visual Canon & Render Conventions</div>
              <textarea
                rows={3}
                value={activeProject.visualCanon.artDirection}
                onChange={(e) => updateProject({ ...activeProject, visualCanon: { ...activeProject.visualCanon, artDirection: e.target.value, updatedAt: Date.now() } })}
                placeholder="Approved art direction..."
                className="w-full rounded border border-tc-border bg-tc-canvas p-2 outline-none"
              />
              <textarea
                rows={2}
                value={activeProject.visualCanon.lightingConventions}
                onChange={(e) => updateProject({ ...activeProject, visualCanon: { ...activeProject.visualCanon, lightingConventions: e.target.value, updatedAt: Date.now() } })}
                placeholder="Lighting conventions..."
                className="w-full rounded border border-tc-border bg-tc-canvas p-2 outline-none"
              />
              <textarea
                rows={2}
                value={activeProject.visualCanon.cameraConventions}
                onChange={(e) => updateProject({ ...activeProject, visualCanon: { ...activeProject.visualCanon, cameraConventions: e.target.value, updatedAt: Date.now() } })}
                placeholder="Camera conventions..."
                className="w-full rounded border border-tc-border bg-tc-canvas p-2 outline-none"
              />
              <div className="flex flex-wrap gap-3 font-mono text-[10.5px] text-tc-muted">
                <span>Target: {activeProject.visualCanon.renderSettings.targetWidth}×{activeProject.visualCanon.renderSettings.targetHeight}</span>
                <span>{activeProject.visualCanon.renderSettings.fps} fps</span>
                <span>Engine: {activeProject.visualCanon.renderSettings.preferredEngine}</span>
              </div>
            </section>

            <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5 text-[11px]">
              <div className="text-xs font-semibold text-tc-text">Measured Palette Comparison (ΔRGB)</div>
              <p className="text-tc-muted">
                Runs quantitative Euclidean RGB distance against approved palette colors — never claims pixel-perfect visual consistency from text alone.
              </p>
              <div className="flex gap-2">
                <input type="text" value={comparePalette} onChange={(e) => setComparePalette(e.target.value)} placeholder="#1E293B, #38BDF8" className="flex-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[11px] outline-none" />
                <button
                  type="button"
                  onClick={() => {
                    const refPalette = selectedChar?.colorPalette || activeProject.visualCanon.colorPalettes[0]?.hexColors || [];
                    const candPalette = comparePalette.split(',').map((s) => s.trim()).filter(Boolean);
                    const rec = compareVisualAssetAgainstReference({
                      targetId: selectedChar?.id || activeProject.id,
                      targetKind: selectedChar ? 'character' : 'environment',
                      reference: selectedChar?.references[0] || {
                        id: 'canon_palette',
                        label: 'Canon Palette',
                        kind: 'other',
                        localPath: '',
                        approvalStatus: 'approved',
                        locked: true,
                        version: 1,
                        addedAt: Date.now(),
                      },
                      referencePalette: refPalette,
                      candidatePalette: candPalette,
                    });
                    updateProject({
                      ...activeProject,
                      visualCanon: {
                        ...activeProject.visualCanon,
                        comparisons: [rec, ...activeProject.visualCanon.comparisons].slice(0, 30),
                      },
                    });
                    onToast(rec.summary, rec.reviewerStatus === 'accepted' ? 'success' : 'info');
                  }}
                  className="rounded bg-emerald-500 px-3 py-1 font-semibold text-zinc-950"
                >
                  Compare
                </button>
              </div>
              <div className="space-y-1.5 max-h-48 overflow-y-auto">
                {activeProject.visualCanon.comparisons.map((vc) => (
                  <div key={vc.id} className="rounded border border-tc-border bg-tc-canvas p-2 font-mono text-[10px]">
                    <div className="flex justify-between">
                      <span className="uppercase text-sky-700 dark:text-sky-300">{vc.method}</span>
                      <span className="text-tc-muted">ΔRGB: {vc.avgColorDistance ?? 'n/a'}</span>
                    </div>
                    <div className="mt-0.5 text-tc-text-2">{vc.summary}</div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* TAB 4: STORY BIBLE */}
        {tab === 'bible' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5 text-[11px]">
              <div className="text-xs font-semibold text-tc-text">Add Story Bible Entry</div>
              <div className="grid grid-cols-2 gap-2">
                <input type="text" value={sbTitle} onChange={(e) => setSbTitle(e.target.value)} placeholder="Title" className="rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
                <select value={sbCategory} onChange={(e) => setSbCategory(e.target.value as StoryCanonCategory)} className="rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none">
                  {STORY_CATEGORIES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                </select>
              </div>
              <textarea rows={2} value={sbContent} onChange={(e) => setSbContent(e.target.value)} placeholder="Lore / canon details..." className="w-full rounded border border-tc-border bg-tc-canvas p-2 outline-none" />
              <input type="text" value={sbFacts} onChange={(e) => setSbFacts(e.target.value)} placeholder="Locked facts separated by semicolons (;)" className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
              <button
                type="button"
                onClick={() => {
                  if (!sbTitle.trim() || !sbContent.trim()) return;
                  const entry = createStoryBibleEntry({
                    projectId: activeProject.id,
                    category: sbCategory,
                    title: sbTitle,
                    content: sbContent,
                    establishedFacts: sbFacts.split(';').map((s) => s.trim()).filter(Boolean),
                  });
                  entry.approvalStatus = 'approved';
                  entry.locked = true;
                  updateProject(appendHistory({ ...activeProject, storyBible: [entry, ...activeProject.storyBible] }, { actor: 'user', category: 'canon', action: 'added', detail: `Locked canon entry "${entry.title}".` }));
                  setSbTitle(''); setSbContent(''); setSbFacts('');
                  onToast(`Locked canon entry "${entry.title}".`, 'success');
                }}
                className="rounded bg-emerald-500 px-3 py-1 font-semibold text-zinc-950"
              >
                Add & Lock Canon
              </button>

              <div className="border-t border-tc-border pt-2 space-y-1.5 max-h-60 overflow-y-auto">
                {activeProject.storyBible.map((e) => (
                  <div key={e.id} className="rounded border border-tc-border bg-tc-canvas p-2 space-y-0.5">
                    <div className="flex justify-between gap-2">
                      <span className="font-medium text-tc-text">{e.title}</span>
                      <span className="font-mono text-[9.5px] text-violet-700 dark:text-violet-300 uppercase">{e.category}</span>
                    </div>
                    <p className="text-tc-muted">{e.content}</p>
                    {e.establishedFacts.length > 0 && (
                      <div className="font-mono text-[9.5px] text-emerald-700 dark:text-emerald-300/90">Facts: {e.establishedFacts.join(' | ')}</div>
                    )}
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5 text-[11px]">
              <div className="text-xs font-semibold text-tc-text">Propose Canon Change (Contradiction-Checked)</div>
              <select value={propTargetId} onChange={(e) => setPropTargetId(e.target.value)} className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none">
                <option value="">New canon entry proposal</option>
                {activeProject.storyBible.map((e) => <option key={e.id} value={e.id}>Update: {e.title}</option>)}
              </select>
              <input type="text" value={propTitle} onChange={(e) => setPropTitle(e.target.value)} placeholder="Proposal title" className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
              <textarea rows={3} value={propContent} onChange={(e) => setPropContent(e.target.value)} placeholder="Proposed text (kept separate from approved canon until explicitly approved)..." className="w-full rounded border border-tc-border bg-tc-canvas p-2 outline-none" />
              <button
                type="button"
                onClick={() => {
                  if (!propTitle.trim() || !propContent.trim()) return;
                  const prop = createStoryProposal(activeProject, {
                    targetEntryId: propTargetId || undefined,
                    category: sbCategory,
                    title: propTitle,
                    proposedContent: propContent,
                    rationale: 'Submitted via Story Bible proposal queue.',
                  });
                  updateProject({ ...activeProject, storyProposals: [prop, ...activeProject.storyProposals] });
                  setPropTitle(''); setPropContent('');
                  onToast(prop.contradictions.length > 0 ? `Proposal flagged ${prop.contradictions.length} canon contradiction(s)!` : 'Proposal added for review.', prop.contradictions.length > 0 ? 'error' : 'info');
                }}
                className="rounded border border-amber-500/45 bg-amber-500/15 px-3 py-1 font-medium text-amber-800 dark:text-amber-200"
              >
                Scan & Submit Proposal
              </button>

              <div className="space-y-2 border-t border-tc-border pt-2">
                {activeProject.storyProposals.map((p) => (
                  <div key={p.id} className="rounded border border-tc-border bg-tc-canvas p-2 space-y-1">
                    <div className="flex justify-between gap-2">
                      <span className="font-medium text-tc-text">{p.title}</span>
                      <span className="font-mono text-[9.5px] uppercase text-tc-muted">{p.status}</span>
                    </div>
                    <p className="text-tc-muted">{p.proposedContent}</p>
                    {p.contradictions.map((c, i) => <div key={i} className="text-[10px] text-red-700 dark:text-red-300">⚠ {c}</div>)}
                    {p.uncertainDetails.map((u, i) => <div key={i} className="text-[10px] text-amber-700 dark:text-amber-300">? {u}</div>)}
                    {p.status === 'pending' && (
                      <div className="flex gap-1.5 pt-1">
                        <button type="button" onClick={() => updateProject(decideStoryProposal(activeProject, p.id, 'approved'))} className="rounded bg-emerald-500 px-2 py-0.5 text-[10px] font-semibold text-zinc-950">Approve</button>
                        <button type="button" onClick={() => updateProject(decideStoryProposal(activeProject, p.id, 'rejected'))} className="rounded border border-red-500/45 px-2 py-0.5 text-[10px] text-red-700 dark:text-red-300">Reject</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}

        {/* TAB 5: EPISODES & STORYBOARD */}
        {tab === 'episodes' && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2 text-[11px]">
                <div className="text-xs font-semibold text-tc-text">Episodes (Season 1)</div>
                <div className="flex gap-1.5">
                  <input type="text" value={epTitle} onChange={(e) => setEpTitle(e.target.value)} placeholder="New episode title" className="flex-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
                  <button
                    type="button"
                    onClick={() => {
                      if (!epTitle.trim()) return;
                      const s0 = activeProject.seasons[0];
                      const nextEp = {
                        id: `${activeProject.id}_ep_${Date.now().toString(36)}`,
                        seasonId: s0.id,
                        episodeNumber: s0.episodes.length + 1,
                        title: epTitle.trim(),
                        summary: '',
                        storyObjectives: [],
                        locationNames: [],
                        characterIds: [],
                        dialogueRequirements: 'Japanese dialogue + English subtitles',
                        targetDurationSec: 1320,
                        scenes: [],
                        status: 'planned' as const,
                        approvalStatus: 'draft' as const,
                        updatedAt: Date.now(),
                      };
                      updateProject({ ...activeProject, seasons: [{ ...s0, episodes: [...s0.episodes, nextEp] }, ...activeProject.seasons.slice(1)] });
                      setSelectedEpId(nextEp.id);
                      setEpTitle('');
                    }}
                    className="rounded bg-emerald-500 px-2.5 py-1 font-semibold text-zinc-950"
                  >
                    Add
                  </button>
                </div>
                <div className="space-y-1">
                  {allEpisodes.map((ep) => (
                    <button key={ep.id} type="button" onClick={() => setSelectedEpId(ep.id)} className={`flex w-full justify-between rounded border px-2.5 py-1.5 text-left ${selectedEp?.id === ep.id ? 'border-emerald-500/60 bg-emerald-500/10' : 'border-tc-border bg-tc-canvas'}`}>
                      <span className="truncate">Ep {ep.episodeNumber}: {ep.title}</span>
                      <span className="font-mono text-[9.5px] text-tc-muted">{ep.scenes.length}sc</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const detected = detectContinuityIssues(activeProject);
                    updateProject(appendHistory({ ...activeProject, continuityIssues: detected }, { actor: 'user', category: 'continuity', action: 'scanned', detail: `Continuity scan found ${detected.length} issue(s).` }));
                    onToast(`Continuity check complete: ${detected.length} item(s).`, detected.some((d) => d.severity === 'conflict') ? 'error' : 'info');
                  }}
                  className="w-full rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1.5 font-medium text-sky-800 dark:text-sky-200"
                >
                  Run Continuity Check
                </button>
              </section>

              <section className="lg:col-span-2 rounded border border-tc-border bg-tc-panel p-3 space-y-3 text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-tc-border pb-2">
                  <span className="text-xs font-semibold text-tc-text">
                    {selectedEp ? `Ep ${selectedEp.episodeNumber} — Scenes & Storyboard` : 'Create an episode first'}
                  </span>
                </div>
                {selectedEp && (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
                      <input type="text" value={scTitle} onChange={(e) => setScTitle(e.target.value)} placeholder="Scene title" className="sm:col-span-2 rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
                      <input type="text" value={scLocation} onChange={(e) => setScLocation(e.target.value)} placeholder="Location" className="rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
                      <input type="text" value={scTime} onChange={(e) => setScTime(e.target.value)} placeholder="Time" className="rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
                      <button
                        type="button"
                        onClick={() => {
                          if (!scTitle.trim()) return;
                          const newSc = {
                            id: `${selectedEp.id}_sc_${Date.now().toString(36)}`,
                            episodeId: selectedEp.id,
                            orderIndex: selectedEp.scenes.length,
                            title: scTitle.trim(),
                            location: scLocation.trim() || 'Unspecified',
                            timeOfDay: scTime.trim() || 'Night',
                            weather: scWeather.trim(),
                            environmentNotes: '',
                            characterIds: activeProject.characters.slice(0, 1).map((c) => c.id),
                            characterOutfits: {},
                            characterStates: {},
                            characterKnowledgeNotes: {},
                            objective: scObjective.trim() || 'Advance scene beat',
                            dialogueSummary: '',
                            actionDescription: scObjective.trim(),
                            cameraDirection: '',
                            lightingDirection: '',
                            requiredAssetIds: [],
                            continuityNotes: '',
                            shots: [],
                            status: 'planned' as const,
                            approvalStatus: 'draft' as const,
                          };
                          const nextSeasons = activeProject.seasons.map((s) => ({
                            ...s,
                            episodes: s.episodes.map((e) => (e.id === selectedEp.id ? { ...e, scenes: [...e.scenes, newSc] } : e)),
                          }));
                          updateProject({ ...activeProject, seasons: nextSeasons });
                          setSelectedSceneId(newSc.id);
                          setScTitle(''); setScLocation(''); setScObjective('');
                        }}
                        className="rounded bg-emerald-500 px-2 py-1 font-semibold text-zinc-950"
                      >
                        Add Scene
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input type="text" value={scObjective} onChange={(e) => setScObjective(e.target.value)} placeholder="Scene objective / action" className="rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
                      <input type="text" value={scWeather} onChange={(e) => setScWeather(e.target.value)} placeholder="Weather" className="rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
                    </div>

                    {selectedScene && (
                      <div className="rounded border border-tc-border bg-tc-canvas p-2.5 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="font-semibold text-tc-text">{selectedScene.title}</span>
                            <span className="ml-2 font-mono text-[10px] text-tc-muted">
                              {selectedScene.location} · {selectedScene.timeOfDay} · {selectedScene.weather}
                            </span>
                          </div>
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                const shots = proposeShotsFromScene(selectedScene);
                                const nextSeasons = activeProject.seasons.map((s) => ({
                                  ...s,
                                  episodes: s.episodes.map((e) => ({
                                    ...e,
                                    scenes: e.scenes.map((sc) => (sc.id === selectedScene.id ? { ...sc, shots } : sc)),
                                  })),
                                }));
                                updateProject({ ...activeProject, seasons: nextSeasons });
                                onToast(`Proposed ${shots.length} storyboard shots for "${selectedScene.title}".`, 'success');
                              }}
                              className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10.5px] text-emerald-800 dark:text-emerald-200"
                            >
                              <Sparkles className="h-3 w-3" /> Propose Shots
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setScenePlan(prepareSceneProductionPlan(activeProject, selectedScene));
                                setTab('assets');
                              }}
                              className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2 py-1 text-[10.5px] text-sky-800 dark:text-sky-200"
                            >
                              <FileCode2 className="h-3 w-3" /> Plan in Blender
                            </button>
                          </div>
                        </div>

                        {/* Storyboard Shots Timeline */}
                        <div className="space-y-1.5">
                          {selectedScene.shots.map((sh, idx) => {
                            const animCheck = validateAnimationDependencies(activeProject, sh);
                            return (
                              <div key={sh.id} className="flex items-center justify-between gap-2 rounded border border-tc-border bg-tc-panel px-2.5 py-2">
                                <div className="min-w-0">
                                  <div className="font-medium text-tc-text">
                                    #{idx + 1} · {sh.cameraFraming} ({sh.estimatedDurationSec}s)
                                  </div>
                                  <div className="truncate text-[10.5px] text-tc-muted">{sh.description}</div>
                                  {!animCheck.ready && (
                                    <div className="font-mono text-[9.5px] text-amber-700 dark:text-amber-300">
                                      Anim Check: {animCheck.missingRigs[0] || animCheck.missingCameras[0] || 'dependencies pending'}
                                    </div>
                                  )}
                                </div>
                                <div className="flex shrink-0 items-center gap-1">
                                  <button
                                    type="button"
                                    aria-label="Move shot up"
                                    disabled={idx === 0}
                                    onClick={() => {
                                      const reordered = reorderShots(selectedScene.shots, idx, idx - 1);
                                      const nextSeasons = activeProject.seasons.map((s) => ({
                                        ...s,
                                        episodes: s.episodes.map((e) => ({
                                          ...e,
                                          scenes: e.scenes.map((sc) => (sc.id === selectedScene.id ? { ...sc, shots: reordered } : sc)),
                                        })),
                                      }));
                                      updateProject({ ...activeProject, seasons: nextSeasons });
                                    }}
                                    className="rounded border border-tc-border p-1 text-tc-muted hover:text-tc-text disabled:opacity-30"
                                  >
                                    <ArrowUp className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label="Move shot down"
                                    disabled={idx === selectedScene.shots.length - 1}
                                    onClick={() => {
                                      const reordered = reorderShots(selectedScene.shots, idx, idx + 1);
                                      const nextSeasons = activeProject.seasons.map((s) => ({
                                        ...s,
                                        episodes: s.episodes.map((e) => ({
                                          ...e,
                                          scenes: e.scenes.map((sc) => (sc.id === selectedScene.id ? { ...sc, shots: reordered } : sc)),
                                        })),
                                      }));
                                      updateProject({ ...activeProject, seasons: nextSeasons });
                                    }}
                                    className="rounded border border-tc-border p-1 text-tc-muted hover:text-tc-text disabled:opacity-30"
                                  >
                                    <ArrowDown className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </>
                )}
              </section>
            </div>

            {activeProject.continuityIssues.length > 0 && (
              <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-1.5 text-[11px]">
                <div className="text-xs font-semibold text-tc-text">Detected Continuity Issues ({activeProject.continuityIssues.length})</div>
                {activeProject.continuityIssues.map((ci) => (
                  <div key={ci.id} className="flex items-start gap-2 rounded border border-tc-border bg-tc-canvas p-2">
                    <AlertTriangle className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${ci.severity === 'conflict' ? 'text-red-700 dark:text-red-400' : ci.severity === 'warning' ? 'text-amber-700 dark:text-amber-400' : 'text-sky-700 dark:text-sky-400'}`} />
                    <div>
                      <div className="font-medium text-tc-text">{ci.title} <span className="font-mono text-[9.5px] uppercase text-tc-subtle">({ci.domain})</span></div>
                      <div className="text-tc-muted">{ci.detail}</div>
                    </div>
                  </div>
                ))}
              </section>
            )}
          </div>
        )}

        {/* TAB 6: ASSETS, AI SCENE PREP & AUDIO/SUBTITLES */}
        {tab === 'assets' && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-[11px]">
            <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5">
              <div className="text-xs font-semibold text-tc-text">Blender Asset & Scene Library</div>
              <div className="grid grid-cols-2 gap-2">
                <input type="text" value={assetName} onChange={(e) => setAssetName(e.target.value)} placeholder="Asset name" className="rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
                <select value={assetKind} onChange={(e) => setAssetKind(e.target.value as BlenderAssetKind)} className="rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none">
                  <option value="character_model">Character Model</option>
                  <option value="environment">Environment</option>
                  <option value="prop">Prop</option>
                  <option value="material">Material</option>
                  <option value="camera">Camera</option>
                  <option value="light">Light</option>
                  <option value="animation_action">Animation Action</option>
                </select>
              </div>
              <input type="text" value={assetPath} onChange={(e) => setAssetPath(e.target.value)} placeholder="Local .blend path" className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[10.5px] outline-none" />
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={assetIs3d} onChange={(e) => setAssetIs3d(e.target.checked)} className="accent-emerald-500" /> Genuine 3D Asset</label>
                <label className="flex items-center gap-1.5"><input type="checkbox" checked={assetHasRig} onChange={(e) => setAssetHasRig(e.target.checked)} className="accent-emerald-500" /> Has Armature Rig</label>
                <button
                  type="button"
                  onClick={() => {
                    if (!assetName.trim() || !assetPath.trim()) return;
                    const rec = {
                      id: `ba_${Date.now().toString(36)}`,
                      projectId: activeProject.id,
                      name: assetName.trim(),
                      kind: assetKind,
                      localBlendPath: assetPath.trim(),
                      isReal3dAsset: assetIs3d,
                      hasArmatureRig: assetHasRig,
                      linkMode: 'link' as const,
                      protectedFile: isProtectedProductionAsset(assetPath.trim()),
                      dependencies: [],
                      verifiedExists: false,
                      version: 1,
                      approvalStatus: 'draft' as const,
                    };
                    updateProject({ ...activeProject, blenderAssets: [rec, ...activeProject.blenderAssets] });
                    setAssetName(''); setAssetPath('');
                    onToast('Registered Blender asset (run Bridge validation to mark verified).', 'success');
                  }}
                  className="ml-auto rounded bg-emerald-500 px-3 py-1 font-semibold text-zinc-950"
                >
                  Register
                </button>
              </div>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {activeProject.blenderAssets.map((a) => (
                  <div key={a.id} className="flex justify-between gap-2 rounded border border-tc-border bg-tc-canvas px-2 py-1.5 font-mono text-[10px]">
                    <span className="truncate">{a.name} ({a.kind})</span>
                    <span className={a.protectedFile ? 'text-violet-700 dark:text-violet-300' : 'text-tc-muted'}>{a.protectedFile ? 'PROTECTED' : a.verifiedExists ? 'VERIFIED' : 'unverified'}</span>
                  </div>
                ))}
              </div>

              {scenePlan && (
                <div className="border-t border-tc-border pt-2 space-y-1.5">
                  <div className="flex justify-between items-center">
                    <span className="font-semibold text-sky-800 dark:text-sky-200">Scene Prep Plan: {scenePlan.sceneTitle}</span>
                    <span className="font-mono text-[9.5px] uppercase text-amber-700 dark:text-amber-300">{scenePlan.stageStatus}</span>
                  </div>
                  {scenePlan.missingAssets.map((m, i) => <div key={i} className="text-[10px] text-amber-700 dark:text-amber-300">⚠ {m}</div>)}
                  <pre className="max-h-36 overflow-auto rounded border border-tc-border bg-tc-canvas p-2 font-mono text-[9.5px] text-emerald-800 dark:text-emerald-200/90 whitespace-pre-wrap">{scenePlan.pythonScriptPreview}</pre>
                </div>
              )}
            </section>

            <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5">
              <div className="text-xs font-semibold text-tc-text">Japanese Dialogue & English Subtitles (.srt)</div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <select value={dlgCharId} onChange={(e) => setDlgCharId(e.target.value)} className="rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none">
                  <option value="">Character</option>
                  {activeProject.characters.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <input type="number" value={dlgStart} onChange={(e) => setDlgStart(Number(e.target.value))} placeholder="Start (s)" className="rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono outline-none" />
                <input type="number" value={dlgEnd} onChange={(e) => setDlgEnd(Number(e.target.value))} placeholder="End (s)" className="rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono outline-none" />
              </div>
              <input type="text" value={dlgJp} onChange={(e) => setDlgJp(e.target.value)} placeholder="Japanese dialogue line (e.g. 月明かりが導く)" className="w-full rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
              <div className="flex gap-2">
                <input type="text" value={dlgEn} onChange={(e) => setDlgEn(e.target.value)} placeholder="English subtitle translation" className="flex-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 outline-none" />
                <button
                  type="button"
                  onClick={() => {
                    if (!dlgJp.trim() || !dlgEn.trim() || dlgEnd <= dlgStart) return;
                    const id = `dlg_${Date.now().toString(36)}`;
                    const line = { id, episodeId: selectedEp?.id || 'ep', sceneId: selectedScene?.id || 'sc', orderIndex: activeProject.dialogueLines.length, characterId: dlgCharId || 'unknown', japaneseText: dlgJp.trim(), englishSubtitle: dlgEn.trim(), startSec: dlgStart, endSec: dlgEnd, audioGenerated: false };
                    const cue = { id: `cue_${Date.now().toString(36)}`, index: activeProject.subtitleCues.length + 1, startSec: dlgStart, endSec: dlgEnd, text: dlgEn.trim(), language: 'en' as const, linkedDialogueId: id };
                    updateProject({ ...activeProject, dialogueLines: [...activeProject.dialogueLines, line], subtitleCues: [...activeProject.subtitleCues, cue] });
                    setDlgJp(''); setDlgEn(''); setDlgStart(dlgEnd); setDlgEnd(dlgEnd + 3);
                    onToast('Added dialogue line (Script Only — no voice audio assumed).', 'info');
                  }}
                  className="rounded bg-emerald-500 px-3 py-1 font-semibold text-zinc-950"
                >
                  Add Line
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <span className={`font-mono text-[10px] ${subtitleCheck?.valid ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>
                  {activeProject.subtitleCues.length} cues · {subtitleCheck?.valid ? 'Sync Valid' : `${subtitleCheck?.issues.length} sync issue(s)`}
                </span>
                <button
                  type="button"
                  disabled={activeProject.subtitleCues.length === 0}
                  onClick={() => {
                    const srt = formatSrtFromCues(activeProject.subtitleCues);
                    const blob = new Blob([srt], { type: 'text/plain;charset=utf-8' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${activeProject.code.toLowerCase()}_en.srt`;
                    a.click();
                    URL.revokeObjectURL(url);
                  }}
                  className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] disabled:opacity-40"
                >
                  <Download className="h-3 w-3" /> Export .srt
                </button>
              </div>
              <div className="flex gap-2">
                <textarea rows={2} value={srtImport} onChange={(e) => setSrtImport(e.target.value)} placeholder="Paste SRT cues to import..." className="flex-1 rounded border border-tc-border bg-tc-canvas p-1.5 font-mono text-[10px] outline-none" />
                <button
                  type="button"
                  onClick={() => {
                    const parsed = parseSrtToCues(srtImport, 'en');
                    if (parsed.length === 0) return;
                    updateProject({ ...activeProject, subtitleCues: parsed });
                    setSrtImport('');
                    onToast(`Imported ${parsed.length} subtitle cue(s).`, 'success');
                  }}
                  className="rounded border border-tc-border bg-tc-surface px-2.5 text-[10.5px]"
                >
                  Import
                </button>
              </div>
            </section>
          </div>
        )}

        {/* TAB 7: APPROVALS & 12 PRODUCTION PIPELINES */}
        {tab === 'approvals' && (
          <div className="space-y-4 text-[11px]">
            <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-tc-text">12 Anime Production Pipelines (Shared Phase 11 Engine)</span>
                <span className="font-mono text-[10px] text-tc-subtle">Zero separate execution engine</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2">
                {animePipelineTemplates.map((tpl) => (
                  <div key={tpl.id} className="flex flex-col justify-between gap-2 rounded border border-tc-border bg-tc-canvas p-2.5">
                    <div>
                      <div className="font-medium text-tc-text">{tpl.name}</div>
                      <p className="mt-0.5 line-clamp-2 text-[10px] text-tc-muted">{tpl.description}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onLaunchPipelineTemplate(tpl.id)}
                      className="flex items-center justify-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-1 text-[10.5px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
                    >
                      <Play className="h-3 w-3" /> Open in Pipelines
                    </button>
                  </div>
                ))}
              </div>
            </section>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-2">
                <div className="text-xs font-semibold text-tc-text">Approval Gates ({activeProject.approvals.length})</div>
                {activeProject.approvals.length === 0 ? (
                  <p className="text-tc-subtle">No approval requests pending.</p>
                ) : (
                  activeProject.approvals.map((ap) => (
                    <div key={ap.id} className="rounded border border-tc-border bg-tc-canvas p-2 space-y-1">
                      <div className="flex justify-between gap-2">
                        <span className="font-medium text-tc-text">{ap.title}</span>
                        <span className="font-mono text-[9.5px] uppercase text-amber-700 dark:text-amber-300">{ap.status}</span>
                      </div>
                      <p className="text-tc-muted">{ap.summary}</p>
                      {ap.status === 'pending' && (
                        <div className="flex gap-1.5 pt-1">
                          <button type="button" onClick={() => updateProject(decideApprovalRequest(activeProject, ap.id, 'approved'))} className="inline-flex items-center gap-1 rounded bg-emerald-500 px-2 py-0.5 text-[10px] font-semibold text-zinc-950"><CheckCircle2 className="h-3 w-3" /> Approve</button>
                          <button type="button" onClick={() => updateProject(decideApprovalRequest(activeProject, ap.id, 'rejected'))} className="inline-flex items-center gap-1 rounded border border-red-500/45 px-2 py-0.5 text-[10px] text-red-700 dark:text-red-300"><XCircle className="h-3 w-3" /> Reject</button>
                        </div>
                      )}
                    </div>
                  ))
                )}
              </section>

              <section className="rounded border border-tc-border bg-tc-panel p-3 space-y-1.5">
                <div className="text-xs font-semibold text-tc-text">Production History</div>
                <div className="max-h-60 overflow-y-auto space-y-1">
                  {activeProject.history.slice(0, 30).map((h) => (
                    <div key={h.id} className="flex justify-between gap-2 border-b border-tc-border py-1 font-mono text-[10px]">
                      <span className="text-tc-text-2"><span className="text-emerald-700 dark:text-emerald-400">[{h.category}]</span> {h.detail}</span>
                      <span className="shrink-0 text-tc-subtle">{h.actor}</span>
                    </div>
                  ))}
                </div>
              </section>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
