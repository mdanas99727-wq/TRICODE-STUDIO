/**
 * Phase 22 — Unified Desktop Control & Action-Observation-Verification Engine.
 *
 * Extends Phase 10 Local Execution & Phase 16 Browser Automation (NOT a competing engine).
 * Implements the strict 9-step Action-Observation-Verification cycle:
 *   1. Inspect current application state
 *   2. Identify intended target
 *   3. Validate target (element / window / adapter / path)
 *   4. Check central permissions (risk + approval + forbidden hard-blocks)
 *   5. Perform operation through DesktopTransport
 *   6. Wait briefly for expected state change
 *   7. Inspect resulting state (NEVER assumes click succeeded!)
 *   8. Record evidence with correlation ID & secret redaction
 *   9. Continue or recover safely (never auto-retries destructive actions)
 */

import type { PermissionMode } from '../../shared/types.js';
import type { BuiltInBehaviorProfileId } from '../brain/types.js';
import type { LocalPermissionProfile } from '../local/types.js';
import { DESKTOP_APPLICATION_ADAPTERS, resolveAppAdapterId } from './applicationAdapters.js';
import {
  classifyDesktopActionRisk,
  evaluateDesktopPermission,
  isSensitiveWindow,
  redactDesktopSensitiveText,
} from './desktopPermissions.js';
import { canCaptureWindowScreenshot, compareDesktopScreenshots } from './visualContext.js';
import type {
  DesktopActionRequest,
  DesktopActionStepRecord,
  DesktopApprovalRequest,
  DesktopBackendId,
  DesktopBrainStrategy,
  DesktopElementNode,
  DesktopScreenshotArtifact,
  DesktopSessionState,
  DesktopTransport,
  DesktopWindowInfo,
} from './types.js';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function flattenElements(nodes: DesktopElementNode[]): DesktopElementNode[] {
  const out: DesktopElementNode[] = [];
  const walk = (list: DesktopElementNode[]) => {
    for (const n of list) {
      out.push(n);
      if (Array.isArray(n.children) && n.children.length) walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

/**
 * Masks password fields so UI Automation reads never leak hidden credentials.
 */
export function sanitizeElementTree(nodes: DesktopElementNode[]): DesktopElementNode[] {
  return nodes.map((n) => ({
    ...n,
    value: n.isPassword ? '[REDACTED_PASSWORD]' : n.value !== undefined ? redactDesktopSensitiveText(n.value) : undefined,
    name: redactDesktopSensitiveText(n.name),
    children: n.children ? sanitizeElementTree(n.children) : undefined,
  }));
}

/**
 * Maps all four Phase 18 Brain profiles onto distinct desktop working styles.
 * STRICT INVARIANT: thinking style NEVER elevates permissions.
 */
export function getDesktopBrainStrategy(
  profileId: BuiltInBehaviorProfileId,
  foundationModelLabel = 'Active Foundation Model'
): DesktopBrainStrategy {
  switch (profileId) {
    case 'gpt_inspired':
      return {
        profileId,
        label: 'GPT-Inspired',
        executionStyle: 'Outcome-oriented operation with post-action evidence verification.',
        prefersParallelDiscovery: false,
        prefersMultimodalInspection: false,
        stepSize: 'outcome_batched',
        neverBypassesPermissions: true,
        foundationModelNote: foundationModelLabel,
      };
    case 'gemini_inspired':
      return {
        profileId,
        label: 'Gemini-Inspired',
        executionStyle: 'Multimodal screenshot inspection and parallel read-only window discovery.',
        prefersParallelDiscovery: true,
        prefersMultimodalInspection: true,
        stepSize: 'multimodal_guided',
        neverBypassesPermissions: true,
        foundationModelNote: foundationModelLabel,
      };
    case 'claude_inspired':
      return {
        profileId,
        label: 'Claude-Inspired',
        executionStyle: 'Careful accessibility tree inspection and incremental single-step interaction.',
        prefersParallelDiscovery: false,
        prefersMultimodalInspection: false,
        stepSize: 'incremental_careful',
        neverBypassesPermissions: true,
        foundationModelNote: foundationModelLabel,
      };
    default:
      return {
        profileId: 'tricode_hybrid',
        label: 'TriCode Hybrid',
        executionStyle: 'Adaptive coordination of CLI/Python scripts, Phase 16 browser automation, and Windows GUI control.',
        prefersParallelDiscovery: true,
        prefersMultimodalInspection: true,
        stepSize: 'adaptive_hybrid',
        neverBypassesPermissions: true,
        foundationModelNote: foundationModelLabel,
      };
  }
}

export interface DesktopExecutionEngineOptions {
  transport: DesktopTransport;
  deviceId: string;
  ownerId: string;
  profile: LocalPermissionProfile;
  permissionMode: PermissionMode;
  approvedRoots: string[];
  maxConcurrentSessions?: number;
  maxHeavyGuiApps?: number;
  settleDelayMs?: number;
}

export class DesktopExecutionEngine {
  private sessions = new Map<string, DesktopSessionState>();
  private opts: DesktopExecutionEngineOptions;

  constructor(opts: DesktopExecutionEngineOptions) {
    this.opts = opts;
  }

  public getSession(sessionId: string): DesktopSessionState | undefined {
    return this.sessions.get(sessionId);
  }

  public listSessions(): DesktopSessionState[] {
    return [...this.sessions.values()];
  }

  public async startSession(ownerId = this.opts.ownerId): Promise<DesktopSessionState> {
    const caps = await this.opts.transport.getCapabilities();
    const maxSessions = this.opts.maxConcurrentSessions ?? caps.maxConcurrentSessions ?? 1;
    const activeCount = [...this.sessions.values()].filter(
      (s) => s.status === 'active' || s.status === 'paused'
    ).length;

    if (activeCount >= maxSessions) {
      throw new Error(`Active desktop session limit reached (${maxSessions}). Stop an existing session first.`);
    }

    const session: DesktopSessionState = {
      sessionId: makeId('dsess'),
      deviceId: this.opts.deviceId,
      ownerId,
      status: caps.available ? 'active' : 'error',
      backend: caps.backend,
      history: [],
      pendingApprovals: [],
      blockers: caps.available ? [] : [caps.reason || 'Desktop automation backend unavailable.'],
      startedAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.sessions.set(session.sessionId, session);
    return session;
  }

  public pauseSession(sessionId: string): DesktopSessionState {
    const s = this.requireSession(sessionId);
    if (s.status === 'active') {
      s.status = 'paused';
      s.updatedAt = Date.now();
    }
    return s;
  }

  public resumeSession(sessionId: string): DesktopSessionState {
    const s = this.requireSession(sessionId);
    if (s.status === 'paused') {
      s.status = 'active';
      s.updatedAt = Date.now();
    }
    return s;
  }

  public async cancelSession(sessionId: string): Promise<DesktopSessionState> {
    const s = this.requireSession(sessionId);
    s.status = 'cancelled';
    s.currentInteraction = undefined;
    s.endedAt = Date.now();
    s.updatedAt = Date.now();
    await this.opts.transport.stopSession?.(sessionId).catch(() => {});
    return s;
  }

  public async stopSession(sessionId: string): Promise<DesktopSessionState> {
    const s = this.requireSession(sessionId);
    s.status = 'stopped';
    s.currentInteraction = undefined;
    s.endedAt = Date.now();
    s.updatedAt = Date.now();
    await this.opts.transport.stopSession?.(sessionId).catch(() => {});
    return s;
  }

  private requireSession(sessionId: string): DesktopSessionState {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`Desktop session "${sessionId}" not found.`);
    return s;
  }

  /**
   * Executes one GUI action through the full 9-step Action-Observation-Verification loop.
   */
  public async executeAction(
    request: DesktopActionRequest,
    callerOwnerId = this.opts.ownerId
  ): Promise<DesktopActionStepRecord> {
    const startedAt = Date.now();
    const session = this.requireSession(request.sessionId);

    // Strict session isolation
    if (session.ownerId !== callerOwnerId) {
      throw new Error('Cross-session desktop access denied.');
    }

    const opId = request.operationId || makeId('dop');
    const corrId = request.correlationId || makeId('corr');
    const targetDesc = redactDesktopSensitiveText(
      request.targetElementName || request.targetElementId || request.filePath || request.windowId || request.action
    );

    const recordAndReturn = (rec: DesktopActionStepRecord): DesktopActionStepRecord => {
      session.history.push(rec);
      session.currentInteraction = undefined;
      session.updatedAt = Date.now();
      return rec;
    };

    if (session.status === 'cancelled' || session.status === 'stopped') {
      return recordAndReturn({
        operationId: opId,
        correlationId: corrId,
        sessionId: session.sessionId,
        application: request.appId || 'unknown',
        windowId: request.windowId,
        action: request.action,
        target: targetDesc,
        timestamp: startedAt,
        executionMode: this.opts.transport.backendId,
        reliability: request.isCoordinateFallback ? 'low_coordinate' : 'high_accessibility',
        risk: classifyDesktopActionRisk(request),
        permissionResult: 'deny',
        outcome: 'cancelled',
        error: `Session is ${session.status}.`,
        durationMs: Date.now() - startedAt,
      });
    }

    if (session.status === 'paused') {
      return recordAndReturn({
        operationId: opId,
        correlationId: corrId,
        sessionId: session.sessionId,
        application: request.appId || 'unknown',
        windowId: request.windowId,
        action: request.action,
        target: targetDesc,
        timestamp: startedAt,
        executionMode: this.opts.transport.backendId,
        reliability: 'high_accessibility',
        risk: classifyDesktopActionRisk(request),
        permissionResult: 'deny',
        outcome: 'blocked_permission',
        error: 'Desktop session is paused. Resume before issuing interactions.',
        durationMs: Date.now() - startedAt,
      });
    }

    // Step 1: Inspect current application/window state
    let windowsBefore: DesktopWindowInfo[] = [];
    try {
      windowsBefore = await this.opts.transport.listWindows();
    } catch (err) {
      const msg = redactDesktopSensitiveText(err instanceof Error ? err.message : String(err));
      session.blockers.push(`Bridge disconnected: ${msg}`);
      return recordAndReturn({
        operationId: opId,
        correlationId: corrId,
        sessionId: session.sessionId,
        application: request.appId || 'unknown',
        windowId: request.windowId,
        action: request.action,
        target: targetDesc,
        timestamp: startedAt,
        executionMode: this.opts.transport.backendId,
        reliability: 'high_accessibility',
        risk: classifyDesktopActionRisk(request),
        permissionResult: 'deny',
        outcome: 'failed',
        error: `Could not inspect windows (bridge/desktop unreachable): ${msg}`,
        recoveryNote: 'Check Companion Bridge connectivity before retrying.',
        durationMs: Date.now() - startedAt,
      });
    }

    // Step 2: Identify intended target window & adapter
    const targetWin = request.windowId
      ? windowsBefore.find((w) => w.windowId === request.windowId)
      : session.selectedWindowId
      ? windowsBefore.find((w) => w.windowId === session.selectedWindowId)
      : undefined;

    const appName = targetWin?.appName || request.appId || 'desktop';
    const adapterId = request.adapterId || targetWin?.adapterId || resolveAppAdapterId(appName);
    const adapter = DESKTOP_APPLICATION_ADAPTERS[adapterId];
    const recMode = adapter.recommendMode(request.action);
    const executionMode: DesktopBackendId = request.isCoordinateFallback
      ? 'coordinate_fallback'
      : recMode.preferredBackend === 'blender_py' || recMode.preferredBackend === 'cli_preferred'
      ? this.opts.transport.backendId
      : this.opts.transport.backendId;
    const reliability =
      request.isCoordinateFallback || request.action === 'coordinate_click'
        ? 'low_coordinate'
        : request.targetElementId || request.targetElementName
        ? 'high_accessibility'
        : 'medium_hybrid';

    // Step 3: Resource guard before launching heavy GUI apps
    if (request.action === 'launch_app' && adapter.heavyGui && this.opts.transport.getResources) {
      const res = await this.opts.transport.getResources();
      const maxHeavy = this.opts.maxHeavyGuiApps ?? 1;
      if (res.activeHeavyGuiApps >= maxHeavy && (res.totalRamGb ?? 16) < 24) {
        return recordAndReturn({
          operationId: opId,
          correlationId: corrId,
          sessionId: session.sessionId,
          application: appName,
          windowId: targetWin?.windowId,
          windowTitle: targetWin?.title,
          action: request.action,
          target: targetDesc,
          timestamp: startedAt,
          executionMode,
          reliability,
          risk: 'reversible',
          permissionResult: 'deny',
          outcome: 'blocked_permission',
          error: `Resource limit: ${res.activeHeavyGuiApps} heavy GUI app(s) already active on limited RAM.`,
          recoveryNote: 'Close an unused heavy GUI app or run in headless CLI/Python mode.',
          durationMs: Date.now() - startedAt,
        });
      }
    }

    // Step 4: Check central permissions
    const perm = evaluateDesktopPermission({
      request: { ...request, adapterId },
      profile: this.opts.profile,
      permissionMode: this.opts.permissionMode,
      approvedRoots: this.opts.approvedRoots,
      targetWindow: targetWin,
    });

    if (!perm.allowed) {
      if (perm.decision === 'confirm') {
        const approval: DesktopApprovalRequest = {
          id: makeId('dapp'),
          operationId: opId,
          action: request.action,
          risk: perm.risk,
          target: targetDesc,
          application: appName,
          reason: perm.reason,
          requestedAt: Date.now(),
          status: 'pending',
        };
        session.pendingApprovals.push(approval);
      }
      return recordAndReturn({
        operationId: opId,
        correlationId: corrId,
        sessionId: session.sessionId,
        application: appName,
        windowId: targetWin?.windowId,
        windowTitle: targetWin?.title,
        action: request.action,
        target: targetDesc,
        timestamp: startedAt,
        executionMode,
        reliability,
        risk: perm.risk,
        permissionResult: perm.decision,
        outcome: perm.risk === 'forbidden' ? 'blocked_security' : 'blocked_permission',
        error: perm.reason,
        durationMs: Date.now() - startedAt,
      });
    }

    // Step 4b: Screenshot security check
    let screenshotBefore: DesktopScreenshotArtifact | undefined;
    if (request.action === 'capture_screenshot' || request.action === 'capture_region') {
      const capCheck = canCaptureWindowScreenshot(targetWin);
      if (!capCheck.allowed) {
        return recordAndReturn({
          operationId: opId,
          correlationId: corrId,
          sessionId: session.sessionId,
          application: appName,
          windowId: targetWin?.windowId,
          windowTitle: targetWin?.title,
          action: request.action,
          target: targetDesc,
          timestamp: startedAt,
          executionMode,
          reliability,
          risk: 'forbidden',
          permissionResult: 'deny',
          outcome: 'blocked_security',
          error: capCheck.reason,
          durationMs: Date.now() - startedAt,
        });
      }
      try {
        const shot = await this.opts.transport.captureScreenshot({
          windowId: targetWin?.windowId,
          region: request.region,
          scope: request.action === 'capture_region' ? 'region' : 'window',
        });
        session.lastScreenshot = shot;
        return recordAndReturn({
          operationId: opId,
          correlationId: corrId,
          sessionId: session.sessionId,
          application: appName,
          windowId: targetWin?.windowId,
          windowTitle: targetWin?.title,
          action: request.action,
          target: targetDesc,
          timestamp: startedAt,
          executionMode,
          reliability: 'medium_hybrid',
          risk: 'read_only',
          permissionResult: 'allow',
          outcome: 'verified',
          observedAfter: `Captured ${shot.width}x${shot.height} ${shot.mimeType} (${shot.byteLength} bytes)`,
          evidenceRef: shot.id,
          durationMs: Date.now() - startedAt,
        });
      } catch (err) {
        return recordAndReturn({
          operationId: opId,
          correlationId: corrId,
          sessionId: session.sessionId,
          application: appName,
          windowId: targetWin?.windowId,
          windowTitle: targetWin?.title,
          action: request.action,
          target: targetDesc,
          timestamp: startedAt,
          executionMode,
          reliability: 'medium_hybrid',
          risk: 'read_only',
          permissionResult: 'allow',
          outcome: 'failed',
          error: redactDesktopSensitiveText(err instanceof Error ? err.message : String(err)),
          durationMs: Date.now() - startedAt,
        });
      }
    }

    if (request.expectedPostState?.screenshotChanged && targetWin && !isSensitiveWindow(targetWin)) {
      screenshotBefore = await this.opts.transport
        .captureScreenshot({ windowId: targetWin.windowId, scope: 'window' })
        .catch(() => undefined);
    }

    // Observe pre-state element snapshot when applicable
    let observedBefore = targetWin
      ? `title="${redactDesktopSensitiveText(targetWin.title)}" focused=${targetWin.focused} min=${targetWin.minimized} max=${targetWin.maximized}`
      : 'no window selected';

    if (request.windowId && request.targetElementId) {
      const treeBefore = sanitizeElementTree(
        await this.opts.transport.inspectElementTree(request.windowId, 4).catch(() => [])
      );
      const el = flattenElements(treeBefore).find((e) => e.elementId === request.targetElementId);
      if (el) {
        observedBefore += ` | el=${el.role}:"${el.name}" value="${el.value ?? ''}"`;
      }
    }

    // Step 5: Perform operation with timeout protection
    session.currentInteraction = `${request.action} → ${targetDesc}`;
    const timeoutMs = Math.max(500, request.timeoutMs ?? 8000);
    let actionRes: Awaited<ReturnType<DesktopTransport['performAction']>>;
    try {
      actionRes = await Promise.race([
        this.opts.transport.performAction(request),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`DESKTOP_TIMEOUT_${timeoutMs}MS`)), timeoutMs)
        ),
      ]);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const timedOut = msg.startsWith('DESKTOP_TIMEOUT_');
      return recordAndReturn({
        operationId: opId,
        correlationId: corrId,
        sessionId: session.sessionId,
        application: appName,
        windowId: targetWin?.windowId,
        windowTitle: targetWin?.title,
        action: request.action,
        target: targetDesc,
        timestamp: startedAt,
        executionMode,
        reliability,
        risk: perm.risk,
        permissionResult: 'allow',
        outcome: timedOut ? 'timed_out' : 'failed',
        observedBefore,
        error: timedOut
          ? `Desktop interaction timed out after ${timeoutMs}ms.`
          : redactDesktopSensitiveText(msg),
        recoveryNote:
          perm.risk === 'destructive'
            ? 'Stopped without retrying destructive action.'
            : 'Captured failure state; inspect window and re-evaluate target before retrying.',
        durationMs: Date.now() - startedAt,
      });
    }

    if (!actionRes.accepted) {
      const recoveryNote = actionRes.crashed
        ? 'Application appears to have crashed — preserve completed work and avoid blind retries.'
        : actionRes.unexpectedDialog
        ? `Unexpected dialog detected: "${redactDesktopSensitiveText(actionRes.unexpectedDialog)}". Inspect before continuing.`
        : actionRes.staleElement
        ? 'Accessibility element became stale — re-inspect tree and re-acquire target.'
        : actionRes.focusLost
        ? 'Window lost focus — re-focus target window before retrying.'
        : perm.risk === 'destructive'
        ? 'Destructive action failed — not retried automatically.'
        : 'Operation rejected by desktop backend.';
      return recordAndReturn({
        operationId: opId,
        correlationId: corrId,
        sessionId: session.sessionId,
        application: appName,
        windowId: targetWin?.windowId,
        windowTitle: targetWin?.title,
        action: request.action,
        target: targetDesc,
        timestamp: startedAt,
        executionMode,
        reliability,
        risk: perm.risk,
        permissionResult: 'allow',
        outcome: 'failed',
        observedBefore,
        error: redactDesktopSensitiveText(actionRes.error || actionRes.message || 'Action was not accepted.'),
        recoveryNote,
        durationMs: Date.now() - startedAt,
      });
    }

    // Step 6: Brief wait for expected state transition
    if (this.opts.settleDelayMs && this.opts.settleDelayMs > 0) {
      await new Promise((r) => setTimeout(r, this.opts.settleDelayMs));
    }

    // Step 7: Observe resulting state & verify (NEVER blindly trust `accepted: true`!)
    const windowsAfter = await this.opts.transport.listWindows().catch(() => []);
    const winAfter = request.windowId
      ? windowsAfter.find((w) => w.windowId === request.windowId)
      : targetWin
      ? windowsAfter.find((w) => w.windowId === targetWin.windowId)
      : undefined;

    if (winAfter) {
      session.selectedWindowId = winAfter.windowId;
      session.selectedAppId = winAfter.appName;
    }

    const exp = request.expectedPostState;
    if (!exp) {
      // No verifiable post-condition declared -> honestly report executed_unverified!
      return recordAndReturn({
        operationId: opId,
        correlationId: corrId,
        sessionId: session.sessionId,
        application: appName,
        windowId: winAfter?.windowId || targetWin?.windowId,
        windowTitle: winAfter?.title || targetWin?.title,
        action: request.action,
        target: targetDesc,
        timestamp: startedAt,
        executionMode,
        reliability,
        risk: perm.risk,
        permissionResult: 'allow',
        outcome: 'executed_unverified',
        observedBefore,
        observedAfter: winAfter
          ? `title="${redactDesktopSensitiveText(winAfter.title)}" focused=${winAfter.focused}`
          : 'window not present after action',
        recoveryNote: 'Input was accepted, but no post-state expectation was supplied to verify completion.',
        durationMs: Date.now() - startedAt,
      });
    }

    const checks: boolean[] = [];
    const notes: string[] = [];

    if (exp.windowClosed !== undefined) {
      const closed = !winAfter;
      checks.push(closed === exp.windowClosed);
      notes.push(`closed=${closed}`);
    }
    if (exp.windowFocused !== undefined && winAfter) {
      checks.push(winAfter.focused === exp.windowFocused);
      notes.push(`focused=${winAfter.focused}`);
    }
    if (exp.windowMinimized !== undefined && winAfter) {
      checks.push(winAfter.minimized === exp.windowMinimized);
      notes.push(`min=${winAfter.minimized}`);
    }
    if (exp.windowMaximized !== undefined && winAfter) {
      checks.push(winAfter.maximized === exp.windowMaximized);
      notes.push(`max=${winAfter.maximized}`);
    }
    if (exp.windowTitleIncludes && winAfter) {
      const ok = winAfter.title.toLowerCase().includes(exp.windowTitleIncludes.toLowerCase());
      checks.push(ok);
      notes.push(`title="${redactDesktopSensitiveText(winAfter.title)}"`);
    }
    if ((exp.elementId || exp.elementValueEquals !== undefined || exp.elementValueIncludes || exp.elementNameIncludes) && winAfter) {
      const treeAfter = sanitizeElementTree(
        await this.opts.transport.inspectElementTree(winAfter.windowId, 4).catch(() => [])
      );
      const flat = flattenElements(treeAfter);
      const el = exp.elementId
        ? flat.find((e) => e.elementId === exp.elementId)
        : exp.elementNameIncludes
        ? flat.find((e) => e.name.toLowerCase().includes(exp.elementNameIncludes!.toLowerCase()))
        : undefined;
      if (!el) {
        checks.push(false);
        notes.push('expected element not found');
      } else {
        if (exp.elementValueEquals !== undefined) {
          checks.push(el.value === exp.elementValueEquals);
          notes.push(`value="${el.value ?? ''}"`);
        }
        if (exp.elementValueIncludes) {
          checks.push(String(el.value || '').includes(exp.elementValueIncludes));
          notes.push(`value="${el.value ?? ''}"`);
        }
        if (exp.elementNameIncludes) {
          checks.push(el.name.toLowerCase().includes(exp.elementNameIncludes.toLowerCase()));
          notes.push(`name="${el.name}"`);
        }
      }
    }
    if (exp.fileExistsPath && this.opts.transport.verifyFileExists) {
      const exists = await this.opts.transport.verifyFileExists(exp.fileExistsPath).catch(() => false);
      checks.push(exists);
      notes.push(`fileExists=${exists}`);
    }
    let evidenceRef: string | undefined;
    if (exp.screenshotChanged && screenshotBefore && winAfter && !isSensitiveWindow(winAfter)) {
      const afterShot = await this.opts.transport
        .captureScreenshot({ windowId: winAfter.windowId, scope: 'window' })
        .catch(() => undefined);
      if (afterShot) {
        const diff = compareDesktopScreenshots(screenshotBefore, afterShot);
        checks.push(diff.changed);
        notes.push(diff.summary);
        evidenceRef = afterShot.id;
        session.lastScreenshot = afterShot;
      } else {
        checks.push(false);
        notes.push('after-screenshot unavailable');
      }
    }

    const allVerified = checks.length > 0 && checks.every(Boolean);

    // Step 8 & 9: Record evidence & report honest verification status
    return recordAndReturn({
      operationId: opId,
      correlationId: corrId,
      sessionId: session.sessionId,
      application: appName,
      windowId: winAfter?.windowId || targetWin?.windowId,
      windowTitle: winAfter?.title || targetWin?.title,
      action: request.action,
      target: targetDesc,
      timestamp: startedAt,
      executionMode,
      reliability,
      risk: perm.risk,
      permissionResult: 'allow',
      outcome: allVerified ? 'verified' : 'executed_unverified',
      observedBefore,
      observedAfter: notes.join(' · ') || 'no post-state signal observed',
      evidenceRef,
      recoveryNote: allVerified
        ? undefined
        : 'Action was accepted, but expected post-state was NOT observed — do not assume success.',
      durationMs: Date.now() - startedAt,
    });
  }
}
