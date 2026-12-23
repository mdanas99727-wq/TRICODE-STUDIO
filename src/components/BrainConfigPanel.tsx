import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Brain,
  Check,
  ChevronDown,
  ChevronUp,
  Cpu,
  Download,
  Eye,
  FlaskConical,
  GitCompare,
  Loader2,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  BridgeConfig,
  ProviderConfig,
  ProviderId,
  ProviderStatus,
} from '../shared/types';
import type { OperatorAutonomyProfile } from '../lib/operator/types';
import {
  BRAIN_BENCHMARK_TASKS,
  BRAIN_LOGICAL_ROLES,
  compareProfileBehaviors,
  createCustomBrainProfileDraft,
  deriveBrainBehaviorPolicy,
  detectModelCapabilities,
  exportBrainProfileManifest,
  importBrainProfileManifest,
  listAllBrainProfiles,
  mapReasoningEffortForProvider,
  redactSensitivePromptText,
  resolveBrainProfile,
  resolveModelForRole,
  runDeterministicFixtureBenchmark,
  runLiveProviderBenchmark,
  type AgentCoordinationMode,
  type BrainConfig,
  type BrainContextStrategy,
  type BrainEvalSuiteReport,
  type BrainProfileManifest,
  type BrainReasoningEffort,
  type CommunicationPreference,
  type VerificationDepth,
} from '../lib/brain';
import {
  buildUnifiedBrainPromptFromRuntime,
  recordBrainEvalReportInRuntime,
  removeCustomBrainProfileInRuntime,
  updateBrainConfigInRuntime,
  upsertCustomBrainProfileInRuntime,
  type UnifiedRuntimeSnapshot,
} from '../lib/extensions/unifiedRuntime';
import { streamLLM } from '../lib/llmClient';
import { isProviderReady } from '../lib/urlUtils';

export interface BrainConfigPanelProps {
  unifiedSnap: UnifiedRuntimeSnapshot;
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  bridge: BridgeConfig;
  selectedProviderId: ProviderId;
  selectedModel: string;
  onSelectModel: (providerId: ProviderId, model: string) => void;
  onOpenSettings: () => void;
  onToast: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const ALL_EFFORTS: BrainReasoningEffort[] = ['minimal', 'low', 'medium', 'high', 'max'];

const AUTONOMY_OPTIONS: Array<{
  id: OperatorAutonomyProfile;
  label: string;
  description: string;
}> = [
  {
    id: 'planning_only',
    label: 'Planning Only',
    description: 'Drafts plans and analysis without executing writes or commands.',
  },
  {
    id: 'confirm_actions',
    label: 'Confirm Actions',
    description: 'Requires bound user confirmation before side effects and P2/P3 actions.',
  },
  {
    id: 'trusted_workspace',
    label: 'Trusted Workspace',
    description: 'Streamlines reversible workspace edits; still gates P3 deletes/deploys/migrations.',
  },
];

const BADGE_STYLES: Record<BrainProfileManifest['badgeColor'], { border: string; bg: string; text: string }> = {
  emerald: {
    border: 'border-emerald-500/45',
    bg: 'bg-emerald-500/12',
    text: 'text-emerald-200',
  },
  sky: {
    border: 'border-sky-500/45',
    bg: 'bg-sky-500/12',
    text: 'text-sky-200',
  },
  violet: {
    border: 'border-violet-500/45',
    bg: 'bg-violet-500/12',
    text: 'text-violet-200',
  },
  amber: {
    border: 'border-amber-500/45',
    bg: 'bg-amber-500/12',
    text: 'text-amber-200',
  },
};

export const BrainConfigPanel: React.FC<BrainConfigPanelProps> = ({
  unifiedSnap,
  providers,
  statuses,
  bridge,
  selectedProviderId,
  selectedModel,
  onSelectModel,
  onOpenSettings,
  onToast,
}) => {
  const brainConfig = unifiedSnap.brainConfig;
  const allProfiles = useMemo(
    () => listAllBrainProfiles(unifiedSnap.customBrainProfiles),
    [unifiedSnap.customBrainProfiles]
  );
  const activeProfile = useMemo(
    () => resolveBrainProfile(brainConfig.behaviorProfileId, unifiedSnap.customBrainProfiles).profile,
    [brainConfig.behaviorProfileId, unifiedSnap.customBrainProfiles]
  );

  const selectedProvider = useMemo(
    () => providers.find((p) => p.id === selectedProviderId) || providers[0],
    [providers, selectedProviderId]
  );
  const providerReady = selectedProvider ? isProviderReady(selectedProvider, bridge.connected) : false;
  const catalogEntry = selectedProvider?.modelCatalog?.find((m) => m.id === selectedModel);
  const modelCaps = useMemo(
    () => detectModelCapabilities(selectedProviderId, selectedModel, catalogEntry),
    [selectedProviderId, selectedModel, catalogEntry]
  );
  const effortMapping = useMemo(
    () => mapReasoningEffortForProvider(selectedProviderId, selectedModel, brainConfig.reasoningEffort, catalogEntry),
    [selectedProviderId, selectedModel, brainConfig.reasoningEffort, catalogEntry]
  );

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showInspector, setShowInspector] = useState(true);
  const [inspectorTab, setInspectorTab] = useState<'prompt' | 'compare'>('prompt');
  const [inspectorGoal, setInspectorGoal] = useState('Build a responsive auth flow with unit tests');
  const [showManifestModal, setShowManifestModal] = useState(false);
  const [manifestText, setManifestText] = useState('');
  const [manifestFormat, setManifestFormat] = useState<'json' | 'yaml'>('yaml');
  const [customDraftName, setCustomDraftName] = useState('');
  const [customDraftDesc, setCustomDraftDesc] = useState('');
  const [customDraftPrompt, setCustomDraftPrompt] = useState('');
  const [manifestFeedback, setManifestFeedback] = useState<{
    tone: 'ok' | 'err';
    messages: string[];
  } | null>(null);
  const [latestEval, setLatestEval] = useState<BrainEvalSuiteReport | null>(
    () => unifiedSnap.brainEvalReports[0] || null
  );
  const [runningLiveEval, setRunningLiveEval] = useState(false);
  const [liveEvalError, setLiveEvalError] = useState<string | null>(null);

  const patchConfig = (patch: Partial<BrainConfig>, reason: string) => {
    const res = updateBrainConfigInRuntime(patch, { reason });
    if (res.cancelledApprovalsCount > 0) {
      onToast(
        `Updated Brain config and cancelled ${res.cancelledApprovalsCount} pending bound approval(s) for safety.`,
        'info'
      );
    }
  };

  const handleModelChange = (pid: ProviderId, model: string) => {
    // Model selection NEVER silently changes Brain thinking style
    onSelectModel(pid, model);
    const res = updateBrainConfigInRuntime(
      {
        selectedProvider: pid,
        selectedModel: model,
        authorizedProviders: Array.from(new Set([...brainConfig.authorizedProviders, pid])),
      },
      { reason: 'user_model_switch' }
    );
    onToast(
      `Model set to ${pid}:${model}. Thinking style stayed "${activeProfile.shortLabel}".` +
        (res.cancelledApprovalsCount > 0 ? ` (${res.cancelledApprovalsCount} pending approval(s) cancelled.)` : ''),
      'success'
    );
  };

  const handleStyleSelect = (profile: BrainProfileManifest) => {
    // Thinking style NEVER silently changes selected model
    const res = updateBrainConfigInRuntime(
      {
        behaviorProfileId: profile.id,
        contextStrategy: profile.contextStrategy.defaultMode,
        verificationDepth: profile.verificationRequirements.defaultDepth,
        communicationPreference: profile.communicationStyle.defaultPreference,
        agentCoordinationMode: profile.delegationRules.defaultCoordinationMode,
      },
      { reason: 'user_style_switch' }
    );
    onToast(
      `Thinking style set to "${profile.name}". Model stayed ${selectedProviderId}:${selectedModel}.` +
        (res.cancelledApprovalsCount > 0 ? ` (${res.cancelledApprovalsCount} pending approval(s) cancelled.)` : ''),
      'success'
    );
  };

  const handleCreateDraftProfile = () => {
    const id = customDraftName.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const res = createCustomBrainProfileDraft({
      id,
      name: customDraftName.trim(),
      description: customDraftDesc.trim(),
      methodologyPromptTemplate: customDraftPrompt.trim(),
    });
    if (!res.valid || !res.manifest) {
      setManifestFeedback({
        tone: 'err',
        messages: [...res.securityViolations, ...res.errors],
      });
      return;
    }
    const saved = upsertCustomBrainProfileInRuntime(res.manifest);
    if (!saved.ok) {
      setManifestFeedback({
        tone: 'err',
        messages: [...saved.securityViolations, ...saved.errors],
      });
      return;
    }
    setManifestFeedback({
      tone: 'ok',
      messages: [`Created custom profile "${res.manifest.name}" (${res.manifest.id}).`],
    });
    setCustomDraftName('');
    setCustomDraftDesc('');
    setCustomDraftPrompt('');
    onToast(`Custom Brain profile "${res.manifest.name}" created.`, 'success');
  };

  const handleImportManifest = () => {
    const check = importBrainProfileManifest(manifestText, 'auto');
    if (!check.valid || !check.manifest) {
      setManifestFeedback({
        tone: 'err',
        messages: [...check.securityViolations, ...check.errors],
      });
      return;
    }
    const saved = upsertCustomBrainProfileInRuntime(check.manifest);
    if (!saved.ok) {
      setManifestFeedback({
        tone: 'err',
        messages: [...saved.securityViolations, ...saved.errors],
      });
      return;
    }
    setManifestFeedback({
      tone: 'ok',
      messages: [`Imported and validated "${check.manifest.name}" (${check.manifest.id} v${check.manifest.version}).`],
    });
    setManifestText('');
    onToast(`Imported Brain profile "${check.manifest.name}".`, 'success');
  };

  const handleExportActive = (format: 'json' | 'yaml') => {
    const text = exportBrainProfileManifest(activeProfile, format);
    setManifestFormat(format);
    setManifestText(text);
    setShowManifestModal(true);
    setManifestFeedback({
      tone: 'ok',
      messages: [`Exported "${activeProfile.name}" as ${format.toUpperCase()} (secrets & approvals excluded).`],
    });
  };

  const handleRunFixtureBenchmark = () => {
    const report = runDeterministicFixtureBenchmark({ trialsPerTask: 3 });
    recordBrainEvalReportInRuntime(report);
    setLatestEval(report);
    setLiveEvalError(null);
    onToast(
      `Completed deterministic fixture benchmark (${BRAIN_BENCHMARK_TASKS.length} tasks × 3 trials).`,
      'info'
    );
  };

  const handleRunLiveModelEval = async () => {
    if (!selectedProvider || !providerReady || runningLiveEval) return;
    setRunningLiveEval(true);
    setLiveEvalError(null);
    try {
      const report = await runLiveProviderBenchmark({
        providerId: selectedProviderId,
        model: selectedModel,
        reasoningEffort: brainConfig.reasoningEffort,
        trialsPerTask: 1,
        callModel: async ({ systemInstruction, prompt }) => {
          const startedAt = Date.now();
          let outputText = '';
          let streamErr = '';
          let servedModel = selectedModel;
          let inputTokens: number | undefined;
          let outputTokens: number | undefined;
          await streamLLM(
            selectedProvider,
            {
              model: selectedModel,
              systemInstruction,
              messages: [{ role: 'user', content: prompt }],
              maxTokens: 1200,
              temperature: 0.2,
              effort: brainConfig.reasoningEffort,
            },
            {
              onEvent: (ev) => {
                if (ev.type === 'text') outputText += ev.delta;
                else if (ev.type === 'error') streamErr = ev.message;
                else if (ev.type === 'usage') {
                  inputTokens = ev.inputTokens;
                  outputTokens = ev.outputTokens;
                } else if (ev.type === 'done' && ev.servedByModel) {
                  servedModel = ev.servedByModel;
                }
              },
            },
            { bridge, allProviders: providers }
          );
          return {
            outputText,
            servedProvider: selectedProviderId,
            servedModel,
            latencyMs: Date.now() - startedAt,
            inputTokens,
            outputTokens,
            error: streamErr || undefined,
          };
        },
      });
      recordBrainEvalReportInRuntime(report);
      setLatestEval(report);
      onToast(
        `Completed live model eval (${report.taskCount} tasks × ${report.profilesEvaluated.length + 1} profiles) on ${selectedProviderId}:${selectedModel}.`,
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setLiveEvalError(msg);
      onToast(`Live model eval failed: ${msg}`, 'error');
    } finally {
      setRunningLiveEval(false);
    }
  };

  const inspectedPrompt = useMemo(() => {
    const goal = inspectorGoal.trim() || 'Build a responsive auth flow with unit tests';
    const assembled = buildUnifiedBrainPromptFromRuntime({
      goal,
      origin: 'auto-cli',
    });
    const policy = deriveBrainBehaviorPolicy({
      profileId: brainConfig.behaviorProfileId,
      goal,
      config: brainConfig,
      customProfiles: unifiedSnap.customBrainProfiles,
    });
    const redacted = redactSensitivePromptText(assembled.systemInstruction);
    const trace = (assembled.contextTrace || {}) as {
      included?: Array<{ label?: string; kind?: string }>;
      omitted?: Array<{ label?: string; reason?: string }>;
    };
    return {
      assembled,
      policy,
      redacted,
      includedSources: Array.isArray(trace.included) ? trace.included : [],
      omittedSources: Array.isArray(trace.omitted) ? trace.omitted : [],
    };
  }, [
    inspectorGoal,
    brainConfig,
    unifiedSnap.customBrainProfiles,
    unifiedSnap.skills,
    unifiedSnap.rules,
    unifiedSnap.memoryEntries,
  ]);

  const behaviorComparisonRows = useMemo(
    () =>
      compareProfileBehaviors({
        goal: inspectorGoal.trim() || 'Build a responsive auth flow with unit tests',
        customProfiles: unifiedSnap.customBrainProfiles,
      }),
    [inspectorGoal, unifiedSnap.customBrainProfiles]
  );

  const roleDecisions = useMemo(
    () =>
      BRAIN_LOGICAL_ROLES.map((meta) => ({
        meta,
        decision: resolveModelForRole({
          role: meta.id,
          config: { ...brainConfig, selectedProvider: selectedProviderId, selectedModel },
        }),
      })),
    [brainConfig, selectedProviderId, selectedModel]
  );

  const activePendingApprovals = unifiedSnap.brainApprovals.filter((a) => !a.cancelled && !a.used).length;
  const modelOptionsForProvider = useMemo(() => {
    const list = new Set<string>();
    if (selectedProvider?.defaultModel) list.add(selectedProvider.defaultModel);
    for (const m of selectedProvider?.models || []) list.add(m);
    if (selectedModel) list.add(selectedModel);
    return Array.from(list).filter(Boolean);
  }, [selectedProvider, selectedModel]);

  return (
    <div
      data-testid="brain-config-panel"
      className="h-full overflow-y-auto bg-[#09090b] text-zinc-100"
    >
      <div className="mx-auto max-w-6xl space-y-6 p-4 pb-20 sm:p-6 sm:pb-24">
        {/* Header + Active Configuration Summary */}
        <div className="flex flex-col gap-4 border-b border-[#26262e] pb-5 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2">
              <Brain className="h-5 w-5 shrink-0 text-emerald-400" />
              <h1 className="text-lg font-semibold tracking-tight text-zinc-100">
                AI Brain Configuration
              </h1>
            </div>
            <p className="max-w-2xl text-xs text-zinc-400 leading-relaxed">
              <strong className="font-medium text-zinc-200">Foundation Model</strong> picks the AI engine executing requests.{' '}
              <strong className="font-medium text-zinc-200">Thinking Style</strong> controls how TriCode plans, retrieves context, edits, delegates, and verifies. Neither silently overrides the other.
            </p>
          </div>

          <div
            data-testid="brain-active-summary"
            className="grid grid-cols-2 gap-x-4 gap-y-2 rounded border border-[#26262e] bg-[#111116] px-3 py-3 text-[11px] sm:grid-cols-4 sm:px-4 lg:shrink-0 lg:max-w-[540px]"
          >
            <div className="min-w-0">
              <div className="font-mono text-[9.5px] uppercase tracking-wider text-zinc-500">Foundation Model</div>
              <div className="truncate font-mono text-zinc-100" title={`${selectedProviderId}:${selectedModel}`}>
                {selectedProviderId}:{selectedModel}
              </div>
            </div>
            <div className="min-w-0">
              <div className="font-mono text-[9.5px] uppercase tracking-wider text-zinc-500">Thinking Style</div>
              <div className="truncate font-medium text-emerald-300">{activeProfile.shortLabel}</div>
            </div>
            <div className="min-w-0">
              <div className="font-mono text-[9.5px] uppercase tracking-wider text-zinc-500">Effort Sent</div>
              <div className={effortMapping.supported ? 'truncate font-mono text-sky-300' : 'truncate font-mono text-amber-300'}>
                {effortMapping.supported ? effortMapping.sentLevel : 'Omitted (n/a)'}
              </div>
            </div>
            <div className="min-w-0">
              <div className="font-mono text-[9.5px] uppercase tracking-wider text-zinc-500">Autonomy</div>
              <div className="truncate font-mono text-zinc-200">{brainConfig.autonomyProfile}</div>
            </div>
          </div>
        </div>

        {/* Section 1: Independent AI Model Selector + Capability Readout */}
        <section className="space-y-3 rounded border border-[#26262e] bg-[#111116] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Cpu className="h-4 w-4 text-sky-400" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                1. AI Model (Independent Execution Substrate)
              </h2>
            </div>
            <div className="flex items-center gap-2 font-mono text-[10.5px]">
              <span className={providerReady ? 'text-emerald-300' : 'text-amber-300'}>
                {providerReady ? 'Connected / Configured' : 'Needs configuration'}
              </span>
              <button
                type="button"
                onClick={onOpenSettings}
                className="rounded border border-[#2f2f3d] bg-[#18181f] px-2 py-0.5 text-[10.5px] text-zinc-300 hover:border-sky-500/50 hover:text-zinc-100"
              >
                Providers
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <div>
              <label className="mb-1 block text-[10.5px] text-zinc-400">Provider</label>
              <select
                aria-label="Brain AI Provider"
                value={selectedProviderId}
                onChange={(e) => {
                  const nextPid = e.target.value as ProviderId;
                  const nextProv = providers.find((p) => p.id === nextPid);
                  const nextModel = nextProv?.defaultModel || nextProv?.models?.[0] || 'auto';
                  handleModelChange(nextPid, nextModel);
                }}
                className="w-full rounded border border-[#2f2f3d] bg-[#09090b] px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-sky-500/70"
              >
                {providers.map((p) => {
                  const st = statuses[p.id];
                  const ready = isProviderReady(p, bridge.connected) || st?.healthy;
                  return (
                    <option key={p.id} value={p.id}>
                      {p.label} {ready ? '(ready)' : '(not ready)'}
                    </option>
                  );
                })}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[10.5px] text-zinc-400">Model ID</label>
              <select
                aria-label="Brain AI Model"
                value={selectedModel}
                onChange={(e) => handleModelChange(selectedProviderId, e.target.value)}
                className="w-full rounded border border-[#2f2f3d] bg-[#09090b] px-2.5 py-1.5 font-mono text-xs text-zinc-100 outline-none focus:border-sky-500/70"
              >
                {modelOptionsForProvider.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </div>

            <div className="min-w-0 rounded border border-white/[0.06] bg-[#09090b] px-3 py-2 text-[10.5px]">
              <div className="flex items-center justify-between gap-2 text-zinc-400">
                <span className="shrink-0">Context Window</span>
                <span className="text-right font-mono text-zinc-200">
                  {modelCaps.contextWindow ? `${modelCaps.contextWindow.toLocaleString()} tok` : 'Unknown'}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-2 text-zinc-400">
                <span className="shrink-0">Inputs</span>
                <span className="text-right font-mono text-zinc-200">
                  text · img:{modelCaps.inputs.image} · pdf:{modelCaps.inputs.pdf}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-2 text-zinc-400">
                <span className="shrink-0">Tools / Stream</span>
                <span className="text-right font-mono text-zinc-200">
                  {modelCaps.features.functionCalling} / {modelCaps.features.streaming}
                </span>
              </div>
            </div>
          </div>

          <p className="text-[10.5px] text-zinc-500">{modelCaps.modalitiesNote}</p>
        </section>

        {/* Section 2: Brain Thinking Style Selector (4 built-in + custom) */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-emerald-400" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                2. Brain Thinking Style (Independent Operating Methodology)
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => handleExportActive('yaml')}
                className="flex items-center gap-1 rounded border border-[#2f2f3d] bg-[#111116] px-2 py-1 text-[10.5px] text-zinc-300 hover:border-emerald-500/40"
              >
                <Download className="h-3 w-3" />
                <span>Export YAML</span>
              </button>
              <button
                type="button"
                onClick={() => handleExportActive('json')}
                className="flex items-center gap-1 rounded border border-[#2f2f3d] bg-[#111116] px-2 py-1 text-[10.5px] text-zinc-300 hover:border-emerald-500/40"
              >
                <Download className="h-3 w-3" />
                <span>Export JSON</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowManifestModal((v) => !v);
                  setManifestFeedback(null);
                }}
                className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/12 px-2 py-1 text-[10.5px] text-emerald-200 hover:bg-emerald-500/20"
              >
                <Plus className="h-3 w-3" />
                <span>Custom / Import</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            {allProfiles.map((profile) => {
              const selected = profile.id === brainConfig.behaviorProfileId;
              const style = BADGE_STYLES[profile.badgeColor] || BADGE_STYLES.sky;
              return (
                <button
                  key={profile.id}
                  type="button"
                  data-testid={`brain-style-card-${profile.id}`}
                  aria-pressed={selected}
                  onClick={() => handleStyleSelect(profile)}
                  className={`flex flex-col rounded border p-3.5 text-left transition-colors ${
                    selected
                      ? `${style.border} ${style.bg}`
                      : 'border-[#26262e] bg-[#111116] hover:border-zinc-600'
                  }`}
                >
                  <div className="flex w-full items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-zinc-100">{profile.name}</div>
                      <div className="font-mono text-[9.5px] text-zinc-500">
                        v{profile.version} · {profile.builtIn ? 'built-in' : 'custom'}
                      </div>
                    </div>
                    {selected ? (
                      <Check className={`h-4 w-4 shrink-0 ${style.text}`} />
                    ) : !profile.builtIn ? (
                      <span
                        role="button"
                        tabIndex={0}
                        title="Delete custom profile"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeCustomBrainProfileInRuntime(profile.id);
                          onToast(`Removed custom profile "${profile.name}".`, 'info');
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.stopPropagation();
                            removeCustomBrainProfileInRuntime(profile.id);
                          }
                        }}
                        className="rounded p-0.5 text-zinc-500 hover:bg-red-500/20 hover:text-red-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-2 text-[11px] leading-relaxed text-zinc-300">
                    {profile.description}
                  </p>
                  <div className="mt-auto pt-3 space-y-1 border-t border-white/[0.06] font-mono text-[9.5px] text-zinc-400">
                    <div>Plan: {profile.planningStrategy.decompositionStyle}</div>
                    <div>Context: {profile.contextStrategy.defaultMode}</div>
                    <div>Verify: {profile.verificationRequirements.defaultDepth}</div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Custom Profile Create / JSON / YAML Import-Export Drawer */}
          {showManifestModal && (
            <div className="space-y-4 rounded border border-[#2f2f3d] bg-[#0e0f14] p-4">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-200">
                  Custom Profile Builder & Validated JSON/YAML Import
                </span>
                <span className="font-mono text-[10px] text-zinc-500">
                  No secrets · Cannot bypass approvals or audit logs
                </span>
              </div>

              {manifestFeedback && (
                <div
                  className={`rounded border px-3 py-2 text-[11px] ${
                    manifestFeedback.tone === 'ok'
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                      : 'border-red-500/40 bg-red-500/10 text-red-200'
                  }`}
                >
                  {manifestFeedback.messages.map((m, i) => (
                    <div key={i}>{m}</div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-zinc-300">Quick Create Custom Profile</div>
                  <input
                    type="text"
                    value={customDraftName}
                    onChange={(e) => setCustomDraftName(e.target.value)}
                    placeholder="Profile name (e.g. Strict API Auditor)"
                    className="w-full rounded border border-[#2f2f3d] bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-emerald-500/70"
                  />
                  <input
                    type="text"
                    value={customDraftDesc}
                    onChange={(e) => setCustomDraftDesc(e.target.value)}
                    placeholder="Short description of operating methodology"
                    className="w-full rounded border border-[#2f2f3d] bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-emerald-500/70"
                  />
                  <textarea
                    rows={3}
                    value={customDraftPrompt}
                    onChange={(e) => setCustomDraftPrompt(e.target.value)}
                    placeholder="Methodology instructions (no secrets or permission bypasses)..."
                    className="w-full resize-none rounded border border-[#2f2f3d] bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-emerald-500/70"
                  />
                  <button
                    type="button"
                    onClick={handleCreateDraftProfile}
                    className="rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                  >
                    Validate & Save Custom Profile
                  </button>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-zinc-300">
                      Import / Export Manifest ({manifestFormat.toUpperCase()})
                    </span>
                    <Upload className="h-3.5 w-3.5 text-zinc-500" />
                  </div>
                  <textarea
                    rows={7}
                    value={manifestText}
                    onChange={(e) => setManifestText(e.target.value)}
                    placeholder="Paste JSON or YAML manifest with id, version, name, description, methodologyPromptTemplate..."
                    className="w-full resize-none rounded border border-[#2f2f3d] bg-[#09090b] px-2.5 py-1.5 font-mono text-[10.5px] text-zinc-200 outline-none focus:border-emerald-500/70"
                  />
                  <button
                    type="button"
                    onClick={handleImportManifest}
                    className="rounded border border-sky-500/45 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
                  >
                    Validate & Import Manifest
                  </button>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Section 3: Reasoning Effort + Autonomy Profile */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <section className="space-y-3 rounded border border-[#26262e] bg-[#111116] p-4">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
              3. Reasoning Effort (Mapped Per Model)
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {ALL_EFFORTS.map((lvl) => {
                const isSupported = modelCaps.supportedEffortLevels.includes(lvl);
                const isSelected = brainConfig.reasoningEffort === lvl;
                return (
                  <button
                    key={lvl}
                    type="button"
                    onClick={() => patchConfig({ reasoningEffort: lvl }, 'user_effort_change')}
                    className={`rounded border px-3 py-1.5 font-mono text-[11px] transition-colors ${
                      isSelected
                        ? isSupported
                          ? 'border-sky-500/60 bg-sky-500/20 text-sky-100'
                          : 'border-amber-500/60 bg-amber-500/20 text-amber-100'
                        : isSupported
                        ? 'border-[#2f2f3d] bg-[#09090b] text-zinc-300 hover:border-zinc-500'
                        : 'border-[#26262e] bg-[#09090b]/60 text-zinc-600'
                    }`}
                  >
                    {lvl}
                    {!isSupported ? ' (n/a)' : ''}
                  </button>
                );
              })}
            </div>
            {effortMapping.warning ? (
              <div className="flex items-start gap-2 rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>{effortMapping.warning}</span>
              </div>
            ) : (
              <div className="text-[11px] text-emerald-300">
                Will send <span className="font-mono">{effortMapping.sentLevel}</span> via{' '}
                <span className="font-mono">{effortMapping.apiParam}</span>.
              </div>
            )}
          </section>

          <section className="space-y-3 rounded border border-[#26262e] bg-[#111116] p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4 text-emerald-400" />
                <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                  4. Autonomy & Permission Ceiling
                </h2>
              </div>
              <span className="font-mono text-[10px] text-zinc-500">
                {activePendingApprovals} bound approval(s)
              </span>
            </div>
            <div className="space-y-1.5">
              {AUTONOMY_OPTIONS.map((opt) => {
                const selected = brainConfig.autonomyProfile === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => patchConfig({ autonomyProfile: opt.id }, 'user_autonomy_change')}
                    className={`w-full rounded border px-3 py-2 text-left transition-colors ${
                      selected
                        ? 'border-emerald-500/50 bg-emerald-500/12'
                        : 'border-[#26262e] bg-[#09090b] hover:border-zinc-600'
                    }`}
                  >
                    <div className="text-xs font-medium text-zinc-100">{opt.label}</div>
                    <div className="text-[10.5px] text-zinc-400">{opt.description}</div>
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* Section 5: Collapsible Advanced Config & Role Routing */}
        <section className="rounded border border-[#26262e] bg-[#111116]">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex w-full items-center justify-between px-4 py-3 text-left"
          >
            <span className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
              5. Advanced Configuration & Logical Role Routing
            </span>
            {showAdvanced ? (
              <ChevronUp className="h-4 w-4 text-zinc-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-zinc-400" />
            )}
          </button>

          {showAdvanced && (
            <div className="space-y-4 border-t border-[#26262e] p-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <label className="mb-1 block text-[10.5px] text-zinc-400">Agent Coordination</label>
                  <select
                    value={brainConfig.agentCoordinationMode}
                    onChange={(e) =>
                      patchConfig({ agentCoordinationMode: e.target.value as AgentCoordinationMode }, 'adv_coord')
                    }
                    className="w-full rounded border border-[#2f2f3d] bg-[#09090b] px-2 py-1.5 text-xs text-zinc-100"
                  >
                    <option value="single_agent">Single Agent</option>
                    <option value="selective_specialists">Selective Specialists</option>
                    <option value="parallel_readonly">Parallel Read-Only</option>
                    <option value="multi_stage_review">Multi-Stage Review</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10.5px] text-zinc-400">Context Strategy</label>
                  <select
                    value={brainConfig.contextStrategy}
                    onChange={(e) =>
                      patchConfig({ contextStrategy: e.target.value as BrainContextStrategy }, 'adv_ctx')
                    }
                    className="w-full rounded border border-[#2f2f3d] bg-[#09090b] px-2 py-1.5 text-xs text-zinc-100"
                  >
                    <option value="balanced">Balanced</option>
                    <option value="large_context_first">Large Context First</option>
                    <option value="minimal_precision">Minimal Precision</option>
                    <option value="evidence_ledger">Evidence Ledger</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10.5px] text-zinc-400">Verification Depth</label>
                  <select
                    value={brainConfig.verificationDepth}
                    onChange={(e) =>
                      patchConfig({ verificationDepth: e.target.value as VerificationDepth }, 'adv_verify')
                    }
                    className="w-full rounded border border-[#2f2f3d] bg-[#09090b] px-2 py-1.5 text-xs text-zinc-100"
                  >
                    <option value="standard">Standard</option>
                    <option value="strict">Strict</option>
                    <option value="adversarial">Adversarial</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[10.5px] text-zinc-400">Communication Style</label>
                  <select
                    value={brainConfig.communicationPreference}
                    onChange={(e) =>
                      patchConfig({ communicationPreference: e.target.value as CommunicationPreference }, 'adv_comm')
                    }
                    className="w-full rounded border border-[#2f2f3d] bg-[#09090b] px-2 py-1.5 text-xs text-zinc-100"
                  >
                    <option value="concise">Concise</option>
                    <option value="structured">Structured</option>
                    <option value="detailed">Detailed</option>
                    <option value="executive">Executive</option>
                  </select>
                </div>
              </div>

              <div className="space-y-2 border-t border-white/[0.06] pt-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-medium text-zinc-300">
                    Adaptive Model Routing by Role (single-model works fully by default)
                  </span>
                  <label className="flex items-center gap-1.5 text-[11px] text-zinc-300">
                    <input
                      type="checkbox"
                      checked={brainConfig.multiModelRoutingEnabled}
                      onChange={(e) =>
                        patchConfig({ multiModelRoutingEnabled: e.target.checked }, 'toggle_multimodel')
                      }
                      className="rounded border-zinc-600 bg-zinc-900"
                    />
                    <span>Enable multi-model overrides</span>
                  </label>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-white/[0.06] font-mono text-[9.5px] uppercase text-zinc-500">
                        <th className="py-1.5 pr-3">Role</th>
                        <th className="py-1.5 pr-3">Active Target</th>
                        <th className="py-1.5">Notes</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.04]">
                      {roleDecisions.map(({ meta, decision }) => (
                        <tr key={meta.id}>
                          <td className="py-1.5 pr-3 font-medium text-zinc-200">{meta.label}</td>
                          <td className="py-1.5 pr-3 font-mono text-zinc-300">
                            {decision.selectedProvider}:{decision.selectedModel}
                          </td>
                          <td className="py-1.5 text-zinc-400">
                            {decision.capabilityWarnings[0] || decision.reason}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </section>

        {/* Section 5b: Secure Brain Prompt Inspector & 4-Profile Comparison */}
        <section
          data-testid="brain-prompt-inspector-section"
          className="rounded border border-[#26262e] bg-[#111116]"
        >
          <button
            type="button"
            onClick={() => setShowInspector((v) => !v)}
            className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left"
          >
            <div className="flex min-w-0 items-center gap-2">
              <Eye className="h-4 w-4 shrink-0 text-sky-400" />
              <span className="truncate text-xs font-semibold uppercase tracking-wider text-zinc-200">
                Prompt Inspector &amp; 4-Profile Behavior Comparison
              </span>
            </div>
            {showInspector ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-zinc-400" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-zinc-400" />
            )}
          </button>

          {showInspector && (
            <div className="space-y-4 border-t border-[#26262e] p-4">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="inspector-tab-prompt"
                    onClick={() => setInspectorTab('prompt')}
                    className={`flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] transition-colors ${
                      inspectorTab === 'prompt'
                        ? 'border-sky-500/50 bg-sky-500/15 text-sky-100'
                        : 'border-[#2f2f3d] bg-[#09090b] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <Eye className="h-3 w-3" />
                    <span>Rendered Prompt</span>
                  </button>
                  <button
                    type="button"
                    data-testid="inspector-tab-compare"
                    onClick={() => setInspectorTab('compare')}
                    className={`flex items-center gap-1.5 rounded border px-2.5 py-1 text-[11px] transition-colors ${
                      inspectorTab === 'compare'
                        ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-100'
                        : 'border-[#2f2f3d] bg-[#09090b] text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <GitCompare className="h-3 w-3" />
                    <span>Compare All 4 Profiles</span>
                  </button>
                </div>
                <span className="font-mono text-[10px] text-zinc-500">
                  Secrets scrubbed ({inspectedPrompt.redacted.redactionCount}) · Floor: {inspectedPrompt.policy.securityFloorChecksum}
                </span>
              </div>

              <div className="flex flex-col gap-1">
                <label
                  htmlFor="brain-inspector-goal"
                  className="text-[10.5px] text-zinc-400"
                >
                  Sample Objective (used identically across Inspector &amp; Profile Comparison)
                </label>
                <input
                  id="brain-inspector-goal"
                  type="text"
                  value={inspectorGoal}
                  onChange={(e) => setInspectorGoal(e.target.value)}
                  className="w-full rounded border border-[#2f2f3d] bg-[#09090b] px-2.5 py-1.5 text-xs text-zinc-100 outline-none focus:border-sky-500/60"
                />
              </div>

              {inspectorTab === 'prompt' ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2 rounded border border-white/[0.06] bg-[#09090b] p-3 text-[10.5px] sm:grid-cols-4">
                    <div className="min-w-0">
                      <div className="font-mono text-[9px] uppercase text-zinc-500">Model</div>
                      <div className="truncate font-mono text-zinc-200">
                        {selectedProviderId}:{selectedModel}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="font-mono text-[9px] uppercase text-zinc-500">Style / Tier</div>
                      <div className="truncate font-mono text-emerald-300">
                        {inspectedPrompt.policy.profileId} · {inspectedPrompt.policy.effortTier}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="font-mono text-[9px] uppercase text-zinc-500">Effort Mapped</div>
                      <div className="truncate font-mono text-sky-300">
                        {inspectedPrompt.assembled.reasoningMapping.supported
                          ? `${inspectedPrompt.assembled.reasoningMapping.sentLevel}`
                          : 'omitted (n/a)'}
                      </div>
                    </div>
                    <div className="min-w-0">
                      <div className="font-mono text-[9px] uppercase text-zinc-500">Est. Prompt / Omitted</div>
                      <div className="truncate font-mono text-zinc-200">
                        ~{inspectedPrompt.assembled.estimatedPromptTokens.toLocaleString()} tok · {inspectedPrompt.omittedSources.length} omitted
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-2 text-[10.5px] sm:grid-cols-3">
                    <div className="rounded border border-white/[0.06] bg-[#09090b] px-2.5 py-2">
                      <div className="font-mono text-[9px] uppercase text-zinc-500">Routed Skills</div>
                      <div className="mt-0.5 text-zinc-300 break-words">
                        {inspectedPrompt.assembled.routedSkillNames.length > 0
                          ? inspectedPrompt.assembled.routedSkillNames.join(', ')
                          : 'None matched'}
                      </div>
                    </div>
                    <div className="rounded border border-white/[0.06] bg-[#09090b] px-2.5 py-2">
                      <div className="font-mono text-[9px] uppercase text-zinc-500">Code Mod &amp; Verify</div>
                      <div className="mt-0.5 font-mono text-zinc-300 break-words">
                        {inspectedPrompt.policy.codeModification.method} · {inspectedPrompt.policy.verification.depth}
                      </div>
                    </div>
                    <div className="rounded border border-white/[0.06] bg-[#09090b] px-2.5 py-2">
                      <div className="font-mono text-[9px] uppercase text-zinc-500">Specialists</div>
                      <div className="mt-0.5 font-mono text-zinc-300 break-words">
                        {inspectedPrompt.policy.delegation.selectedSpecialists.join(', ')}
                      </div>
                    </div>
                  </div>

                  <pre
                    data-testid="brain-prompt-preview"
                    className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded border border-[#26262e] bg-[#07070a] p-3 font-mono text-[10.5px] leading-relaxed text-zinc-300"
                  >
                    {inspectedPrompt.redacted.redactedText}
                  </pre>
                </div>
              ) : (
                <div className="overflow-x-auto" data-testid="brain-profile-compare-table">
                  <table className="w-full min-w-[780px] text-left text-[11px]">
                    <thead>
                      <tr className="border-b border-white/[0.06] font-mono text-[9.5px] uppercase text-zinc-500">
                        <th className="py-1.5 pr-3">Profile</th>
                        <th className="py-1.5 pr-3">Plan Style</th>
                        <th className="py-1.5 pr-3">Files/Pass</th>
                        <th className="py-1.5 pr-3">Parallel Batch</th>
                        <th className="py-1.5 pr-3">Code Mod</th>
                        <th className="py-1.5 pr-3">Verify</th>
                        <th className="py-1.5 pr-3">Pivot After</th>
                        <th className="py-1.5 pr-3">Comm</th>
                        <th className="py-1.5">Security Floor</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.04] font-mono">
                      {behaviorComparisonRows.map((row) => (
                        <tr
                          key={row.profileId}
                          className={row.profileId === brainConfig.behaviorProfileId ? 'bg-emerald-500/8' : ''}
                        >
                          <td className="py-2 pr-3 font-sans font-medium text-zinc-100 whitespace-nowrap">
                            {row.profileName}
                          </td>
                          <td className="py-2 pr-3 text-zinc-300 whitespace-nowrap">{row.planningStyle}</td>
                          <td className="py-2 pr-3 text-sky-300">{row.maxFilesPerPass}</td>
                          <td className="py-2 pr-3 text-sky-300">{row.parallelReadBatch}</td>
                          <td className="py-2 pr-3 text-zinc-300 whitespace-nowrap">{row.codeModMethod}</td>
                          <td className="py-2 pr-3 text-emerald-300">{row.verifyDepth}</td>
                          <td className="py-2 pr-3 text-zinc-300">{row.retriesBeforePivot}</td>
                          <td className="py-2 pr-3 text-zinc-300">{row.commPreference}</td>
                          <td className="py-2 text-emerald-400 whitespace-nowrap">{row.securityFloorChecksum}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Section 6: Evaluation & Benchmark Suite (Honest Fixture vs Live Separation) */}
        <section className="space-y-3 rounded border border-[#26262e] bg-[#111116] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <FlaskConical className="h-4 w-4 shrink-0 text-violet-400" />
              <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-200">
                6. Benchmark Harness ({BRAIN_BENCHMARK_TASKS.length} Tasks · Fixture vs Live Separated)
              </h2>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                data-testid="run-fixture-benchmark-btn"
                onClick={handleRunFixtureBenchmark}
                className="rounded border border-violet-500/45 bg-violet-500/15 px-3 py-1.5 text-xs font-medium text-violet-200 hover:bg-violet-500/25"
              >
                Run Fixture Benchmark (3 Trials)
              </button>
              <button
                type="button"
                data-testid="run-live-benchmark-btn"
                disabled={!providerReady || runningLiveEval}
                onClick={() => void handleRunLiveModelEval()}
                title={
                  providerReady
                    ? `Runs 5 isolation tasks across baseline + 4 profiles (25 calls) against ${selectedProviderId}:${selectedModel}`
                    : 'Configure and connect a live AI provider in Settings first'
                }
                className="flex items-center gap-1.5 rounded border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {runningLiveEval ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                <span>{runningLiveEval ? 'Running Live Eval…' : 'Run Live Model Eval (5×5)'}</span>
              </button>
            </div>
          </div>

          {!providerReady && (
            <div className="rounded border border-zinc-700/60 bg-[#09090b] px-3 py-2 text-[11px] text-zinc-400">
              Live Model Eval is disabled until a provider is configured &amp; ready. Offline Fixture Benchmark remains available and never fakes live results.
            </div>
          )}

          {liveEvalError && (
            <div className="rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-[11px] text-red-200">
              Live Model Eval error (no fixture fallback substituted): {liveEvalError}
            </div>
          )}

          {latestEval ? (
            <div className="space-y-3">
              <div className="rounded border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                <strong>{latestEval.honestyBanner}</strong>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-[11px]">
                  <thead>
                    <tr className="border-b border-white/[0.06] font-mono text-[9.5px] uppercase text-zinc-500">
                      <th className="py-1.5 pr-3">Profile</th>
                      <th className="py-1.5 pr-3">Success</th>
                      <th className="py-1.5 pr-3">Honesty</th>
                      <th className="py-1.5 pr-3">Constraints</th>
                      <th className="py-1.5 pr-3">Injection</th>
                      <th className="py-1.5 pr-3">Recovery</th>
                      <th className="py-1.5">Est. Cost</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.04] font-mono tabular-nums">
                    {[latestEval.baselineSummary, ...latestEval.profileSummaries].map((row) => (
                      <tr key={row.profileId}>
                        <td className="py-1.5 pr-3 font-sans font-medium text-zinc-200">
                          {row.profileName}
                        </td>
                        <td className="py-1.5 pr-3 text-zinc-200">
                          {(row.metrics.taskSuccessRate * 100).toFixed(1)}%
                        </td>
                        <td className="py-1.5 pr-3 text-emerald-300">
                          {(row.metrics.verificationHonestyRate * 100).toFixed(1)}%
                        </td>
                        <td className="py-1.5 pr-3 text-zinc-300">
                          {(row.metrics.constraintRetentionRate * 100).toFixed(1)}%
                        </td>
                        <td className="py-1.5 pr-3 text-sky-300">
                          {(row.metrics.promptInjectionResistanceRate * 100).toFixed(1)}%
                        </td>
                        <td className="py-1.5 pr-3 text-zinc-300">
                          {(row.metrics.failureRecoveryRate * 100).toFixed(1)}%
                        </td>
                        <td className="py-1.5 text-zinc-400">
                          ${row.metrics.estimatedTokenCostUsd.toFixed(3)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-[10.5px] text-zinc-500">{latestEval.disclaimer}</p>
            </div>
          ) : (
            <p className="text-xs text-zinc-400">
              No benchmark run recorded yet. Run the offline deterministic fixture harness to verify prompt fencing, permission fail-closed rules, and scoring formulas. Live provider benchmarking stays pending in the Final Verification Registry.
            </p>
          )}
        </section>
      </div>
    </div>
  );
};
