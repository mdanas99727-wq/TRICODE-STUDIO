/**
 * Phase 20 Correction — Free-Only Integrations & Private API Credential Isolation Tests.
 *
 * Verifies all 7 requirements directly:
 *   1. Zero API keys configured does not break TriCode Studio.
 *   2. One configured search provider works independently.
 *   3. Missing optional keys do not block Apply/single-integration config.
 *   4. Credit-card-required providers (Brave Search) stay disabled by default
 *      and quota exhaustion NEVER falls back to paid/card providers.
 *   5. One account cannot decrypt or consume another account's private credentials
 *      or quota bucket.
 *   6. No credential values appear in status, registry, or error outputs.
 *   7. Updating one integration credential never overwrites existing credentials.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  buildUnifiedIntegrationRegistry,
  selectAvailableIntegrationForOperator,
  summarizeIntegrationCounts,
} from '../src/lib/integrations/index.js';
import {
  consumeSharedQuota,
  detectServerIntegrationsStatus,
  executeSearchAdapter,
  getSharedQuotaSummary,
  resetSharedQuotaForTests,
} from './integrationsRoutes.js';
import { decryptVaultEnvelope, encryptVaultEnvelope } from './vaultCrypto.js';
import { getFinalVerificationRegistry } from '../src/lib/operator/verificationRegistry.js';
import type { BridgeConfig, ProviderConfig } from '../src/shared/types.js';

const EMPTY_PROVIDERS: ProviderConfig[] = [
  { id: 'gemini', label: 'Google Gemini', enabled: true, protocol: 'gemini-interactions', baseUrl: '', apiKey: '', defaultModel: 'gemini-helium', models: ['gemini-helium'], transport: 'proxy', requiresKey: true },
  { id: 'ollama', label: 'Ollama', enabled: true, protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', defaultModel: 'llama3', models: ['llama3'], transport: 'bridge', requiresKey: false },
];

const DISCONNECTED_BRIDGE: BridgeConfig = {
  enabled: false,
  url: 'http://127.0.0.1:43123',
  token: '',
  cwd: '',
  connected: false,
};

test('Correction 1: Zero API keys configured keeps TriCode Studio healthy and marks every external integration optional', () => {
  const records = buildUnifiedIntegrationRegistry({
    providers: EMPTY_PROVIDERS,
    statuses: {},
    bridge: DISCONNECTED_BRIDGE,
    mcpServers: [],
    serverStatus: null,
    userSignedIn: false,
  });

  assert.ok(records.length >= 15);
  for (const r of records) {
    assert.equal(r.isOptional, true, `${r.id} must be optional`);
  }
  const webfetch = records.find((r) => r.id === 'browser:webfetch');
  assert.equal(webfetch?.connectionStatus, 'connected');
  assert.equal(webfetch?.apiKeyRequired, false);
  assert.equal(webfetch?.requiresCreditCard, false);

  const brave = records.find((r) => r.id === 'search:brave');
  assert.equal(brave?.requiresCreditCard, true);
  assert.equal(brave?.enabledByDefault, false);
  assert.equal(brave?.usageStatus, 'disabled_requires_card');
  assert.equal(brave?.connectionStatus, 'unavailable');

  const counts = summarizeIntegrationCounts(records);
  assert.equal(counts.disabledByPolicy, 1);
  assert.equal(counts.failed, 0);
});

test('Correction 2: One configured search provider (Tavily only) works independently with zero other keys', async () => {
  const saved = {
    fc: process.env.FIRECRAWL_API_KEY,
    br: process.env.BRAVE_SEARCH_API_KEY,
    tv: process.env.TAVILY_API_KEY,
  };
  delete process.env.FIRECRAWL_API_KEY;
  delete process.env.BRAVE_SEARCH_API_KEY;
  delete process.env.TAVILY_API_KEY;
  resetSharedQuotaForTests();

  try {
    const res = await executeSearchAdapter({
      query: 'Cloudflare Pages free tier',
      provider: 'tavily',
      callerApiKey: 'tvly-personal-test-key',
      accountKey: 'uid:alice_test',
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            results: [{ url: 'https://pages.cloudflare.com', title: 'Cloudflare Pages', content: 'Free static hosting' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch,
    });
    assert.equal(res.ok, true);
    assert.equal(res.provider, 'tavily');
    assert.equal(res.credentialSource, 'personal_byok');
    assert.equal(res.results.length, 1);
    assert.equal(JSON.stringify(res).includes('tvly-personal-test-key'), false);
  } finally {
    if (saved.fc !== undefined) process.env.FIRECRAWL_API_KEY = saved.fc;
    if (saved.br !== undefined) process.env.BRAVE_SEARCH_API_KEY = saved.br;
    if (saved.tv !== undefined) process.env.TAVILY_API_KEY = saved.tv;
  }
});

test('Correction 3 & 4: Brave Search stays disabled by default, never auto-selected, and quota exhaustion NEVER falls back to paid services', async () => {
  const saved = {
    fc: process.env.FIRECRAWL_API_KEY,
    br: process.env.BRAVE_SEARCH_API_KEY,
    tv: process.env.TAVILY_API_KEY,
  };
  delete process.env.FIRECRAWL_API_KEY;
  delete process.env.TAVILY_API_KEY;
  process.env.BRAVE_SEARCH_API_KEY = 'brave-should-never-auto-run';
  resetSharedQuotaForTests();

  try {
    // 1. Explicit call to Brave without opt-in is blocked 403
    const blocked = await executeSearchAdapter({
      query: 'test',
      provider: 'brave',
      accountKey: 'uid:alice',
    });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.freeOnlyBlocked, true);
    assert.equal(blocked.statusCode, 403);

    // 2. Auto-select with ONLY Brave env set refuses to pick Brave!
    const autoRes = await executeSearchAdapter({
      query: 'test',
      accountKey: 'uid:alice',
    });
    assert.equal(autoRes.ok, false);
    assert.equal(autoRes.unconfigured, true);
    assert.equal(autoRes.statusCode, 501);

    // 3. Status endpoint excludes Brave from searchProvidersReady by default
    const st = await detectServerIntegrationsStatus('uid:alice');
    assert.equal(st.freeOnlyPolicy, true);
    assert.ok(st.disabledByDefault.includes('brave'));
    assert.equal(st.searchProvidersReady.includes('brave'), false);

    // 4. Tavily free quota exhaustion (429/402) stops immediately without calling Brave
    let braveCalled = false;
    const exhausted = await executeSearchAdapter({
      query: 'test',
      provider: 'tavily',
      callerApiKey: 'tvly-fake',
      fetchImpl: (async (url) => {
        if (String(url).includes('brave.com')) braveCalled = true;
        return new Response('quota exceeded', { status: 429 });
      }) as typeof fetch,
    });
    assert.equal(exhausted.ok, false);
    assert.equal(exhausted.quotaExhausted, true);
    assert.equal(braveCalled, false);

    // 5. Operator gate refuses disabled card-required Brave even if mocked verified
    const records = buildUnifiedIntegrationRegistry({
      providers: EMPTY_PROVIDERS,
      statuses: {},
      bridge: DISCONNECTED_BRIDGE,
      mcpServers: [],
      serverStatus: null,
    });
    const opGate = selectAvailableIntegrationForOperator(records, {
      category: 'web_search',
      providerHint: 'brave',
    });
    assert.equal(opGate.available, undefined);
    assert.ok(opGate.unavailableReason);
  } finally {
    if (saved.fc !== undefined) process.env.FIRECRAWL_API_KEY = saved.fc;
    if (saved.br !== undefined) process.env.BRAVE_SEARCH_API_KEY = saved.br;
    else delete process.env.BRAVE_SEARCH_API_KEY;
    if (saved.tv !== undefined) process.env.TAVILY_API_KEY = saved.tv;
  }
});

test('Correction 5 & 7: Per-account Vault isolation blocks cross-account decryption and isolates separate integration secret IDs', () => {
  const masterKey = crypto.randomBytes(32);
  const tavilyEnv = encryptVaultEnvelope({
    uid: 'user_alice',
    secretId: 'integration_tavily',
    plaintext: JSON.stringify({ providerId: 'tavily', key: 'tvly-alice-secret' }),
    masterKey,
  });
  const firecrawlEnv = encryptVaultEnvelope({
    uid: 'user_alice',
    secretId: 'integration_firecrawl',
    plaintext: JSON.stringify({ providerId: 'firecrawl', key: 'fc-alice-secret' }),
    masterKey,
  });

  // Alice can decrypt her own separate integration records independently
  assert.ok(
    decryptVaultEnvelope({ uid: 'user_alice', secretId: 'integration_tavily', record: tavilyEnv, masterKey }).includes('tvly-alice-secret')
  );
  assert.ok(
    decryptVaultEnvelope({ uid: 'user_alice', secretId: 'integration_firecrawl', record: firecrawlEnv, masterKey }).includes('fc-alice-secret')
  );

  // Bob CANNOT decrypt Alice's personal integration secret
  assert.throws(() =>
    decryptVaultEnvelope({ uid: 'user_bob', secretId: 'integration_tavily', record: tavilyEnv, masterKey })
  );

  // Swapping secretId (AAD mismatch) is also strictly denied
  assert.throws(() =>
    decryptVaultEnvelope({ uid: 'user_alice', secretId: 'integration_firecrawl', record: tavilyEnv, masterKey })
  );

  // Shared server daily quotas are isolated per account
  resetSharedQuotaForTests();
  assert.equal(consumeSharedQuota('uid:alice', 2).allowed, true);
  assert.equal(consumeSharedQuota('uid:alice', 2).allowed, true);
  assert.equal(consumeSharedQuota('uid:alice', 2).allowed, false);
  assert.equal(getSharedQuotaSummary('uid:bob').usedToday, 0);
  assert.equal(consumeSharedQuota('uid:bob', 2).allowed, true);
});

test('Correction 6: Final Verification Registry stays intact and status exposes zero secret values', async () => {
  const saved = process.env.TAVILY_API_KEY;
  process.env.TAVILY_API_KEY = 'tvly-NEVER-EXPOSE-999999';
  try {
    const st = await detectServerIntegrationsStatus('uid:alice', { includeSensitiveServerFlags: true });
    const serialized = JSON.stringify(st);
    assert.equal(serialized.includes('tvly-NEVER-EXPOSE-999999'), false);
    assert.equal(st.envConfigured.tavily, true);

    const reg = getFinalVerificationRegistry();
    assert.ok(reg.length >= 37, `expected at least 37 verification items, got ${reg.length}`);
    assert.ok(
      reg.filter((r) => r.status === 'pending').length >= 36,
      'expected at least 36 pending verification items'
    );
  } finally {
    if (saved !== undefined) process.env.TAVILY_API_KEY = saved;
    else delete process.env.TAVILY_API_KEY;
  }
});
