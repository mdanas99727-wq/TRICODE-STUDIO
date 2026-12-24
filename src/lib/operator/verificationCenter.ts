/**
 * Phase 23–24 — Final Verification Center, Explicit 60-Check Eligibility Metadata,
 * Interactive Verification Sequencer with Isolated Session Overlay & Export Package.
 *
 * Strictly read-only with respect to FINAL_VERIFICATION_REGISTRY:
 * - Every check has explicit hand-audited eligibility & manual-auth metadata
 *   (zero fragile substring/keyword guessing).
 * - Session outcomes, evidence notes, and optional checksums live exclusively
 *   in an isolated localStorage draft overlay (`VERIFICATION_SESSION_STORAGE_KEY`).
 * - A session pass NEVER mutates the baseline registry or overwrites Phase 10's
 *   historical `reported_passed` record.
 */

import { redactSecrets } from '../security.js';
import type { VerificationLayer, VerificationRegistryItem, VerificationStatus } from './types.js';
import type { IntegrationMatrixRow, PolicyAuditSummary } from './integrationAudit.js';

export const VERIFICATION_SESSION_STORAGE_KEY = 'tricode.verificationSession.v1';

export type VerificationGroupId =
  | 'security_accounts_vault'
  | 'cloud_sync_multidevice'
  | 'brain_styles_models'
  | 'free_only_local_ai'
  | 'magpie_connections'
  | 'windows_bridge_toolchain'
  | 'windows_gui_desktop'
  | 'creative_apps_lton'
  | 'web_research_browser'
  | 'mcp_plugins_skills'
  | 'pipelines_deployment_delivery'
  | 'operator_e2e_reliability';

export type VerificationEligibility =
  | 'safe_read_only'
  | 'interactive_guided'
  | 'manual_authorized_only';

export type VerificationExecutionMethod =
  | 'unexecuted'
  | 'guided_manual'
  | 'manual_authorized'
  | 'skipped_manual'
  | 'baseline_reported';

export interface ExplicitCheckMetadata {
  groupId: VerificationGroupId;
  eligibility: VerificationEligibility;
  requiresManualAuthorization: boolean;
  classificationReason: string;
}

export interface VerificationGroupDef {
  id: VerificationGroupId;
  order: number;
  label: string;
  description: string;
}

export const VERIFICATION_GROUPS: readonly VerificationGroupDef[] = [
  {
    id: 'security_accounts_vault',
    order: 1,
    label: 'Security, Accounts & Key Vault',
    description: 'Authenticated Vault encrypt/decrypt, backup safeguards, and zero-leak audits.',
  },
  {
    id: 'cloud_sync_multidevice',
    order: 2,
    label: 'Cloud Sync & Multi-Device',
    description: 'Firestore ownership isolation, conflict merges, and physical second-device checks.',
  },
  {
    id: 'brain_styles_models',
    order: 3,
    label: 'AI Brain Styles & Foundation Models',
    description: 'GPT, Gemini, Claude, and Hybrid style parity, independence, and benchmarks.',
  },
  {
    id: 'free_only_local_ai',
    order: 4,
    label: 'Free-Only Policy & Local AI Runtimes',
    description: 'Zero-cost enforcement, Ollama/LM Studio/llama.cpp, and hardware-aware routing.',
  },
  {
    id: 'magpie_connections',
    order: 5,
    label: 'Magpie Connections Gateway',
    description: 'Protocol compatibility, live gateway handshake, and pricing classification.',
  },
  {
    id: 'windows_bridge_toolchain',
    order: 6,
    label: 'Windows Companion Bridge & Toolchain',
    description: 'Local tool discovery, approved-root execution, and UIA bridge handler suite.',
  },
  {
    id: 'windows_gui_desktop',
    order: 7,
    label: 'Windows GUI & Desktop Control',
    description: 'UIA tree inspection, screenshots, VS Code integration, and UAC/crash safeguards.',
  },
  {
    id: 'creative_apps_lton',
    order: 8,
    label: 'Creative Apps & LTON Production Assets',
    description: 'Blender, Krita/GIMP workflows, and master-asset overwrite protection.',
  },
  {
    id: 'web_research_browser',
    order: 9,
    label: 'Web Research & Browser Automation',
    description: 'Live search adapters, citations, SSRF guards, and interactive browser sessions.',
  },
  {
    id: 'mcp_plugins_skills',
    order: 10,
    label: 'MCP Servers, Plugins & Skills',
    description: 'Trusted MCP handshake, discovery, and permission-scoped tool execution.',
  },
  {
    id: 'pipelines_deployment_delivery',
    order: 11,
    label: 'Pipelines, Deployment & Deliverables',
    description: 'Windows build pipelines, artifact packaging, staging deploy, rollback & exports.',
  },
  {
    id: 'operator_e2e_reliability',
    order: 12,
    label: 'Operator E2E, Streaming & Reliability',
    description: 'Cross-mode parity, Event Bus ordering/replay, diagnostics, and full E2E runs.',
  },
];

/**
 * Explicit, hand-audited metadata for every single check ID (60 checks across Phases 9–23).
 * Never relies on substring matching against titles or details so negated phrases
 * ("absence of credentials", "zero paid calls", "credential windows are refused")
 * cannot misclassify checks.
 */
export const EXPLICIT_VERIFICATION_METADATA: Readonly<Record<string, ExplicitCheckMetadata>> = {
  // Phase 9
  ver_p9_vault_roundtrip: {
    groupId: 'security_accounts_vault',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Exercises authenticated live Key Vault encryption/decryption.',
  },
  ver_p9_second_device: {
    groupId: 'cloud_sync_multidevice',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Requires two signed-in physical devices and live Vault unlock.',
  },

  // Phase 10 (Historical reported_passed baseline — preserved untouched)
  ver_p10_windows_tools: {
    groupId: 'windows_bridge_toolchain',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Historical Windows tool discovery check reported passed by user.',
  },

  // Phase 11–16
  ver_p11_windows_pipeline: {
    groupId: 'pipelines_deployment_delivery',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided local Windows pipeline workflow with user-supplied outputs.',
  },
  ver_p12_lton_assets: {
    groupId: 'creative_apps_lton',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Touches real LTON production rigs/assets — requires explicit manual approval.',
  },
  ver_p13_multidevice_sync: {
    groupId: 'cloud_sync_multidevice',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Physical multi-device live Firestore synchronization check.',
  },
  ver_p14_autonomous_operator: {
    groupId: 'operator_e2e_reliability',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided end-to-end operator run across representative local projects.',
  },
  ver_p15_reliability_live: {
    groupId: 'operator_e2e_reliability',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided live health probe and recovery inspection with connected bridge.',
  },
  ver_p16_web_live: {
    groupId: 'web_research_browser',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided external research & browser automation check on user machine.',
  },

  // Phase 17
  ver_p17_provider_deploy: {
    groupId: 'pipelines_deployment_delivery',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Real deployment to an external hosting provider requires explicit approval.',
  },
  ver_p17_artifact_packaging: {
    groupId: 'pipelines_deployment_delivery',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided local Windows build & checksum inspection.',
  },
  ver_p17_deploy_verify: {
    groupId: 'pipelines_deployment_delivery',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Depends on a live deployed staging/production target.',
  },
  ver_p17_release_rollback: {
    groupId: 'pipelines_deployment_delivery',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'External release tagging and rollback require explicit manual approval.',
  },

  // Phase 18
  ver_p18_gpt_live: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided live model check using user-authorized OpenAI provider.',
  },
  ver_p18_gemini_live: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided live model check using user-supplied BYOK Gemini key.',
  },
  ver_p18_claude_live: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided live model check using user-authorized Anthropic provider.',
  },
  ver_p18_independence: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided UI verification of Brain style vs. model independence.',
  },
  ver_p18_cross_domain: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided cross-domain Brain execution across local project types.',
  },
  ver_p18_switch_persistence: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided UI continuity check during mid-run profile/model switches.',
  },
  ver_p18_live_benchmark: {
    groupId: 'brain_styles_models',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Multi-trial live benchmark (39 tasks × 3+) can consume significant quota.',
  },
  ver_p18_cross_device_sync: {
    groupId: 'cloud_sync_multidevice',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Physical multi-device Brain config & custom profile sync check.',
  },

  // Phase 19
  ver_p19_behavior_diff: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided comparison of the 4 Brain styles on identical tasks.',
  },
  ver_p19_live_provider_eval: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided check of provider reasoning-effort request parameters.',
  },
  ver_p19_cross_mode_parity: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided UI parity check across Terminal, Auto CLI, and Mission Control.',
  },
  ver_p19_account_sync: {
    groupId: 'cloud_sync_multidevice',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Physical multi-device account sync and conflict-merge check.',
  },
  ver_p19_responsive_ui: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided visual check on real desktop, tablet, and phone screens.',
  },
  ver_p19_benchmark_validity: {
    groupId: 'brain_styles_models',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: '44-task live provider benchmark consumes external API quota.',
  },

  // Phase 20
  ver_p20_gpt_live: {
    groupId: 'brain_styles_models',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'External OpenAI API execution requires explicit user authorization.',
  },
  ver_p20_gemini_live: {
    groupId: 'brain_styles_models',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'External BYOK Gemini API execution requires explicit user authorization.',
  },
  ver_p20_claude_live: {
    groupId: 'brain_styles_models',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'External Anthropic API execution requires explicit user authorization.',
  },
  ver_p20_brain_comparative_eval: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided evaluation of 4 Brain styles on user-chosen local or free model.',
  },
  ver_p20_web_search_live: {
    groupId: 'web_research_browser',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Live external search API queries may consume search credits/quota.',
  },
  ver_p20_browser_interactive: {
    groupId: 'web_research_browser',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided device-local browser session inspection without cookie sync.',
  },
  ver_p20_mcp_browser_live: {
    groupId: 'mcp_plugins_skills',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided handshake check with user-trusted local MCP browser server.',
  },
  ver_p20_deploy_provider_live: {
    groupId: 'pipelines_deployment_delivery',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Real staging deployment to an external provider requires explicit approval.',
  },
  ver_p20_firestore_sync_live: {
    groupId: 'cloud_sync_multidevice',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Physical multi-device live Firestore sync and device revocation check.',
  },
  ver_p20_vault_live: {
    groupId: 'security_accounts_vault',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Live authenticated Key Vault encrypt/decrypt & zero-leak check.',
  },

  // Phase 21
  ver_p21_magpie_repo_compat: {
    groupId: 'magpie_connections',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided protocol compatibility review (not a release/publish action).',
  },
  ver_p21_magpie_live_connect: {
    groupId: 'magpie_connections',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided local loopback handshake with user-run Magpie gateway.',
  },
  ver_p21_magpie_model_discovery: {
    groupId: 'magpie_connections',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided read-only model catalog & pricing-tag check ("paid-disabled" is descriptive).',
  },
  ver_p21_local_runtime_connect: {
    groupId: 'free_only_local_ai',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided loopback discovery for user-started Ollama/LM Studio/llama.cpp.',
  },
  ver_p21_local_inference_test: {
    groupId: 'free_only_local_ai',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided local open-source model prompt, streaming & cancel check.',
  },
  ver_p21_hardware_aware_selection: {
    groupId: 'free_only_local_ai',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided Windows GPU/VRAM/RAM recommendation review on real hardware.',
  },
  ver_p21_brain_local_integration: {
    groupId: 'brain_styles_models',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided test of all 4 Brain styles on a local model.',
  },
  ver_p21_free_only_enforcement: {
    groupId: 'free_only_local_ai',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided Free-Only verification ("zero paid calls" is negated, no billing risk).',
  },
  ver_p21_zero_cost_e2e: {
    groupId: 'free_only_local_ai',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided zero-cost E2E task ("0 paid API keys" is negated, no billing risk).',
  },

  // Phase 22
  ver_p22_windows_app_discovery: {
    groupId: 'windows_gui_desktop',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided read-only process/window discovery on Windows via Bridge.',
  },
  ver_p22_windows_uia_live: {
    groupId: 'windows_gui_desktop',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided live Windows UI Automation tree inspection & control verification.',
  },
  ver_p22_blender_gui_control: {
    groupId: 'creative_apps_lton',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Interacts with Blender GUI near LTON production files — requires approval.',
  },
  ver_p22_krita_gimp_interaction: {
    groupId: 'creative_apps_lton',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided copy-only artwork workflow using disposable test copies.',
  },
  ver_p22_vscode_interaction: {
    groupId: 'windows_gui_desktop',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided VS Code window & CLI-first verification on Windows.',
  },
  ver_p22_screenshot_visual_verify: {
    groupId: 'windows_gui_desktop',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided Windows screenshot capture & multimodal limitation check.',
  },
  ver_p22_multi_app_workflow: {
    groupId: 'pipelines_deployment_delivery',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided multi-app desktop workflow coordinated on Windows.',
  },
  ver_p22_gui_permissions_recovery: {
    groupId: 'windows_gui_desktop',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided permission/recovery check ("credential windows are refused" is negated).',
  },

  // Phase 23
  ver_p23_cross_mode_parity_live: {
    groupId: 'operator_e2e_reliability',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided cross-mode parity check across Terminal, Auto CLI, Mission Control & Pipeline.',
  },
  ver_p23_event_stream_recovery: {
    groupId: 'operator_e2e_reliability',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided Event Bus ordering/replay check during a live Windows run.',
  },
  ver_p23_uia_full_handlers_win: {
    groupId: 'windows_bridge_toolchain',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided Windows UIA handler suite verification via Companion Bridge v3.3.0.',
  },
  ver_p23_full_e2e_operator_run: {
    groupId: 'operator_e2e_reliability',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Guided consolidated E2E Operator workflow across integrated subsystems.',
  },
  ver_p23_verification_package_export: {
    groupId: 'pipelines_deployment_delivery',
    eligibility: 'interactive_guided',
    requiresManualAuthorization: false,
    classificationReason: 'Requires human inspection of downloaded exports ("absence of credentials" is negated).',
  },
  ver_p23_backup_safeguards_confirm: {
    groupId: 'security_accounts_vault',
    eligibility: 'manual_authorized_only',
    requiresManualAuthorization: true,
    classificationReason: 'Confirms real backups, Vault key safety, and multi-device token isolation.',
  },
};

export interface EnrichedVerificationItem extends VerificationRegistryItem {
  groupId: VerificationGroupId;
  groupLabel: string;
  objective: string;
  prerequisites: string[];
  requiredTarget: string;
  procedure: string[];
  expectedResult: string;
  safetyPrecautions: string[];
  evidenceToCapture: string[];
  requiresManualAuthorization: boolean;
  automationEligibility: VerificationEligibility;
  classificationReason: string;
  // Overlay fields populated when a session is supplied (null when unexecuted)
  baselineStatus: VerificationStatus;
  sessionStatus: 'pending' | 'passed' | 'failed' | 'skipped' | null;
  evidenceNote: string | null;
  verifiedAt: string | null;
  artifactChecksum: string | null;
  executionMethod: VerificationExecutionMethod;
}

export interface GroupedVerificationSection {
  group: VerificationGroupDef;
  items: EnrichedVerificationItem[];
  totalCount: number;
  pendingCount: number;
  passedCount: number;
}

export interface VerificationPackagePayload {
  generatedAt: string;
  appName: string;
  bridgeVersion: string;
  totalChecks: number;
  pendingChecks: number;
  reportedPassedChecks: number;
  verifiedChecks: number;
  sessionRecordedCounts: {
    passed: number;
    failed: number;
    skipped: number;
    authorized: number;
  };
  manualSessionNote: string;
  groups: GroupedVerificationSection[];
  integrationMatrix: IntegrationMatrixRow[];
  policySummary: PolicyAuditSummary;
  items: EnrichedVerificationItem[];
}

export function getExplicitCheckMetadata(item: VerificationRegistryItem): ExplicitCheckMetadata {
  const explicit = EXPLICIT_VERIFICATION_METADATA[item.id];
  if (explicit) return explicit;

  // Conservative fallback for any unknown/future test item (never guesses safety from text):
  const isMultiDevice = item.verificationLayer === 'physical_multidevice';
  const groupId: VerificationGroupId =
    item.category === 'vault'
      ? 'security_accounts_vault'
      : item.category === 'brain'
      ? 'brain_styles_models'
      : item.category === 'web'
      ? 'web_research_browser'
      : item.category === 'delivery' || item.category === 'pipeline'
      ? 'pipelines_deployment_delivery'
      : item.category === 'anime'
      ? 'creative_apps_lton'
      : item.category === 'sync'
      ? 'cloud_sync_multidevice'
      : item.category === 'windows_local'
      ? 'windows_gui_desktop'
      : 'operator_e2e_reliability';

  return {
    groupId,
    eligibility: isMultiDevice ? 'manual_authorized_only' : 'interactive_guided',
    requiresManualAuthorization: isMultiDevice,
    classificationReason: isMultiDevice
      ? 'Physical multi-device check requires explicit manual authorization.'
      : 'Unlisted check defaults conservatively to interactive_guided (never auto-run).',
  };
}

export function resolveVerificationGroupId(item: VerificationRegistryItem): VerificationGroupId {
  return getExplicitCheckMetadata(item).groupId;
}

function getTargetLabel(layer: VerificationLayer): string {
  switch (layer) {
    case 'local_windows':
      return 'Windows 10/11 PC with Companion Bridge v3.3.0';
    case 'physical_multidevice':
      return 'Two signed-in physical devices';
    case 'cloud_integration':
      return 'Authenticated live cloud/provider environment';
    case 'browser_ui':
      return 'Desktop, tablet, and phone browser viewports';
    case 'automated_test':
      return 'Automated Node/TypeScript test suite';
  }
}

function buildPrerequisites(item: VerificationRegistryItem, groupId: VerificationGroupId): string[] {
  const prereqs: string[] = [];
  if (item.verificationLayer === 'local_windows') {
    prereqs.push('Companion Bridge v3.3.0 running on 127.0.0.1:4321 with device-local pairing token.');
  }
  if (item.verificationLayer === 'physical_multidevice') {
    prereqs.push('Same account signed in on two separate physical devices.');
  }
  if (groupId === 'security_accounts_vault') {
    prereqs.push('VAULT_MASTER_KEY configured in server environment without rotation.');
  }
  if (groupId === 'magpie_connections') {
    prereqs.push('User-run Magpie gateway reachable locally (default http://127.0.0.1:3425).');
  }
  if (groupId === 'free_only_local_ai') {
    prereqs.push('At least one local runtime (Ollama, LM Studio, or llama-server) started with a free/open model.');
  }
  if (groupId === 'creative_apps_lton') {
    prereqs.push('Separate backup copy of any LTON or original artwork files before launching creative apps.');
  }
  if (groupId === 'pipelines_deployment_delivery' && item.id.includes('deploy')) {
    prereqs.push('Dedicated staging target and explicit authorization prior to any publish action.');
  }
  if (prereqs.length === 0) {
    prereqs.push('TriCode Studio open in a modern browser with non-secret settings backed up.');
  }
  return prereqs;
}

function buildSafetyPrecautions(item: VerificationRegistryItem, groupId: VerificationGroupId): string[] {
  const notes = ['Never paste, screenshot, or share plaintext API keys, Bridge tokens, or passwords.'];
  if (groupId === 'creative_apps_lton') {
    notes.push('Operate strictly on disposable test copies; do not overwrite master .blend or original artwork.');
  }
  if (groupId === 'windows_gui_desktop' || groupId === 'windows_bridge_toolchain') {
    notes.push('Do not approve UAC/credential prompts automatically; keep coordinate fallback opt-in only.');
  }
  if (groupId === 'pipelines_deployment_delivery') {
    notes.push('Target staging only unless production publishing is explicitly authorized.');
  }
  if (groupId === 'free_only_local_ai' || item.id.includes('free_only') || item.id.includes('zero_cost')) {
    notes.push('Verify Free-Only mode stays enabled so no credit-card or paid endpoints are called.');
  }
  return notes;
}

export function enrichVerificationItem(
  item: VerificationRegistryItem,
  session?: VerificationSequenceSession
): EnrichedVerificationItem {
  const meta = getExplicitCheckMetadata(item);
  const group = VERIFICATION_GROUPS.find((g) => g.id === meta.groupId)!;
  const rec = session?.results[item.id];
  const isBaselineReported = item.status === 'reported_passed' || item.status === 'verified';

  return {
    ...item,
    evidenceRefs: item.evidenceRefs ? [...item.evidenceRefs] : undefined,
    groupId: meta.groupId,
    groupLabel: group.label,
    objective: item.title,
    prerequisites: buildPrerequisites(item, meta.groupId),
    requiredTarget: getTargetLabel(item.verificationLayer),
    procedure: [
      `Confirm prerequisites on target environment (${getTargetLabel(item.verificationLayer)}).`,
      item.detail,
      'Capture sanitized evidence (status output, screenshot without secrets, or exported hash) before recording a session outcome.',
    ],
    expectedResult:
      item.status === 'reported_passed'
        ? 'Previously reported passed by user; re-confirm only if environment changed.'
        : 'Real operation completes cleanly with honest status, accurate served identity, and zero leaked secrets.',
    safetyPrecautions: buildSafetyPrecautions(item, meta.groupId),
    evidenceToCapture: [
      'Timestamped pass/fail note',
      item.verificationLayer === 'browser_ui'
        ? 'Viewport screenshot (no secrets visible)'
        : 'Sanitized output snippet or artifact checksum',
    ],
    requiresManualAuthorization: meta.requiresManualAuthorization,
    automationEligibility: meta.eligibility,
    classificationReason: meta.classificationReason,
    baselineStatus: item.status,
    sessionStatus: rec ? rec.sessionStatus : null,
    evidenceNote: rec ? rec.evidenceNote : null,
    verifiedAt: rec ? rec.verifiedAt : null,
    artifactChecksum: rec ? rec.artifactChecksum : null,
    executionMethod: rec
      ? rec.executionMethod
      : isBaselineReported
      ? 'baseline_reported'
      : 'unexecuted',
  };
}

export function groupVerificationRegistry(
  registry: readonly VerificationRegistryItem[],
  session?: VerificationSequenceSession
): GroupedVerificationSection[] {
  const enriched = registry.map((item) => enrichVerificationItem(item, session));
  return VERIFICATION_GROUPS.map((group) => {
    const items = enriched.filter((i) => i.groupId === group.id);
    return {
      group,
      items,
      totalCount: items.length,
      pendingCount: items.filter((i) => i.baselineStatus === 'pending' || i.baselineStatus === 'deferred').length,
      passedCount: items.filter((i) => i.baselineStatus === 'reported_passed' || i.baselineStatus === 'verified').length,
    };
  });
}

// ---------------------------------------------------------------------------
// Interactive Verification Sequencer & Isolated Session Overlay
// ---------------------------------------------------------------------------

export type SequenceActionState =
  | 'queued'
  | 'awaiting_authorization'
  | 'authorized_pending'
  | 'skipped_manual'
  | 'passed_session'
  | 'failed_session';

export interface VerificationSessionRecord {
  checkId: string;
  baselineStatus: VerificationStatus;
  sessionStatus: 'passed' | 'failed' | 'skipped';
  evidenceNote: string | null;
  verifiedAt: string;
  artifactChecksum: string | null;
  executionMethod: VerificationExecutionMethod;
  manualAuthorizedAt: string | null;
}

export interface SequencePlanStep {
  itemId: string;
  phase: VerificationRegistryItem['phase'];
  groupId: VerificationGroupId;
  groupLabel: string;
  title: string;
  eligibility: VerificationEligibility;
  requiresManualAuthorization: boolean;
  classificationReason: string;
  baselineStatus: VerificationStatus;
  actionState: SequenceActionState;
  note: string;
}

export interface VerificationSequenceSession {
  sessionId: string;
  createdAt: string;
  updatedAt: string;
  started: boolean;
  mode: 'non_destructive_dry_run' | 'interactive_session';
  persistentRegistryMutated: false;
  authorizedIds: Record<string, string>;
  steps: SequencePlanStep[];
  results: Record<string, VerificationSessionRecord>;
}

export interface SafeStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): SafeStorageLike | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Returns the exact eligibility counts for a sequence plan.
 * Derived directly from `step.eligibility` so KPI cards and step badges always agree.
 */
export function computeSequenceEligibilityCounts(steps: readonly SequencePlanStep[]): {
  total: number;
  safeReadOnly: number;
  interactiveGuided: number;
  manualAuthorizedOnly: number;
  passedSession: number;
  failedSession: number;
  skippedSession: number;
  authorizedPending: number;
} {
  let safeReadOnly = 0;
  let interactiveGuided = 0;
  let manualAuthorizedOnly = 0;
  let passedSession = 0;
  let failedSession = 0;
  let skippedSession = 0;
  let authorizedPending = 0;

  for (const step of steps) {
    if (step.eligibility === 'safe_read_only') safeReadOnly += 1;
    else if (step.eligibility === 'interactive_guided') interactiveGuided += 1;
    else manualAuthorizedOnly += 1;

    if (step.actionState === 'passed_session') passedSession += 1;
    else if (step.actionState === 'failed_session') failedSession += 1;
    else if (step.actionState === 'skipped_manual') skippedSession += 1;
    else if (step.actionState === 'authorized_pending') authorizedPending += 1;
  }

  return {
    total: steps.length,
    safeReadOnly,
    interactiveGuided,
    manualAuthorizedOnly,
    passedSession,
    failedSession,
    skippedSession,
    authorizedPending,
  };
}

export function buildVerificationSequencePlan(
  registry: readonly VerificationRegistryItem[]
): VerificationSequenceSession {
  const now = new Date().toISOString();
  const groups = groupVerificationRegistry(registry);
  const steps: SequencePlanStep[] = [];

  for (const section of groups) {
    for (const item of section.items) {
      if (item.status === 'reported_passed' || item.status === 'verified') {
        continue;
      }
      steps.push({
        itemId: item.id,
        phase: item.phase,
        groupId: item.groupId,
        groupLabel: item.groupLabel,
        title: item.title,
        eligibility: item.automationEligibility,
        requiresManualAuthorization: item.requiresManualAuthorization,
        classificationReason: item.classificationReason,
        baselineStatus: item.status,
        actionState: item.requiresManualAuthorization ? 'awaiting_authorization' : 'queued',
        note: item.classificationReason,
      });
    }
  }

  return {
    sessionId: `vseq_${Date.now().toString(36)}`,
    createdAt: now,
    updatedAt: now,
    started: false,
    mode: 'non_destructive_dry_run',
    persistentRegistryMutated: false,
    authorizedIds: {},
    steps,
    results: {},
  };
}

export function startVerificationSession(
  session: VerificationSequenceSession
): VerificationSequenceSession {
  return {
    ...session,
    started: true,
    mode: 'interactive_session',
    updatedAt: new Date().toISOString(),
    persistentRegistryMutated: false,
  };
}

/**
 * Records explicit user authorization for a manual_authorized_only check.
 * Does NOT mark the check passed, executed, or verified.
 */
export function authorizeManualCheck(
  session: VerificationSequenceSession,
  itemId: string
): VerificationSequenceSession {
  const target = session.steps.find((s) => s.itemId === itemId);
  if (!target) {
    throw new Error(`Unknown sequence itemId: ${itemId}`);
  }
  const now = new Date().toISOString();
  const nextAuthorizedIds = { ...session.authorizedIds, [itemId]: now };
  const nextSteps = session.steps.map((s) => {
    if (s.itemId !== itemId) return s;
    if (s.itemId in session.results) return s;
    return {
      ...s,
      actionState: 'authorized_pending' as const,
      note: 'Manually authorized — execute check externally and record real evidence below.',
    };
  });
  return {
    ...session,
    started: true,
    mode: 'interactive_session',
    updatedAt: now,
    persistentRegistryMutated: false,
    authorizedIds: nextAuthorizedIds,
    steps: nextSteps,
  };
}

export function prepareNextEligibleCheck(
  session: VerificationSequenceSession,
  opts?: { allowAuthorized?: boolean }
): SequencePlanStep | null {
  for (const step of session.steps) {
    if (step.itemId in session.results) continue;
    if (step.requiresManualAuthorization && !opts?.allowAuthorized && !(step.itemId in session.authorizedIds)) {
      continue;
    }
    return step;
  }
  return null;
}

export function recordSequenceCheckResult(
  session: VerificationSequenceSession,
  itemId: string,
  outcome: 'passed' | 'failed' | 'skipped',
  evidenceNote: string,
  opts?: { artifactChecksum?: string | null }
): VerificationSequenceSession {
  const target = session.steps.find((s) => s.itemId === itemId);
  if (!target) {
    throw new Error(`Unknown sequence itemId: ${itemId}`);
  }
  if (target.baselineStatus === 'reported_passed' || target.baselineStatus === 'verified') {
    throw new Error(`Cannot overwrite baseline ${target.baselineStatus} check: ${itemId}`);
  }

  // Enforce manual authorization gate before recording Passed or Failed
  if (
    (outcome === 'passed' || outcome === 'failed') &&
    target.requiresManualAuthorization &&
    !(itemId in session.authorizedIds)
  ) {
    throw new Error(`Manual authorization is required before recording outcome for ${itemId}.`);
  }

  const sanitizedNote = redactSecrets((evidenceNote || '').trim()).slice(0, 500);

  // Passed/Failed ALWAYS require non-empty sanitized evidence
  if ((outcome === 'passed' || outcome === 'failed') && sanitizedNote.length === 0) {
    throw new Error('A non-empty evidence note is required before recording Passed or Failed.');
  }

  const rawChecksum = (opts?.artifactChecksum || '').trim();
  const safeChecksum = rawChecksum ? redactSecrets(rawChecksum).slice(0, 128) : null;
  const now = new Date().toISOString();

  const executionMethod: VerificationExecutionMethod =
    outcome === 'skipped'
      ? 'skipped_manual'
      : target.requiresManualAuthorization
      ? 'manual_authorized'
      : 'guided_manual';

  const record: VerificationSessionRecord = {
    checkId: itemId,
    baselineStatus: target.baselineStatus,
    sessionStatus: outcome,
    evidenceNote: sanitizedNote.length > 0 ? sanitizedNote : null,
    verifiedAt: now,
    artifactChecksum: safeChecksum,
    executionMethod,
    manualAuthorizedAt: session.authorizedIds[itemId] || null,
  };

  const nextSteps = session.steps.map((s) =>
    s.itemId === itemId
      ? {
          ...s,
          actionState:
            outcome === 'passed'
              ? ('passed_session' as const)
              : outcome === 'failed'
              ? ('failed_session' as const)
              : ('skipped_manual' as const),
          note:
            sanitizedNote.length > 0
              ? sanitizedNote
              : outcome === 'skipped'
              ? 'Skipped in this session (no evidence recorded).'
              : s.note,
        }
      : s
  );

  return {
    ...session,
    started: true,
    mode: 'interactive_session',
    updatedAt: now,
    persistentRegistryMutated: false,
    steps: nextSteps,
    results: {
      ...session.results,
      [itemId]: record,
    },
  };
}

export function resetVerificationSessionDraft(
  registry: readonly VerificationRegistryItem[],
  storage?: SafeStorageLike | null
): VerificationSequenceSession {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (store) {
    try {
      store.removeItem(VERIFICATION_SESSION_STORAGE_KEY);
    } catch {
      // Ignore storage access errors.
    }
  }
  return buildVerificationSequencePlan(registry);
}

export function saveVerificationSessionDraft(
  session: VerificationSequenceSession,
  storage?: SafeStorageLike | null
): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    // Store ONLY sanitized draft overlay state (never credentials, tokens, or baseline mutation)
    const payload = {
      schema: 'tricode.verification-session/v1',
      sessionId: session.sessionId,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      started: session.started,
      mode: session.mode,
      authorizedIds: session.authorizedIds,
      results: Object.fromEntries(
        Object.entries(session.results).map(([k, v]) => [
          k,
          {
            ...v,
            evidenceNote: v.evidenceNote ? redactSecrets(v.evidenceNote).slice(0, 500) : null,
            artifactChecksum: v.artifactChecksum ? redactSecrets(v.artifactChecksum).slice(0, 128) : null,
          },
        ])
      ),
    };
    store.setItem(VERIFICATION_SESSION_STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function loadVerificationSessionDraft(
  registry: readonly VerificationRegistryItem[],
  storage?: SafeStorageLike | null
): VerificationSequenceSession {
  const fresh = buildVerificationSequencePlan(registry);
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return fresh;

  try {
    const raw = store.getItem(VERIFICATION_SESSION_STORAGE_KEY);
    if (!raw) return fresh;
    const parsed = JSON.parse(raw) as Partial<{
      sessionId: string;
      createdAt: string;
      updatedAt: string;
      started: boolean;
      mode: 'non_destructive_dry_run' | 'interactive_session';
      authorizedIds: Record<string, string>;
      results: Record<string, VerificationSessionRecord>;
    }>;

    const validIds = new Set(fresh.steps.map((s) => s.itemId));
    const authorizedIds: Record<string, string> = {};
    if (parsed.authorizedIds && typeof parsed.authorizedIds === 'object') {
      for (const [id, ts] of Object.entries(parsed.authorizedIds)) {
        if (validIds.has(id) && typeof ts === 'string') {
          authorizedIds[id] = ts;
        }
      }
    }

    const results: Record<string, VerificationSessionRecord> = {};
    if (parsed.results && typeof parsed.results === 'object') {
      for (const [id, rec] of Object.entries(parsed.results)) {
        if (!validIds.has(id) || !rec || typeof rec !== 'object') continue;
        if (!['passed', 'failed', 'skipped'].includes(rec.sessionStatus)) continue;
        const step = fresh.steps.find((s) => s.itemId === id)!;
        results[id] = {
          checkId: id,
          baselineStatus: step.baselineStatus, // Always anchor to live baseline
          sessionStatus: rec.sessionStatus,
          evidenceNote: rec.evidenceNote ? redactSecrets(String(rec.evidenceNote)).slice(0, 500) : null,
          verifiedAt: typeof rec.verifiedAt === 'string' ? rec.verifiedAt : fresh.createdAt,
          artifactChecksum: rec.artifactChecksum
            ? redactSecrets(String(rec.artifactChecksum)).slice(0, 128)
            : null,
          executionMethod:
            rec.sessionStatus === 'skipped'
              ? 'skipped_manual'
              : step.requiresManualAuthorization
              ? 'manual_authorized'
              : 'guided_manual',
          manualAuthorizedAt: typeof rec.manualAuthorizedAt === 'string' ? rec.manualAuthorizedAt : authorizedIds[id] || null,
        };
      }
    }

    const steps = fresh.steps.map((s) => {
      const rec = results[s.itemId];
      if (rec) {
        return {
          ...s,
          actionState:
            rec.sessionStatus === 'passed'
              ? ('passed_session' as const)
              : rec.sessionStatus === 'failed'
              ? ('failed_session' as const)
              : ('skipped_manual' as const),
          note:
            rec.evidenceNote ||
            (rec.sessionStatus === 'skipped'
              ? 'Skipped in this session (no evidence recorded).'
              : s.note),
        };
      }
      if (s.itemId in authorizedIds) {
        return {
          ...s,
          actionState: 'authorized_pending' as const,
          note: 'Manually authorized — execute check externally and record real evidence below.',
        };
      }
      return s;
    });

    return {
      sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : fresh.sessionId,
      createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : fresh.createdAt,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : fresh.updatedAt,
      started: Boolean(parsed.started),
      mode: parsed.mode === 'interactive_session' ? 'interactive_session' : 'non_destructive_dry_run',
      persistentRegistryMutated: false,
      authorizedIds,
      steps,
      results,
    };
  } catch {
    return fresh;
  }
}

// ---------------------------------------------------------------------------
// Exportable Final Verification Package (MD / JSON / XSS-Safe HTML / Manifest)
// ---------------------------------------------------------------------------

export function buildVerificationPackagePayload(params: {
  registry: readonly VerificationRegistryItem[];
  integrationMatrix: IntegrationMatrixRow[];
  policySummary: PolicyAuditSummary;
  bridgeVersion?: string;
  session?: VerificationSequenceSession;
}): VerificationPackagePayload {
  const enriched = params.registry.map((item) => enrichVerificationItem(item, params.session));
  const groups = groupVerificationRegistry(params.registry, params.session);
  const pendingChecks = enriched.filter((i) => i.baselineStatus === 'pending' || i.baselineStatus === 'deferred').length;
  const reportedPassedChecks = enriched.filter((i) => i.baselineStatus === 'reported_passed').length;
  const verifiedChecks = enriched.filter((i) => i.baselineStatus === 'verified').length;

  const sessionRecords = Object.values(params.session?.results || {});
  const sessionRecordedCounts = {
    passed: sessionRecords.filter((r) => r.sessionStatus === 'passed').length,
    failed: sessionRecords.filter((r) => r.sessionStatus === 'failed').length,
    skipped: sessionRecords.filter((r) => r.sessionStatus === 'skipped').length,
    authorized: Object.keys(params.session?.authorizedIds || {}).length,
  };

  return {
    generatedAt: new Date().toISOString(),
    appName: 'TriCode Studio',
    bridgeVersion: params.bridgeVersion || '3.3.0',
    totalChecks: enriched.length,
    pendingChecks,
    reportedPassedChecks,
    verifiedChecks,
    sessionRecordedCounts,
    manualSessionNote:
      'Baseline statuses from FINAL_VERIFICATION_REGISTRY remain immutable. Session outcomes are stored separately in an isolated localStorage overlay and never overwrite historical or baseline statuses.',
    groups,
    integrationMatrix: params.integrationMatrix,
    policySummary: params.policySummary,
    items: enriched,
  };
}

export function escapeHtml(input: string): string {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function statusDisplay(status: VerificationStatus): string {
  return status.replace(/_/g, ' ');
}

export function exportVerificationMarkdown(payload: VerificationPackagePayload): string {
  const lines: string[] = [
    `# ${payload.appName} — Final Verification Package`,
    '',
    `- **Generated**: ${payload.generatedAt}`,
    `- **Companion Bridge Target**: v${payload.bridgeVersion}`,
    `- **Baseline Checks**: ${payload.totalChecks} (${payload.pendingChecks} pending, ${payload.reportedPassedChecks} reported passed, ${payload.verifiedChecks} verified)`,
    `- **Session Draft Outcomes**: ${payload.sessionRecordedCounts.passed} passed, ${payload.sessionRecordedCounts.failed} failed, ${payload.sessionRecordedCounts.skipped} skipped (${payload.sessionRecordedCounts.authorized} manually authorized)`,
    `- **Free-Only Default**: ${payload.policySummary.freeOnlyDefaultEnforced ? 'Enforced' : 'Not enforced'}`,
    `- **Zero Silent Paid Fallback**: ${payload.policySummary.noSilentPaidFallback ? 'Yes' : 'No'}`,
    '',
    `> ${payload.manualSessionNote}`,
    '',
    '## Cross-Phase Integration Matrix',
    '',
    '| Component | Phase | Impl | Config | Connection | Layer | Known Limitations |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];

  for (const row of payload.integrationMatrix) {
    lines.push(
      `| ${row.component} | ${row.phase} | ${row.implementationStatus} | ${row.configurationStatus} | ${row.connectionStatus} | ${row.verificationLayer} | ${row.knownLimitations} |`
    );
  }

  lines.push('', '## Safeguards & Backup Guidance', '');
  for (const tip of payload.policySummary.backupGuidance) {
    lines.push(`- ${tip}`);
  }

  lines.push('', '## 12-Group Final Verification Checklist', '');
  for (const section of payload.groups) {
    lines.push(
      `### ${section.group.order}. ${section.group.label} (${section.totalCount} total · ${section.pendingCount} pending · ${section.passedCount} baseline passed)`
    );
    lines.push(`_${section.group.description}_`, '');
    for (const item of section.items) {
      const box = item.baselineStatus === 'reported_passed' || item.baselineStatus === 'verified' ? 'x' : ' ';
      lines.push(
        `- [${box}] **${item.phase} · ${item.title}** (\`${item.id}\`, baseline: \`${statusDisplay(item.baselineStatus)}\`, session: \`${item.sessionStatus ?? 'none'}\`, method: \`${item.executionMethod}\`, eligibility: \`${item.automationEligibility}\`)`
      );
      lines.push(`  - ${redactSecrets(item.detail)}`);
      if (item.evidenceNote) {
        lines.push(`  - Session Evidence (${item.verifiedAt ?? 'n/a'}): ${redactSecrets(item.evidenceNote)}`);
      }
      if (item.artifactChecksum) {
        lines.push(`  - Artifact Checksum: \`${redactSecrets(item.artifactChecksum)}\``);
      }
      lines.push(`  - Prerequisites: ${item.prerequisites.join(' ')}`);
      lines.push(`  - Expected: ${item.expectedResult}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export function exportVerificationJson(payload: VerificationPackagePayload): string {
  return JSON.stringify(payload, null, 2);
}

export function exportEvidenceManifestJson(payload: VerificationPackagePayload): string {
  const manifest = {
    schema: 'tricode.final-verification.evidence-manifest/v1',
    generatedAt: payload.generatedAt,
    bridgeVersion: payload.bridgeVersion,
    counts: {
      total: payload.totalChecks,
      pending: payload.pendingChecks,
      reportedPassed: payload.reportedPassedChecks,
      verified: payload.verifiedChecks,
      sessionPassed: payload.sessionRecordedCounts.passed,
      sessionFailed: payload.sessionRecordedCounts.failed,
      sessionSkipped: payload.sessionRecordedCounts.skipped,
      manuallyAuthorized: payload.sessionRecordedCounts.authorized,
    },
    entries: payload.items.map((item) => ({
      id: item.id,
      phase: item.phase,
      groupId: item.groupId,
      baselineStatus: item.baselineStatus,
      sessionStatus: item.sessionStatus,
      executionMethod: item.executionMethod,
      verificationLayer: item.verificationLayer,
      automationEligibility: item.automationEligibility,
      requiresManualAuthorization: item.requiresManualAuthorization,
      evidenceRequired: item.evidenceToCapture,
      existingEvidenceRefs: item.evidenceRefs || [],
      evidenceNote: item.evidenceNote,
      verifiedAt: item.verifiedAt,
      artifactSha256: item.artifactChecksum,
    })),
  };
  return JSON.stringify(manifest, null, 2);
}

export function exportVerificationHtml(payload: VerificationPackagePayload): string {
  const matrixRows = payload.integrationMatrix
    .map(
      (r) => `<tr>
        <td>${escapeHtml(r.component)}</td>
        <td>${escapeHtml(r.phase)}</td>
        <td>${escapeHtml(r.implementationStatus)}</td>
        <td>${escapeHtml(r.configurationStatus)}</td>
        <td>${escapeHtml(r.connectionStatus)}</td>
        <td>${escapeHtml(r.knownLimitations)}</td>
      </tr>`
    )
    .join('\n');

  const groupBlocks = payload.groups
    .map((sec) => {
      const itemsHtml = sec.items
        .map((item) => {
          const isPassed = item.baselineStatus === 'reported_passed' || item.baselineStatus === 'verified';
          return `<article class="item ${isPassed ? 'passed' : 'pending'}">
            <div class="item-head">
              <strong>${escapeHtml(item.phase)}: ${escapeHtml(item.title)}</strong>
              <span class="badge">baseline: ${escapeHtml(statusDisplay(item.baselineStatus))} · session: ${escapeHtml(item.sessionStatus ?? 'none')}</span>
            </div>
            <p class="detail">${escapeHtml(redactSecrets(item.detail))}</p>
            <p class="meta">ID: <code>${escapeHtml(item.id)}</code> · Eligibility: <code>${escapeHtml(item.automationEligibility)}</code> · Method: <code>${escapeHtml(item.executionMethod)}</code></p>
            ${
              item.evidenceNote
                ? `<p class="meta">Session Evidence (${escapeHtml(item.verifiedAt ?? 'n/a')}): ${escapeHtml(redactSecrets(item.evidenceNote))}</p>`
                : ''
            }
            ${
              item.artifactChecksum
                ? `<p class="meta">Checksum: <code>${escapeHtml(redactSecrets(item.artifactChecksum))}</code></p>`
                : ''
            }
            <p class="meta">Expected: ${escapeHtml(item.expectedResult)}</p>
          </article>`;
        })
        .join('\n');

      return `<section class="group">
        <h2>${sec.group.order}. ${escapeHtml(sec.group.label)} (${sec.totalCount} total · ${sec.pendingCount} pending)</h2>
        <p class="desc">${escapeHtml(sec.group.description)}</p>
        ${itemsHtml}
      </section>`;
    })
    .join('\n');

  const backupItems = payload.policySummary.backupGuidance
    .map((tip) => `<li>${escapeHtml(tip)}</li>`)
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(payload.appName)} — Final Verification Report</title>
<style>
  body { font-family: system-ui, -apple-system, sans-serif; background: #0c0d12; color: #e4e4e7; margin: 0; padding: 24px; line-height: 1.5; }
  h1, h2 { color: #f4f4f5; margin: 0 0 8px; }
  .summary { background: #14161e; border: 1px solid #27272a; border-radius: 8px; padding: 16px; margin-bottom: 20px; }
  .stats { display: flex; flex-wrap: wrap; gap: 16px; font-family: monospace; font-size: 13px; margin-top: 8px; }
  table { width: 100%; border-collapse: collapse; margin: 12px 0 24px; font-size: 12px; }
  th, td { border: 1px solid #27272a; padding: 8px; text-align: left; }
  th { background: #181a24; }
  .group { margin-bottom: 24px; }
  .desc { color: #a1a1aa; font-size: 13px; margin: 0 0 10px; }
  .item { background: #12141b; border: 1px solid #27272a; border-radius: 6px; padding: 10px 12px; margin-bottom: 8px; }
  .item.passed { border-color: #10b98166; }
  .item.pending { border-color: #f59e0b44; }
  .item-head { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; flex-wrap: wrap; }
  .badge { font-family: monospace; font-size: 11px; padding: 2px 6px; border-radius: 4px; background: #27272a; }
  .detail { margin: 6px 0; font-size: 13px; color: #d4d4d8; }
  .meta { margin: 4px 0 0; font-size: 11px; color: #a1a1aa; }
  code { font-family: monospace; background: #1f222d; padding: 1px 4px; border-radius: 3px; }
  ul { padding-left: 20px; font-size: 13px; color: #d4d4d8; }
</style>
</head>
<body>
  <header class="summary">
    <h1>${escapeHtml(payload.appName)} — Final Verification Report</h1>
    <p>${escapeHtml(payload.manualSessionNote)}</p>
    <div class="stats">
      <span>Generated: ${escapeHtml(payload.generatedAt)}</span>
      <span>Bridge: v${escapeHtml(payload.bridgeVersion)}</span>
      <span>Baseline Total: ${payload.totalChecks}</span>
      <span>Baseline Pending: ${payload.pendingChecks}</span>
      <span>Reported Passed: ${payload.reportedPassedChecks}</span>
      <span>Session Passed: ${payload.sessionRecordedCounts.passed}</span>
      <span>Session Failed: ${payload.sessionRecordedCounts.failed}</span>
      <span>Session Skipped: ${payload.sessionRecordedCounts.skipped}</span>
    </div>
  </header>

  <section>
    <h2>Cross-Phase Integration Completeness Matrix</h2>
    <table>
      <thead><tr><th>Component</th><th>Phase</th><th>Impl</th><th>Config</th><th>Connection</th><th>Known Limitations</th></tr></thead>
      <tbody>${matrixRows}</tbody>
    </table>
  </section>

  <section class="summary">
    <h2>Safeguards &amp; Backup Guidance</h2>
    <ul>${backupItems}</ul>
  </section>

  ${groupBlocks}
</body>
</html>`;
}
