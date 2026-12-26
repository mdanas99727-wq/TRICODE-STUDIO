import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  Loader2,
  PlugZap,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Terminal,
} from 'lucide-react';
import {
  AiRouterConfig,
  BridgeConfig,
  ClaudeAuthMode,
  ClaudeProfile,
  GeminiKeyPoolConfig,
  OpenAIAuthMode,
  ProviderConfig,
  ProviderId,
  ProviderStatus,
  TransportMode,
} from '../shared/types';
import { resetAllKeyCooldowns } from '../lib/geminiKeyPool';
import { migrateGeminiPoolToRouter, resetAllRouterCooldowns } from '../lib/aiRouter';
import { getClaudeBackendDisplay } from '../lib/autoCliEngine';
import { AiRouterCard } from './AiRouterCard';
import { ConfirmModal } from './ConfirmModal';
import { bridgeLaunchClaudeLogin } from '../lib/bridgeClient';
import { FREELLMAPI_PRESETS, OPENAI_PRESETS } from '../lib/defaults';
import {
  autoDetectWorkingTransport,
  dispatchProviderRequest,
} from '../lib/llmClient';
import {
  buildChatGptPkceAuthUrl,
  buildLoopbackCallbackUrl,
  generateBridgePairingToken,
  getOrCreateExtAgentHostId,
  OPENAI_DYNAMIC_CLIENT_ID,
} from '../lib/pkce';
import {
  getAuthModeBadge,
  isAppHostedRemotely,
  isProviderReady,
} from '../lib/urlUtils';
import { generateCompanionBridgeScript } from '../lib/companionTemplate';
import { ModelCombobox } from './ModelCombobox';
import { DiagnosticsCenter } from './DiagnosticsCenter';
import { redactSecrets, safeReadJson } from '../lib/security';
import { recordDiagnostic } from '../lib/diagnostics';
import { CloudSyncPanel, CloudSyncPanelProps } from './CloudSyncPanel';
import { AdminAccountPanel, AdminAccountPanelProps } from './AdminAccountPanel';
import { LocalToolsPanel } from './LocalToolsPanel';
import { IntegrationManagerPanel } from './IntegrationManagerPanel';
import { MagpieConnectionsPanel } from './MagpieConnectionsPanel';
import { ModelEcosystemPanel } from './ModelEcosystemPanel';
import { ThemeToggle } from './ui/ThemeToggle';
import type { ThemeMode } from '../lib/theme';
import type { MagpieDiscoveredModel } from '../lib/localAi';

interface HealthCheckRow {
  label: string;
  status: 'ok' | 'warn' | 'fail' | 'info';
  detail: string;
}

interface SettingsViewProps {
  providers: ProviderConfig[];
  onUpdateProvider: (id: ProviderId, patch: Partial<ProviderConfig>) => void;
  geminiPool: GeminiKeyPoolConfig;
  onUpdateGeminiPool: (next: GeminiKeyPoolConfig) => void;
  aiRouter?: AiRouterConfig;
  onUpdateAiRouter?: (next: AiRouterConfig) => void;
  onClearAllKeys: () => void;
  onExportSettings: () => void;
  statuses: Record<string, ProviderStatus>;
  onUpdateStatus: (id: ProviderId, status: ProviderStatus) => void;
  onClearStatusError: (id: ProviderId) => void;
  bridge: BridgeConfig;
  onUpdateBridge: (next: BridgeConfig) => void;
  syncKeysOptIn: boolean;
  onToggleSyncKeys: (optIn: boolean) => void;
  highlightProvider?: ProviderId;
  userEmail?: string | null;
  cloudSyncProps?: CloudSyncPanelProps;
  adminAccountProps?: AdminAccountPanelProps;
  theme?: ThemeMode;
  onSetTheme?: (next: ThemeMode) => void;
  onToggleTheme?: () => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  providers,
  onUpdateProvider,
  geminiPool,
  onUpdateGeminiPool,
  aiRouter,
  onUpdateAiRouter,
  onClearAllKeys,
  onExportSettings,
  statuses,
  onUpdateStatus,
  onClearStatusError,
  bridge,
  onUpdateBridge,
  syncKeysOptIn,
  onToggleSyncKeys,
  highlightProvider,
  userEmail,
  cloudSyncProps,
  adminAccountProps,
  theme = 'dark',
  onSetTheme,
  onToggleTheme,
  onToast,
}) => {
  const [testingId, setTestingId] = useState<string | null>(null);
  const [fetchingId, setFetchingId] = useState<string | null>(null);
  const [detectingId, setDetectingId] = useState<string | null>(null);
  const [testingBridge, setTestingBridge] = useState(false);
  const [showBridgeToken, setShowBridgeToken] = useState(false);
  const [copiedQuickstart, setCopiedQuickstart] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);
  const [pkceAuthUrl, setPkceAuthUrl] = useState<string | null>(null);
  const [newProfileLabel, setNewProfileLabel] = useState('');
  const [newProfileDir, setNewProfileDir] = useState('');
  const [confirmClearKeysOpen, setConfirmClearKeysOpen] = useState(false);
  const [runningHealthCheck, setRunningHealthCheck] = useState(false);
  const [healthRows, setHealthRows] = useState<HealthCheckRow[] | null>(null);
  const [magpieModels, setMagpieModels] = useState<MagpieDiscoveredModel[]>([]);

  const geminiProv = providers.find((x) => x.id === 'gemini');

  const remoteHosted = isAppHostedRemotely();
  const appOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'https://your-tricode-studio-url';

  // Auto-generate pairing token once if empty
  useEffect(() => {
    if (!bridge.token) {
      onUpdateBridge({ ...bridge, token: generateBridgePairingToken() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Ensure persisted ext_agent_host_id exists on OpenAI PKCE config
  useEffect(() => {
    const openai = providers.find((p) => p.id === 'openai');
    if (openai && (!openai.pkce || !openai.pkce.extAgentHostId)) {
      const hostId = getOrCreateExtAgentHostId();
      onUpdateProvider('openai', {
        pkce: {
          clientId: openai.pkce?.clientId || '',
          issuer: openai.pkce?.issuer || 'https://auth.openai.com',
          callbackPort: openai.pkce?.callbackPort || 1455,
          scopes: openai.pkce?.scopes || 'openid profile email offline_access',
          connected: Boolean(openai.pkce?.connected),
          extAgentHostId: hostId,
        },
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateAndClearError = (id: ProviderId, patch: Partial<ProviderConfig>) => {
    onUpdateProvider(id, patch);
    onClearStatusError(id);
  };

  const handleTestProvider = async (p: ProviderConfig) => {
    setTestingId(p.id);
    try {
      const result = await dispatchProviderRequest('test', p, undefined, { bridge });
      onUpdateStatus(p.id, {
        id: p.id,
        configured: isProviderReady(p, bridge.connected),
        healthy: result.ok,
        latencyMs: result.latencyMs,
        modelCount: result.modelCount,
        transportUsed: result.transportUsed,
        error: result.ok ? undefined : result.error,
        diagnostic: result.diagnostic,
        checkedAt: Date.now(),
      });
      if (result.ok && result.models && result.models.length > 0 && !p.modelsSynced) {
        onUpdateProvider(p.id, {
          models: result.models,
          modelCatalog: result.catalog,
          modelsSynced: true,
          modelsSyncedAt: Date.now(),
          defaultModel: p.id === 'freellmapi' ? p.defaultModel || 'auto' : p.defaultModel || result.models[0],
        });
      }
      onToast(
        result.ok
          ? `${p.label} connected via ${result.transportUsed} (${result.latencyMs}ms)`
          : `${p.label}: ${result.error || 'Connection failed'}`,
        result.ok ? 'success' : 'error'
      );
    } finally {
      setTestingId(null);
    }
  };

  const handleFetchModels = async (p: ProviderConfig) => {
    setFetchingId(p.id);
    try {
      const result = await dispatchProviderRequest('models', p, undefined, { bridge });
      if (!result.ok) {
        onUpdateStatus(p.id, {
          id: p.id,
          configured: isProviderReady(p, bridge.connected),
          healthy: false,
          transportUsed: result.transportUsed,
          error: result.error || 'Failed to fetch models',
          diagnostic: result.diagnostic,
          checkedAt: Date.now(),
        });
        onToast(`${p.label}: ${result.error || 'Failed to fetch models'}`, 'error');
        return;
      }
      if (result.models.length > 0) {
        onClearStatusError(p.id);
        onUpdateProvider(p.id, {
          models: result.models,
          modelCatalog: result.catalog,
          modelsSynced: true,
          modelsSyncedAt: Date.now(),
          defaultModel:
            p.id === 'freellmapi'
              ? p.defaultModel || 'auto'
              : result.models.includes(p.defaultModel)
              ? p.defaultModel
              : result.models[0],
        });
        onToast(`Synced ${result.models.length} models via ${result.transportUsed}`, 'success');
      } else {
        onToast(`Endpoint responded, no models returned for ${p.label}.`, 'info');
      }
    } finally {
      setFetchingId(null);
    }
  };

  const handleAutoDetect = async (p: ProviderConfig) => {
    setDetectingId(p.id);
    onClearStatusError(p.id);
    try {
      const probe = await autoDetectWorkingTransport(p, bridge);
      if (probe.found && probe.transport) {
        onUpdateProvider(p.id, {
          transport: probe.transport,
          ...(probe.models.length > 0
            ? {
                models: probe.models,
                modelCatalog: probe.catalog,
                modelsSynced: true,
                modelsSyncedAt: Date.now(),
                defaultModel:
                  p.id === 'freellmapi'
                    ? p.defaultModel || 'auto'
                    : probe.models.includes(p.defaultModel)
                    ? p.defaultModel
                    : probe.models[0],
              }
            : {}),
        });
        onUpdateStatus(p.id, {
          id: p.id,
          configured: true,
          healthy: true,
          latencyMs: probe.latencyMs,
          modelCount: probe.models.length,
          transportUsed: probe.transport,
          checkedAt: Date.now(),
        });
        onToast(probe.summary, 'success');
      } else {
        onUpdateStatus(p.id, {
          id: p.id,
          configured: isProviderReady(p, bridge.connected),
          healthy: false,
          error: probe.summary,
          diagnostic: probe.summary,
          checkedAt: Date.now(),
        });
        onToast('No working transport found. Check Companion Bridge or FreeLLMAPI.', 'error');
      }
    } finally {
      setDetectingId(null);
    }
  };

  const handleVerifyBridge = async () => {
    setTestingBridge(true);
    try {
      const claudeProv = providers.find((x) => x.id === 'claude');
      const qs = claudeProv?.claudeConfigDir
        ? `?claudeConfigDir=${encodeURIComponent(claudeProv.claudeConfigDir)}`
        : '';
      const res = await fetch(`${bridge.url.replace(/\/+$/, '')}/health${qs}`, {
        headers: bridge.token ? { Authorization: `Bearer ${bridge.token.trim()}` } : {},
        signal: AbortSignal.timeout(8000),
      });
      const parsed = await safeReadJson<{
        ok?: boolean;
        os?: string;
        cwd?: string;
        nodeVersion?: string;
        claudeCliAvailable?: boolean;
        claudeVersion?: string;
        claudeError?: string;
        claudeUsesCustomBaseUrl?: boolean;
        claudeCustomBaseOrigin?: string;
        approvedRoots?: string[];
        claudeAuthStatus?: 'logged_in' | 'logged_out' | 'unknown';
        claudeAuthEmail?: string;
        claudeAuthMethod?: string;
        error?: string;
      }>(res);
      const data = parsed.data || {};
      if (res.ok && data.ok) {
        onUpdateBridge({
          ...bridge,
          enabled: true,
          connected: true,
          os: data.os,
          cwd: data.cwd || bridge.cwd,
          nodeVersion: data.nodeVersion,
          claudeCliAvailable: Boolean(data.claudeCliAvailable),
          claudeVersion: data.claudeVersion,
          claudeError: data.claudeError,
          claudeUsesCustomBaseUrl: Boolean(data.claudeUsesCustomBaseUrl),
          claudeCustomBaseOrigin: data.claudeCustomBaseOrigin,
          approvedRoots: Array.isArray(data.approvedRoots) ? data.approvedRoots : bridge.approvedRoots,
          claudeAuthStatus: data.claudeAuthStatus || 'unknown',
          claudeAuthEmail: data.claudeAuthEmail,
          claudeAuthMethod: data.claudeAuthMethod,
        });
        onToast(
          `Connected to Bridge (${data.os}, Node ${data.nodeVersion || '?'})${
            data.claudeCliAvailable
              ? ' · Claude CLI detected'
              : data.claudeError
              ? ` · Claude CLI unavailable`
              : ''
          }`,
          'success'
        );
      } else {
        onUpdateBridge({ ...bridge, connected: false });
        const msg = redactSecrets(data.error || parsed.parseError || 'Bridge rejected connection. Check pairing token.', [bridge.token]);
        recordDiagnostic({ level: 'error', source: 'bridge:health', status: res.status, message: msg });
        onToast(msg, 'error');
      }
    } catch (err) {
      onUpdateBridge({ ...bridge, connected: false });
      const msg = redactSecrets(err instanceof Error ? err.message : 'Could not reach Local Companion Bridge on 127.0.0.1:4321.', [bridge.token]);
      recordDiagnostic({ level: 'error', source: 'bridge:health', message: msg });
      onToast('Could not reach Local Companion Bridge on 127.0.0.1:4321.', 'error');
    } finally {
      setTestingBridge(false);
    }
  };

  const handleFullHealthCheck = async () => {
    setRunningHealthCheck(true);
    const rows: HealthCheckRow[] = [];
    const base = bridge.url.replace(/\/+$/, '');
    const t0 = Date.now();
    try {
      // 1. Chromium loopback-network permission check (NEVER queries 'local-network-access')
      if (typeof navigator !== 'undefined' && navigator.permissions?.query) {
        try {
          const perm = await navigator.permissions.query({
            name: 'loopback-network' as PermissionName,
          });
          rows.push({
            label: 'Browser Loopback Permission',
            status: perm.state === 'granted' ? 'ok' : perm.state === 'prompt' ? 'warn' : 'fail',
            detail: `loopback-network: ${perm.state}`,
          });
        } catch {
          rows.push({
            label: 'Browser Loopback Permission',
            status: 'info',
            detail: 'Permission API query not supported in this browser.',
          });
        }
      }

      // 2. Bridge /health & auth
      let bridgeOk = false;
      try {
        const claudeProv = providers.find((x) => x.id === 'claude');
        const qs = claudeProv?.claudeConfigDir
          ? `?claudeConfigDir=${encodeURIComponent(claudeProv.claudeConfigDir)}`
          : '';
        const res = await fetch(`${base}/health${qs}`, {
          headers: bridge.token ? { Authorization: `Bearer ${bridge.token.trim()}` } : {},
          signal: AbortSignal.timeout(7000),
        });
        const parsed = await safeReadJson<Record<string, unknown>>(res);
        const d = parsed.data || {};
        if (res.ok && d.ok) {
          bridgeOk = true;
          rows.push({
            label: 'Companion Bridge & Auth',
            status: 'ok',
            detail: `${String(d.os || '?')} · Node ${String(d.nodeVersion || '?')} · ${Date.now() - t0}ms`,
          });
          const roots = Array.isArray(d.approvedRoots) ? d.approvedRoots : [];
          rows.push({
            label: 'Approved Roots (approved-roots.json)',
            status: roots.length > 0 ? 'ok' : 'warn',
            detail: roots.length > 0 ? `${roots.length} approved root(s)` : 'No approved roots reported.',
          });
          const cliOk = Boolean(d.claudeCliAvailable);
          rows.push({
            label: 'Local Claude CLI',
            status: cliOk ? 'ok' : 'warn',
            detail: cliOk
              ? `${String(d.claudeVersion || 'detected')} · ${
                  d.claudeUsesCustomBaseUrl
                    ? `Custom base: ${String(d.claudeCustomBaseOrigin || 'configured')}`
                    : d.claudeAuthStatus === 'logged_in'
                    ? 'Official Anthropic login'
                    : 'Installed (login status unknown)'
                }`
              : String(d.claudeError || 'Not found on PATH'),
          });
        } else {
          rows.push({
            label: 'Companion Bridge & Auth',
            status: 'fail',
            detail: redactSecrets(String(d.error || parsed.parseError || `HTTP ${res.status}`), [bridge.token]),
          });
        }
      } catch (err) {
        rows.push({
          label: 'Companion Bridge & Auth',
          status: 'fail',
          detail: redactSecrets(err instanceof Error ? err.message : 'Unreachable on 127.0.0.1:4321', [bridge.token]),
        });
      }

      // 3. FreeLLMAPI /v1/models check
      const freeProv = providers.find((x) => x.id === 'freellmapi');
      if (freeProv) {
        if (freeProv.transport === 'bridge' && !bridgeOk) {
          rows.push({
            label: 'FreeLLMAPI (/v1/models)',
            status: 'warn',
            detail: 'Skipped — Companion Bridge is not connected.',
          });
        } else {
          const res = await dispatchProviderRequest('models', freeProv, undefined, {
            bridge: bridgeOk ? { ...bridge, connected: true } : bridge,
          });
          rows.push({
            label: 'FreeLLMAPI (/v1/models)',
            status: res.ok ? 'ok' : 'warn',
            detail: res.ok
              ? `${res.models.length} model(s) via ${res.transportUsed}`
              : redactSecrets(res.error || 'Unreachable', [freeProv.apiKey, bridge.token]),
          });
        }
      }

      // 4. Ollama /v1/models check
      const ollamaProv = providers.find((x) => x.id === 'ollama');
      if (ollamaProv) {
        if (ollamaProv.transport === 'bridge' && !bridgeOk) {
          rows.push({
            label: 'Ollama (/v1/models)',
            status: 'warn',
            detail: 'Skipped — Companion Bridge is not connected.',
          });
        } else {
          const res = await dispatchProviderRequest('models', ollamaProv, undefined, {
            bridge: bridgeOk ? { ...bridge, connected: true } : bridge,
          });
          rows.push({
            label: 'Ollama (/v1/models)',
            status: res.ok ? 'ok' : 'warn',
            detail: res.ok
              ? `${res.models.length} model(s) via ${res.transportUsed}`
              : redactSecrets(res.error || 'Unreachable', [bridge.token]),
          });
        }
      }

      setHealthRows(rows);
      const anyFail = rows.some((r) => r.status === 'fail');
      recordDiagnostic({
        level: anyFail ? 'warn' : 'info',
        source: 'health-check',
        elapsedMs: Date.now() - t0,
        message: rows.map((r) => `${r.label}: ${r.status}`).join(' | '),
      });
      onToast(
        anyFail ? 'Health check finished with issues — see checklist.' : 'Full health check complete.',
        anyFail ? 'error' : 'success'
      );
    } finally {
      setRunningHealthCheck(false);
    }
  };

  const handleStartPkce = async (p: ProviderConfig) => {
    if (!p.pkce) return;
    try {
      const { url, clientId } = await buildChatGptPkceAuthUrl(p.pkce);
      setPkceAuthUrl(url);
      onToast(
        remoteHosted
          ? `Generated PKCE URL (client_id: ${clientId}). Complete loopback sign-in on a local/self-hosted TriCode Studio instance.`
          : `PKCE URL ready (client_id: ${clientId}). Open it to complete loopback sign-in.`,
        'info'
      );
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Failed to initialize PKCE URL', 'error');
    }
  };

  const bridgeTokenDisplay = bridge.token || 'YOUR_TOKEN';
  const powershellCmd = `node companion-bridge.mjs --port 4321 --cwd "C:\\TriCodeWorkspace" --token "${bridgeTokenDisplay}" --allowed-origin "${appOrigin}"`;

  const getValidatedBridgeScript = (): string | null => {
    const scriptContent = generateCompanionBridgeScript(appOrigin);
    const trimmedStart = scriptContent.trimStart().toLowerCase();
    if (trimmedStart.startsWith('<') || trimmedStart.startsWith('<!doctype')) {
      onToast('Bridge script generation failed validation (unexpected HTML output).', 'error');
      return null;
    }
    return scriptContent;
  };

  const handleDownloadBridgeScript = () => {
    const scriptContent = getValidatedBridgeScript();
    if (!scriptContent) return;
    const blob = new Blob([scriptContent], { type: 'text/javascript;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'companion-bridge.mjs';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onToast('Downloaded companion-bridge.mjs', 'success');
  };

  const handleCopyBridgeScript = async () => {
    const scriptContent = getValidatedBridgeScript();
    if (!scriptContent) return;
    try {
      await navigator.clipboard.writeText(scriptContent);
      setCopiedScript(true);
      setTimeout(() => setCopiedScript(false), 1800);
      onToast('Copied companion-bridge.mjs script to clipboard', 'success');
    } catch {
      onToast('Copy failed — try downloading companion-bridge.mjs instead', 'error');
    }
  };

  const handleCopyQuickstart = async () => {
    try {
      await navigator.clipboard.writeText(powershellCmd);
      setCopiedQuickstart(true);
      setTimeout(() => setCopiedQuickstart(false), 1800);
      onToast('Copied PowerShell quickstart command', 'success');
    } catch {
      onToast('Copy failed — select the command manually', 'error');
    }
  };

  const readyProvidersCount = providers.filter((p) => isProviderReady(p, bridge.connected)).length;
  const settingsSections = [
    { id: 'settings-appearance', label: 'Appearance' },
    { id: 'accounts-hub', label: 'Accounts & Providers' },
    { id: 'settings-bridge', label: 'Local Bridge' },
    { id: 'settings-extensions', label: 'Integrations & Tools' },
    { id: 'settings-diagnostics', label: 'Diagnostics' },
    { id: 'settings-privacy', label: 'Privacy & Data' },
  ];
  const scrollToSettingsSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="h-full overflow-y-auto bg-tc-canvas px-4 py-6 sm:px-6 sm:py-7">
      <div className="mx-auto max-w-6xl space-y-6">
        <div className="flex flex-wrap sm:flex-nowrap items-end justify-between gap-4 border-b border-tc-border pb-5">
          <div className="min-w-0">
            <p className="text-[12px] font-medium text-tc-accent-text">Studio Configuration</p>
            <h1 className="font-display mt-1 text-2xl sm:text-3xl font-semibold tracking-tight text-tc-text">Settings &amp; Providers</h1>
            <p className="mt-1 text-[13px] text-tc-muted">
              Appearance, provider routing, FreeLLMAPI Desktop, Claude CLI, Ollama, and Local Companion Bridge.
            </p>
          </div>
          <label
            className={`flex shrink-0 items-center gap-2 rounded-xl border border-tc-border bg-tc-surface px-3.5 py-2 text-[11.5px] text-tc-text-2 whitespace-nowrap tc-shadow-sm ${
              cloudSyncProps?.cloudSyncDisabled || cloudSyncProps?.vaultDisabled
                ? 'opacity-50 cursor-not-allowed'
                : 'cursor-pointer'
            }`}
            title={
              cloudSyncProps?.cloudSyncDisabled || cloudSyncProps?.vaultDisabled
                ? 'Disabled by administrator'
                : undefined
            }
          >
            <input
              type="checkbox"
              checked={
                cloudSyncProps?.cloudSyncDisabled || cloudSyncProps?.vaultDisabled
                  ? false
                  : syncKeysOptIn
              }
              disabled={Boolean(cloudSyncProps?.cloudSyncDisabled || cloudSyncProps?.vaultDisabled)}
              onChange={(e) => onToggleSyncKeys(e.target.checked)}
              className="accent-cyan-500"
            />
            <span>Encrypt &amp; sync BYOK keys</span>
          </label>
        </div>

        <div className="grid gap-6 lg:grid-cols-[204px_minmax(0,1fr)] lg:items-start">
          {/* Sticky Section Navigation Rail */}
          <nav
            aria-label="Settings sections"
            className="flex lg:flex-col gap-1 overflow-x-auto lg:sticky lg:top-0 pb-1 lg:pb-0"
          >
            {settingsSections.map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => scrollToSettingsSection(sec.id)}
                className="shrink-0 rounded-lg px-3 py-1.5 text-left text-[12.5px] font-medium text-tc-muted transition-colors hover:bg-tc-hover/70 hover:text-tc-text whitespace-nowrap"
              >
                {sec.label}
              </button>
            ))}
            <div className="hidden lg:block mt-4 rounded-xl border border-tc-border bg-tc-panel p-3 text-[11.5px] space-y-1.5">
              <div className="text-tc-subtle font-medium">Readiness</div>
              <div className="font-mono text-[12px] text-tc-text tabular-nums">
                {readyProvidersCount}/{providers.length} providers ready
              </div>
              <div className="text-[11px] text-tc-muted">
                Bridge: {bridge.connected ? 'connected' : 'disconnected'}
              </div>
            </div>
          </nav>

          {/* Main Settings Content Column */}
          <div className="min-w-0 space-y-6">
        <section id="settings-appearance" className="scroll-mt-4 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-tc-border bg-tc-surface p-5 tc-shadow-sm">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-tc-text">Appearance</h2>
            <p className="mt-0.5 text-xs text-tc-muted">
              Choose between Midnight Graphite (dark) and Alabaster Slate (light). Saved automatically on this device.
            </p>
          </div>
          <ThemeToggle
            theme={theme}
            onToggle={() => onToggleTheme?.()}
            onSelect={onSetTheme}
            variant="segmented"
          />
        </section>

        <div className="flex items-start gap-2.5 rounded-xl border border-tc-border bg-tc-panel p-3.5 text-xs text-tc-muted">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-tc-accent-text" />
          <span>
            API keys belong strictly to you, stay session-only in memory unless you set a Vault Passphrase or enable authenticated Server Vault sync, never travel in URLs or logs, and stay isolated per provider and account. Note: once decrypted for browser-side use, malicious same-origin scripts (XSS) could still access them.
          </span>
        </div>

        {/* Private LORD / USER Account Security & Management */}
        {adminAccountProps && <AdminAccountPanel {...adminAccountProps} />}

        {/* Phase 9: Cloud Account Sync & Secure Key Vault Dashboard */}
        {cloudSyncProps && <CloudSyncPanel {...cloudSyncProps} />}

        {/* Connected Accounts Hub */}
        <section id="accounts-hub" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-tc-text">Connected Accounts</h2>
              <p className="text-[11px] text-tc-subtle">
                Every card clearly distinguishes <strong>Free (No Card)</strong>, <strong>Local Gateway</strong>, and <strong>Paid Subscription</strong> access. Owner Gemini keys are disabled on this public app.
              </p>
            </div>
          </div>

          <div className="grid gap-3 md:grid-cols-2">
            {/* 1. Google / TriCode App Login */}
            <div className="rounded-lg border border-tc-border bg-tc-panel p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-tc-text">Google / TriCode App Login</span>
                  <span className="rounded border border-emerald-500/35 bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[9px] text-emerald-700 dark:text-emerald-300">
                    Free
                  </span>
                </div>
                <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                  {userEmail ? 'Signed In' : 'Local Only'}
                </span>
              </div>
              <p className="text-[11px] text-tc-muted">
                {userEmail
                  ? `${userEmail} — saves your own workspaces, chats, votes, and prompt library.`
                  : 'Saves your own workspaces, chats, votes, and prompt library. Separate from Model Access.'}
              </p>
            </div>

            {/* 2. Multi-Provider AI Router (Gemini, NVIDIA NIM, Kilo, OpenRouter, Groq, Cohere, Cloudflare, Z.AI, Mistral, SiliconFlow, Custom) */}
            <div className="md:col-span-2">
              <AiRouterCard
                router={aiRouter ?? migrateGeminiPoolToRouter(geminiPool)}
                onChangeRouter={(next) => {
                  onUpdateAiRouter?.(next);
                }}
                bridge={bridge}
                credentialPersistenceMode={cloudSyncProps?.credentialPersistenceMode}
                onToast={onToast}
              />
            </div>

            {/* 3 & 4. FreeLLMAPI Gateway & Ollama Local */}
            {(['freellmapi', 'ollama'] as ProviderId[]).map((pid) => {
              const pr = providers.find((x) => x.id === pid);
              const st = statuses[pid];
              if (!pr) return null;
              const isFreeLlm = pid === 'freellmapi';
              return (
                <div key={pid} className="rounded-lg border border-tc-border bg-tc-panel p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-tc-text">
                        {isFreeLlm ? 'FreeLLMAPI Gateway' : 'Ollama Local'}
                      </span>
                      <span className="rounded border border-emerald-500/35 bg-emerald-500/12 px-1.5 py-0.5 font-mono text-[9px] text-emerald-700 dark:text-emerald-300">
                        {isFreeLlm ? 'Free · Recommended' : 'Free · Offline'}
                      </span>
                    </div>
                    <span className={`font-mono text-[10px] ${st?.healthy ? 'text-emerald-700 dark:text-emerald-400' : 'text-tc-subtle'}`}>
                      {st?.healthy
                        ? `Connected${pr.models.length ? ` · ${pr.models.length} models` : ''}`
                        : 'Configure'}
                    </span>
                  </div>
                  <p className="text-[10.5px] text-tc-muted">
                    {isFreeLlm
                      ? '#1 zero-cost option alongside your own Gemini key. Routes through Companion Bridge.'
                      : 'Runs open-weight models completely offline on your own machine.'}
                  </p>
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-mono text-[10px] text-tc-subtle">{pr.baseUrl}</span>
                    <button
                      type="button"
                      onClick={() => handleAutoDetect(pr)}
                      className="shrink-0 rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] text-tc-text-2 hover:border-emerald-500/40"
                    >
                      {detectingId === pid ? 'Detecting…' : 'Test / Detect'}
                    </button>
                  </div>
                </div>
              );
            })}

            {/* 5. Claude (Anthropic) — Paid CLI or API Key */}
            {(() => {
              const claudeProv = providers.find((x) => x.id === 'claude');
              const profiles: ClaudeProfile[] = claudeProv?.claudeProfiles || [];
              const cliConnected = Boolean(bridge.connected && bridge.claudeCliAvailable);
              const isApiMode = claudeProv?.authMode === 'api-key';
              return (
                <div className="rounded-lg border border-amber-500/20 bg-tc-panel p-3.5 space-y-2.5 md:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-tc-text">Claude (Anthropic)</span>
                      <span className="rounded border border-amber-500/40 bg-amber-500/12 px-1.5 py-0.5 font-mono text-[9px] text-amber-800 dark:text-amber-200">
                        Paid Plan Only (CLI)
                      </span>
                      <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9px] text-tc-text-2">
                        API Key Option
                      </span>
                    </div>
                    <span className={`font-mono text-[10px] ${cliConnected || claudeProv?.apiKey ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'}`}>
                      {cliConnected
                        ? bridge.claudeAuthStatus === 'logged_in'
                          ? `Connected${bridge.claudeAuthEmail ? ` · ${bridge.claudeAuthEmail}` : ''}`
                          : bridge.claudeVersion || 'CLI Ready'
                        : claudeProv?.apiKey
                        ? 'API Key Saved'
                        : 'Not Connected'}
                    </span>
                  </div>

                  <p className="text-[10.5px] leading-relaxed text-tc-muted">
                    <strong className="text-amber-800 dark:text-amber-200">Requires Claude Pro, Max, or Ultra.</strong> Free Claude accounts hit &ldquo;Choose a plan to use Claude Code&rdquo;, and Anthropic&apos;s AUP prohibits routing consumer OAuth tokens through third-party apps without the official <code className="text-tc-text-2">claude</code> CLI.
                  </p>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => updateAndClearError('claude', { authMode: 'claude-cli', transport: 'bridge', requiresKey: false })}
                      className={`rounded border px-2.5 py-1 text-[10.5px] font-medium ${
                        !isApiMode
                          ? 'border-amber-500/50 bg-amber-500/15 text-amber-800 dark:text-amber-100'
                          : 'border-tc-border bg-tc-surface text-tc-muted hover:text-tc-text-2'
                      }`}
                    >
                      Claude Code CLI (Paid Pro / Max / Ultra)
                    </button>
                    <button
                      type="button"
                      onClick={() => updateAndClearError('claude', { authMode: 'api-key', transport: 'proxy', requiresKey: true })}
                      className={`rounded border px-2.5 py-1 text-[10.5px] font-medium ${
                        isApiMode
                          ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-800 dark:text-emerald-100'
                          : 'border-tc-border bg-tc-surface text-tc-muted hover:text-tc-text-2'
                      }`}
                    >
                      Anthropic API Key (BYOK)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const free = providers.find((x) => x.id === 'freellmapi');
                        if (free) void handleAutoDetect(free);
                      }}
                      className="ml-auto rounded border border-emerald-500/25 bg-emerald-500/[0.07] px-2 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15"
                    >
                      No paid Claude plan? Use FreeLLMAPI instead.
                    </button>
                  </div>

                  {!isApiMode ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={async () => {
                            if (!bridge.connected) {
                              onToast('Connect your Local Companion Bridge below first.', 'info');
                              return;
                            }
                            const res = await bridgeLaunchClaudeLogin(bridge, claudeProv?.claudeConfigDir);
                            onToast(
                              res.ok
                                ? res.message || 'Launched `claude auth login` in Windows Terminal.'
                                : res.error || 'Could not launch login terminal.',
                              res.ok ? 'success' : 'error'
                            );
                          }}
                          className="flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/12 px-2.5 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                        >
                          <Terminal className="h-3 w-3" />
                          <span>Launch `claude auth login` (Requires Claude Pro, Max, or Ultra)</span>
                        </button>
                        <select
                          aria-label="Active Claude CLI config profile"
                          value={claudeProv?.claudeConfigDir || ''}
                          onChange={(e) => updateAndClearError('claude', { claudeConfigDir: e.target.value, authMode: 'claude-cli' })}
                          className="rounded border border-tc-border bg-tc-surface px-2 py-1 font-mono text-[10.5px] text-tc-text-2 outline-none"
                        >
                          <option value="">Default (~/.claude)</option>
                          {profiles.map((prof) => (
                            <option key={prof.id} value={prof.configDir}>
                              {prof.label} ({prof.configDir})
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          value={newProfileLabel}
                          onChange={(e) => setNewProfileLabel(e.target.value)}
                          placeholder="Profile label (e.g. Work)"
                          className="w-36 rounded border border-tc-border bg-tc-canvas px-2 py-1 text-[10.5px] text-tc-text-2 placeholder:text-tc-subtle outline-none"
                        />
                        <input
                          value={newProfileDir}
                          onChange={(e) => setNewProfileDir(e.target.value)}
                          placeholder="CLAUDE_CONFIG_DIR path"
                          className="min-w-[160px] flex-1 rounded border border-tc-border bg-tc-canvas px-2 py-1 font-mono text-[10.5px] text-tc-text-2 placeholder:text-tc-subtle outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (!newProfileLabel.trim() || !newProfileDir.trim() || !claudeProv) return;
                            const nextProfiles: ClaudeProfile[] = [
                              ...profiles,
                              {
                                id: `cp_${Date.now()}`,
                                label: newProfileLabel.trim(),
                                configDir: newProfileDir.trim(),
                              },
                            ];
                            updateAndClearError('claude', { claudeProfiles: nextProfiles });
                            setNewProfileLabel('');
                            setNewProfileDir('');
                            onToast('Added CLAUDE_CONFIG_DIR profile.', 'success');
                          }}
                          className="rounded border border-tc-border bg-tc-surface px-2 py-1 text-[10.5px] text-tc-text-2 hover:border-emerald-500/40"
                        >
                          + Save Profile
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="text-[10.5px] text-tc-muted">
                      Paste your Anthropic API key inside the Claude provider card below (AES-GCM encrypted locally).
                    </p>
                  )}
                </div>
              );
            })()}

            {/* 6. OpenAI / ChatGPT Account */}
            {(() => {
              const oa = providers.find((x) => x.id === 'openai');
              const pkceConnected = Boolean(oa?.pkce?.connected);
              const hasKey = Boolean(oa?.apiKey?.trim());
              return (
                <div className="rounded-lg border border-amber-500/20 bg-tc-panel p-3.5 space-y-2.5 md:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-tc-text">OpenAI / ChatGPT</span>
                      <span className="rounded border border-amber-500/40 bg-amber-500/12 px-1.5 py-0.5 font-mono text-[9px] text-amber-800 dark:text-amber-200">
                        Paid Plan Only (PKCE)
                      </span>
                      <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9px] text-tc-text-2">
                        API Key Option
                      </span>
                    </div>
                    <span className={`font-mono text-[10px] ${pkceConnected || hasKey ? 'text-emerald-700 dark:text-emerald-400' : 'text-tc-muted'}`}>
                      {pkceConnected ? 'PKCE Connected' : hasKey ? 'API Key Saved' : 'Not Connected'}
                    </span>
                  </div>
                  <p className="text-[10.5px] leading-relaxed text-tc-muted">
                    <strong className="text-amber-800 dark:text-amber-200">Go · Plus · Pro · Business (Not Free) · Local/Self-Hosted Only.</strong>{' '}
                    Loopback callback <code className="font-mono text-tc-text-2">127.0.0.1:1455</code> only completes when running TriCode Studio locally/self-hosted (not on <code className="font-mono text-tc-text-2">tricode-studio.ai.studio</code>). Or paste your own OpenAI API key below.
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        if (!oa) return;
                        updateAndClearError('openai', { authMode: 'chatgpt-pkce' });
                        void handleStartPkce(oa);
                      }}
                      className="rounded border border-amber-500/40 bg-amber-500/12 px-2.5 py-1 text-[11px] font-medium text-amber-800 dark:text-amber-200 hover:bg-amber-500/20"
                    >
                      Sign in with ChatGPT (PKCE · Local Only)
                    </button>
                    <button
                      type="button"
                      onClick={() => updateAndClearError('openai', { authMode: 'api-key', requiresKey: true })}
                      className="rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[11px] text-tc-text-2 hover:border-emerald-500/40"
                    >
                      OpenAI API Key (BYOK)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const free = providers.find((x) => x.id === 'freellmapi');
                        if (free) void handleAutoDetect(free);
                      }}
                      className="ml-auto rounded border border-emerald-500/25 bg-emerald-500/[0.07] px-2 py-0.5 text-[10px] text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/15"
                    >
                      No paid ChatGPT plan? Use FreeLLMAPI or your own Free Gemini Key instead.
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>

          <p className="text-[10.5px] text-tc-subtle leading-relaxed">
            Compliance note: Anthropic&apos;s Nov 12, 2026 AUP prohibits routing consumer Claude Free/Pro/Max OAuth tokens directly through third-party apps without the official <code className="text-tc-text-2">claude</code> CLI; TriCode uses only the official local <code className="text-tc-text-2">claude</code> CLI or your own API key.
          </p>
        </section>

        {/* Provider Cards */}
        <div className="space-y-4">
          {providers.filter((p) => p.id !== 'router').map((p) => {
            const st = statuses[p.id];
            const isHighlighted = highlightProvider === p.id;
            const authBadge = getAuthModeBadge(p);
            const isFreeWeb = (p.id === 'claude' || p.id === 'openai') && p.authMode === 'free-web';
            const showClaudeCli = p.id === 'claude' && p.authMode === 'claude-cli';
            const showPkce = p.id === 'openai' && p.authMode === 'chatgpt-pkce';
            const supportsAutoDetect = p.id === 'freellmapi' || p.id === 'ollama';

            return (
              <section
                key={p.id}
                className={`rounded-lg border p-5 transition-colors ${
                  isHighlighted
                    ? 'border-amber-500/60 bg-tc-surface'
                    : 'border-tc-border bg-tc-panel'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-tc-text">{p.label}</h2>
                    <span
                      className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                        isFreeWeb
                          ? 'border-amber-500/40 bg-amber-500/12 text-amber-800 dark:text-amber-200'
                          : 'border-tc-border bg-tc-surface text-tc-text-2'
                      }`}
                    >
                      {authBadge}
                    </span>
                    {isFreeWeb ? (
                      <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400">
                        ready · no API key needed
                      </span>
                    ) : st ? (
                      <span
                        className={`font-mono text-[10px] tabular-nums ${
                          st.healthy ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
                        }`}
                      >
                        {st.healthy
                          ? `healthy${st.latencyMs !== undefined ? ` · ${st.latencyMs}ms` : ''}${st.transportUsed ? ` (${st.transportUsed})` : ''}`
                          : 'unreachable'}
                      </span>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {supportsAutoDetect && (
                      <button
                        type="button"
                        onClick={() => handleAutoDetect(p)}
                        disabled={detectingId === p.id}
                        className="flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/10 px-2.5 py-1.5 text-[11px] font-medium text-sky-700 dark:text-sky-300 hover:bg-sky-500/20 disabled:opacity-50"
                      >
                        {detectingId === p.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <Sparkles className="h-3 w-3" />
                        )}
                        <span>Auto-Detect Working Transport</span>
                      </button>
                    )}
                    {p.id !== 'gemini' && !isFreeWeb && !showClaudeCli && !showPkce && (
                      <button
                        type="button"
                        onClick={() => handleFetchModels(p)}
                        disabled={fetchingId === p.id}
                        className="flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] text-tc-text-2 hover:border-tc-border-strong disabled:opacity-50"
                      >
                        {fetchingId === p.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3 w-3" />
                        )}
                        <span>Fetch Models</span>
                      </button>
                    )}
                    {!isFreeWeb && !showPkce && (
                      <button
                        type="button"
                        onClick={() => handleTestProvider(p)}
                        disabled={testingId === p.id}
                        className="flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                      >
                        {testingId === p.id ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <PlugZap className="h-3 w-3" />
                        )}
                        <span>Test Connection</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Gemini BYOK */}
                {p.id === 'gemini' ? (
                  <div className="mt-3 space-y-2.5 rounded-md border border-tc-border bg-tc-panel px-3.5 py-3 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className={p.apiKey?.trim() ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}>
                        {p.apiKey?.trim()
                          ? 'Using your own encrypted Gemini API key (sent strictly via x-gemini-api-key header).'
                          : 'Owner Gemini key is disabled. Paste your own Free Tier key in Connected Accounts above.'}
                      </span>
                      <select
                        aria-label="Default Gemini model"
                        value={p.defaultModel}
                        onChange={(e) => onUpdateProvider('gemini', { defaultModel: e.target.value })}
                        className="rounded border border-tc-border bg-tc-surface px-2.5 py-1 font-mono text-[11px] text-tc-text"
                      >
                        {p.models.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                ) : (
                  <div className="mt-4 space-y-3">
                    {/* Claude Auth Mode + Compliance Note */}
                    {p.id === 'claude' && (
                      <div className="space-y-2.5">
                        <div className="flex items-start gap-2 rounded-md border border-tc-border/60 bg-tc-surface px-3 py-2 text-[11px] text-tc-muted">
                          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                          <span>
                            Anthropic forbids routing consumer Claude OAuth tokens through third-party apps. Free Web Account mode uses your own Google-signed-in <code className="font-mono text-tc-text-2">claude.ai</code> account safely via Launch &amp; Paste Back — no API key or token extraction required.
                          </span>
                        </div>
                        <label className="block text-[11px]">
                          <span className="mb-1 block text-tc-muted">Claude Auth Mode</span>
                          <select
                            value={(p.authMode as ClaudeAuthMode) || 'free-web'}
                            onChange={(e) => {
                              const nextMode = e.target.value as ClaudeAuthMode;
                              updateAndClearError('claude', {
                                authMode: nextMode,
                                protocol: 'anthropic',
                                requiresKey: nextMode === 'api-key',
                                freeTier: nextMode === 'free-web',
                                defaultModel:
                                  nextMode === 'free-web'
                                    ? 'claude-free-web'
                                    : p.defaultModel === 'claude-free-web'
                                    ? ''
                                    : p.defaultModel,
                                transport:
                                  nextMode === 'claude-cli' || nextMode === 'custom-anthropic'
                                    ? 'bridge'
                                    : 'proxy',
                                baseUrl:
                                  nextMode === 'custom-anthropic'
                                    ? 'http://127.0.0.1:31415'
                                    : 'https://api.anthropic.com',
                              });
                            }}
                            className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text"
                          >
                            <option value="free-web">Free Web Account (No API Key — Launch &amp; Paste Back)</option>
                            <option value="claude-cli">Official Local Claude CLI (via Companion Bridge)</option>
                            <option value="api-key">Anthropic API Key</option>
                            <option value="custom-anthropic">FreeLLMAPI / Custom Anthropic-compatible Endpoint</option>
                          </select>
                        </label>
                      </div>
                    )}

                    {/* OpenAI Auth Mode + Compliance Note */}
                    {p.id === 'openai' && (
                      <div className="space-y-2.5">
                        <div className="flex items-start gap-2 rounded-md border border-tc-border/60 bg-tc-surface px-3 py-2 text-[11px] text-tc-muted">
                          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                          <span>
                            OpenAI plan-sharing and paid API keys are separate from free ChatGPT web chat. Free Web Account mode uses your own Google-signed-in <code className="font-mono text-tc-text-2">chatgpt.com</code> account safely via Launch &amp; Paste Back — no API key required.
                          </span>
                        </div>
                        <label className="block text-[11px]">
                          <span className="mb-1 block text-tc-muted">OpenAI / ChatGPT Auth Mode</span>
                          <select
                            value={(p.authMode as OpenAIAuthMode) || 'free-web'}
                            onChange={(e) => {
                              const nextMode = e.target.value as OpenAIAuthMode;
                              updateAndClearError('openai', {
                                authMode: nextMode,
                                protocol: 'openai',
                                requiresKey: nextMode === 'api-key',
                                freeTier: nextMode === 'free-web',
                                defaultModel:
                                  nextMode === 'free-web'
                                    ? 'chatgpt-free-web'
                                    : p.defaultModel === 'chatgpt-free-web'
                                    ? ''
                                    : p.defaultModel,
                                transport: nextMode === 'custom-openai' ? 'bridge' : 'proxy',
                                baseUrl:
                                  nextMode === 'custom-openai'
                                    ? 'http://127.0.0.1:31415/v1'
                                    : 'https://api.openai.com/v1',
                              });
                            }}
                            className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text"
                          >
                            <option value="free-web">Free Web Account (No API Key — Launch &amp; Paste Back)</option>
                            <option value="chatgpt-pkce">Sign in with ChatGPT (Open-Source PKCE — Eligible Plus/Pro, Local/Self-Hosted)</option>
                            <option value="api-key">OpenAI API Key / OpenAI-Compatible Endpoint</option>
                            <option value="custom-openai">FreeLLMAPI / Custom Endpoint</option>
                          </select>
                        </label>
                      </div>
                    )}

                    {/* Free Web Account Panel */}
                    {isFreeWeb ? (
                      <div className="space-y-2.5 rounded-md border border-amber-500/25 bg-amber-500/[0.05] p-3.5 text-xs">
                        <div className="flex items-start gap-2 text-[11px] text-tc-text-2">
                          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-700 dark:text-emerald-400" />
                          <span>
                            {p.id === 'openai'
                              ? 'Ready for Compare Arena, Multi-AI Chat, and Prompt Library. Clicking "Copy & Open ChatGPT" copies your prompt and opens chatgpt.com (uses ?q= prefill up to 4,500 chars; longer prompts open cleanly for Ctrl+V).'
                              : 'Ready for Compare Arena, Multi-AI Chat, and Prompt Library. Clicking "Copy & Open Claude" copies your prompt and opens claude.ai/new so you can press Ctrl+V and Enter.'}
                          </span>
                        </div>
                        {p.id === 'claude' && (
                          <label className="flex items-center gap-2 pt-1 text-[11px] text-tc-text-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={Boolean(p.tryClaudePrefill)}
                              onChange={(e) =>
                                updateAndClearError('claude', { tryClaudePrefill: e.target.checked })
                              }
                              className="accent-emerald-500"
                            />
                            <span>Try ?q= URL prefill on Claude (experimental, OFF by default)</span>
                          </label>
                        )}
                      </div>
                    ) : showClaudeCli ? (
                      <div className="space-y-3 rounded-md border border-tc-border bg-tc-panel p-3.5 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                          <span className="text-tc-text-2">
                            Bridge status:{' '}
                            <strong className={bridge.connected ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'}>
                              {bridge.connected ? 'Connected' : 'Disconnected'}
                            </strong>
                            {bridge.connected && (
                              <span className="ml-2 font-mono text-tc-muted">
                                {bridge.claudeCliAvailable
                                  ? `claude ${bridge.claudeVersion || 'detected'}`
                                  : 'claude binary not found on PATH'}
                              </span>
                            )}
                          </span>
                          {bridge.connected && bridge.claudeCliAvailable && (() => {
                            const backend = getClaudeBackendDisplay(bridge);
                            return (
                              <span
                                className={`rounded border px-2 py-0.5 font-mono text-[10px] ${
                                  backend.isCustom
                                    ? 'border-amber-500/40 bg-amber-500/12 text-amber-800 dark:text-amber-200'
                                    : backend.isPaidLogin
                                    ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-800 dark:text-emerald-200'
                                    : 'border-tc-border bg-tc-surface text-tc-text-2'
                                }`}
                              >
                                Active Backend: {backend.label}
                              </span>
                            );
                          })()}
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <label className="block text-[11px]">
                            <span className="mb-1 block text-tc-muted">Optional CLAUDE_CONFIG_DIR</span>
                            <input
                              value={p.claudeConfigDir || ''}
                              onChange={(e) => updateAndClearError('claude', { claudeConfigDir: e.target.value })}
                              placeholder="~/.claude (default)"
                              className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text"
                            />
                          </label>
                          <div className="text-[11px]">
                            <span className="mb-1 block text-tc-muted">Optional Model Override</span>
                            <ModelCombobox
                              value={p.defaultModel}
                              onChange={(m) => updateAndClearError('claude', { defaultModel: m })}
                              models={p.models}
                              modelsSynced={p.modelsSynced}
                              placeholder="Leave blank for CLI default"
                              ariaLabel="Claude CLI model override"
                            />
                          </div>
                        </div>
                      </div>
                    ) : showPkce && p.pkce ? (
                      <div className="space-y-3 rounded-md border border-tc-border bg-tc-panel p-3.5 text-xs">
                        {remoteHosted && (
                          <div className="flex items-start gap-2 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                            <span>
                              Cloud preview mode: loopback OAuth callbacks (<code className="font-mono">http://127.0.0.1:{p.pkce.callbackPort}/auth/openai/callback</code>) require running TriCode Studio locally/self-hosted. No mock login tokens are issued.
                            </span>
                          </div>
                        )}
                        <div className="flex items-start gap-2 rounded border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-800 dark:text-sky-200">
                          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sky-700 dark:text-sky-400" />
                          <span>
                            Uses dynamic client registration (<code className="font-mono">{OPENAI_DYNAMIC_CLIENT_ID}</code>) with{' '}
                            <code className="font-mono">agent_name_hint: TriCode Studio</code>.{' '}
                            <strong>Plan usage requires ChatGPT Plus or Pro (Free accounts get identity only).</strong>
                          </span>
                        </div>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <label className="block text-[11px]">
                            <span className="mb-1 block text-tc-muted">
                              OIDC Client ID (optional — defaults to {OPENAI_DYNAMIC_CLIENT_ID})
                            </span>
                            <input
                              value={p.pkce.clientId}
                              onChange={(e) =>
                                updateAndClearError('openai', {
                                  pkce: { ...p.pkce!, clientId: e.target.value },
                                })
                              }
                              placeholder={OPENAI_DYNAMIC_CLIENT_ID}
                              className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text"
                            />
                          </label>
                          <label className="block text-[11px]">
                            <span className="mb-1 block text-tc-muted">OIDC Issuer</span>
                            <input
                              value={p.pkce.issuer}
                              onChange={(e) =>
                                updateAndClearError('openai', {
                                  pkce: { ...p.pkce!, issuer: e.target.value },
                                })
                              }
                              className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text"
                            />
                          </label>
                          <label className="block text-[11px]">
                            <span className="mb-1 block text-tc-muted">Loopback Callback Port</span>
                            <input
                              type="number"
                              value={p.pkce.callbackPort}
                              onChange={(e) =>
                                updateAndClearError('openai', {
                                  pkce: { ...p.pkce!, callbackPort: Number(e.target.value) || 1455 },
                                })
                              }
                              className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text"
                            />
                          </label>
                          <label className="block text-[11px]">
                            <span className="mb-1 block text-tc-muted">Persisted ext_agent_host_id</span>
                            <input
                              readOnly
                              value={p.pkce.extAgentHostId}
                              className="w-full rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 font-mono text-[11px] text-tc-muted"
                            />
                          </label>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <span className="font-mono text-[10px] text-tc-subtle">
                            Callback: {buildLoopbackCallbackUrl(p.pkce.callbackPort)}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleStartPkce(p)}
                            className="flex items-center gap-1.5 rounded bg-emerald-500 px-3 py-1.5 text-[11px] font-semibold text-zinc-950 hover:bg-emerald-400"
                          >
                            <ExternalLink className="h-3 w-3" />
                            <span>Prepare PKCE Sign-In URL</span>
                          </button>
                        </div>
                        {pkceAuthUrl && (
                          <div className="rounded border border-tc-border bg-tc-canvas p-2 font-mono text-[10px] text-emerald-700 dark:text-emerald-300 break-all">
                            {pkceAuthUrl}
                          </div>
                        )}
                      </div>
                    ) : (
                      <>
                        {/* FreeLLMAPI First-Class Presets & Privacy Warning */}
                        {p.id === 'freellmapi' && (
                          <>
                            <div className="flex flex-wrap gap-2">
                              {FREELLMAPI_PRESETS.map((preset) => (
                                <button
                                  key={preset.url}
                                  type="button"
                                  onClick={() => updateAndClearError('freellmapi', { baseUrl: preset.url })}
                                  className={`rounded border px-2.5 py-1 text-[11px] transition-colors ${
                                    p.baseUrl === preset.url
                                      ? 'border-emerald-500/50 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                      : 'border-tc-border bg-tc-surface text-tc-text-2 hover:border-tc-border-strong'
                                  }`}
                                >
                                  {preset.label}:{' '}
                                  <span className="font-mono text-[10px]">
                                    {preset.url.replace(/^https?:\/\//, '')}
                                  </span>
                                </button>
                              ))}
                            </div>
                            <div className="flex items-start gap-2 rounded-md border border-amber-500/25 bg-amber-500/8 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200/90">
                              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
                              <span>{p.privacyWarning}</span>
                            </div>
                          </>
                        )}

                        {/* OpenAI-compatible presets */}
                        {p.id === 'openai' && (
                          <div className="flex flex-wrap gap-2">
                            {OPENAI_PRESETS.map((preset) => (
                              <button
                                key={preset.label}
                                type="button"
                                onClick={() => updateAndClearError('openai', { baseUrl: preset.url })}
                                className="rounded border border-tc-border bg-tc-surface px-2.5 py-1 text-[11px] text-tc-text-2 hover:border-emerald-500/40"
                              >
                                {preset.label}
                              </button>
                            ))}
                          </div>
                        )}

                        <div className="grid gap-3 sm:grid-cols-2">
                          <label className="block text-[11px]">
                            <span className="mb-1 block text-tc-muted">
                              Base URL{' '}
                              {p.protocol === 'anthropic'
                                ? '(bare origin, /v1 stripped)'
                                : '(single /v1 normalized)'}
                            </span>
                            <input
                              value={p.baseUrl}
                              onChange={(e) => updateAndClearError(p.id, { baseUrl: e.target.value })}
                              className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text outline-none focus:border-emerald-500"
                            />
                          </label>
                          <label className="block text-[11px]">
                            <span className="mb-1 block text-tc-muted">
                              {p.id === 'freellmapi'
                                ? 'Unified API Key (freellmapi-..., or open-loopback)'
                                : p.id === 'ollama'
                                ? 'API Key (optional for local Ollama)'
                                : 'API Key'}
                            </span>
                            <input
                              type="password"
                              value={p.apiKey || ''}
                              onChange={(e) => updateAndClearError(p.id, { apiKey: e.target.value })}
                              placeholder="Paste key without quotes or brackets"
                              className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text outline-none focus:border-emerald-500"
                            />
                          </label>
                        </div>

                        <div className="grid gap-3 sm:grid-cols-3">
                          <div className="text-[11px]">
                            <span className="mb-1 block text-tc-muted">
                              Default Model {!p.modelsSynced && <span className="text-amber-700 dark:text-amber-300">(unsynced)</span>}
                            </span>
                            <ModelCombobox
                              value={p.defaultModel}
                              onChange={(m) => updateAndClearError(p.id, { defaultModel: m })}
                              models={p.models}
                              modelsSynced={p.modelsSynced}
                              placeholder={p.id === 'freellmapi' ? 'auto' : 'Sync or type model ID'}
                              ariaLabel={`${p.label} default model`}
                            />
                          </div>

                          {p.id === 'freellmapi' && (
                            <label className="block text-[11px]">
                              <span className="mb-1 block text-tc-muted">Protocol</span>
                              <select
                                value={p.protocol}
                                onChange={(e) =>
                                  updateAndClearError('freellmapi', {
                                    protocol: e.target.value as 'openai' | 'anthropic',
                                  })
                                }
                                className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text"
                              >
                                <option value="openai">OpenAI-compatible (/v1/chat/completions)</option>
                                <option value="anthropic">Anthropic Messages (/v1/messages)</option>
                              </select>
                            </label>
                          )}

                          <label className="block text-[11px]">
                            <span className="mb-1 block text-tc-muted">Transport</span>
                            <select
                              value={p.transport}
                              onChange={(e) =>
                                updateAndClearError(p.id, {
                                  transport: e.target.value as TransportMode,
                                })
                              }
                              className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text"
                            >
                              <option value="bridge">Local Companion Bridge (recommended)</option>
                              <option value="direct">Browser Direct Fetch</option>
                              <option value="proxy">Server Proxy</option>
                            </select>
                          </label>
                        </div>
                      </>
                    )}

                    {st?.error && (
                      <div className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 font-mono text-[11px] leading-relaxed text-red-800 dark:text-red-200">
                        {st.error}
                      </div>
                    )}
                    {!st?.error && st?.healthy && st?.diagnostic && (
                      <div className="rounded border border-emerald-500/25 bg-emerald-500/10 px-3 py-1.5 font-mono text-[11px] text-emerald-800 dark:text-emerald-200">
                        {st.diagnostic}
                      </div>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>

        {/* Local Companion Bridge Card */}
        <section id="settings-bridge" className="scroll-mt-4 rounded-xl border border-tc-border bg-tc-panel p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Terminal className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
              <h2 className="text-sm font-semibold text-tc-text">
                Local Companion Bridge (Windows 11 / macOS / Linux)
              </h2>
              <span className={`font-mono text-[10px] ${bridge.connected ? 'text-emerald-700 dark:text-emerald-400' : 'text-tc-subtle'}`}>
                {bridge.connected
                  ? `connected · ${bridge.os}${bridge.nodeVersion ? ` · ${bridge.nodeVersion}` : ''}`
                  : 'disconnected'}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopyQuickstart}
                className="flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300 hover:bg-emerald-500/20"
              >
                {copiedQuickstart ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedQuickstart ? 'Copied' : 'Copy PowerShell Cmd'}</span>
              </button>
              <button
                type="button"
                onClick={handleCopyBridgeScript}
                className="flex items-center gap-1.5 rounded border border-tc-border bg-tc-surface px-3 py-1.5 text-xs font-medium text-tc-text hover:border-emerald-500/50"
              >
                {copiedScript ? <Check className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                <span>{copiedScript ? 'Copied Script' : 'Copy Bridge Script'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadBridgeScript}
                className="flex items-center gap-1.5 rounded border border-tc-border bg-tc-surface px-3 py-1.5 text-xs font-medium text-tc-text hover:border-emerald-500/50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Download companion-bridge.mjs</span>
              </button>
            </div>
          </div>

          <p className="text-xs leading-relaxed text-tc-muted">
            Zero-dependency Node 20+ bridge binding strictly to <code className="font-mono text-tc-text-2">127.0.0.1:4321</code>. Strips upstream CORP/CSP/COOP headers so FreeLLMAPI Desktop (<code className="font-mono text-tc-text-2">127.0.0.1:31415</code>) and Ollama (<code className="font-mono text-tc-text-2">127.0.0.1:11434</code>) stream cleanly into TriCode Studio, and unlocks workspace-jailed file/shell tools plus official local <code className="font-mono text-tc-text-2">claude</code> CLI.
          </p>

          <pre className="overflow-x-auto rounded-md border border-tc-border bg-tc-canvas p-3 font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
            {powershellCmd}
          </pre>

          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] items-end">
            <label className="block text-[11px]">
              <span className="mb-1 block text-tc-muted">Bridge URL</span>
              <input
                value={bridge.url}
                onChange={(e) => onUpdateBridge({ ...bridge, url: e.target.value, connected: false })}
                className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 font-mono text-xs text-tc-text"
              />
            </label>
            <div className="block text-[11px]">
              <div className="mb-1 flex items-center justify-between text-tc-muted">
                <label htmlFor="bridge-pairing-token">Pairing Token (auto-generated)</label>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateBridge({ ...bridge, token: generateBridgePairingToken(), connected: false })
                  }
                  className="text-[10px] text-emerald-700 dark:text-emerald-400 hover:underline"
                >
                  Regenerate
                </button>
              </div>
              <div className="relative flex items-center">
                <input
                  id="bridge-pairing-token"
                  type={showBridgeToken ? 'text' : 'password'}
                  value={bridge.token}
                  onChange={(e) => onUpdateBridge({ ...bridge, token: e.target.value, connected: false })}
                  placeholder="Auto-generated pairing token"
                  className="w-full rounded border border-tc-border bg-tc-canvas py-1.5 pl-2.5 pr-8 font-mono text-xs text-tc-text"
                />
                <button
                  type="button"
                  onClick={() => setShowBridgeToken((v) => !v)}
                  className="absolute right-2 text-tc-subtle hover:text-tc-text-2"
                  aria-label="Toggle token visibility"
                >
                  {showBridgeToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                </button>
              </div>
            </div>
            <button
              type="button"
              onClick={handleVerifyBridge}
              disabled={testingBridge}
              className="flex items-center justify-center gap-1.5 rounded bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50 whitespace-nowrap"
            >
              {testingBridge && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>Connect &amp; Verify</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleFullHealthCheck}
              disabled={runningHealthCheck}
              className="inline-flex items-center gap-1.5 rounded border border-sky-500/40 bg-sky-500/10 px-3 py-1.5 text-xs font-medium text-sky-800 dark:text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
            >
              {runningHealthCheck ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ShieldCheck className="h-3.5 w-3.5" />}
              <span>Run Full Health Check</span>
            </button>
            <span className="text-[11px] text-tc-subtle">
              Checks bridge auth, approved roots, Claude CLI backend, FreeLLMAPI, Ollama &amp; browser loopback access.
            </span>
          </div>

          {healthRows && (
            <div className="rounded-md border border-tc-border bg-tc-canvas divide-y divide-tc-border text-[11px]">
              {healthRows.map((row) => (
                <div key={row.label} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <span className="font-medium text-tc-text-2">{row.label}</span>
                  <span
                    className={`font-mono text-[10.5px] ${
                      row.status === 'ok'
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : row.status === 'fail'
                        ? 'text-red-700 dark:text-red-400'
                        : row.status === 'warn'
                        ? 'text-amber-700 dark:text-amber-300'
                        : 'text-tc-muted'
                    }`}
                  >
                    {row.detail}
                  </span>
                </div>
              ))}
            </div>
          )}

          {bridge.connected && (
            <div className="grid gap-2 rounded border border-emerald-500/25 bg-emerald-500/5 px-3 py-2 font-mono text-[11px] text-tc-text-2 sm:grid-cols-2">
              <div>cwd: {bridge.cwd}</div>
              <div>
                Claude CLI:{' '}
                {bridge.claudeCliAvailable
                  ? `${bridge.claudeVersion || 'available'}${bridge.claudeUsesCustomBaseUrl ? ` (custom base: ${bridge.claudeCustomBaseOrigin || 'set'})` : ''}`
                  : 'not detected on PATH'}
              </div>
            </div>
          )}
        </section>

        {/* Phase 20 — Unified Integration Manager */}
        <div id="settings-extensions" className="scroll-mt-4 space-y-6">
        <IntegrationManagerPanel
          providers={providers}
          statuses={statuses}
          bridge={bridge}
          userSignedIn={Boolean(userEmail)}
          onToast={onToast}
        />

        {/* Phase 21 — Dedicated Magpie Connections Extension */}
        <MagpieConnectionsPanel
          userSignedIn={Boolean(userEmail)}
          onModelsDiscovered={setMagpieModels}
          onToast={onToast}
        />

        {/* Phase 21 — Local-First AI Ecosystem, Hardware Fit & Open-Source Model Library */}
        <ModelEcosystemPanel
          providers={providers}
          statuses={statuses}
          bridge={bridge}
          magpieModels={magpieModels}
          onToast={onToast}
        />

        {/* Phase 10 — Unified Local Execution & Toolchain Engine */}
        <LocalToolsPanel bridge={bridge} onToast={onToast} />
        </div>

        {/* Phase 15 — Unified Diagnostics Center */}
        <div id="settings-diagnostics" className="scroll-mt-4">
        <DiagnosticsCenter
          providers={providers}
          statuses={statuses}
          bridge={bridge}
          userEmail={userEmail}
          cloudSyncProps={cloudSyncProps}
          onToast={onToast}
        />
        </div>

        {/* Privacy & Data Section */}
        <section id="settings-privacy" className="scroll-mt-4 rounded-xl border border-tc-border bg-tc-panel p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-emerald-700 dark:text-emerald-400" />
              <h2 className="text-sm font-semibold text-tc-text">Privacy &amp; Data</h2>
            </div>
            <span className="rounded border border-tc-border bg-tc-surface px-2 py-0.5 font-mono text-[10px] text-tc-muted">
              BYOK · Session-Only Default
            </span>
          </div>
          <p className="text-xs leading-relaxed text-tc-muted">
            API keys stay in runtime memory for this tab unless you configure a personal Vault Passphrase (AES-256-GCM) or authenticated Server Vault sync, and are never included in exported settings or shared with the app owner. Note: once decrypted in browser memory for API calls, malicious same-origin scripts (XSS) could still access them. Use these controls to back up non-secret preferences, clear rate-limit cooldowns, or wipe all stored credentials.
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="button"
              onClick={onExportSettings}
              className="inline-flex items-center gap-1.5 rounded-md border border-tc-border-strong bg-tc-surface px-3 py-1.5 text-xs font-medium text-tc-text-2 transition hover:border-tc-border-strong"
            >
              <Download className="h-3.5 w-3.5" />
              Export App Settings (No Keys)
            </button>
            <button
              type="button"
              onClick={() => {
                onUpdateGeminiPool(resetAllKeyCooldowns(geminiPool));
                if (aiRouter && onUpdateAiRouter) {
                  onUpdateAiRouter(resetAllRouterCooldowns(aiRouter));
                }
                onToast('Reset cooldowns across all AI Router routes.', 'info');
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-tc-border bg-tc-surface px-3 py-1.5 text-xs font-medium text-tc-text-2 transition hover:border-tc-border-strong"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Reset All Cooldowns
            </button>
            <button
              type="button"
              onClick={() => setConfirmClearKeysOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md border border-red-500/35 bg-red-500/10 px-3 py-1.5 text-xs font-medium text-red-700 dark:text-red-300 transition hover:bg-red-500/20"
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Clear All Stored Keys
            </button>
          </div>
          <p className="pt-1 text-[10.5px] leading-relaxed text-tc-subtle">
            Optional post-publish hardening: enable <strong>Firebase App Check (reCAPTCHA Enterprise)</strong> in your Firebase Console to protect Firestore reads/writes against automated abuse. Enforcement is intentionally left optional here so local previews continue working smoothly.
          </p>
        </section>
          </div>
        </div>
      </div>

      <ConfirmModal
        open={confirmClearKeysOpen}
        title="Clear all stored API keys?"
        description="This permanently removes your Gemini Key Pool and any saved provider API keys from this browser (and your encrypted Firestore sync doc if enabled). Your workspaces, chats, and prompt library will remain safe."
        confirmLabel="Clear All Keys"
        destructive
        onCancel={() => setConfirmClearKeysOpen(false)}
        onConfirm={() => {
          setConfirmClearKeysOpen(false);
          onClearAllKeys();
        }}
      />
    </div>
  );
};
