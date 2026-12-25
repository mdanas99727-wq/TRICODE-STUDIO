/**
 * Phase 22 — Desktop Control & Windows GUI Automation Panel (Mission Control).
 *
 * Wired exclusively to the shared DesktopExecutionEngine + authenticated Local Companion Bridge.
 * NEVER displays fake running processes, simulated windows, or fake screenshots.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckCircle2,
  Eye,
  Monitor,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Workflow,
  XCircle,
} from 'lucide-react';
import type { BridgeConfig } from '../shared/types';
import type { BuiltInBehaviorProfileId } from '../lib/brain/types';
import { createBridgeDesktopTransport } from '../lib/bridgeClient';
import {
  checkMultimodalScreenshotSupport,
  DESKTOP_MULTI_APP_WORKFLOWS,
  DesktopExecutionEngine,
  getDesktopBrainStrategy,
  listDesktopAppAdapters,
  type DesktopCapabilities,
  type DesktopSessionState,
  type DesktopWindowInfo,
  type InstalledApplication,
} from '../lib/desktop/index';

export interface DesktopControlPanelProps {
  bridge: BridgeConfig;
  brainProfileId: BuiltInBehaviorProfileId;
  activeModelId: string;
  onLaunchPipelineTemplate?: (templateId: string) => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

export const DesktopControlPanel: React.FC<DesktopControlPanelProps> = ({
  bridge,
  brainProfileId,
  activeModelId,
  onLaunchPipelineTemplate,
  onToast,
}) => {
  const [caps, setCaps] = useState<DesktopCapabilities | null>(null);
  const [apps, setApps] = useState<InstalledApplication[]>([]);
  const [windows, setWindows] = useState<DesktopWindowInfo[]>([]);
  const [session, setSession] = useState<DesktopSessionState | null>(null);
  const [selectedAppId, setSelectedAppId] = useState<string>('');
  const [selectedWindowId, setSelectedWindowId] = useState<string>('');
  const [busy, setBusy] = useState(false);

  const engineRef = useRef<DesktopExecutionEngine | null>(null);
  const transport = useMemo(() => createBridgeDesktopTransport(bridge), [bridge]);

  const strategy = useMemo(
    () => getDesktopBrainStrategy(brainProfileId, activeModelId || 'Active Model'),
    [brainProfileId, activeModelId]
  );

  const multimodal = useMemo(
    () => checkMultimodalScreenshotSupport({ modelId: activeModelId }),
    [activeModelId]
  );

  const adapters = useMemo(() => listDesktopAppAdapters(), []);

  useEffect(() => {
    engineRef.current = new DesktopExecutionEngine({
      transport,
      deviceId: bridge.url || 'local-device',
      ownerId: 'active-user',
      profile: 'confirm_prompt',
      permissionMode: 'default',
      approvedRoots: [],
    });
  }, [transport, bridge.url]);

  const inspectDesktop = async () => {
    setBusy(true);
    try {
      const nextCaps = await transport.getCapabilities();
      setCaps(nextCaps);
      if (nextCaps.available) {
        const [foundApps, foundWins] = await Promise.all([
          transport.discoverApplications(),
          transport.listWindows(),
        ]);
        setApps(foundApps);
        setWindows(foundWins);
        onToast(`Detected ${foundApps.length} app(s) and ${foundWins.length} window(s).`, 'success');
      } else {
        setApps([]);
        setWindows([]);
        onToast(nextCaps.reason || 'Desktop bridge unavailable.', 'info');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Desktop inspection failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (bridge.connected) {
      void inspectDesktop();
    } else {
      setCaps({
        available: false,
        platform: 'disconnected',
        backend: 'powershell_uia',
        uiAutomationAvailable: false,
        screenshotAvailable: false,
        appDiscoveryAvailable: false,
        keyboardAvailable: false,
        maxConcurrentSessions: 1,
        maxHeavyGuiApps: 1,
        reason: 'Start companion-bridge.mjs (v3.2+) on Windows 10/11 and verify the bridge in Settings.',
        capturedAt: Date.now(),
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bridge.url, bridge.connected]);

  const handleStartSession = async () => {
    if (!engineRef.current) return;
    setBusy(true);
    try {
      const created = await engineRef.current.startSession('active-user');
      setSession({ ...created });
      if (created.status === 'active') {
        onToast('Desktop control session started.', 'success');
      } else {
        onToast(created.blockers[0] || 'Bridge offline — desktop control unavailable.', 'error');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to start desktop session.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleStopSession = async () => {
    if (!engineRef.current || !session) return;
    const stopped = await engineRef.current.stopSession(session.sessionId);
    setSession({ ...stopped });
    onToast('Desktop session stopped.', 'info');
  };

  const handlePause = () => {
    if (!engineRef.current || !session) return;
    setSession({ ...engineRef.current.pauseSession(session.sessionId) });
  };

  const handleResume = () => {
    if (!engineRef.current || !session) return;
    setSession({ ...engineRef.current.resumeSession(session.sessionId) });
  };

  const handleCancel = async () => {
    if (!engineRef.current || !session) return;
    setSession({ ...(await engineRef.current.cancelSession(session.sessionId)) });
    onToast('Desktop session cancelled.', 'info');
  };

  const handleCaptureScreenshot = async () => {
    if (!engineRef.current || !session) {
      onToast('Start a desktop session first.', 'info');
      return;
    }
    setBusy(true);
    try {
      const rec = await engineRef.current.executeAction(
        {
          sessionId: session.sessionId,
          action: 'capture_screenshot',
          windowId: selectedWindowId || undefined,
          appId: selectedAppId || undefined,
        },
        'active-user'
      );
      const updated = engineRef.current.getSession(session.sessionId);
      if (updated) setSession({ ...updated });
      if (rec.outcome === 'verified') {
        onToast('Screenshot captured and attached as evidence.', 'success');
      } else {
        onToast(rec.error || 'Screenshot unavailable.', 'error');
      }
    } finally {
      setBusy(false);
    }
  };

  const activeSession = session?.status === 'active' || session?.status === 'paused';

  return (
    <section
      data-testid="desktop-control-panel"
      className="rounded-lg border border-sky-500/25 bg-tc-panel p-4 space-y-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Monitor className="h-4 w-4 text-sky-700 dark:text-sky-400" />
            <h3 className="text-xs font-semibold text-tc-text">
              Universal Desktop Control &amp; Windows GUI Automation
            </h3>
            <span className="rounded border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 font-mono text-[9.5px] text-sky-700 dark:text-sky-300">
              BRIDGE v3.2
            </span>
            {caps?.available ? (
              <span className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[9.5px] font-medium text-emerald-700 dark:text-emerald-300">
                <CheckCircle2 className="h-2.5 w-2.5" /> Connected ({caps.platform})
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-elevated/80 px-1.5 py-0.5 text-[9.5px] font-medium text-tc-text-2">
                <XCircle className="h-2.5 w-2.5 text-amber-700 dark:text-amber-400" /> Offline / Windows Bridge Required
              </span>
            )}
          </div>
          <p className="text-[11px] text-tc-muted">
            Extends the authenticated Local Companion Bridge (127.0.0.1). Prefers CLI / Python APIs first, Windows UI Automation second, and coordinate fallback last.
          </p>
        </div>

        {/* Session Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => void inspectDesktop()}
            className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] text-tc-text-2 hover:border-sky-500/50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} />
            <span>Inspect Desktop</span>
          </button>
          {!activeSession ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleStartSession()}
              className="inline-flex items-center gap-1 rounded bg-sky-600 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Play className="h-3 w-3" />
              <span>Start Session</span>
            </button>
          ) : (
            <>
              {session?.status === 'active' ? (
                <button
                  type="button"
                  onClick={handlePause}
                  className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-200"
                >
                  <Pause className="h-3 w-3" />
                  <span>Pause</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleResume}
                  className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1.5 text-[11px] font-medium text-white"
                >
                  <Play className="h-3 w-3" />
                  <span>Resume</span>
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleCaptureScreenshot()}
                className="inline-flex items-center gap-1 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] text-tc-text-2 hover:border-sky-500/50"
              >
                <Camera className="h-3 w-3" />
                <span>Capture Screenshot</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCancel()}
                className="inline-flex items-center gap-1 rounded border border-red-500/40 bg-red-500/15 px-2.5 py-1.5 text-[11px] text-red-800 dark:text-red-200"
              >
                <Square className="h-3 w-3" />
                <span>Cancel</span>
              </button>
              <button
                type="button"
                onClick={() => void handleStopSession()}
                className="inline-flex items-center gap-1 rounded border border-tc-border-strong bg-tc-elevated px-2.5 py-1.5 text-[11px] text-tc-text-2"
              >
                <span>Stop Session</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Status Row */}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
        <div className="rounded border border-tc-border bg-tc-panel p-2.5">
          <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Device / Bridge</div>
          <div className="mt-0.5 truncate font-mono text-[11px] text-tc-text-2">
            {bridge.url || '127.0.0.1:4321'}
          </div>
        </div>
        <div className="rounded border border-tc-border bg-tc-panel p-2.5">
          <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Session Status</div>
          <div className="mt-0.5 font-mono text-[11px] text-sky-700 dark:text-sky-300">
            {session ? `${session.status} (${session.history.length} ops)` : 'idle'}
          </div>
        </div>
        <div className="rounded border border-tc-border bg-tc-panel p-2.5">
          <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Brain Working Style</div>
          <div className="mt-0.5 truncate text-[11px] text-violet-700 dark:text-violet-300">
            {strategy.label} · perms unchanged
          </div>
        </div>
        <div className="rounded border border-tc-border bg-tc-panel p-2.5">
          <div className="font-mono text-[9.5px] uppercase text-tc-subtle">Screenshot Vision</div>
          <div className={`mt-0.5 truncate text-[11px] ${multimodal.supported ? 'text-emerald-700 dark:text-emerald-300' : 'text-amber-700 dark:text-amber-300'}`}>
            {multimodal.supported ? 'Multimodal ready' : 'Text-only (UIA fallback)'}
          </div>
        </div>
      </div>

      {/* Offline / Blocker Banner */}
      {!caps?.available && (
        <div className="flex items-start gap-2 rounded border border-amber-500/30 bg-amber-500/15 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
          <div>
            <strong>Real Windows bridge not connected.</strong>{' '}
            {(() => {
              const raw = caps?.reason || 'Start companion-bridge.mjs (v3.2+) on Windows 10/11 to enumerate real apps, inspect Windows UI Automation trees, and capture screenshots.';
              return /[.!?]$/.test(raw.trim()) ? raw : `${raw}.`;
            })()}{' '}
            No simulated apps or fake screenshots are displayed.
          </div>
        </div>
      )}

      {/* Running Apps & Windows Selectors */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded border border-tc-border bg-tc-panel p-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-tc-text-2">
            <span>Running Applications ({apps.length})</span>
          </div>
          {apps.length === 0 ? (
            <p className="text-[10.5px] text-tc-subtle">
              No live Windows processes reported. Connect Companion Bridge on Windows and click Inspect Desktop.
            </p>
          ) : (
            <select
              aria-label="Select running application"
              value={selectedAppId}
              onChange={(e) => setSelectedAppId(e.target.value)}
              className="w-full rounded border border-tc-border bg-tc-surface px-2 py-1.5 text-xs text-tc-text"
            >
              <option value="">Select application…</option>
              {apps.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} (PID {a.processId})
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="rounded border border-tc-border bg-tc-panel p-3">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold text-tc-text-2">
            <span>Active Windows ({windows.length})</span>
            <Eye className="h-3 w-3 text-tc-subtle" />
          </div>
          {windows.length === 0 ? (
            <p className="text-[10.5px] text-tc-subtle">
              No accessible windows enumerated yet.
            </p>
          ) : (
            <select
              aria-label="Select target window"
              value={selectedWindowId}
              onChange={(e) => setSelectedWindowId(e.target.value)}
              className="w-full rounded border border-tc-border bg-tc-surface px-2 py-1.5 text-xs text-tc-text"
            >
              <option value="">Select window…</option>
              {windows.map((w) => (
                <option key={w.windowId} value={w.windowId}>
                  {w.appName} — {w.title}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Application Adapter Registry & Multi-App Workflows */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="rounded border border-tc-border bg-tc-panel p-3">
          <div className="mb-2 text-[11px] font-semibold text-tc-text-2">
            Application Adapters (Discovery Targets — Never Assumed Installed)
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {adapters.map((a) => (
              <div key={a.id} className="rounded border border-tc-border bg-tc-surface p-2 text-[10px]">
                <div className="flex items-center justify-between gap-1">
                  <span className="font-semibold text-tc-text">{a.displayName}</span>
                  <span className="font-mono text-[9px] text-sky-700 dark:text-sky-300">
                    {a.preferredAutomationOrder[0]}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-tc-subtle">{a.notes}</p>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded border border-tc-border bg-tc-panel p-3">
          <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-tc-text-2">
            <Workflow className="h-3.5 w-3.5 text-sky-700 dark:text-sky-400" />
            <span>Multi-Application Workflows (via Pipeline Engine)</span>
          </div>
          <div className="space-y-1.5">
            {DESKTOP_MULTI_APP_WORKFLOWS.map((wf) => (
              <div
                key={wf.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-tc-border bg-tc-surface px-2.5 py-2 text-[10.5px]"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-tc-text">{wf.title}</div>
                  <div className="text-[10px] text-tc-subtle">{wf.steps.length} controlled steps · {wf.category}</div>
                </div>
                {onLaunchPipelineTemplate && (
                  <button
                    type="button"
                    onClick={() => onLaunchPipelineTemplate(wf.id)}
                    className="rounded border border-sky-500/35 bg-sky-500/10 px-2 py-1 text-[10px] text-sky-800 dark:text-sky-200 hover:bg-sky-500/20"
                  >
                    Queue Steps
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Real Screenshot Preview & Interaction History */}
      {(session?.lastScreenshot || (session && session.history.length > 0)) && (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {session.lastScreenshot && (
            <div className="rounded border border-tc-border bg-tc-panel p-3">
              <div className="mb-1.5 text-[11px] font-semibold text-tc-text-2">
                Verified Screenshot Evidence ({session.lastScreenshot.id})
              </div>
              <img
                src={`data:${session.lastScreenshot.mimeType};base64,${session.lastScreenshot.base64Data}`}
                alt="Captured Windows desktop evidence"
                className="max-h-56 w-full rounded border border-tc-border object-contain"
              />
            </div>
          )}
          <div className="rounded border border-tc-border bg-tc-panel p-3">
            <div className="mb-1.5 text-[11px] font-semibold text-tc-text-2">
              Interaction History ({session.history.length})
            </div>
            <div className="max-h-56 space-y-1.5 overflow-y-auto text-[10px]">
              {session.history.slice(-10).reverse().map((h) => (
                <div key={h.operationId} className="rounded border border-tc-border bg-tc-surface p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-tc-text-2">{h.action} → {h.target}</span>
                    <span className="rounded border border-tc-border px-1 py-0.5 font-mono text-[9px] text-sky-700 dark:text-sky-300">
                      {h.outcome}
                    </span>
                  </div>
                  {h.error && <div className="mt-0.5 text-red-700 dark:text-red-300">{h.error}</div>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
