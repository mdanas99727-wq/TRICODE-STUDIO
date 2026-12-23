/**
 * Phase 23 — Final Verification Center, 12-Group Enrichment,
 * Non-Destructive Automated Verification Sequencer & Export Package.
 *
 * Strictly read-only with respect to the persistent Final Verification Registry:
 * the sequencer tracks session-local draft results ONLY and never marks real-world
 * deferred items as passed without explicit user evidence during the final session.
 */

import { redactSecrets } from '../security.js';
import type { VerificationLayer, VerificationRegistryItem, VerificationStatus } from './types.js';
import type { IntegrationMatrixRow, PolicyAuditSummary } from './integrationAudit.js';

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
  automationEligibility: 'safe_read_only' | 'interactive_guided' | 'manual_authorized_only';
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
  manualSessionNote: string;
  groups: GroupedVerificationSection[];
  integrationMatrix: IntegrationMatrixRow[];
  policySummary: PolicyAuditSummary;
  items: EnrichedVerificationItem[];
}

export function resolveVerificationGroupId(item: VerificationRegistryItem): VerificationGroupId {
  const id = item.id;

  if (id.includes('magpie')) return 'magpie_connections';
  if (id.includes('mcp')) return 'mcp_plugins_skills';
  if (id.includes('lton') || id.includes('blender_gui') || id.includes('krita_gimp')) {
    return 'creative_apps_lton';
  }
  if (
    id.includes('local_runtime') ||
    id.includes('local_inference') ||
    id.includes('hardware_aware') ||
    id.includes('free_only') ||
    id.includes('zero_cost')
  ) {
    return 'free_only_local_ai';
  }
  if (
    id.includes('multidevice') ||
    id.includes('account_sync') ||
    id.includes('cross_device_sync') ||
    id.includes('firestore_sync')
  ) {
    return 'cloud_sync_multidevice';
  }
  if (
    id.includes('windows_app_discovery') ||
    id.includes('windows_uia_live') ||
    id.includes('vscode_interaction') ||
    id.includes('screenshot_visual') ||
    id.includes('gui_permissions')
  ) {
    return 'windows_gui_desktop';
  }
  if (id.includes('windows_tools') || id.includes('uia_full_handlers')) {
    return 'windows_bridge_toolchain';
  }
  if (id.includes('web_') || id.includes('browser_')) {
    return 'web_research_browser';
  }
  if (
    id.includes('pipeline') ||
    id.includes('multi_app_workflow') ||
    id.includes('deploy') ||
    id.includes('artifact_packaging') ||
    id.includes('release_rollback') ||
    id.includes('verification_package_export')
  ) {
    return 'pipelines_deployment_delivery';
  }
  if (item.category === 'vault') return 'security_accounts_vault';
  if (item.category === 'brain') return 'brain_styles_models';
  return 'operator_e2e_reliability';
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

function requiresManualAuth(item: VerificationRegistryItem): boolean {
  const txt = `${item.id} ${item.title} ${item.detail}`.toLowerCase();
  return (
    txt.includes('deploy') ||
    txt.includes('rollback') ||
    txt.includes('vault') ||
    txt.includes('delete') ||
    txt.includes('overwrite') ||
    txt.includes('release') ||
    txt.includes('backup') ||
    txt.includes('benchmark') ||
    txt.includes('paid') ||
    txt.includes('credential')
  );
}

function getAutomationEligibility(
  item: VerificationRegistryItem,
  needsManualAuth: boolean
): EnrichedVerificationItem['automationEligibility'] {
  if (needsManualAuth || item.verificationLayer === 'physical_multidevice') {
    return 'manual_authorized_only';
  }
  if (item.id === 'ver_p23_verification_package_export' || item.verificationLayer === 'automated_test') {
    return 'safe_read_only';
  }
  return 'interactive_guided';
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
  if (groupId === 'free_only_local_ai' || item.id.includes('paid')) {
    notes.push('Verify Free-Only mode stays enabled so no credit-card or paid endpoints are called.');
  }
  return notes;
}

export function enrichVerificationItem(item: VerificationRegistryItem): EnrichedVerificationItem {
  const groupId = resolveVerificationGroupId(item);
  const group = VERIFICATION_GROUPS.find((g) => g.id === groupId)!;
  const manualAuth = requiresManualAuth(item);
  const eligibility = getAutomationEligibility(item, manualAuth);

  return {
    ...item,
    evidenceRefs: item.evidenceRefs ? [...item.evidenceRefs] : undefined,
    groupId,
    groupLabel: group.label,
    objective: item.title,
    prerequisites: buildPrerequisites(item, groupId),
    requiredTarget: getTargetLabel(item.verificationLayer),
    procedure: [
      `Confirm prerequisites on target environment (${getTargetLabel(item.verificationLayer)}).`,
      item.detail,
      'Capture sanitized evidence (status output, screenshot without secrets, or exported hash) before updating status.',
    ],
    expectedResult:
      item.status === 'reported_passed'
        ? 'Previously reported passed by user; re-confirm only if environment changed.'
        : 'Real operation completes cleanly with honest status, accurate served identity, and zero leaked secrets.',
    safetyPrecautions: buildSafetyPrecautions(item, groupId),
    evidenceToCapture: [
      'Timestamped pass/fail note',
      item.verificationLayer === 'browser_ui'
        ? 'Viewport screenshot (no secrets visible)'
        : 'Sanitized output snippet or artifact checksum',
    ],
    requiresManualAuthorization: manualAuth,
    automationEligibility: eligibility,
  };
}

export function groupVerificationRegistry(
  registry: readonly VerificationRegistryItem[]
): GroupedVerificationSection[] {
  const enriched = registry.map(enrichVerificationItem);
  return VERIFICATION_GROUPS.map((group) => {
    const items = enriched.filter((i) => i.groupId === group.id);
    return {
      group,
      items,
      totalCount: items.length,
      pendingCount: items.filter((i) => i.status === 'pending' || i.status === 'deferred').length,
      passedCount: items.filter((i) => i.status === 'reported_passed' || i.status === 'verified').length,
    };
  });
}

// ---------------------------------------------------------------------------
// Non-Destructive Automated Verification Sequencer (Preview / Session-Only)
// ---------------------------------------------------------------------------

export type SequenceActionState =
  | 'queued'
  | 'awaiting_authorization'
  | 'skipped_manual'
  | 'passed_session'
  | 'failed_session';

export interface SequencePlanStep {
  itemId: string;
  phase: VerificationRegistryItem['phase'];
  groupId: VerificationGroupId;
  title: string;
  eligibility: EnrichedVerificationItem['automationEligibility'];
  requiresManualAuthorization: boolean;
  actionState: SequenceActionState;
  note: string;
}

export interface VerificationSequenceSession {
  sessionId: string;
  createdAt: string;
  mode: 'non_destructive_dry_run';
  persistentRegistryMutated: false;
  steps: SequencePlanStep[];
  results: Record<string, { outcome: 'passed' | 'failed' | 'skipped'; evidenceNote: string; recordedAt: string }>;
}

export function buildVerificationSequencePlan(
  registry: readonly VerificationRegistryItem[]
): VerificationSequenceSession {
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
        title: item.title,
        eligibility: item.automationEligibility,
        requiresManualAuthorization: item.requiresManualAuthorization,
        actionState: item.requiresManualAuthorization ? 'awaiting_authorization' : 'queued',
        note: item.requiresManualAuthorization
          ? 'Requires explicit manual authorization before execution (destructive, billing, deploy, or credential-adjacent).'
          : item.automationEligibility === 'safe_read_only'
          ? 'Safe read-only check eligible for guided preview.'
          : 'Interactive real-device step queued for final consolidated verification session.',
      });
    }
  }

  return {
    sessionId: `vseq_${Date.now().toString(36)}`,
    createdAt: new Date().toISOString(),
    mode: 'non_destructive_dry_run',
    persistentRegistryMutated: false,
    steps,
    results: {},
  };
}

export function prepareNextEligibleCheck(
  session: VerificationSequenceSession,
  opts?: { allowAuthorized?: boolean }
): SequencePlanStep | null {
  for (const step of session.steps) {
    if (step.itemId in session.results) continue;
    if (step.requiresManualAuthorization && !opts?.allowAuthorized) {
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
  evidenceNote: string
): VerificationSequenceSession {
  const target = session.steps.find((s) => s.itemId === itemId);
  if (!target) {
    throw new Error(`Unknown sequence itemId: ${itemId}`);
  }
  const safeNote = redactSecrets(evidenceNote).slice(0, 500);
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
          note: safeNote || s.note,
        }
      : s
  );
  return {
    ...session,
    persistentRegistryMutated: false,
    steps: nextSteps,
    results: {
      ...session.results,
      [itemId]: {
        outcome,
        evidenceNote: safeNote,
        recordedAt: new Date().toISOString(),
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Exportable Final Verification Package (MD / JSON / XSS-Safe HTML / Manifest)
// ---------------------------------------------------------------------------

export function buildVerificationPackagePayload(params: {
  registry: readonly VerificationRegistryItem[];
  integrationMatrix: IntegrationMatrixRow[];
  policySummary: PolicyAuditSummary;
  bridgeVersion?: string;
}): VerificationPackagePayload {
  const enriched = params.registry.map(enrichVerificationItem);
  const groups = groupVerificationRegistry(params.registry);
  const pendingChecks = enriched.filter((i) => i.status === 'pending' || i.status === 'deferred').length;
  const reportedPassedChecks = enriched.filter((i) => i.status === 'reported_passed').length;
  const verifiedChecks = enriched.filter((i) => i.status === 'verified').length;

  return {
    generatedAt: new Date().toISOString(),
    appName: 'TriCode Studio',
    bridgeVersion: params.bridgeVersion || '3.3.0',
    totalChecks: enriched.length,
    pendingChecks,
    reportedPassedChecks,
    verifiedChecks,
    manualSessionNote:
      'All real-world, Windows, live-provider, deployment, and multi-device checks remain deferred for one consolidated final verification session. No deferred check was auto-marked passed.',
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
    `- **Total Checks**: ${payload.totalChecks} (${payload.pendingChecks} pending, ${payload.reportedPassedChecks} reported passed, ${payload.verifiedChecks} verified)`,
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
      `### ${section.group.order}. ${section.group.label} (${section.totalCount} total · ${section.pendingCount} pending · ${section.passedCount} passed)`
    );
    lines.push(`_${section.group.description}_`, '');
    for (const item of section.items) {
      const box = item.status === 'reported_passed' || item.status === 'verified' ? 'x' : ' ';
      lines.push(
        `- [${box}] **${item.phase} · ${item.title}** (\`${item.id}\`, status: \`${statusDisplay(item.status)}\`, target: ${item.requiredTarget}${item.requiresManualAuthorization ? ', manual auth required' : ''})`
      );
      lines.push(`  - ${redactSecrets(item.detail)}`);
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
    },
    entries: payload.items.map((item) => ({
      id: item.id,
      phase: item.phase,
      groupId: item.groupId,
      status: item.status,
      verificationLayer: item.verificationLayer,
      requiresManualAuthorization: item.requiresManualAuthorization,
      evidenceRequired: item.evidenceToCapture,
      existingEvidenceRefs: item.evidenceRefs || [],
      verifiedAt: null,
      artifactSha256: null,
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
          const isPassed = item.status === 'reported_passed' || item.status === 'verified';
          return `<article class="item ${isPassed ? 'passed' : 'pending'}">
            <div class="item-head">
              <strong>${escapeHtml(item.phase)}: ${escapeHtml(item.title)}</strong>
              <span class="badge">${escapeHtml(statusDisplay(item.status))}</span>
            </div>
            <p class="detail">${escapeHtml(redactSecrets(item.detail))}</p>
            <p class="meta">ID: <code>${escapeHtml(item.id)}</code> · Target: ${escapeHtml(item.requiredTarget)}${
              item.requiresManualAuthorization ? ' · Manual authorization required' : ''
            }</p>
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
  .item-head { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; }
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
      <span>Total: ${payload.totalChecks}</span>
      <span>Pending: ${payload.pendingChecks}</span>
      <span>Reported Passed: ${payload.reportedPassedChecks}</span>
      <span>Verified: ${payload.verifiedChecks}</span>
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
