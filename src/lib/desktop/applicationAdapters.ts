/**
 * Phase 22 — Extensible Application Adapter Registry & Multi-Application Workflow Templates.
 *
 * Covers Blender, Krita, GIMP, VS Code, File Explorer, Web Browsers, and generic UIA apps.
 * Never assumes any application is installed — discovery comes from live bridge probes.
 */

import { isProtectedBlendFile } from '../local/adapters/blenderAdapter.js';
import type {
  DesktopActionKind,
  DesktopAppAdapter,
  DesktopAppAdapterId,
  DesktopWorkflowTemplate,
} from './types.js';

const ORIGINAL_ARTWORK_RE = /(^|[\\/])(original|source|master|approved|production|lton)([\\/]|[_-])/i;

export const DESKTOP_APPLICATION_ADAPTERS: Record<DesktopAppAdapterId, DesktopAppAdapter> = {
  blender: {
    id: 'blender',
    displayName: 'Blender',
    matchAppNames: ['blender', 'blender.exe'],
    preferredAutomationOrder: ['blender_py', 'windows_uia', 'powershell_uia', 'coordinate_fallback'],
    heavyGui: true,
    notes:
      'Prefers headless Blender Python scripts for deterministic edits/renders; uses GUI automation only for visual viewport/panel inspection. Protects approved LTON production files.',
    protectFile(filePath: string) {
      if (isProtectedBlendFile(filePath)) {
        return {
          protected: true,
          reason: 'Protected LTON/production .blend file — save a versioned copy or request explicit approval.',
        };
      }
      return { protected: false };
    },
    recommendMode(action: DesktopActionKind) {
      if (action === 'save_document' || action === 'overwrite_asset' || action === 'delete_file') {
        return { preferredBackend: 'blender_py', note: 'Use deterministic Blender Python + output verification.' };
      }
      if (action === 'capture_screenshot' || action === 'capture_region') {
        return { preferredBackend: 'windows_uia', note: 'Capture live GUI viewport for visual verification.' };
      }
      return { preferredBackend: 'blender_py', note: 'Prefer Blender Python; fall back to UIA for panels.' };
    },
  },
  krita: {
    id: 'krita',
    displayName: 'Krita',
    matchAppNames: ['krita', 'krita.exe'],
    preferredAutomationOrder: ['windows_uia', 'powershell_uia', 'cli_preferred', 'coordinate_fallback'],
    heavyGui: true,
    notes: 'Opens documents, navigates menus, and saves approved copies without overwriting original artwork.',
    protectFile(filePath: string) {
      if (ORIGINAL_ARTWORK_RE.test(filePath)) {
        return {
          protected: true,
          reason: 'Original/approved artwork detected — export a separate copy unless explicitly authorized.',
        };
      }
      return { protected: false };
    },
    recommendMode() {
      return { preferredBackend: 'windows_uia', note: 'Use Windows UI Automation menus; protect originals.' };
    },
  },
  gimp: {
    id: 'gimp',
    displayName: 'GIMP',
    matchAppNames: ['gimp', 'gimp-2.10', 'gimp-3.0', 'gimp.exe'],
    preferredAutomationOrder: ['cli_preferred', 'windows_uia', 'powershell_uia', 'coordinate_fallback'],
    heavyGui: true,
    notes: 'Supports batch CLI or UIA menu workflow with original-asset overwrite protection.',
    protectFile(filePath: string) {
      if (ORIGINAL_ARTWORK_RE.test(filePath)) {
        return {
          protected: true,
          reason: 'Original/approved artwork detected — export a separate copy unless explicitly authorized.',
        };
      }
      return { protected: false };
    },
    recommendMode() {
      return { preferredBackend: 'windows_uia', note: 'Save approved copies and verify exported image dimensions.' };
    },
  },
  vscode: {
    id: 'vscode',
    displayName: 'Visual Studio Code',
    matchAppNames: ['code', 'code.exe', 'visual studio code'],
    preferredAutomationOrder: ['cli_preferred', 'windows_uia', 'powershell_uia'],
    heavyGui: false,
    notes: 'Prefers filesystem & CLI tools for reliable code editing; uses GUI control for window/diagnostics checks.',
    recommendMode(action: DesktopActionKind) {
      if (action === 'enter_text' || action === 'type_text' || action === 'save_document') {
        return { preferredBackend: 'cli_preferred', note: 'Use approved filesystem/CLI editing instead of GUI typing.' };
      }
      return { preferredBackend: 'windows_uia', note: 'Use UIA for editor tabs, diagnostics, and layout inspection.' };
    },
  },
  file_explorer: {
    id: 'file_explorer',
    displayName: 'File Explorer',
    matchAppNames: ['explorer', 'explorer.exe', 'file explorer'],
    preferredAutomationOrder: ['cli_preferred', 'windows_uia', 'powershell_uia'],
    heavyGui: false,
    notes: 'Browses approved workspace roots and verifies deliverable metadata within filesystem boundaries.',
    recommendMode(action: DesktopActionKind) {
      if (action === 'list_windows' || action === 'capture_screenshot' || action === 'focus_window') {
        return { preferredBackend: 'windows_uia', note: 'Inspect Explorer window state.' };
      }
      return { preferredBackend: 'cli_preferred', note: 'Prefer Companion Bridge approved-root FS endpoints.' };
    },
  },
  browser: {
    id: 'browser',
    displayName: 'Web Browser',
    matchAppNames: ['chrome', 'msedge', 'edge', 'firefox', 'brave'],
    preferredAutomationOrder: ['playwright_browser', 'windows_uia', 'powershell_uia'],
    heavyGui: false,
    notes: 'Delegates DOM interaction to Phase 16 Playwright/Browser Automation rather than raw mouse coordinates.',
    recommendMode() {
      return { preferredBackend: 'playwright_browser', note: 'Use structured Phase 16 Browser Automation.' };
    },
  },
  generic_uia: {
    id: 'generic_uia',
    displayName: 'Windows Accessible Application',
    matchAppNames: [],
    preferredAutomationOrder: ['windows_uia', 'powershell_uia', 'coordinate_fallback'],
    heavyGui: false,
    notes: 'Generic Windows UI Automation adapter; uses coordinate clicks only as last-resort low-reliability fallback.',
    recommendMode(action: DesktopActionKind) {
      if (action === 'coordinate_click') {
        return { preferredBackend: 'coordinate_fallback', note: 'Low-reliability coordinate fallback — verify after.' };
      }
      return { preferredBackend: 'windows_uia', note: 'Prefer accessible UIA element IDs and roles.' };
    },
  },
};

export function resolveAppAdapterId(appNameOrPath: string): DesktopAppAdapterId {
  const lower = String(appNameOrPath || '').toLowerCase();
  for (const adapter of Object.values(DESKTOP_APPLICATION_ADAPTERS)) {
    if (adapter.id === 'generic_uia') continue;
    if (adapter.matchAppNames.some((token) => lower.includes(token))) {
      return adapter.id;
    }
  }
  return 'generic_uia';
}

export function listDesktopAppAdapters(): DesktopAppAdapter[] {
  return Object.values(DESKTOP_APPLICATION_ADAPTERS);
}

/**
 * Reusable multi-application workflow templates routed through the existing Pipeline Engine.
 */
export const DESKTOP_MULTI_APP_WORKFLOWS: DesktopWorkflowTemplate[] = [
  {
    id: 'wf_creative_blender_ffmpeg',
    title: 'Creative: Blender → Inspect → FFmpeg → Verify',
    category: 'creative',
    summary: 'Prepares a Blender scene via Python, renders safely, captures visual confirmation, encodes via FFmpeg, and verifies output.',
    steps: [
      { id: 's1', title: 'Inspect Blender project & protect LTON originals', appId: 'blender', action: 'open_file', preferredBackend: 'blender_py', risk: 'reversible', expectedOutcome: 'Scene inspected without mutating originals' },
      { id: 's2', title: 'Render frames / preview', appId: 'blender', action: 'save_document', preferredBackend: 'blender_py', risk: 'reversible', expectedOutcome: 'Rendered output file created', dependsOn: ['s1'] },
      { id: 's3', title: 'Capture visual preview screenshot', appId: 'blender', action: 'capture_screenshot', preferredBackend: 'windows_uia', risk: 'read_only', expectedOutcome: 'Viewport screenshot evidence stored', dependsOn: ['s2'] },
      { id: 's4', title: 'Encode deliverable via FFmpeg & verify metadata', appId: 'file_explorer', action: 'inspect_tree', preferredBackend: 'cli_preferred', risk: 'read_only', expectedOutcome: 'Final video exists and passes probe', dependsOn: ['s3'] },
    ],
  },
  {
    id: 'wf_design_krita_export',
    title: 'Design: Krita → Copy Export → Validate Dimensions',
    category: 'design',
    summary: 'Opens artwork in Krita, inspects UI state, exports an approved copy, and verifies output dimensions.',
    steps: [
      { id: 's1', title: 'Launch Krita & focus window', appId: 'krita', action: 'focus_window', preferredBackend: 'windows_uia', risk: 'reversible', expectedOutcome: 'Krita window focused' },
      { id: 's2', title: 'Open artwork read-only', appId: 'krita', action: 'open_file', preferredBackend: 'windows_uia', risk: 'reversible', expectedOutcome: 'Document visible in window title', dependsOn: ['s1'] },
      { id: 's3', title: 'Save approved copy', appId: 'krita', action: 'save_document', preferredBackend: 'windows_uia', risk: 'reversible', expectedOutcome: 'Approved copy exists on disk', dependsOn: ['s2'] },
      { id: 's4', title: 'Capture visual export proof', appId: 'krita', action: 'capture_screenshot', preferredBackend: 'windows_uia', risk: 'read_only', expectedOutcome: 'Screenshot recorded for review', dependsOn: ['s3'] },
    ],
  },
  {
    id: 'wf_software_vscode_tests',
    title: 'Software: VS Code → Edit via CLI → Test & Inspect',
    category: 'software',
    summary: 'Uses VS Code window inspection alongside approved filesystem/CLI editing and test execution.',
    steps: [
      { id: 's1', title: 'Focus VS Code workspace window', appId: 'vscode', action: 'focus_window', preferredBackend: 'windows_uia', risk: 'reversible', expectedOutcome: 'VS Code focused on target project' },
      { id: 's2', title: 'Inspect editor diagnostics tree', appId: 'vscode', action: 'inspect_tree', preferredBackend: 'windows_uia', risk: 'read_only', expectedOutcome: 'Accessible diagnostics captured', dependsOn: ['s1'] },
      { id: 's3', title: 'Apply approved CLI edit & run tests', appId: 'vscode', action: 'save_document', preferredBackend: 'cli_preferred', risk: 'reversible', expectedOutcome: 'Tests pass on modified files', dependsOn: ['s2'] },
    ],
  },
  {
    id: 'wf_delivery_explorer_package',
    title: 'Delivery: File Explorer → Locate Artifacts → Verify Package',
    category: 'delivery',
    summary: 'Navigates approved directories in File Explorer and verifies final deliverable metadata before packaging.',
    steps: [
      { id: 's1', title: 'Focus File Explorer in approved root', appId: 'file_explorer', action: 'focus_window', preferredBackend: 'windows_uia', risk: 'reversible', expectedOutcome: 'Approved folder displayed' },
      { id: 's2', title: 'Inspect artifact metadata', appId: 'file_explorer', action: 'inspect_tree', preferredBackend: 'cli_preferred', risk: 'read_only', expectedOutcome: 'Verified file sizes and timestamps', dependsOn: ['s1'] },
      { id: 's3', title: 'Capture delivery folder snapshot', appId: 'file_explorer', action: 'capture_screenshot', preferredBackend: 'windows_uia', risk: 'read_only', expectedOutcome: 'Visual delivery record saved', dependsOn: ['s2'] },
    ],
  },
];
