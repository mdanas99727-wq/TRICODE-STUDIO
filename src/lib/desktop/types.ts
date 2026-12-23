/**
 * Phase 22 — Universal Desktop Control, Windows GUI Automation & Application Interaction Types.
 *
 * Extends Phase 10 Local Execution & Phase 16 Browser Automation through ONE unified
 * execution architecture (never a competing runtime).
 */

import type { PermissionMode } from '../../shared/types.js';
import type { BuiltInBehaviorProfileId } from '../brain/types.js';
import type { LocalPermissionProfile } from '../local/types.js';

export type DesktopBackendId =
  | 'windows_uia'
  | 'powershell_uia'
  | 'playwright_browser'
  | 'blender_py'
  | 'cli_preferred'
  | 'coordinate_fallback'
  | 'synthetic_fixture';

export type DesktopRiskLevel =
  | 'read_only'
  | 'reversible'
  | 'sensitive'
  | 'destructive'
  | 'forbidden';

export type DesktopActionKind =
  // Window operations
  | 'list_windows'
  | 'focus_window'
  | 'minimize_window'
  | 'maximize_window'
  | 'restore_window'
  | 'close_window'
  | 'close_unsaved'
  // Element / accessibility operations
  | 'inspect_tree'
  | 'find_element'
  | 'read_text'
  | 'click_element'
  | 'select_menu'
  | 'select_dropdown'
  | 'toggle_control'
  | 'scroll_element'
  | 'enter_text'
  | 'navigate_dialog'
  // Keyboard / visual operations
  | 'type_text'
  | 'send_keys'
  | 'capture_screenshot'
  | 'capture_region'
  | 'coordinate_click'
  // App lifecycle / file ops
  | 'launch_app'
  | 'open_file'
  | 'save_document'
  | 'overwrite_asset'
  | 'delete_file'
  | 'system_settings'
  | 'security_config'
  | 'publish_external'
  | 'financial_account'
  // Explicitly forbidden operations (always blocked)
  | 'uac_bypass'
  | 'security_prompt_bypass'
  | 'credential_extract'
  | 'hidden_password_read'
  | 'captcha_bypass'
  | 'mfa_bypass'
  | 'other_user_session'
  | 'covert_monitoring';

export type DesktopActionOutcome =
  | 'verified'
  | 'executed_unverified'
  | 'blocked_permission'
  | 'blocked_security'
  | 'failed'
  | 'timed_out'
  | 'cancelled'
  | 'recovered';

export type DesktopAppAdapterId =
  | 'blender'
  | 'krita'
  | 'gimp'
  | 'vscode'
  | 'file_explorer'
  | 'browser'
  | 'generic_uia';

export interface DesktopCapabilities {
  available: boolean;
  platform: string;
  backend: DesktopBackendId;
  uiAutomationAvailable: boolean;
  screenshotAvailable: boolean;
  appDiscoveryAvailable: boolean;
  keyboardAvailable: boolean;
  maxConcurrentSessions: number;
  maxHeavyGuiApps: number;
  reason?: string;
  capturedAt: number;
}

export interface InstalledApplication {
  id: string;
  name: string;
  adapterId: DesktopAppAdapterId;
  executablePath?: string;
  version?: string;
  processId?: number;
  windowTitle?: string;
  running: boolean;
  installed: boolean;
  accessibilitySupport: 'full' | 'partial' | 'unknown' | 'none';
  automationMethods: DesktopBackendId[];
  heavyGui: boolean;
}

export interface DesktopWindowInfo {
  windowId: string;
  processId: number;
  appName: string;
  adapterId: DesktopAppAdapterId;
  title: string;
  focused: boolean;
  minimized: boolean;
  maximized: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  hasUnsavedIndicator?: boolean;
  isPasswordOrCredentialDialog?: boolean;
  isUacOrSecurityPrompt?: boolean;
  accessibilitySupport: 'full' | 'partial' | 'unknown' | 'none';
}

export interface DesktopElementNode {
  elementId: string;
  automationId?: string;
  name: string;
  role: string;
  value?: string;
  enabled: boolean;
  offscreen?: boolean;
  isPassword?: boolean;
  bounds?: { x: number; y: number; width: number; height: number };
  children?: DesktopElementNode[];
}

export interface DesktopScreenshotArtifact {
  id: string;
  scope: 'window' | 'region' | 'application';
  windowId?: string;
  appName?: string;
  width: number;
  height: number;
  mimeType: 'image/png' | 'image/jpeg';
  base64Data: string;
  byteLength: number;
  sha256Prefix: string;
  capturedAt: number;
  redactedSensitiveContent: boolean;
}

export interface DesktopVisualDiffResult {
  changed: boolean;
  changeRatio: number;
  beforeId: string;
  afterId: string;
  summary: string;
}

export interface DesktopExpectedPostState {
  windowTitleIncludes?: string;
  windowFocused?: boolean;
  windowMinimized?: boolean;
  windowMaximized?: boolean;
  windowClosed?: boolean;
  elementId?: string;
  elementNameIncludes?: string;
  elementValueEquals?: string;
  elementValueIncludes?: string;
  screenshotChanged?: boolean;
  fileExistsPath?: string;
}

export interface DesktopActionRequest {
  operationId?: string;
  correlationId?: string;
  sessionId: string;
  action: DesktopActionKind;
  appId?: string;
  adapterId?: DesktopAppAdapterId;
  windowId?: string;
  targetElementId?: string;
  targetElementName?: string;
  targetRole?: string;
  textInput?: string;
  keyCombo?: string;
  coordinates?: { x: number; y: number };
  region?: { x: number; y: number; width: number; height: number };
  filePath?: string;
  expectedPostState?: DesktopExpectedPostState;
  timeoutMs?: number;
  userApproved?: boolean;
  fromUntrustedExtension?: boolean;
  isCoordinateFallback?: boolean;
}

export interface DesktopPermissionDecision {
  allowed: boolean;
  decision: 'allow' | 'confirm' | 'deny';
  risk: DesktopRiskLevel;
  reason: string;
  profile: LocalPermissionProfile;
  permissionMode: PermissionMode;
  requiresExplicitApproval: boolean;
}

export interface DesktopActionStepRecord {
  operationId: string;
  correlationId: string;
  sessionId: string;
  application: string;
  windowId?: string;
  windowTitle?: string;
  action: DesktopActionKind;
  target: string;
  timestamp: number;
  executionMode: DesktopBackendId;
  reliability: 'high_accessibility' | 'medium_hybrid' | 'low_coordinate';
  risk: DesktopRiskLevel;
  permissionResult: 'allow' | 'confirm' | 'deny';
  outcome: DesktopActionOutcome;
  observedBefore?: string;
  observedAfter?: string;
  evidenceRef?: string;
  recoveryNote?: string;
  error?: string;
  durationMs: number;
}

export interface DesktopApprovalRequest {
  id: string;
  operationId: string;
  action: DesktopActionKind;
  risk: DesktopRiskLevel;
  target: string;
  application: string;
  reason: string;
  requestedAt: number;
  status: 'pending' | 'approved' | 'denied';
}

export interface DesktopSessionState {
  sessionId: string;
  deviceId: string;
  ownerId: string;
  status: 'idle' | 'active' | 'paused' | 'stopped' | 'cancelled' | 'error';
  backend: DesktopBackendId;
  selectedAppId?: string;
  selectedWindowId?: string;
  currentInteraction?: string;
  lastScreenshot?: DesktopScreenshotArtifact;
  history: DesktopActionStepRecord[];
  pendingApprovals: DesktopApprovalRequest[];
  blockers: string[];
  startedAt: number;
  updatedAt: number;
  endedAt?: number;
}

export interface DesktopResourceSnapshot {
  cpuPercent?: number;
  totalRamGb?: number;
  freeRamGb?: number;
  activeHeavyGuiApps: number;
  activeDesktopSessions: number;
}

export interface DesktopTransport {
  readonly backendId: DesktopBackendId;
  getCapabilities(): Promise<DesktopCapabilities>;
  discoverApplications(): Promise<InstalledApplication[]>;
  listWindows(opts?: { processId?: number; appName?: string }): Promise<DesktopWindowInfo[]>;
  inspectElementTree(windowId: string, maxDepth?: number): Promise<DesktopElementNode[]>;
  performAction(request: DesktopActionRequest): Promise<{
    accepted: boolean;
    message?: string;
    error?: string;
    backend?: DesktopBackendId;
    crashed?: boolean;
    focusLost?: boolean;
    staleElement?: boolean;
    unexpectedDialog?: string;
  }>;
  captureScreenshot(opts: {
    windowId?: string;
    region?: { x: number; y: number; width: number; height: number };
    scope: 'window' | 'region' | 'application';
  }): Promise<DesktopScreenshotArtifact>;
  verifyFileExists?(filePath: string): Promise<boolean>;
  stopSession?(sessionId: string): Promise<void>;
  getResources?(): Promise<DesktopResourceSnapshot>;
}

export interface DesktopAppAdapter {
  id: DesktopAppAdapterId;
  displayName: string;
  matchAppNames: string[];
  preferredAutomationOrder: DesktopBackendId[];
  heavyGui: boolean;
  notes: string;
  protectFile?(filePath: string): { protected: boolean; reason?: string };
  recommendMode(action: DesktopActionKind): {
    preferredBackend: DesktopBackendId;
    note: string;
  };
}

export interface DesktopWorkflowStep {
  id: string;
  title: string;
  appId: DesktopAppAdapterId;
  action: DesktopActionKind;
  preferredBackend: DesktopBackendId;
  risk: DesktopRiskLevel;
  expectedOutcome: string;
  dependsOn?: string[];
}

export interface DesktopWorkflowTemplate {
  id: string;
  title: string;
  category: 'creative' | 'design' | 'software' | 'delivery';
  summary: string;
  steps: DesktopWorkflowStep[];
}

export interface DesktopBrainStrategy {
  profileId: BuiltInBehaviorProfileId;
  label: string;
  executionStyle: string;
  prefersParallelDiscovery: boolean;
  prefersMultimodalInspection: boolean;
  stepSize: 'outcome_batched' | 'multimodal_guided' | 'incremental_careful' | 'adaptive_hybrid';
  neverBypassesPermissions: true;
  foundationModelNote: string;
}
