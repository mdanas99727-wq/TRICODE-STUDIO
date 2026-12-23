/**
 * Phase 20 — Unified Integration Registry (Free-Only & Per-Account BYOK Policy).
 *
 * Aggregates AI Providers, Web Search, Browser Automation, Deployment/CI-CD,
 * Cloud Sync / Vault, Companion Bridge, and dynamic MCP Servers into ONE
 * authoritative registry consumed identically across Terminal, Automatic CLI,
 * Mission Control, Diagnostics, and Settings.
 *
 * Guarantees:
 *   - Every external search & deployment integration is 100% OPTIONAL.
 *   - Zero API keys configured never breaks TriCode Studio.
 *   - Credit-card-required providers (e.g. Brave Search) are DISABLED by default.
 *   - Explicitly distinguishes Account-Specific BYOK vs Admin-Shared Server keys.
 *   - NEVER marks an integration connected or verified solely because a key exists.
 */

import type { BridgeConfig, McpServerConfig, ProviderConfig, ProviderStatus } from '../../shared/types.js';
import type {
  IntegrationCategory,
  IntegrationConnectionStatus,
  IntegrationUsageStatus,
  IntegrationVerificationSnapshot,
  ServerIntegrationsStatus,
  UnifiedIntegrationRecord,
} from './types.js';

export interface BuildIntegrationRegistryInput {
  providers: ProviderConfig[];
  statuses: Record<string, ProviderStatus>;
  bridge: BridgeConfig;
  mcpServers: McpServerConfig[];
  serverStatus?: ServerIntegrationsStatus | null;
  verifications?: Record<string, IntegrationVerificationSnapshot>;
  firestoreConnected?: boolean | null;
  vaultConfigured?: boolean | null;
  userSignedIn?: boolean;
  /** Provider IDs that have a private encrypted BYOK key saved in the user's Phase 9 Vault (names/booleans only) */
  personalVaultProviders?: Record<string, boolean>;
  /** Provider IDs explicitly opted into even when credit-card-required (defaults empty = free-only) */
  optedInCardProviders?: Record<string, boolean>;
}

function applyVerification(
  base: UnifiedIntegrationRecord,
  snap?: IntegrationVerificationSnapshot
): UnifiedIntegrationRecord {
  if (!snap) return base;
  const usageStatus: IntegrationUsageStatus =
    snap.status === 'verified'
      ? 'verified'
      : snap.status === 'failed'
      ? 'error'
      : snap.status === 'auth_required'
      ? 'auth_required'
      : snap.error && /quota|limit|429|402/i.test(snap.error)
      ? 'quota_exhausted'
      : base.usageStatus;

  return {
    ...base,
    connectionStatus: snap.status,
    authStatus: snap.authStatus,
    usageStatus,
    connected: snap.status === 'connected' || snap.status === 'verified',
    verified: snap.status === 'verified',
    lastCheckedAt: snap.checkedAt,
    lastSuccessfulVerification:
      snap.status === 'connected' || snap.status === 'verified'
        ? snap.checkedAt
        : base.lastSuccessfulVerification,
    lastError: snap.error || base.lastError,
    healthState:
      snap.status === 'verified' || snap.status === 'connected'
        ? 'healthy'
        : snap.status === 'failed'
        ? 'offline'
        : snap.status === 'auth_required'
        ? 'degraded'
        : base.healthState,
    note: snap.detail || base.note,
  };
}

export function buildUnifiedIntegrationRegistry(
  input: BuildIntegrationRegistryInput
): UnifiedIntegrationRecord[] {
  const srv = input.serverStatus;
  const ver = input.verifications || {};
  const personal = input.personalVaultProviders || {};
  const cardOptIns = input.optedInCardProviders || {};
  const sharedUsage = srv?.sharedServerUsage;
  const sharedQuotaText = sharedUsage
    ? `Shared limit: ${sharedUsage.usedToday}/${sharedUsage.dailyLimitPerAccount} today`
    : undefined;
  const records: UnifiedIntegrationRecord[] = [];

  // 1. AI Providers
  for (const p of input.providers) {
    const st = input.statuses[p.id];
    const hasClientKey = Boolean(p.apiKey && p.apiKey.trim());
    const hasServerEnv =
      p.id === 'openai'
        ? Boolean(srv?.envConfigured.openai)
        : p.id === 'claude'
        ? Boolean(srv?.envConfigured.anthropic)
        : p.id === 'freellmapi'
        ? Boolean(srv?.envConfigured.freellmapi)
        : false;
    const isLocalBridgeProvider = p.id === 'ollama' || (p.id === 'claude' && p.authMode === 'claude-cli');
    const configured =
      hasClientKey ||
      hasServerEnv ||
      Boolean(p.id === 'freellmapi' && p.baseUrl) ||
      Boolean(isLocalBridgeProvider && input.bridge.connected);
    const healthy = Boolean(st?.healthy);
    const hasErr = Boolean(st?.error);

    let connectionStatus: IntegrationConnectionStatus = 'unconfigured';
    if (healthy) connectionStatus = 'verified';
    else if (hasErr) connectionStatus = 'failed';
    else if (configured) connectionStatus = 'configured_untested';

    const authStatus =
      p.id === 'ollama'
        ? 'not_required'
        : healthy
        ? 'authenticated'
        : hasErr
        ? 'failed'
        : configured
        ? 'unverified'
        : 'missing_credentials';

    const isFreeLocal = p.id === 'ollama';
    const isGemini = p.id === 'gemini';
    const usageStatus: IntegrationUsageStatus = healthy
      ? 'verified'
      : hasErr
      ? 'error'
      : isFreeLocal
      ? configured
        ? 'ready_free'
        : 'not_configured'
      : hasClientKey
      ? 'ready_byok'
      : hasServerEnv
      ? 'ready_shared'
      : 'not_configured';

    const rec: UnifiedIntegrationRecord = {
      id: `ai:${p.id}`,
      name: p.label,
      provider: p.id,
      category: 'ai_providers',
      version: '1.0',
      authStatus,
      connectionStatus,
      capabilities: [
        'streaming',
        'chat',
        'coding',
        ...(p.id === 'gemini' || p.id === 'claude' || p.id === 'openai' ? ['tools', 'reasoning'] : []),
      ],
      supportedOperations: ['test_connection', 'list_models', 'stream_completion'],
      requiredCredentialNames:
        p.id === 'gemini'
          ? ['x-gemini-api-key (BYOK)']
          : p.id === 'openai'
          ? ['OPENAI_API_KEY']
          : p.id === 'claude'
          ? ['ANTHROPIC_API_KEY']
          : p.id === 'ollama'
          ? []
          : ['FREELLMAPI_BASE_URL'],
      lastSuccessfulVerification: healthy ? st?.checkedAt || Date.now() : undefined,
      lastCheckedAt: st?.checkedAt,
      lastError: st?.error,
      healthState: healthy ? 'healthy' : hasErr ? 'offline' : configured ? 'unknown' : 'offline',
      configScope: isGemini ? 'account' : hasServerEnv ? 'server_env' : isFreeLocal ? 'device_local' : 'account',
      configured,
      connected: healthy,
      verified: healthy,
      isOptional: true,
      pricingTier: isFreeLocal ? 'self_hosted_free' : 'byok_user_account',
      requiresCreditCard: false,
      enabledByDefault: isFreeLocal || isGemini,
      freeQuotaSummary: isFreeLocal
        ? 'Unlimited local inference (runs on your hardware, $0)'
        : isGemini
        ? 'Bring your own Google AI Studio key (free tier available with limits)'
        : p.id === 'freellmapi'
        ? 'Depends on your configured FreeLLMAPI endpoint'
        : 'Bring your own provider API key (billing controlled in your account)',
      credentialOwnership: isFreeLocal
        ? 'device_local'
        : hasServerEnv && !hasClientKey
        ? 'admin_shared_server'
        : 'account_byok',
      apiKeyRequired: !isFreeLocal && p.id !== 'freellmapi',
      usageStatus,
      serverSharedConfigured: hasServerEnv,
      personalVaultConfigured: hasClientKey,
      note: isGemini
        ? 'Strict per-user BYOK; shared platform env key is never substituted.'
        : st?.error
        ? st.error
        : configured && !healthy
        ? 'Configured but not yet verified via live test.'
        : undefined,
    };
    records.push(applyVerification(rec, ver[rec.id]));
  }

  // 2. Web Search Adapters (ALL optional; Brave Search DISABLED by default — requires credit card!)
  const searchDefs: Array<{
    id: string;
    name: string;
    provider: string;
    envFlag: boolean;
    keyName: string;
    docsUrl: string;
    pricingTier: UnifiedIntegrationRecord['pricingTier'];
    requiresCreditCard: boolean;
    enabledByDefault: boolean;
    freeQuotaSummary: string;
  }> = [
    {
      id: 'search:tavily',
      name: 'Tavily Search API',
      provider: 'tavily',
      envFlag: Boolean(srv?.envConfigured.tavily),
      keyName: 'TAVILY_API_KEY',
      docsUrl: 'https://docs.tavily.com/',
      pricingTier: 'free_no_card',
      requiresCreditCard: false,
      enabledByDefault: true,
      freeQuotaSummary: 'Free Researcher plan: 1,000 credits/mo, no credit card (1 credit basic, 2 advanced; 100 req/min).',
    },
    {
      id: 'search:firecrawl',
      name: 'Firecrawl Search',
      provider: 'firecrawl',
      envFlag: Boolean(srv?.envConfigured.firecrawl),
      keyName: 'FIRECRAWL_API_KEY',
      docsUrl: 'https://docs.firecrawl.dev/api-reference/endpoint/search',
      pricingTier: 'free_no_card',
      requiresCreditCard: false,
      enabledByDefault: true,
      freeQuotaSummary: 'Free plan: 1,000 credits/mo, no credit card (2 credits per 10 search results; ~2 concurrent reqs).',
    },
    {
      id: 'search:brave',
      name: 'Brave Search API',
      provider: 'brave',
      envFlag: Boolean(srv?.envConfigured.braveSearch),
      keyName: 'BRAVE_SEARCH_API_KEY',
      docsUrl: 'https://api.search.brave.com/app/documentation',
      pricingTier: 'credit_card_required',
      requiresCreditCard: true,
      enabledByDefault: false,
      freeQuotaSummary: 'Credit card required ($5/mo credit offset ≈1,000 reqs, prepaid/billed beyond). Disabled by default.',
    },
  ];
  for (const s of searchDefs) {
    const hasPersonal = Boolean(personal[s.provider]);
    const isCardDisabled = s.requiresCreditCard && !cardOptIns[s.provider];
    const configured = hasPersonal || s.envFlag;
    const ownership: UnifiedIntegrationRecord['credentialOwnership'] = hasPersonal
      ? 'account_byok'
      : s.envFlag
      ? 'admin_shared_server'
      : 'account_byok';

    const usageStatus: IntegrationUsageStatus = isCardDisabled
      ? 'disabled_requires_card'
      : hasPersonal
      ? 'ready_byok'
      : s.envFlag
      ? sharedUsage && sharedUsage.remainingToday <= 0
        ? 'quota_exhausted'
        : 'ready_shared'
      : 'not_configured';

    const rec: UnifiedIntegrationRecord = {
      id: s.id,
      name: s.name,
      provider: s.provider,
      category: 'web_search',
      version: '1.0',
      authStatus: configured ? 'unverified' : 'missing_credentials',
      connectionStatus: isCardDisabled
        ? 'unavailable'
        : configured
        ? 'configured_untested'
        : 'unconfigured',
      capabilities: ['web_search', 'citation_extraction', 'source_deduplication'],
      supportedOperations: ['search', 'test_connection'],
      requiredCredentialNames: [s.keyName],
      healthState: isCardDisabled ? 'offline' : configured ? 'unknown' : 'offline',
      configScope: hasPersonal ? 'account' : s.envFlag ? 'server_env' : 'account',
      configured,
      connected: false,
      verified: false,
      isOptional: true,
      pricingTier: s.pricingTier,
      requiresCreditCard: s.requiresCreditCard,
      enabledByDefault: s.enabledByDefault,
      freeQuotaSummary: s.freeQuotaSummary,
      credentialOwnership: ownership,
      apiKeyRequired: true,
      usageStatus,
      personalVaultConfigured: hasPersonal,
      serverSharedConfigured: s.envFlag,
      supportsPersonalKeyInput: true,
      docsUrl: s.docsUrl,
      note: isCardDisabled
        ? 'Disabled by default under Free-Only policy (requires a credit card).'
        : hasPersonal
        ? 'Using your private encrypted account key (Phase 9 Vault).'
        : s.envFlag
        ? `Admin-managed shared server key detected.${sharedQuotaText ? ` ${sharedQuotaText}.` : ''} Click Test Connection to verify.`
        : `Optional — add your own free ${s.keyName} in Configure, or leave unconfigured.`,
    };
    records.push(applyVerification(rec, ver[rec.id]));
  }

  // 3. Browser Automation
  const connectedBrowserMcp = input.mcpServers.find(
    (m) => m.trusted && m.enabled && m.status === 'connected' && /playwright|puppeteer|browser|selenium|chrome/i.test(`${m.name} ${m.id}`)
  );
  records.push(
    applyVerification(
      {
        id: 'browser:mcp',
        name: 'MCP Browser Server',
        provider: connectedBrowserMcp?.name || 'mcp-browser',
        category: 'browser_automation',
        version: '1.0',
        authStatus: connectedBrowserMcp ? 'not_required' : 'missing_credentials',
        connectionStatus: connectedBrowserMcp ? 'connected' : 'unconfigured',
        capabilities: ['navigate', 'dom_inspect', 'accessibility', 'click', 'type', 'screenshot'],
        supportedOperations: ['probe_backend', 'session_manage'],
        requiredCredentialNames: [],
        healthState: connectedBrowserMcp ? 'healthy' : 'offline',
        configScope: 'device_local',
        configured: Boolean(connectedBrowserMcp),
        connected: Boolean(connectedBrowserMcp),
        verified: false,
        isOptional: true,
        pricingTier: 'self_hosted_free',
        requiresCreditCard: false,
        enabledByDefault: true,
        freeQuotaSummary: 'Free & local via Playwright/Puppeteer MCP server (no cloud fees).',
        credentialOwnership: 'device_local',
        apiKeyRequired: false,
        usageStatus: connectedBrowserMcp ? 'ready_free' : 'not_configured',
        note: connectedBrowserMcp
          ? `Connected trusted server: ${connectedBrowserMcp.name}`
          : 'Optional — import and trust a local Playwright/Puppeteer MCP server in Extensions.',
      },
      ver['browser:mcp']
    )
  );
  records.push(
    applyVerification(
      {
        id: 'browser:windows_bridge',
        name: 'Windows Bridge Browser Adapter',
        provider: 'companion-bridge',
        category: 'browser_automation',
        version: '1.0',
        authStatus: input.bridge.connected ? 'authenticated' : 'missing_credentials',
        connectionStatus: input.bridge.connected ? 'configured_untested' : 'unavailable',
        capabilities: ['device_local_browser', 'screenshots', 'downloads'],
        supportedOperations: ['probe_backend'],
        requiredCredentialNames: ['BRIDGE_PAIRING_TOKEN'],
        healthState: input.bridge.connected ? 'unknown' : 'offline',
        configScope: 'device_local',
        configured: input.bridge.connected,
        connected: false,
        verified: false,
        isOptional: true,
        pricingTier: 'self_hosted_free',
        requiresCreditCard: false,
        enabledByDefault: true,
        freeQuotaSummary: 'Free device-local bridge (no account or billing required).',
        credentialOwnership: 'device_local',
        apiKeyRequired: false,
        usageStatus: input.bridge.connected ? 'ready_free' : 'not_configured',
        note: input.bridge.connected
          ? 'Bridge connected; local browser session verification required.'
          : 'Optional — connect Windows Companion Bridge to use device-local browser sessions.',
      },
      ver['browser:windows_bridge']
    )
  );
  records.push(
    applyVerification(
      {
        id: 'browser:webfetch',
        name: 'Read-Only WebFetch Inspector',
        provider: 'server-webfetch',
        category: 'browser_automation',
        version: '1.0',
        authStatus: 'not_required',
        connectionStatus: 'connected',
        capabilities: ['page_fetch', 'ssrf_guarded', 'html_extract'],
        supportedOperations: ['fetch_page', 'test_connection'],
        requiredCredentialNames: [],
        healthState: 'healthy',
        configScope: 'server_env',
        configured: true,
        connected: true,
        verified: false,
        isOptional: true,
        pricingTier: 'built_in_free',
        requiresCreditCard: false,
        enabledByDefault: true,
        freeQuotaSummary: 'Built-in free fetcher (no API key, no credit card, rate-limited safely).',
        credentialOwnership: 'none',
        apiKeyRequired: false,
        usageStatus: 'ready_free',
        note: 'Built-in read-only HTML/text fetcher via /api/webfetch (works with 0 keys).',
      },
      ver['browser:webfetch']
    )
  );

  // 4. Deployment & CI/CD Providers (ALL optional, free tiers with no credit card required)
  const deployDefs: Array<{
    id: string;
    name: string;
    provider: string;
    envFlag: boolean;
    cliTool: string;
    cliInstalled: boolean;
    creds: string[];
    caps: string[];
    docsUrl: string;
    freeQuotaSummary: string;
  }> = [
    {
      id: 'deploy:cloudflare_pages',
      name: 'Cloudflare Pages',
      provider: 'cloudflare_pages',
      envFlag: Boolean(srv?.envConfigured.cloudflare),
      cliTool: 'wrangler',
      cliInstalled: Boolean(srv?.cliInstalled.wrangler),
      creds: ['CLOUDFLARE_API_TOKEN'],
      caps: ['auth_check', 'staging_deploy', 'preview_url', 'rollback', 'http_verify'],
      docsUrl: 'https://developers.cloudflare.com/pages/',
      freeQuotaSummary: 'Free, no credit card: unlimited static bandwidth, 500 builds/mo, 100 projects; Functions 100k req/day.',
    },
    {
      id: 'deploy:vercel',
      name: 'Vercel (Hobby)',
      provider: 'vercel',
      envFlag: Boolean(srv?.envConfigured.vercel),
      cliTool: 'vercel',
      cliInstalled: Boolean(srv?.cliInstalled.vercel),
      creds: ['VERCEL_TOKEN'],
      caps: ['auth_check', 'staging_deploy', 'preview_url', 'rollback', 'http_verify'],
      docsUrl: 'https://vercel.com/docs/rest-api',
      freeQuotaSummary: 'Free Hobby, no card (personal/non-commercial): 100 GB/mo bandwidth, 1M CDN reqs, 100 deploys/day.',
    },
    {
      id: 'deploy:netlify',
      name: 'Netlify (Free)',
      provider: 'netlify',
      envFlag: Boolean(srv?.envConfigured.netlify),
      cliTool: 'netlify',
      cliInstalled: Boolean(srv?.cliInstalled.netlify),
      creds: ['NETLIFY_AUTH_TOKEN'],
      caps: ['auth_check', 'staging_deploy', 'preview_url', 'rollback', 'http_verify'],
      docsUrl: 'https://docs.netlify.com/api/get-started/',
      freeQuotaSummary: 'Free, no card (commercial OK): 300 credits/mo (~20 prod deploys or ~15 GB); pauses at cap, no charges.',
    },
    {
      id: 'deploy:firebase_hosting',
      name: 'Firebase Hosting (Spark)',
      provider: 'firebase_hosting',
      envFlag: Boolean(srv?.envConfigured.firebaseToken),
      cliTool: 'firebase',
      cliInstalled: Boolean(srv?.cliInstalled.firebase),
      creds: ['FIREBASE_TOKEN'],
      caps: ['cli_detected', 'preview_channel', 'rollback', 'http_verify'],
      docsUrl: 'https://firebase.google.com/docs/hosting',
      freeQuotaSummary: 'Free Spark, no card: 10 GB storage, 360 MB/day (~10 GB/mo) transfer; pauses at limit without billing.',
    },
    {
      id: 'deploy:github_pages',
      name: 'GitHub Pages',
      provider: 'github_pages',
      envFlag: Boolean(srv?.envConfigured.github),
      cliTool: 'gh',
      cliInstalled: Boolean(srv?.cliInstalled.gh),
      creds: ['GITHUB_TOKEN'],
      caps: ['auth_check', 'static_publish', 'http_verify'],
      docsUrl: 'https://docs.github.com/en/pages',
      freeQuotaSummary: 'Free, no card (public repos, static only): 1 GB site max, ~100 GB/mo soft bandwidth.',
    },
    {
      id: 'deploy:github_actions',
      name: 'GitHub Actions',
      provider: 'github_actions',
      envFlag: Boolean(srv?.envConfigured.github),
      cliTool: 'gh',
      cliInstalled: Boolean(srv?.cliInstalled.gh),
      creds: ['GITHUB_TOKEN'],
      caps: ['auth_check', 'workflow_lint', 'safe_template'],
      docsUrl: 'https://docs.github.com/en/actions',
      freeQuotaSummary: 'Free, no card: unlimited minutes on public repos, capped monthly minutes on private repos.',
    },
    {
      id: 'deploy:gitlab_ci',
      name: 'GitLab CI',
      provider: 'gitlab_ci',
      envFlag: Boolean(srv?.envConfigured.gitlab),
      cliTool: 'glab',
      cliInstalled: Boolean(srv?.cliInstalled.glab),
      creds: ['GITLAB_TOKEN'],
      caps: ['auth_check', 'workflow_lint', 'safe_template'],
      docsUrl: 'https://docs.gitlab.com/ee/ci/',
      freeQuotaSummary: 'Free tier available (no card required for basic CI/CD templates and capped runner minutes).',
    },
  ];
  for (const d of deployDefs) {
    const hasPersonal = Boolean(personal[d.provider]);
    const configured = hasPersonal || d.envFlag || d.cliInstalled;
    const ownership: UnifiedIntegrationRecord['credentialOwnership'] = hasPersonal
      ? 'account_byok'
      : d.envFlag
      ? 'admin_shared_server'
      : 'account_byok';
    const usageStatus: IntegrationUsageStatus = hasPersonal
      ? 'ready_byok'
      : d.envFlag
      ? 'ready_shared'
      : d.cliInstalled
      ? 'auth_required'
      : 'not_configured';

    const rec: UnifiedIntegrationRecord = {
      id: d.id,
      name: d.name,
      provider: d.provider,
      category: 'deployment',
      version: '1.0',
      authStatus: hasPersonal || d.envFlag ? 'unverified' : 'missing_credentials',
      connectionStatus: hasPersonal || d.envFlag ? 'configured_untested' : d.cliInstalled ? 'auth_required' : 'unconfigured',
      capabilities: d.caps,
      supportedOperations: ['check_auth', 'verify_url'],
      requiredCredentialNames: d.creds,
      healthState: hasPersonal || d.envFlag ? 'unknown' : 'offline',
      configScope: hasPersonal ? 'account' : d.envFlag ? 'server_env' : 'account',
      configured,
      connected: false,
      verified: false,
      isOptional: true,
      pricingTier: 'free_no_card',
      requiresCreditCard: false,
      enabledByDefault: true,
      freeQuotaSummary: d.freeQuotaSummary,
      credentialOwnership: ownership,
      apiKeyRequired: true,
      usageStatus,
      personalVaultConfigured: hasPersonal,
      serverSharedConfigured: d.envFlag,
      supportsPersonalKeyInput: true,
      cliTool: d.cliTool,
      cliInstalled: d.cliInstalled,
      docsUrl: d.docsUrl,
      note: hasPersonal
        ? 'Using your private encrypted account token (Phase 9 Vault).'
        : d.envFlag
        ? 'Admin-managed shared server token detected. Click Test Connection to verify.'
        : d.cliInstalled
        ? `${d.cliTool} CLI installed; optional token required for unattended checks.`
        : `Optional — configure ${d.creds[0]} independently whenever needed.`,
    };
    records.push(applyVerification(rec, ver[rec.id]));
  }

  // 5. Cloud Storage & Local Companion Bridge
  const fsStatus: IntegrationConnectionStatus =
    input.firestoreConnected === true
      ? 'connected'
      : input.firestoreConnected === false
      ? 'failed'
      : input.userSignedIn
      ? 'configured_untested'
      : 'auth_required';
  records.push(
    applyVerification(
      {
        id: 'cloud:firestore',
        name: 'Firestore Cloud Sync',
        provider: 'firebase-firestore',
        category: 'cloud_storage',
        version: '13.5',
        authStatus: input.userSignedIn ? 'authenticated' : 'missing_credentials',
        connectionStatus: fsStatus,
        capabilities: ['realtime_sync', 'conflict_merge', 'device_registry', 'ownership_rules'],
        supportedOperations: ['test_connection', 'sync_now'],
        requiredCredentialNames: ['FIREBASE_AUTH_SESSION'],
        healthState: fsStatus === 'connected' ? 'healthy' : fsStatus === 'failed' ? 'offline' : 'unknown',
        configScope: 'account',
        configured: true,
        connected: fsStatus === 'connected',
        verified: fsStatus === 'connected',
        isOptional: true,
        pricingTier: 'free_no_card',
        requiresCreditCard: false,
        enabledByDefault: true,
        freeQuotaSummary: 'Firebase Spark free tier: 50k reads, 20k writes, 20k deletes/day, 1 GB storage.',
        credentialOwnership: 'account_byok',
        apiKeyRequired: false,
        usageStatus: fsStatus === 'connected' ? 'ready_free' : 'auth_required',
        note: input.userSignedIn
          ? 'Signed in; strict owner-only Firestore rules active.'
          : 'Optional — sign in with Google for cross-device sync (local mode works with 0 keys).',
      },
      ver['cloud:firestore']
    )
  );

  const vaultEnvOk = Boolean(srv?.envConfigured.vaultMasterKey || input.vaultConfigured);
  records.push(
    applyVerification(
      {
        id: 'cloud:key_vault',
        name: 'Secure Key Vault',
        provider: 'envelope-aes-gcm',
        category: 'cloud_storage',
        version: '1.0',
        authStatus: input.userSignedIn ? (vaultEnvOk ? 'unverified' : 'missing_credentials') : 'missing_credentials',
        connectionStatus: vaultEnvOk ? 'configured_untested' : 'unconfigured',
        capabilities: ['envelope_encryption', 'zero_knowledge_passphrase', 'aad_binding'],
        supportedOperations: ['test_connection'],
        requiredCredentialNames: ['VAULT_MASTER_KEY'],
        healthState: vaultEnvOk ? 'unknown' : 'offline',
        configScope: 'server_env',
        configured: vaultEnvOk,
        connected: false,
        verified: false,
        isOptional: true,
        pricingTier: 'built_in_free',
        requiresCreditCard: false,
        enabledByDefault: true,
        freeQuotaSummary: 'Built-in AES-256-GCM encryption for private per-account API keys ($0).',
        credentialOwnership: 'admin_shared_server',
        apiKeyRequired: false,
        usageStatus: vaultEnvOk ? 'ready_free' : 'not_configured',
        serverSharedConfigured: vaultEnvOk,
        note: vaultEnvOk
          ? 'Server envelope encryption active (VAULT_MASTER_KEY never exposed). Isolates each account by UID.'
          : 'Set VAULT_MASTER_KEY for server envelope encryption; client passphrase mode still available.',
      },
      ver['cloud:key_vault']
    )
  );

  records.push(
    applyVerification(
      {
        id: 'other:companion_bridge',
        name: 'Local Companion Bridge',
        provider: 'companion-bridge',
        category: 'other',
        version: input.bridge.version || '3.0',
        authStatus: input.bridge.connected ? 'authenticated' : 'missing_credentials',
        connectionStatus: input.bridge.connected ? 'connected' : 'unavailable',
        capabilities: ['local_fs', 'local_shell', 'tool_discovery', 'device_browser'],
        supportedOperations: ['ping', 'discover_tools'],
        requiredCredentialNames: ['BRIDGE_PAIRING_TOKEN'],
        healthState: input.bridge.connected ? 'healthy' : 'offline',
        configScope: 'device_local',
        configured: Boolean(input.bridge.url),
        connected: input.bridge.connected,
        verified: input.bridge.connected,
        isOptional: true,
        pricingTier: 'self_hosted_free',
        requiresCreditCard: false,
        enabledByDefault: true,
        freeQuotaSummary: 'Free device-local companion process (no external service fees).',
        credentialOwnership: 'device_local',
        apiKeyRequired: false,
        usageStatus: input.bridge.connected ? 'ready_free' : 'not_configured',
        note: input.bridge.connected
          ? `Connected (${input.bridge.os || 'local'})`
          : 'Optional — download & run companion-bridge.mjs locally.',
      },
      ver['other:companion_bridge']
    )
  );

  // 6. Dynamic MCP Servers (never marked connected merely because imported!)
  for (const m of input.mcpServers) {
    const conn: IntegrationConnectionStatus =
      !m.enabled
        ? 'unavailable'
        : !m.trusted
        ? 'auth_required'
        : m.status === 'connected'
        ? 'connected'
        : m.status === 'error'
        ? 'failed'
        : 'configured_untested';
    records.push(
      applyVerification(
        {
          id: `mcp:${m.id}`,
          name: m.name,
          provider: m.transport || 'mcp',
          category: 'mcp_services',
          version: 'mcp',
          authStatus: m.trusted ? (m.status === 'connected' ? 'authenticated' : 'unverified') : 'missing_credentials',
          connectionStatus: conn,
          capabilities: m.tools.slice(0, 8).map((t) => t.name),
          supportedOperations: ['handshake', 'list_tools', 'call_tool'],
          requiredCredentialNames: [],
          lastError: m.lastError,
          healthState: conn === 'connected' ? 'healthy' : conn === 'failed' ? 'offline' : 'unknown',
          configScope: 'workspace',
          configured: true,
          connected: conn === 'connected',
          verified: false,
          isOptional: true,
          pricingTier: 'self_hosted_free',
          requiresCreditCard: false,
          enabledByDefault: false,
          freeQuotaSummary: 'Depends on the external/local MCP server you imported.',
          credentialOwnership: 'device_local',
          apiKeyRequired: false,
          usageStatus: conn === 'connected' ? 'ready_free' : conn === 'failed' ? 'error' : 'not_configured',
          note: !m.trusted
            ? 'Untrusted MCP server blocked until explicitly trusted.'
            : conn === 'configured_untested'
            ? 'Imported configuration only — protocol handshake not yet verified.'
            : m.lastError,
        },
        ver[`mcp:${m.id}`]
      )
    );
  }

  return records;
}

export function groupIntegrationsByCategory(
  records: UnifiedIntegrationRecord[]
): Record<IntegrationCategory, UnifiedIntegrationRecord[]> {
  const out: Record<IntegrationCategory, UnifiedIntegrationRecord[]> = {
    ai_providers: [],
    web_search: [],
    browser_automation: [],
    deployment: [],
    cloud_storage: [],
    mcp_services: [],
    other: [],
  };
  for (const r of records) {
    out[r.category].push(r);
  }
  return out;
}

export function summarizeIntegrationCounts(records: UnifiedIntegrationRecord[]): {
  total: number;
  verified: number;
  connected: number;
  configuredUntested: number;
  unconfigured: number;
  failed: number;
  disabledByPolicy: number;
} {
  return {
    total: records.length,
    verified: records.filter((r) => r.connectionStatus === 'verified').length,
    connected: records.filter((r) => r.connectionStatus === 'connected').length,
    configuredUntested: records.filter((r) => r.connectionStatus === 'configured_untested').length,
    unconfigured: records.filter((r) => r.connectionStatus === 'unconfigured' || r.connectionStatus === 'auth_required').length,
    failed: records.filter((r) => r.connectionStatus === 'failed').length,
    disabledByPolicy: records.filter((r) => r.requiresCreditCard && r.usageStatus === 'disabled_requires_card').length,
  };
}

/**
 * Operator gate: returns only genuinely connected/verified FREE-eligible integrations
 * matching a category or provider ID. NEVER routes to credit-card-required disabled
 * providers, unconfigured adapters, or failed adapters.
 */
export function selectAvailableIntegrationForOperator(
  records: UnifiedIntegrationRecord[],
  opts: { category?: IntegrationCategory; providerHint?: string; allowCardRequired?: boolean }
): { available?: UnifiedIntegrationRecord; unavailableReason?: string } {
  const candidates = records.filter((r) => {
    if (opts.category && r.category !== opts.category) return false;
    if (
      opts.providerHint &&
      !r.provider.toLowerCase().includes(opts.providerHint.toLowerCase()) &&
      !r.id.toLowerCase().includes(opts.providerHint.toLowerCase()) &&
      !r.name.toLowerCase().includes(opts.providerHint.toLowerCase())
    ) {
      return false;
    }
    if (!opts.allowCardRequired && r.usageStatus === 'disabled_requires_card') {
      return false;
    }
    return true;
  });

  const live = candidates.find((r) => r.connectionStatus === 'verified' || r.connectionStatus === 'connected');
  if (live) return { available: live };

  if (candidates.length === 0) {
    return {
      unavailableReason: `No free-eligible matching integration registered for ${opts.providerHint || opts.category || 'requested capability'}.`,
    };
  }
  const first = candidates[0];
  return {
    unavailableReason: `${first.name} is currently "${first.connectionStatus}". ${first.note || 'Configure and verify it in Settings → Integrations.'}`,
  };
}
