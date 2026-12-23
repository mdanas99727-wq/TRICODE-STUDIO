/**
 * Phase 20 — Unified Integration Registry Types.
 *
 * Single authoritative schema for all external and local integrations across
 * Claude Code Terminal, Automatic CLI, Mission Control, Diagnostics, and Settings.
 * NEVER stores or exposes raw credential values.
 */

export type IntegrationCategory =
  | 'ai_providers'
  | 'web_search'
  | 'browser_automation'
  | 'deployment'
  | 'cloud_storage'
  | 'mcp_services'
  | 'other';

export type IntegrationConnectionStatus =
  | 'unconfigured'
  | 'configured_untested'
  | 'auth_required'
  | 'connected'
  | 'verified'
  | 'unavailable'
  | 'failed';

export type IntegrationAuthStatus =
  | 'not_required'
  | 'missing_credentials'
  | 'unverified'
  | 'authenticated'
  | 'failed';

export type IntegrationHealthState = 'healthy' | 'degraded' | 'offline' | 'unknown';

export type IntegrationScope = 'account' | 'device_local' | 'server_env' | 'workspace';

export interface IntegrationVerificationSnapshot {
  status: IntegrationConnectionStatus;
  authStatus: IntegrationAuthStatus;
  checkedAt: number;
  detail: string;
  latencyMs?: number;
  servedModel?: string;
  error?: string;
}

export type IntegrationPricingTier =
  | 'built_in_free'
  | 'free_no_card'
  | 'self_hosted_free'
  | 'credit_card_required'
  | 'byok_user_account';

export type IntegrationCredentialOwnership =
  | 'account_byok'
  | 'admin_shared_server'
  | 'device_local'
  | 'none';

export type IntegrationUsageStatus =
  | 'ready_free'
  | 'ready_byok'
  | 'ready_shared'
  | 'quota_exhausted'
  | 'disabled_requires_card'
  | 'not_configured'
  | 'auth_required'
  | 'verified'
  | 'error';

export type IntegrationCredentialSource = 'personal_byok' | 'admin_shared_server' | 'none';

export interface UnifiedIntegrationRecord {
  id: string;
  name: string;
  provider: string;
  category: IntegrationCategory;
  version: string;
  authStatus: IntegrationAuthStatus;
  connectionStatus: IntegrationConnectionStatus;
  capabilities: string[];
  supportedOperations: string[];
  /** Credential/environment variable names ONLY — never secret values */
  requiredCredentialNames: string[];
  lastSuccessfulVerification?: number;
  lastCheckedAt?: number;
  lastError?: string;
  healthState: IntegrationHealthState;
  configScope: IntegrationScope;
  /** Distinguish configured vs connected vs verified explicitly */
  configured: boolean;
  connected: boolean;
  verified: boolean;
  /** Free-only policy & ownership transparency metadata */
  isOptional: boolean;
  pricingTier: IntegrationPricingTier;
  requiresCreditCard: boolean;
  enabledByDefault: boolean;
  freeQuotaSummary: string;
  credentialOwnership: IntegrationCredentialOwnership;
  apiKeyRequired: boolean;
  usageStatus: IntegrationUsageStatus;
  /** True when signed-in account has a private encrypted key in Phase 9 Key Vault */
  personalVaultConfigured?: boolean;
  /** True when an administrator-managed server environment variable is present */
  serverSharedConfigured?: boolean;
  /** True when this provider supports saving a single private BYOK key via the Vault */
  supportsPersonalKeyInput?: boolean;
  cliTool?: string;
  cliInstalled?: boolean;
  docsUrl?: string;
  note?: string;
}

export type WebSearchProviderId = 'firecrawl' | 'brave' | 'tavily';

export interface WebSearchResultItem {
  url: string;
  title: string;
  snippet: string;
  domain: string;
  publishedDate?: string;
  provider: WebSearchProviderId;
}

export interface WebSearchResponse {
  ok: boolean;
  provider?: WebSearchProviderId;
  query: string;
  results: WebSearchResultItem[];
  unconfigured?: boolean;
  freeOnlyBlocked?: boolean;
  quotaExhausted?: boolean;
  credentialSource?: IntegrationCredentialSource;
  sharedQuotaRemaining?: number;
  sharedQuotaLimit?: number;
  statusCode?: number;
  error?: string;
  latencyMs: number;
  fetchedAt: number;
}

export interface ServerSharedQuotaSummary {
  dailyLimitPerAccount: number;
  usedToday: number;
  remainingToday: number;
  resetsAtUtc: string;
}

export interface ServerIntegrationsStatus {
  ok: boolean;
  checkedAt: number;
  freeOnlyPolicy: boolean;
  disabledByDefault: string[];
  envConfigured: {
    openai: boolean;
    anthropic: boolean;
    geminiPlatformEnvIgnoredForByok: boolean;
    freellmapi: boolean;
    firecrawl: boolean;
    braveSearch: boolean;
    tavily: boolean;
    vercel: boolean;
    netlify: boolean;
    cloudflare: boolean;
    github: boolean;
    gitlab: boolean;
    firebaseToken: boolean;
    vaultMasterKey: boolean;
  };
  cliInstalled: {
    firebase: boolean;
    vercel: boolean;
    netlify: boolean;
    wrangler: boolean;
    gh: boolean;
    glab: boolean;
    git: boolean;
    playwrightCli: boolean;
    node: boolean;
  };
  searchProvidersReady: WebSearchProviderId[];
  deploymentAdaptersEnvReady: string[];
  browserBackends: {
    serverPlaywrightCli: boolean;
    webfetchReadOnly: boolean;
  };
  sharedServerUsage?: ServerSharedQuotaSummary;
}

export interface DeployProviderCheckResult {
  ok: boolean;
  target: string;
  configured: boolean;
  authenticated: boolean;
  connectionStatus: IntegrationConnectionStatus;
  authStatus: IntegrationAuthStatus;
  credentialSource?: IntegrationCredentialSource;
  accountHint?: string;
  cliInstalled?: boolean;
  detail: string;
  error?: string;
  checkedAt: number;
}

export interface LiveUrlVerifyResult {
  ok: boolean;
  checkedUrl: string;
  httpStatus?: number;
  contentMatched?: boolean;
  versionMatched?: boolean;
  latencyMs: number;
  detail: string;
  error?: string;
  checkedAt: number;
}
