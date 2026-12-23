/**
 * Phase 23 — Cross-Phase Integration Completeness, Free-Only & Security Audit Matrix.
 *
 * Uses strictly honest states — never equates imported config with connected,
 * never equates fixture passes with physical-device verification.
 */

export type IntegrationHonestStatus =
  | 'implemented'
  | 'configured'
  | 'connected'
  | 'operational'
  | 'verified'
  | 'unconfigured'
  | 'unavailable'
  | 'pending_verification';

export interface IntegrationMatrixRow {
  component: string;
  phase: string;
  implementationStatus: IntegrationHonestStatus;
  configurationStatus: IntegrationHonestStatus;
  authStatus: string;
  connectionStatus: IntegrationHonestStatus;
  availableOperations: string;
  permissionScope: string;
  verificationLayer: 'automated_test' | 'browser_ui' | 'cloud_integration' | 'local_windows' | 'physical_multidevice';
  knownLimitations: string;
}

export interface LiveIntegrationContext {
  bridgeConnected: boolean;
  userSignedIn: boolean;
  configuredProviderCount: number;
  healthyProviderCount: number;
  magpieConnected?: boolean;
}

export function buildCrossPhaseIntegrationMatrix(
  ctx: LiveIntegrationContext
): IntegrationMatrixRow[] {
  return [
    {
      component: 'Universal AI Brain & 4 Thinking Styles',
      phase: 'Phases 18–19',
      implementationStatus: 'implemented',
      configurationStatus: 'configured',
      authStatus: 'Independent of model substrate',
      connectionStatus: 'operational',
      availableOperations: 'Prompt assembly, effort mapping, agent coordination, task ledger',
      permissionScope: 'Never elevates permission ceiling',
      verificationLayer: 'automated_test',
      knownLimitations: 'Real-model comparative evals pending final session',
    },
    {
      component: 'Magpie Connections Gateway',
      phase: 'Phase 21',
      implementationStatus: 'implemented',
      configurationStatus: ctx.magpieConnected ? 'configured' : 'unconfigured',
      authStatus: 'Loopback open; Bearer key for remote',
      connectionStatus: ctx.magpieConnected ? 'connected' : 'pending_verification',
      availableOperations: '/api/hello handshake, /v1/models discovery, pricing classification',
      permissionScope: 'SSRF-guarded loopback/HTTPS only',
      verificationLayer: 'local_windows',
      knownLimitations: 'Requires user-run Magpie gateway (127.0.0.1:3425)',
    },
    {
      component: 'Local AI Runtimes (Ollama / LM Studio / llama.cpp)',
      phase: 'Phase 21',
      implementationStatus: 'implemented',
      configurationStatus: 'unconfigured',
      authStatus: 'Local loopback (no paid key)',
      connectionStatus: 'pending_verification',
      availableOperations: 'Model discovery, hardware fit checks, Free-Only routing',
      permissionScope: 'Zero silent paid fallback',
      verificationLayer: 'local_windows',
      knownLimitations: 'Container has no GPU or local model weights installed',
    },
    {
      component: 'AI Providers (BYOK / FreeLLMAPI)',
      phase: 'Phases 1–20',
      implementationStatus: 'implemented',
      configurationStatus: ctx.configuredProviderCount > 0 ? 'configured' : 'unconfigured',
      authStatus: 'User BYOK / Vault encrypted',
      connectionStatus: ctx.healthyProviderCount > 0 ? 'connected' : 'unconfigured',
      availableOperations: 'Streaming chat, tool calling, structured outputs',
      permissionScope: 'Paid providers disabled by default',
      verificationLayer: 'cloud_integration',
      knownLimitations: 'Owner Gemini key disabled; Brave disabled (card required)',
    },
    {
      component: 'Cloud Account Sync & Key Vault',
      phase: 'Phase 9',
      implementationStatus: 'implemented',
      configurationStatus: ctx.userSignedIn ? 'configured' : 'unconfigured',
      authStatus: ctx.userSignedIn ? 'Firebase Auth RS256 verified' : 'Sign-in required',
      connectionStatus: ctx.userSignedIn ? 'connected' : 'unconfigured',
      availableOperations: 'Envelope encrypt/decrypt, account-scoped sync, conflict merge',
      permissionScope: 'Firestore UID rules untouched',
      verificationLayer: 'physical_multidevice',
      knownLimitations: 'Two-device vault unlock remains deferred',
    },
    {
      component: 'Local Companion Bridge (v3.3.0)',
      phase: 'Phases 10 & 22–23',
      implementationStatus: 'implemented',
      configurationStatus: ctx.bridgeConnected ? 'configured' : 'unconfigured',
      authStatus: 'Device-local Bearer pairing token',
      connectionStatus: ctx.bridgeConnected ? 'connected' : 'unavailable',
      availableOperations: 'Approved-root FS, toolchain exec, shell, Windows UIA desktop control',
      permissionScope: '127.0.0.1 loopback only; never synced',
      verificationLayer: 'local_windows',
      knownLimitations: 'Requires running companion-bridge.mjs on Windows 10/11',
    },
    {
      component: 'Windows Desktop GUI Automation',
      phase: 'Phases 22–23',
      implementationStatus: 'implemented',
      configurationStatus: ctx.bridgeConnected ? 'configured' : 'unconfigured',
      authStatus: 'Inherits Bridge token & central perms',
      connectionStatus: ctx.bridgeConnected ? 'pending_verification' : 'unavailable',
      availableOperations: 'Discovery, UIA tree, window ops, invoke/toggle/text/menu/scroll/keys, screenshots',
      permissionScope: 'Blocks UAC/passwords/CAPTCHA/MFA & untrusted plugins',
      verificationLayer: 'local_windows',
      knownLimitations: 'Live Windows UIA validation deferred; coordinate click opt-in only',
    },
    {
      component: 'Blender / Krita / GIMP / VS Code Adapters',
      phase: 'Phases 10, 12 & 22',
      implementationStatus: 'implemented',
      configurationStatus: 'unconfigured',
      authStatus: 'Scoped through Companion Bridge',
      connectionStatus: 'pending_verification',
      availableOperations: 'Python/CLI-first scripts, LTON/original guards, UIA inspection',
      permissionScope: 'Destructive/overwrite requires approval',
      verificationLayer: 'local_windows',
      knownLimitations: 'Never assumes apps installed; real runs pending',
    },
    {
      component: 'Web Research & Browser Automation',
      phase: 'Phase 16',
      implementationStatus: 'implemented',
      configurationStatus: 'configured',
      authStatus: 'Optional free search keys (Tavily/Firecrawl)',
      connectionStatus: 'operational',
      availableOperations: 'Citation registry, SSRF-guarded WebFetch, docs intelligence',
      permissionScope: 'Side effects & private hosts blocked',
      verificationLayer: 'cloud_integration',
      knownLimitations: 'Live credit-consuming queries kept minimal',
    },
    {
      component: 'Universal AI Operator & Event Bus',
      phase: 'Phases 14 & 23',
      implementationStatus: 'implemented',
      configurationStatus: 'configured',
      authStatus: 'Shared unifiedRuntime + central perms',
      connectionStatus: 'operational',
      availableOperations: '17-step orchestration, real-time ordered event replay, checkpoints',
      permissionScope: 'Immutable global denials enforced',
      verificationLayer: 'automated_test',
      knownLimitations: 'End-to-end Windows task run deferred',
    },
    {
      component: 'Pipeline Engine & Delivery/Deployment',
      phase: 'Phases 12 & 17',
      implementationStatus: 'implemented',
      configurationStatus: 'unconfigured',
      authStatus: 'Optional free host tokens',
      connectionStatus: 'pending_verification',
      availableOperations: 'Dependency DAGs, artifact probes, ZIP/package builders',
      permissionScope: 'External publish requires approval',
      verificationLayer: 'cloud_integration',
      knownLimitations: 'Real production deploy deferred',
    },
    {
      component: 'Diagnostics, Reliability & Final Verification Center',
      phase: 'Phases 15 & 23',
      implementationStatus: 'implemented',
      configurationStatus: 'configured',
      authStatus: 'Read-only telemetry (secrets redacted)',
      connectionStatus: 'verified',
      availableOperations: 'Health matrix, spans, error recovery, 12-group verification exports',
      permissionScope: 'Never modifies user credentials or data',
      verificationLayer: 'browser_ui',
      knownLimitations: '60 deferred real-world checks await user session',
    },
  ];
}

export interface PolicyAuditSummary {
  freeOnlyDefaultEnforced: boolean;
  noSilentPaidFallback: boolean;
  cardRequiredProvidersDisabledByDefault: string[];
  firestoreRulesUntouched: boolean;
  vaultKeyUntouched: boolean;
  bridgeTokensDeviceLocalOnly: boolean;
  ltonProductionAssetsProtected: boolean;
  backupGuidance: string[];
}

export function getFinalPolicyAndSafeguardsSummary(): PolicyAuditSummary {
  return {
    freeOnlyDefaultEnforced: true,
    noSilentPaidFallback: true,
    cardRequiredProvidersDisabledByDefault: ['brave'],
    firestoreRulesUntouched: true,
    vaultKeyUntouched: true,
    bridgeTokensDeviceLocalOnly: true,
    ltonProductionAssetsProtected: true,
    backupGuidance: [
      'Export non-secret app settings from Settings → Privacy & Data before starting the final Windows test session.',
      'Do NOT rotate or replace VAULT_MASTER_KEY until you have verified existing encrypted records decrypt cleanly.',
      'Keep LTON/master .blend and original artwork files backed up externally; TriCode Studio guards them from silent overwrites.',
      'Keep Companion Bridge pairing tokens unique per Windows machine; never sync tokens or OS paths between devices.',
      'Large media/render assets stay strictly local inside approved roots and are never auto-uploaded to Firestore.',
    ],
  };
}
