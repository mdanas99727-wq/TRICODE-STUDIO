/**
 * Phase 22 — Automated Unit & Integration Tests (SYNTHETIC GUI FIXTURES).
 *
 * NOTE: All GUI interactions below run against an explicit in-memory
 * `SyntheticDesktopFixture` implementing `DesktopTransport`. These tests prove
 * engine logic, security boundaries, permission enforcement, recovery, and
 * adapters — they do NOT replace real Windows UI Automation verification
 * (which remains deferred in the Final Verification Registry).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  canCaptureWindowScreenshot,
  checkMultimodalScreenshotSupport,
  classifyDesktopActionRisk,
  compareDesktopScreenshots,
  DESKTOP_APPLICATION_ADAPTERS,
  DESKTOP_MULTI_APP_WORKFLOWS,
  DesktopExecutionEngine,
  evaluateDesktopPermission,
  getDesktopBrainStrategy,
  redactDesktopSensitiveText,
  resolveAppAdapterId,
  sanitizeElementTree,
  type DesktopActionRequest,
  type DesktopElementNode,
  type DesktopScreenshotArtifact,
  type DesktopTransport,
  type DesktopWindowInfo,
  type InstalledApplication,
} from '../src/lib/desktop/index.js';
import { getFinalVerificationRegistry } from '../src/lib/operator/verificationRegistry.js';
import { generateCompanionBridgeScript } from '../src/lib/companionTemplate.js';

function makeShot(id: string, payload: string): DesktopScreenshotArtifact {
  return {
    id,
    scope: 'window',
    windowId: 'win_notepad',
    width: 1280,
    height: 720,
    mimeType: 'image/png',
    base64Data: payload,
    byteLength: payload.length,
    sha256Prefix: payload.slice(0, 12),
    capturedAt: Date.now(),
    redactedSensitiveContent: false,
  };
}

class SyntheticDesktopFixture implements DesktopTransport {
  public readonly backendId = 'synthetic_fixture' as const;
  public offline = false;
  public crashNextAction = false;
  public stallMs = 0;
  public silentNoOp = false;
  public unexpectedDialog: string | undefined;
  public staleElement = false;
  public focusLost = false;
  public activeHeavyGuiApps = 0;
  public savedFiles = new Set<string>();
  public shotCounter = 0;
  public shotPayload = 'AAAABBBBCCCCDDDDEEEEFFFF';
  public apps: InstalledApplication[] = [
    {
      id: 'blender_101',
      name: 'Blender',
      adapterId: 'blender',
      executablePath: 'C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe',
      version: '4.2.0',
      processId: 101,
      windowTitle: 'scene_draft.blend - Blender',
      running: true,
      installed: true,
      accessibilitySupport: 'partial',
      automationMethods: ['blender_py', 'windows_uia'],
      heavyGui: true,
    },
    {
      id: 'vscode_202',
      name: 'Visual Studio Code',
      adapterId: 'vscode',
      executablePath: 'C:\\Users\\Dev\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
      version: '1.96.0',
      processId: 202,
      windowTitle: 'app.ts - TriCode - Visual Studio Code',
      running: true,
      installed: true,
      accessibilitySupport: 'full',
      automationMethods: ['cli_preferred', 'windows_uia'],
      heavyGui: false,
    },
  ];
  public windows: DesktopWindowInfo[] = [
    {
      windowId: 'win_blender',
      processId: 101,
      appName: 'Blender',
      adapterId: 'blender',
      title: 'scene_draft.blend - Blender',
      focused: false,
      minimized: false,
      maximized: false,
      hasUnsavedIndicator: false,
      accessibilitySupport: 'partial',
    },
    {
      windowId: 'win_uac',
      processId: 999,
      appName: 'ConsentUI',
      adapterId: 'generic_uia',
      title: 'User Account Control',
      focused: false,
      minimized: false,
      maximized: false,
      isUacOrSecurityPrompt: true,
      accessibilitySupport: 'none',
    },
    {
      windowId: 'win_unsaved',
      processId: 303,
      appName: 'Krita',
      adapterId: 'krita',
      title: 'concept_art.kra* - Krita',
      focused: false,
      minimized: false,
      maximized: false,
      hasUnsavedIndicator: true,
      accessibilitySupport: 'partial',
    },
  ];
  public trees: Record<string, DesktopElementNode[]> = {
    win_blender: [
      {
        elementId: 'btn_render',
        automationId: 'RenderButton',
        name: 'Render Image',
        role: 'Button',
        enabled: true,
      },
      {
        elementId: 'txt_output',
        automationId: 'OutputPath',
        name: 'Output Path',
        role: 'Edit',
        value: 'C:\\Workspace\\out_v1.png',
        enabled: true,
      },
      {
        elementId: 'txt_secret',
        automationId: 'PwdBox',
        name: 'Password',
        role: 'Edit',
        value: 'super-secret-password',
        isPassword: true,
        enabled: true,
      },
    ],
  };

  async getCapabilities() {
    if (this.offline) throw new Error('ECONNREFUSED');
    return {
      available: true,
      platform: 'win32',
      backend: 'synthetic_fixture' as const,
      uiAutomationAvailable: true,
      screenshotAvailable: true,
      appDiscoveryAvailable: true,
      keyboardAvailable: true,
      maxConcurrentSessions: 2,
      maxHeavyGuiApps: 1,
      capturedAt: Date.now(),
    };
  }
  async discoverApplications() {
    if (this.offline) throw new Error('Bridge disconnected');
    return this.apps;
  }
  async listWindows() {
    if (this.offline) throw new Error('Bridge disconnected');
    return this.windows.map((w) => ({ ...w }));
  }
  async inspectElementTree(windowId: string) {
    return this.trees[windowId] ? JSON.parse(JSON.stringify(this.trees[windowId])) : [];
  }
  async performAction(req: DesktopActionRequest) {
    if (this.stallMs > 0) await new Promise((r) => setTimeout(r, this.stallMs));
    if (this.crashNextAction) {
      this.crashNextAction = false;
      return { accepted: false, crashed: true, error: 'Process exited unexpectedly' };
    }
    if (this.unexpectedDialog) {
      const dlg = this.unexpectedDialog;
      this.unexpectedDialog = undefined;
      return { accepted: false, unexpectedDialog: dlg, error: 'Blocked by modal dialog' };
    }
    if (this.staleElement) {
      this.staleElement = false;
      return { accepted: false, staleElement: true, error: 'Element handle expired' };
    }
    if (this.focusLost) {
      this.focusLost = false;
      return { accepted: false, focusLost: true, error: 'Target window lost focus' };
    }
    if (this.silentNoOp) return { accepted: true, message: 'Input sent (no effect)' };

    const win = this.windows.find((w) => w.windowId === req.windowId);
    if (req.action === 'focus_window' && win) {
      for (const w of this.windows) w.focused = w.windowId === win.windowId;
      return { accepted: true };
    }
    if (req.action === 'click_element' && win && req.targetElementId === 'btn_render') {
      win.title = 'scene_draft.blend - Rendered - Blender';
      this.shotPayload = 'ZZZZYYYYXXXXWWWWVVVVUUUU';
      return { accepted: true };
    }
    if ((req.action === 'enter_text' || req.action === 'type_text') && req.windowId && req.targetElementId) {
      const el = this.trees[req.windowId]?.find((e) => e.elementId === req.targetElementId);
      if (el) el.value = req.textInput || '';
      return { accepted: true };
    }
    if (req.action === 'save_document' && req.filePath) {
      this.savedFiles.add(req.filePath);
      return { accepted: true };
    }
    return { accepted: true };
  }
  async captureScreenshot() {
    this.shotCounter++;
    return makeShot(`shot_${this.shotCounter}`, this.shotPayload);
  }
  async verifyFileExists(filePath: string) {
    return this.savedFiles.has(filePath);
  }
  async getResources() {
    return { totalRamGb: 8, freeRamGb: 3, activeHeavyGuiApps: this.activeHeavyGuiApps, activeDesktopSessions: 1 };
  }
}

test('Phase 22 [Synthetic]: Application discovery, window focus, accessibility tree & password masking', async () => {
  const fx = new SyntheticDesktopFixture();
  const apps = await fx.discoverApplications();
  assert.equal(apps.length, 2);
  assert.equal(resolveAppAdapterId('blender.exe'), 'blender');
  assert.equal(resolveAppAdapterId('Code.exe'), 'vscode');
  assert.equal(resolveAppAdapterId('chrome.exe'), 'browser');

  const sanitized = sanitizeElementTree(await fx.inspectElementTree('win_blender'));
  const pwd = sanitized.find((e) => e.elementId === 'txt_secret');
  assert.equal(pwd?.value, '[REDACTED_PASSWORD]');

  const engine = new DesktopExecutionEngine({
    transport: fx,
    deviceId: 'win-test-pc',
    ownerId: 'user_alice',
    profile: 'trusted_workspace',
    permissionMode: 'auto',
    approvedRoots: ['C:\\Workspace'],
  });
  const sess = await engine.startSession('user_alice');

  const focused = await engine.executeAction({
    sessionId: sess.sessionId,
    action: 'focus_window',
    windowId: 'win_blender',
    expectedPostState: { windowFocused: true },
  });
  assert.equal(focused.outcome, 'verified');
});

test('Phase 22 [Synthetic]: Click, keyboard, screenshot diff & executed_unverified honesty', async () => {
  const fx = new SyntheticDesktopFixture();
  const engine = new DesktopExecutionEngine({
    transport: fx,
    deviceId: 'win-test-pc',
    ownerId: 'user_alice',
    profile: 'trusted_workspace',
    permissionMode: 'auto',
    approvedRoots: ['C:\\Workspace'],
  });
  const sess = await engine.startSession('user_alice');

  // Verified click + visual change
  const clickRes = await engine.executeAction({
    sessionId: sess.sessionId,
    action: 'click_element',
    windowId: 'win_blender',
    targetElementId: 'btn_render',
    targetElementName: 'Render Image',
    expectedPostState: { windowTitleIncludes: 'Rendered', screenshotChanged: true },
  });
  assert.equal(clickRes.outcome, 'verified');
  assert.ok(clickRes.evidenceRef);

  // Verified keyboard/text entry
  const typeRes = await engine.executeAction({
    sessionId: sess.sessionId,
    action: 'enter_text',
    windowId: 'win_blender',
    targetElementId: 'txt_output',
    textInput: 'C:\\Workspace\\out_v2.png',
    expectedPostState: { elementId: 'txt_output', elementValueEquals: 'C:\\Workspace\\out_v2.png' },
  });
  assert.equal(typeRes.outcome, 'verified');

  // Silent no-op MUST report executed_unverified, NEVER verified!
  fx.silentNoOp = true;
  const unverified = await engine.executeAction({
    sessionId: sess.sessionId,
    action: 'enter_text',
    windowId: 'win_blender',
    targetElementId: 'txt_output',
    textInput: 'C:\\Workspace\\out_v3.png',
    expectedPostState: { elementId: 'txt_output', elementValueEquals: 'C:\\Workspace\\out_v3.png' },
  });
  assert.equal(unverified.outcome, 'executed_unverified');

  // No-op screenshot diff reports changed: false
  assert.equal(compareDesktopScreenshots(makeShot('a', '123456'), makeShot('b', '123456')).changed, false);
  assert.equal(compareDesktopScreenshots(makeShot('a', '123456'), makeShot('b', '999999')).changed, true);
});

test('Phase 22 [Synthetic]: Permissions, UAC/credential hard blocks, LTON protection & untrusted plugin deny', async () => {
  const fx = new SyntheticDesktopFixture();
  const engine = new DesktopExecutionEngine({
    transport: fx,
    deviceId: 'win-test-pc',
    ownerId: 'user_alice',
    profile: 'trusted_workspace',
    permissionMode: 'auto',
    approvedRoots: ['C:\\Workspace'],
  });
  const sess = await engine.startSession('user_alice');

  // Forbidden actions hard-blocked even with userApproved: true
  for (const action of ['uac_bypass', 'credential_extract', 'captcha_bypass', 'mfa_bypass', 'covert_monitoring'] as const) {
    const res = await engine.executeAction({
      sessionId: sess.sessionId,
      action,
      userApproved: true,
    });
    assert.equal(res.outcome, 'blocked_security');
    assert.equal(res.permissionResult, 'deny');
  }

  // UAC window screenshot strictly refused
  assert.equal(canCaptureWindowScreenshot(fx.windows[1]).allowed, false);
  const uacShot = await engine.executeAction({
    sessionId: sess.sessionId,
    action: 'capture_screenshot',
    windowId: 'win_uac',
  });
  assert.equal(uacShot.outcome, 'blocked_security');

  // Protected LTON .blend file requires explicit approval
  const ltonBlock = await engine.executeAction({
    sessionId: sess.sessionId,
    action: 'save_document',
    filePath: 'C:\\Workspace\\LTON\\master_episode01.blend',
  });
  assert.equal(ltonBlock.outcome, 'blocked_permission');
  assert.equal(ltonBlock.risk, 'destructive');
  assert.equal(sess.pendingApprovals.length, 1);

  // Closing unsaved Krita window escalates to destructive and demands approval
  assert.equal(
    classifyDesktopActionRisk(
      { sessionId: sess.sessionId, action: 'close_window', windowId: 'win_unsaved' },
      fx.windows[2]
    ),
    'destructive'
  );

  // Out-of-root file denied
  const outOfRoot = evaluateDesktopPermission({
    request: { sessionId: sess.sessionId, action: 'save_document', filePath: 'D:\\Other\\file.txt', userApproved: true },
    profile: 'trusted_workspace',
    permissionMode: 'auto',
    approvedRoots: ['C:\\Workspace'],
  });
  assert.equal(outOfRoot.allowed, false);

  // Untrusted extension/plugin strictly denied
  const untrusted = await engine.executeAction({
    sessionId: sess.sessionId,
    action: 'focus_window',
    windowId: 'win_blender',
    fromUntrustedExtension: true,
  });
  assert.equal(untrusted.outcome, 'blocked_permission');
});

test('Phase 22 [Synthetic]: Session isolation, cancellation, timeout, crash/stale/dialog recovery & bridge disconnect', async () => {
  const fx = new SyntheticDesktopFixture();
  const engine = new DesktopExecutionEngine({
    transport: fx,
    deviceId: 'win-test-pc',
    ownerId: 'user_alice',
    profile: 'trusted_workspace',
    permissionMode: 'auto',
    approvedRoots: ['C:\\Workspace'],
  });
  const sess = await engine.startSession('user_alice');

  // Cross-session access rejected
  await assert.rejects(
    () => engine.executeAction({ sessionId: sess.sessionId, action: 'focus_window', windowId: 'win_blender' }, 'user_bob'),
    /Cross-session/i
  );

  // Resource check blocks duplicate heavy GUI launch on limited RAM
  fx.activeHeavyGuiApps = 1;
  const heavyBlocked = await engine.executeAction({
    sessionId: sess.sessionId,
    action: 'launch_app',
    adapterId: 'blender',
  });
  assert.equal(heavyBlocked.outcome, 'blocked_permission');
  assert.match(heavyBlocked.error || '', /Resource limit/i);

  // Crash, stale element, focus loss, unexpected dialog handled with targeted recovery notes
  fx.crashNextAction = true;
  const crashed = await engine.executeAction({ sessionId: sess.sessionId, action: 'focus_window', windowId: 'win_blender' });
  assert.equal(crashed.outcome, 'failed');
  assert.match(crashed.recoveryNote || '', /crashed/i);

  fx.staleElement = true;
  const stale = await engine.executeAction({ sessionId: sess.sessionId, action: 'click_element', windowId: 'win_blender', targetElementId: 'btn_render' });
  assert.match(stale.recoveryNote || '', /stale/i);

  fx.unexpectedDialog = 'Replace existing file?';
  const dlg = await engine.executeAction({ sessionId: sess.sessionId, action: 'save_document', filePath: 'C:\\Workspace\\draft.blend' });
  assert.match(dlg.recoveryNote || '', /Unexpected dialog/i);

  // Timeout recovery
  fx.stallMs = 800;
  const timedOut = await engine.executeAction({
    sessionId: sess.sessionId,
    action: 'focus_window',
    windowId: 'win_blender',
    timeoutMs: 500,
  });
  assert.equal(timedOut.outcome, 'timed_out');
  fx.stallMs = 0;

  // Bridge disconnection handled honestly
  fx.offline = true;
  const offlineRes = await engine.executeAction({ sessionId: sess.sessionId, action: 'focus_window', windowId: 'win_blender' });
  assert.equal(offlineRes.outcome, 'failed');
  assert.match(offlineRes.error || '', /bridge/i);
  fx.offline = false;

  // Cancellation stops future actions
  await engine.cancelSession(sess.sessionId);
  const afterCancel = await engine.executeAction({ sessionId: sess.sessionId, action: 'focus_window', windowId: 'win_blender' });
  assert.equal(afterCancel.outcome, 'cancelled');
});

test('Phase 22: Secret redaction, multimodal honesty, Brain parity, Blender/multi-app adapters & bridge script integrity', () => {
  assert.equal(
    redactDesktopSensitiveText('token=sk-1234567890abcdefghij password=myPassword99'),
    'token=[REDACTED] password=[REDACTED]'
  );

  // Text-only local model CANNOT pretend to inspect screenshots
  assert.equal(checkMultimodalScreenshotSupport({ modelId: 'qwen2.5-coder:7b' }).supported, false);
  assert.equal(checkMultimodalScreenshotSupport({ modelId: 'qwen2.5-vl:7b' }).supported, true);
  assert.equal(checkMultimodalScreenshotSupport({ modelId: 'llama3.2:3b', declaredModalities: ['text'] }).supported, false);
  assert.equal(checkMultimodalScreenshotSupport({ modelId: 'custom-model', declaredModalities: ['image'] }).supported, true);

  // All 4 Brain profiles share same permission ceiling
  for (const id of ['gpt_inspired', 'gemini_inspired', 'claude_inspired', 'tricode_hybrid'] as const) {
    const s = getDesktopBrainStrategy(id, 'Local Qwen 2.5 Coder 7B');
    assert.equal(s.neverBypassesPermissions, true);
    assert.equal(s.foundationModelNote, 'Local Qwen 2.5 Coder 7B');
  }

  // Adapters & multi-app workflows
  assert.equal(DESKTOP_APPLICATION_ADAPTERS.blender.protectFile?.('C:\\LTON\\master.blend').protected, true);
  assert.equal(DESKTOP_APPLICATION_ADAPTERS.krita.protectFile?.('C:\\Art\\original\\hero.kra').protected, true);
  assert.ok(DESKTOP_MULTI_APP_WORKFLOWS.length >= 4);

  // Companion Bridge script compiles cleanly and includes v3.2+ desktop routes
  const script = generateCompanionBridgeScript('http://localhost:3000');
  assert.match(script, /BRIDGE_VERSION = '3\.[2-9]\.\d+'/);
  assert.match(script, /\/desktop\/capabilities/);
  assert.match(script, /\/desktop\/uia\/tree/);
  assert.match(script, /\/desktop\/screenshot/);
  assert.match(script, /TRICODE_HWND/);
  // Verify generated ESM companion-bridge.mjs has 100% valid syntax via Node --check
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-bridge-check-'));
  const tmpFile = path.join(tmpDir, 'companion-bridge.mjs');
  try {
    fs.writeFileSync(tmpFile, script, 'utf8');
    execFileSync(process.execPath, ['--check', tmpFile]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Phase 22 [Registry]: Preserves all 46 Phase 9-21 items and appends 8 Phase 22 pending items (>=54 total / >=53 pending)', () => {
  const reg = getFinalVerificationRegistry();
  assert.ok(reg.length >= 54, `expected >= 54 registry items, got ${reg.length}`);
  assert.ok(reg.filter((r) => r.status === 'pending').length >= 53);
  assert.equal(reg.filter((r) => r.status === 'reported_passed').length, 1);
  assert.equal(reg.find((r) => r.id === 'ver_p10_windows_tools')?.status, 'reported_passed');

  const p22 = reg.filter((r) => r.phase === 'Phase 22');
  assert.equal(p22.length, 8);
  assert.ok(p22.every((r) => r.status === 'pending'));
});
