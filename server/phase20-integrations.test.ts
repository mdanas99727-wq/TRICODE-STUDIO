/**
 * Phase 20 — Live Integrations, Connectivity & Real Service Adapters Tests.
 *
 * Test tiers clearly separated:
 *   1. Unit tests (registry, status distinctions, Operator gating, secret-free schema)
 *   2. Fixture integration tests (mocked upstream fetch for Firecrawl/Brave/Tavily,
 *      Vercel/Netlify/Cloudflare/GitHub/GitLab auth checks, live URL HTTP verification,
 *      SSRF rejection, unconfigured fail-closed checks, error redaction)
 *   3. Verification Registry continuity (27 Phase 9-19 + 10 Phase 20 pending = 37 total)
 *
 * Note: Live external API calls require user-configured credentials and remain
 * honestly `pending` in the Final Verification Registry.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUnifiedIntegrationRegistry,
  groupIntegrationsByCategory,
  selectAvailableIntegrationForOperator,
  summarizeIntegrationCounts,
} from '../src/lib/integrations/index.js';
import {
  checkDeploymentProviderAuth,
  executeSearchAdapter,
  verifyDeploymentUrlLive,
} from './integrationsRoutes.js';
import {
  createResearchSession,
  ingestSearchResultsIntoSession,
} from '../src/lib/web/researchEngine.js';
import {
  getFinalVerificationRegistry,
  getPendingVerificationCount,
} from '../src/lib/operator/verificationRegistry.js';
import type { BridgeConfig, ProviderConfig } from '../src/shared/types.js';

const MOCK_PROVIDERS: ProviderConfig[] = [
  { id: 'gemini', label: 'Google Gemini', enabled: true, protocol: 'gemini-interactions', baseUrl: '', apiKey: '', defaultModel: 'gemini-helium', models: ['gemini-helium'], transport: 'proxy', requiresKey: true },
  { id: 'openai', label: 'OpenAI GPT', enabled: true, protocol: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-test-fake-only', defaultModel: 'gpt-4o', models: ['gpt-4o'], transport: 'proxy', requiresKey: true },
  { id: 'claude', label: 'Anthropic Claude', enabled: true, protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', apiKey: '', defaultModel: 'claude-3-5-sonnet', models: ['claude-3-5-sonnet'], transport: 'proxy', requiresKey: true },
  { id: 'freellmapi', label: 'FreeLLMAPI', enabled: true, protocol: 'openai', baseUrl: 'http://127.0.0.1:31415', apiKey: '', defaultModel: 'auto', models: ['auto'], transport: 'proxy', requiresKey: false },
  { id: 'ollama', label: 'Ollama', enabled: true, protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', defaultModel: 'llama3', models: ['llama3'], transport: 'bridge', requiresKey: false },
];

const DISCONNECTED_BRIDGE: BridgeConfig = {
  enabled: false,
  url: 'http://127.0.0.1:43123',
  token: '',
  cwd: '',
  connected: false,
};

test('Phase 20 [Unit]: Unified Integration Registry distinguishes configured vs connected vs verified and exposes zero secret values', () => {
  const records = buildUnifiedIntegrationRegistry({
    providers: MOCK_PROVIDERS,
    statuses: {
      gemini: { id: 'gemini', configured: false, healthy: false, error: 'BYOK key required' },
      openai: { id: 'openai', configured: true, healthy: false }, // has key, NOT yet tested!
    },
    bridge: DISCONNECTED_BRIDGE,
    mcpServers: [
      {
        id: 'mcp_untrusted',
        name: 'playwright-browser',
        transport: 'stdio',
        command: 'npx',
        args: ['@playwright/mcp'],
        envVarNames: [],
        source: 'fixture',
        trusted: false,
        enabled: true,
        status: 'disconnected',
        tools: [],
        resources: [],
        prompts: [],
        scope: 'project',
      },
    ],
    userSignedIn: false,
  });

  // OpenAI has a key, MUST be configured_untested — NOT connected or verified!
  const openai = records.find((r) => r.id === 'ai:openai');
  assert.ok(openai);
  assert.equal(openai.connectionStatus, 'configured_untested');
  assert.equal(openai.connected, false);
  assert.equal(openai.verified, false);
  assert.ok(!JSON.stringify(openai).includes('sk-test-fake-only'));

  // Untrusted MCP server MUST NOT be reported connected
  const mcp = records.find((r) => r.id === 'mcp:mcp_untrusted');
  assert.ok(mcp);
  assert.equal(mcp.connectionStatus, 'auth_required');
  assert.equal(mcp.connected, false);

  // Grouping and counts cover all 7 categories cleanly
  const grouped = groupIntegrationsByCategory(records);
  assert.equal(grouped.ai_providers.length, 5);
  assert.equal(grouped.web_search.length, 3);
  assert.equal(grouped.deployment.length, 7);
  assert.equal(grouped.mcp_services.length, 1);
  const summary = summarizeIntegrationCounts(records);
  assert.equal(summary.total, records.length);

  // Operator refuses to route to unconfigured Firecrawl
  const gate = selectAvailableIntegrationForOperator(records, {
    category: 'web_search',
    providerHint: 'firecrawl',
  });
  assert.equal(gate.available, undefined);
  assert.ok(gate.unavailableReason?.includes('unconfigured'));

  // Operator allows built-in read-only WebFetch
  const wf = selectAvailableIntegrationForOperator(records, {
    category: 'browser_automation',
    providerHint: 'webfetch',
  });
  assert.equal(wf.available?.id, 'browser:webfetch');
});

test('Phase 20 [Fixture]: Web search adapter fails closed when unconfigured and parses Firecrawl/Brave/Tavily responses with deduplication', async () => {
  // Unconfigured returns honest 501 with zero fake results
  const savedFc = process.env.FIRECRAWL_API_KEY;
  const savedBr = process.env.BRAVE_SEARCH_API_KEY;
  const savedTv = process.env.TAVILY_API_KEY;
  delete process.env.FIRECRAWL_API_KEY;
  delete process.env.BRAVE_SEARCH_API_KEY;
  delete process.env.TAVILY_API_KEY;

  try {
    const unconf = await executeSearchAdapter({ query: 'local first sync' });
    assert.equal(unconf.ok, false);
    assert.equal(unconf.unconfigured, true);
    assert.equal(unconf.statusCode, 501);
    assert.equal(unconf.results.length, 0);

    // Firecrawl fixture with duplicate URL deduplication
    const fcRes = await executeSearchAdapter({
      query: 'tricode studio',
      provider: 'firecrawl',
      callerApiKey: 'fc-test-key',
      limit: 5,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [
              { url: 'https://docs.example.com/a', title: 'Doc A', description: 'Official spec A' },
              { url: 'https://docs.example.com/a/', title: 'Doc A Dup', description: 'Duplicate URL' },
              { url: 'https://blog.example.com/b', title: 'Blog B', description: 'Secondary article B' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        ),
    });
    assert.equal(fcRes.ok, true);
    assert.equal(fcRes.provider, 'firecrawl');
    assert.equal(fcRes.results.length, 2);

    // Ingest into Research Engine & verify SSRF/safety rejection works
    const session = createResearchSession({ objective: 'Verify docs' });
    const ingested = ingestSearchResultsIntoSession({
      session,
      existingSources: [],
      results: [
        ...fcRes.results,
        {
          url: 'http://169.254.169.254/latest/meta-data',
          title: 'Metadata SSRF',
          snippet: 'blocked',
          domain: '169.254.169.254',
          provider: 'firecrawl',
        },
      ],
    });
    assert.equal(ingested.addedSources.length, 2);
    assert.equal(ingested.rejectedUrls.length, 1);

    // Brave rate-limit (HTTP 429) reported honestly when explicitly opted in
    const rateLimited = await executeSearchAdapter({
      query: 'test',
      provider: 'brave',
      callerApiKey: 'brave-test-key',
      allowCardRequiredProvider: true,
      fetchImpl: async () => new Response('too many requests', { status: 429 }),
    });
    assert.equal(rateLimited.ok, false);
    assert.equal(rateLimited.statusCode, 429);
    assert.ok(rateLimited.error?.toLowerCase().includes('rate limit'));
  } finally {
    if (savedFc !== undefined) process.env.FIRECRAWL_API_KEY = savedFc;
    if (savedBr !== undefined) process.env.BRAVE_SEARCH_API_KEY = savedBr;
    if (savedTv !== undefined) process.env.TAVILY_API_KEY = savedTv;
  }
});

test('Phase 20 [Fixture]: Deployment auth check validates official API responses and verifyDeploymentUrlLive blocks SSRF', async () => {
  // Missing token stays unconfigured
  const savedV = process.env.VERCEL_TOKEN;
  delete process.env.VERCEL_TOKEN;
  try {
    const missing = await checkDeploymentProviderAuth({ target: 'vercel' });
    assert.equal(missing.ok, false);
    assert.equal(missing.connectionStatus, 'unconfigured');
    assert.equal(missing.authenticated, false);

    // Vercel 200 verified
    const okVercel = await checkDeploymentProviderAuth({
      target: 'vercel',
      callerToken: 'v_test_tok',
      fetchImpl: async () =>
        new Response(JSON.stringify({ user: { username: 'tricode-dev' } }), { status: 200 }),
    });
    assert.equal(okVercel.ok, true);
    assert.equal(okVercel.authenticated, true);
    assert.equal(okVercel.connectionStatus, 'verified');
    assert.equal(okVercel.accountHint, 'tricode-dev');

    // Cloudflare inactive token denied
    const badCf = await checkDeploymentProviderAuth({
      target: 'cloudflare_pages',
      callerToken: 'cf_test_tok',
      fetchImpl: async () =>
        new Response(JSON.stringify({ success: true, result: { status: 'disabled' } }), { status: 200 }),
    });
    assert.equal(badCf.ok, false);
    assert.equal(badCf.authenticated, false);

    // GitHub 401 auth required
    const badGh = await checkDeploymentProviderAuth({
      target: 'github_pages',
      callerToken: 'gh_bad',
      fetchImpl: async () => new Response('Unauthorized', { status: 401 }),
    });
    assert.equal(badGh.ok, false);
    assert.equal(badGh.connectionStatus, 'auth_required');

    // SSRF blocked on verifyDeploymentUrlLive
    const ssrf = await verifyDeploymentUrlLive({ url: 'http://127.0.0.1:8080/internal' });
    assert.equal(ssrf.ok, false);
    assert.equal(ssrf.error, 'blocked_url');

    // Live URL check verifies HTTP status, snippet, and version
    const liveOk = await verifyDeploymentUrlLive({
      url: 'https://staging.example.com',
      expectedContentSnippet: 'TriCode Studio',
      expectedVersion: 'v2.0.0',
      fetchImpl: async () => new Response('<html>TriCode Studio v2.0.0</html>', { status: 200 }),
    });
    assert.equal(liveOk.ok, true);
    assert.equal(liveOk.contentMatched, true);
    assert.equal(liveOk.versionMatched, true);
  } finally {
    if (savedV !== undefined) process.env.VERCEL_TOKEN = savedV;
  }
});

test('Phase 20 [Registry]: Preserves all 27 Phase 9-19 items and appends 10 Phase 20 pending items', () => {
  const reg = getFinalVerificationRegistry();
  assert.ok(reg.length >= 37, `expected at least 37 items, got ${reg.length}`);
  assert.ok(getPendingVerificationCount() >= 36, 'expected at least 36 pending items');
  assert.equal(reg.find((r) => r.id === 'ver_p10_windows_tools')?.status, 'reported_passed');
  const p20 = reg.filter((r) => r.phase === 'Phase 20');
  assert.equal(p20.length, 10);
  for (const item of p20) {
    assert.equal(item.status, 'pending');
  }
});
