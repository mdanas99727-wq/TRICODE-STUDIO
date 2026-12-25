import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  __resetInFlightCatalogSyncsForTests,
  autoHealRouterEntries,
  detectProviderFromKeyPrefix,
  filterCloudflareTextModels,
  filterCohereChatModels,
  filterGeminiFreeModels,
  filterGroqChatModels,
  filterKiloFreeModels,
  filterNvidiaActiveModels,
  filterOpenRouterFreeModels,
  filterSiliconFlowFreeModels,
  filterZaiFreeModels,
  isFreeOnlyLockEnabled,
  isModelAllowedUnderFreeLock,
  isModelQuarantined,
  QUARANTINE_404_MS,
  QUARANTINE_410_MS,
  QUARANTINE_DEGRADED_MS,
  recordModelHealthFailure,
  recordModelHealthSuccess,
  scoreRouterCandidate,
  syncProviderFreeCatalog,
  unquarantineModel,
} from '../src/lib/freeCatalogEngine.js';
import {
  classifyRouterError,
  createDefaultAiRouter,
  createRouterEntry,
  selectRouterCandidates,
} from '../src/lib/aiRouter.js';
import { dispatchProviderRequest, testRouterEntry } from '../src/lib/llmClient.js';
import { checkFreeOnlyProxyBlock, validateRouterProxyTarget } from './routerProxy.js';
import { AiRouterConfig, LLMStreamEvent } from '../src/shared/types.js';

test('OpenRouter strict free-only filter & Layer 3 blocklist', () => {
  const catalog = filterOpenRouterFreeModels({
    data: [
      {
        id: 'openrouter/free',
        name: 'Free Auto',
        pricing: { prompt: '-1', completion: '-1' },
        architecture: { output_modalities: ['text'] },
      },
      {
        id: 'meta-llama/llama-4-scout:free',
        name: 'Llama 4 Scout Free',
        pricing: { prompt: '0', completion: '0', request: '0', image: '0' },
        architecture: { output_modalities: ['text'] },
        supported_parameters: ['tools'],
        context_length: 131072,
      },
      {
        id: 'prime-intellect/intellect-4',
        pricing: { prompt: '0.0005', completion: '0.002' },
        architecture: { output_modalities: ['text'] },
      },
      {
        id: 'openrouter/auto',
        pricing: { prompt: '-1', completion: '-1' },
        architecture: { output_modalities: ['text'] },
      },
      {
        id: 'per-request/paid:free',
        pricing: { prompt: '0', completion: '0', request: '0.01' },
        architecture: { output_modalities: ['text'] },
      },
      {
        id: 'per-image/paid:free',
        pricing: { prompt: '0', completion: '0', image: '0.002' },
        architecture: { output_modalities: ['text'] },
      },
      {
        id: 'expiring/model:free',
        pricing: { prompt: '0', completion: '0' },
        expiration_date: '2026-12-31',
        architecture: { output_modalities: ['text'] },
      },
      {
        id: 'image-only/gen:free',
        pricing: { prompt: '0', completion: '0' },
        architecture: { output_modalities: ['image'] },
      },
    ],
  });

  const ids = catalog.models.map((m) => m.id);
  assert.deepEqual(ids, ['openrouter/free', 'meta-llama/llama-4-scout:free']);
  assert.equal(catalog.models[1].supportsTools, true);
  assert.equal(catalog.paidBlockedCount, 4);
  assert.equal(catalog.nonChatFilteredCount, 2);

  // Layer 3 proxy guard blocks paid OpenRouter slug & openrouter/auto when freeOnlyLock is true
  assert.equal(
    checkFreeOnlyProxyBlock('openrouter', 'POST', { model: 'prime-intellect/intellect-4' }, true).blocked,
    true
  );
  assert.equal(
    checkFreeOnlyProxyBlock('openrouter', 'POST', { model: 'openrouter/auto' }, true).blocked,
    true
  );
  assert.equal(
    checkFreeOnlyProxyBlock('openrouter', 'POST', { model: 'openrouter/free' }, true).blocked,
    false
  );
  // Client-supplied freeOnlyLock: false MUST NOT bypass server-enforced Free-Only Lock
  assert.equal(
    checkFreeOnlyProxyBlock('openrouter', 'POST', { model: 'prime-intellect/intellect-4' }, false).blocked,
    true
  );
});

test('Kilo, Z.AI, and SiliconFlow strict free-only admission rules', () => {
  const kilo = filterKiloFreeModels({
    data: [
      { id: 'kilo-auto/free', pricing: { prompt: '0', completion: '0' } },
      { id: 'kilo-auto/frontier', pricing: { prompt: '0.003', completion: '0.015' } },
      { id: 'kilo-auto/efficient', pricing: { prompt: '0.0005', completion: '0.001' } },
      { id: 'some/paid', pricing: { prompt: '0.001', completion: '0.002' } },
    ],
  });
  assert.deepEqual(kilo.models.map((m) => m.id), ['kilo-auto/free']);
  assert.equal(kilo.paidBlockedCount, 3);
  assert.equal(checkFreeOnlyProxyBlock('kilo', 'POST', { model: 'kilo-auto/frontier' }, true).blocked, true);
  assert.equal(checkFreeOnlyProxyBlock('kilo', 'POST', { model: 'kilo-auto/free' }, true).blocked, false);

  const zai = filterZaiFreeModels({
    data: [{ id: 'glm-4.7-flash' }, { id: 'glm-5' }, { id: 'glm-4-plus' }],
  });
  assert.deepEqual(zai.models.map((m) => m.id), ['glm-4.7-flash']);
  assert.equal(zai.paidBlockedCount, 2);
  assert.equal(checkFreeOnlyProxyBlock('zai', 'POST', { model: 'glm-5' }, true).blocked, true);
  assert.equal(checkFreeOnlyProxyBlock('zai', 'POST', { model: 'glm-4.7-flash' }, true).blocked, false);

  const sf = filterSiliconFlowFreeModels({
    data: [
      { id: 'Qwen/Qwen2.5-7B-Instruct', is_free: true },
      { id: 'Pro/deepseek-ai/DeepSeek-R1', is_free: true },
      { id: 'unknown/model' },
      { id: 'paid/model', pricing: { prompt: '0.001', completion: '0.002' } },
    ],
  });
  assert.deepEqual(sf.models.map((m) => m.id), ['Qwen/Qwen2.5-7B-Instruct']);
  assert.equal(sf.paidBlockedCount, 3);
  assert.equal(checkFreeOnlyProxyBlock('siliconflow', 'POST', { model: 'Pro/deepseek-ai/DeepSeek-R1' }, true).blocked, true);
});

test('Non-chat filtering for Gemini, Groq, Cohere, NVIDIA, and Cloudflare', () => {
  const gem = filterGeminiFreeModels({
    models: [
      { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-image', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-2.5-flash-tts', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-live-2.5', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/imagen-3.0', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    ],
  });
  assert.deepEqual(gem.models.map((m) => m.id), ['gemini-2.5-flash']);

  const groq = filterGroqChatModels({
    data: [
      { id: 'llama-3.3-70b-versatile' },
      { id: 'whisper-large-v3' },
      { id: 'canopylabs/orpheus-v1-english' },
      { id: 'meta-llama/llama-guard-4-12b' },
      { id: 'openai/gpt-oss-safeguard-20b' },
    ],
  });
  assert.deepEqual(groq.models.map((m) => m.id), ['llama-3.3-70b-versatile']);

  const cohere = filterCohereChatModels({
    models: [
      { name: 'command-a-03-2025', endpoints: ['chat'], is_deprecated: false },
      { name: 'embed-english-v3.0', endpoints: ['embed'], is_deprecated: false },
      { name: 'command-old', endpoints: ['chat'], is_deprecated: true },
    ],
  });
  assert.deepEqual(cohere.models.map((m) => m.id), ['command-a-03-2025']);

  const nv = filterNvidiaActiveModels({
    data: [
      { id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
      { id: 'meta/llama-3.3-70b-instruct' },
      { id: 'bigcode/starcoder2-15b' },
      { id: 'nvidia/nv-embedqa-e5-v5' },
    ],
  });
  assert.deepEqual(nv.models.map((m) => m.id), ['nvidia/nemotron-3.5-super-vl-120b-a12b']);

  const cf = filterCloudflareTextModels({
    result: [
      { name: '@cf/meta/llama-3.3-70b-instruct-fp8-fast', task: { name: 'Text Generation' }, deprecated: false },
      { name: '@cf/openai/whisper', task: { name: 'Automatic Speech Recognition' }, deprecated: false },
      { name: '@cf/baai/bge-base-en-v1.5', task: { name: 'Text Embeddings' }, deprecated: false },
      { name: '@cf/old/llama-2', task: { name: 'Text Generation' }, deprecated: true },
    ],
  });
  assert.deepEqual(cf.models.map((m) => m.id), ['@cf/meta/llama-3.3-70b-instruct-fp8-fast']);

  // Cloudflare safe query string allowed; arbitrary query strings still blocked
  const cfAcc = '0123456789abcdef0123456789abcdef';
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'cloudflare',
      accountId: cfAcc,
      path: `/client/v4/accounts/${cfAcc}/ai/models/search?task=Text%20Generation&hide_experimental=true&include_deprecated=false`,
      method: 'GET',
    }).ok,
    true
  );
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'cloudflare',
      accountId: cfAcc,
      path: `/client/v4/accounts/${cfAcc}/ai/models/search?evil=1`,
      method: 'GET',
    }).ok,
    false
  );
});

test('autoHealRouterEntries migrates paid OpenRouter & retired NVIDIA routes keeping API keys intact', () => {
  const orPaid = createRouterEntry('openrouter', 'sk-or-v1-keepThisKey12345678', {
    id: 'or1',
    modelMode: 'pinned',
    defaultModel: 'prime-intellect/intellect-4',
    status: 'exhausted_402',
  });
  const nvRetired = createRouterEntry('nvidia', 'nvapi-keepNvidiaKey12345678', {
    id: 'nv1',
    modelMode: 'pinned',
    defaultModel: 'meta/llama-3.3-70b-instruct',
    lastStatus: 410,
    lastError: 'The model has reached its end of life',
  });
  const nvCode = createRouterEntry('nvidia', 'nvapi-keepNvidiaKey22222222', {
    id: 'nv2',
    modelMode: 'pinned',
    defaultModel: 'bigcode/starcoder2-15b',
  });
  const rt: AiRouterConfig = {
    ...createDefaultAiRouter(),
    freeOnlyLock: true,
    entries: [orPaid, nvRetired, nvCode],
  };

  const healed = autoHealRouterEntries(rt);
  assert.equal(healed.healedCount, 3);
  assert.ok(healed.summary?.includes('Free-Only Lock auto-switched'));
  assert.ok(healed.summary?.includes('openrouter/free'));
  assert.equal(healed.config.entries[0].apiKey, 'sk-or-v1-keepThisKey12345678');
  assert.equal(healed.config.entries[0].defaultModel, 'openrouter/free');
  assert.equal(healed.config.entries[0].modelMode, 'auto');
  assert.equal(healed.config.entries[1].apiKey, 'nvapi-keepNvidiaKey12345678');
  assert.equal(healed.config.entries[1].defaultModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.equal(healed.config.entries[2].apiKey, 'nvapi-keepNvidiaKey22222222');
  assert.equal(healed.config.entries[2].defaultModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
});

test('deduplicated syncProviderFreeCatalog: 21 concurrent NVIDIA calls trigger exactly 1 fetch', async () => {
  __resetInFlightCatalogSyncsForTests();
  let fetchCount = 0;
  const mockFetch: typeof fetch = async () => {
    fetchCount++;
    await new Promise((r) => setTimeout(r, 15));
    return new Response(
      JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
  const seed = createRouterEntry('nvidia', 'nvapi-seedkey1234567890');
  const results = await Promise.all(
    Array.from({ length: 21 }, () => syncProviderFreeCatalog('nvidia', seed, { fetchImpl: mockFetch }))
  );
  assert.equal(fetchCount, 1);
  assert.equal(results.length, 21);
  assert.equal(results[0].models[0].id, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
});

test('quota-safe testRouterEntry uses GET catalog checks and zero POST calls by default', async () => {
  const seenMethods: string[] = [];
  const mockFetch: typeof fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body || '{}')) as { method?: string; path?: string };
    seenMethods.push(`${body.method || 'POST'} ${body.path || ''}`);
    if (body.path === '/api/v1/key') {
      return new Response(JSON.stringify({ data: { free_model_daily_requests: { used: 1, limit: 50 } } }), { status: 200 });
    }
    return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200 });
  };

  const nvEntry = createRouterEntry('nvidia', 'nvapi-catalogcheck123456');
  const nvRes = await testRouterEntry(nvEntry, { fetchImpl: mockFetch, probeMode: 'catalog' });
  assert.equal(nvRes.ok, true);
  assert.deepEqual(seenMethods, ['GET /models']);

  const orEntry = createRouterEntry('openrouter', 'sk-or-v1-catalogcheck12345');
  const orRes = await testRouterEntry(orEntry, { fetchImpl: mockFetch, probeMode: 'catalog' });
  assert.equal(orRes.ok, true);
  assert.equal(seenMethods[1], 'GET /api/v1/key');
});

test('modelHealthCache quarantine durations: 402 permanent, 410 7d, 404 24h, 503 non-quarantine', () => {
  const nowMs = Date.UTC(2026, 11, 20, 10, 0, 0);
  let cache = recordModelHealthFailure({}, 'openrouter', 'paid/model', 402, 'Payment Required', nowMs);
  assert.equal(isModelQuarantined(cache, 'openrouter', 'paid/model', true, nowMs + 365 * 86_400_000), true);
  assert.equal(isModelQuarantined(cache, 'openrouter', 'paid/model', false, nowMs), false);

  cache = recordModelHealthFailure(cache, 'nvidia', 'nvidia/old-model', 410, 'End of life', nowMs);
  assert.equal(isModelQuarantined(cache, 'nvidia', 'nvidia/old-model', true, nowMs + QUARANTINE_410_MS - 1000), true);
  assert.equal(isModelQuarantined(cache, 'nvidia', 'nvidia/old-model', true, nowMs + QUARANTINE_410_MS + 1000), false);

  cache = recordModelHealthFailure(cache, 'groq', 'missing-model', 404, 'Not found', nowMs);
  assert.equal(isModelQuarantined(cache, 'groq', 'missing-model', true, nowMs + QUARANTINE_404_MS - 1000), true);
  assert.equal(isModelQuarantined(cache, 'groq', 'missing-model', true, nowMs + QUARANTINE_404_MS + 1000), false);

  cache = recordModelHealthFailure(cache, 'nvidia', 'nvidia/busy-model', 503, 'Overloaded', nowMs);
  assert.equal(isModelQuarantined(cache, 'nvidia', 'nvidia/busy-model', true, nowMs), false);

  // Manual un-quarantine clears it
  cache = unquarantineModel(cache, 'openrouter', 'paid/model');
  assert.equal(isModelQuarantined(cache, 'openrouter', 'paid/model', true, nowMs), false);
});

test('smart scorer picks fastest on fastest profile, tool-capable on coding profile, and Layer 3 blocks paid model in streamViaAiRouter', async () => {
  const nowMs = Date.now();
  const slowNoTools = createRouterEntry('cloudflare', 'cf-slow-notools-123456', {
    id: 'cf_slow',
    supportsTools: false,
    defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    priorityOrder: 0,
  });
  const fastTools = createRouterEntry('groq', 'gsk_fasttools1234567890', {
    id: 'gq_fast',
    supportsTools: true,
    defaultModel: 'llama-3.3-70b-versatile',
    priorityOrder: 1,
  });
  let healthCache = recordModelHealthSuccess({}, 'cloudflare', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
    latencyMs: 3200,
    nowMs,
  });
  healthCache = recordModelHealthSuccess(healthCache, 'groq', 'llama-3.3-70b-versatile', {
    latencyMs: 180,
    usedTools: true,
    nowMs,
  });

  const fastestScoreGroq = scoreRouterCandidate(fastTools, 'llama-3.3-70b-versatile', {
    profile: 'fastest',
    healthCache,
  });
  const fastestScoreCf = scoreRouterCandidate(slowNoTools, '@cf/meta/llama-3.3-70b-instruct-fp8-fast', {
    profile: 'fastest',
    healthCache,
  });
  assert.ok(fastestScoreGroq > fastestScoreCf);

  const rt: AiRouterConfig = {
    ...createDefaultAiRouter(),
    mode: 'coding',
    autoRoutingProfile: 'coding',
    modelHealthCache: healthCache,
    entries: [slowNoTools, fastTools],
  };
  assert.equal(isFreeOnlyLockEnabled(rt), true);
  assert.equal(selectRouterCandidates(rt, { preferTools: true, nowMs }).candidates[0].id, 'gq_fast');

  // Layer 3 client dispatch NEVER sends a paid OpenRouter slug to fetch when Free-Only Lock is ON
  let fetchCalled = false;
  const events: Array<{ type: string; message?: string }> = [];
  const orPaidRt: AiRouterConfig = {
    ...createDefaultAiRouter(),
    freeOnlyLock: true,
    autoFallbackToFreeLlm: false,
    autoFallbackToOllama: false,
    entries: [createRouterEntry('openrouter', 'sk-or-v1-neverSendPaid12345', { id: 'or_p' })],
  };
  await dispatchProviderRequest(
    'stream',
    {
      id: 'router',
      label: 'AI Router',
      enabled: true,
      protocol: 'openai',
      baseUrl: 'router://auto',
      defaultModel: 'auto',
      models: ['auto'],
      transport: 'proxy',
      requiresKey: false,
    },
    {
      req: { model: 'openrouter:prime-intellect/intellect-4', messages: [{ role: 'user', content: 'hi' }] },
      onEvent: (ev) => events.push(ev as never),
    },
    {
      aiRouter: orPaidRt,
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('Should never dispatch paid model under Free-Only Lock');
      },
    }
  );
  assert.equal(fetchCalled, false);
  assert.ok(events.some((e) => e.type === 'error'));
});

test('detectProviderFromKeyPrefix detects unambiguous prefixes and returns null for unprefixed keys', () => {
  assert.equal(detectProviderFromKeyPrefix('nvapi-abc123456'), 'nvidia');
  assert.equal(detectProviderFromKeyPrefix('sk-or-v1-abc123456'), 'openrouter');
  assert.equal(detectProviderFromKeyPrefix('gsk_abc123456'), 'groq');
  assert.equal(detectProviderFromKeyPrefix('AIzaSyAbc123456'), 'gemini');
  assert.equal(detectProviderFromKeyPrefix('my-unprefixed-cohere-token'), null);
});

test('custom remote endpoint blocked by Free-Only Lock unless marked free/local; loopback always allowed', () => {
  assert.equal(
    isModelAllowedUnderFreeLock('custom', 'local-model', {
      entry: { baseUrl: 'http://127.0.0.1:8080/v1', isFreeLocal: false },
    }).allowed,
    true
  );
  assert.equal(
    isModelAllowedUnderFreeLock('custom', 'remote-model', {
      entry: { baseUrl: 'https://paid.example.com/v1', isFreeLocal: false },
    }).allowed,
    false
  );
  assert.equal(
    isModelAllowedUnderFreeLock('custom', 'free-remote', {
      entry: { baseUrl: 'https://free.example.com/v1', isFreeLocal: true },
    }).allowed,
    true
  );
});

test('HTTP 400 DEGRADED function quarantines model (30m) and auto-fails over inside router:nvidia without poisoning key', async () => {
  const nowMs = Date.now();
  const degradedPayload = JSON.stringify({
    status: 400,
    title: 'Bad Request',
    detail: "Function id '948fe171-ce7a-4332-8bc0-5e14e90259f9': DEGRADED function cannot be invoked",
  });

  // 1) Classifier treats DEGRADED 400 and no JetStream ack 503 as retryable model outages (30m)
  const clsDegraded = classifyRouterError({
    providerId: 'nvidia',
    status: 400,
    message: degradedPayload,
    nowMs,
  });
  assert.equal(clsDegraded.rotate, true);
  assert.equal(clsDegraded.globalBlock, false);
  assert.equal(clsDegraded.kind, 'model_overload');
  assert.equal(clsDegraded.cooldownMs, QUARANTINE_DEGRADED_MS);

  const clsJet = classifyRouterError({
    providerId: 'nvidia',
    status: 503,
    message: 'no JetStream ack received for endpoint',
    nowMs,
  });
  assert.equal(clsJet.rotate, true);
  assert.equal(clsJet.globalBlock, false);
  assert.equal(clsJet.cooldownMs, QUARANTINE_DEGRADED_MS);

  const jetCache = recordModelHealthFailure({}, 'nvidia', 'nvidia/jetstream-model', 503, 'no JetStream ack', nowMs);
  assert.equal(isModelQuarantined(jetCache, 'nvidia', 'nvidia/jetstream-model', true, nowMs + QUARANTINE_DEGRADED_MS - 1000), true);
  assert.equal(isModelQuarantined(jetCache, 'nvidia', 'nvidia/jetstream-model', true, nowMs + QUARANTINE_DEGRADED_MS + 1000), false);

  // 2) Single NVIDIA key pinned to ultra-550b (or chosen first via verified health) fails over transparently to super-vl-120b
  const nvEntry = createRouterEntry('nvidia', 'nvapi-testhealthykey12345', {
    id: 'nv_single',
    modelMode: 'pinned',
    defaultModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    priorityOrder: 0,
  }, nowMs);
  let router: AiRouterConfig = {
    ...createDefaultAiRouter(),
    mode: 'balanced',
    autoFallbackToFreeLlm: false,
    entries: [nvEntry],
    providerCatalogs: {
      nvidia: {
        providerId: 'nvidia',
        source: 'live',
        fetchedAt: nowMs,
        paidBlockedCount: 0,
        nonChatFilteredCount: 0,
        models: [
          { id: 'nvidia/nemotron-3-ultra-550b-a55b', providerId: 'nvidia', label: 'Ultra 550B', verifiedFree: true, pricingReason: 'trial', supportsTools: true },
          { id: 'nvidia/nemotron-3.5-super-vl-120b-a12b', providerId: 'nvidia', label: 'Super VL 120B', verifiedFree: true, pricingReason: 'trial', supportsTools: true },
        ],
      },
    },
  };

  const makeMockFetch = (calls: string[]): typeof fetch => async (_url, init) => {
    const parsed = JSON.parse(String(init?.body || '{}')) as { body?: { model?: string } };
    const model = parsed.body?.model || '';
    calls.push(model);
    if (model === 'nvidia/nemotron-3-ultra-550b-a55b') {
      return new Response(degradedPayload, { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    const sse =
      'data: {"id":"1","choices":[{"delta":{"content":"Hello."}}]}\n\n' +
      'data: {"id":"1","choices":[{"delta":{},"finish_reason":"stop"}]}\n\n' +
      'data: [DONE]\n\n';
    return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };

  const routerProvider = {
    id: 'router' as const,
    label: 'AI Router · Auto',
    enabled: true,
    protocol: 'openai' as const,
    baseUrl: '',
    defaultModel: 'auto',
    models: ['auto'],
    transport: 'proxy' as const,
    requiresKey: false,
  };

  const turn1Calls: string[] = [];
  const turn1Events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    routerProvider,
    {
      req: { model: 'nvidia', messages: [{ role: 'user', content: 'hi' }] },
      onEvent: (ev) => turn1Events.push(ev),
    },
    {
      aiRouter: router,
      onAiRouterChange: (next) => { router = next; },
      fetchImpl: makeMockFetch(turn1Calls),
    }
  );

  // Turn 1 tried ultra-550b -> got 400 DEGRADED -> immediately rolled onto super-vl-120b!
  assert.deepEqual(turn1Calls, [
    'nvidia/nemotron-3-ultra-550b-a55b',
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
  ]);
  assert.equal(turn1Events.some((e) => e.type === 'text' && e.delta === 'Hello.'), true);
  assert.equal(turn1Events.some((e) => e.type === 'error'), false);

  // Key itself is healthy (NOT invalid or error), and ultra-550b is quarantined for 30m
  assert.equal(router.entries[0].status, 'ready');
  assert.equal(isModelQuarantined(router.modelHealthCache, 'nvidia', 'nvidia/nemotron-3-ultra-550b-a55b', true, Date.now()), true);
  assert.equal(
    isModelQuarantined(router.modelHealthCache, 'nvidia', 'nvidia/nemotron-3-ultra-550b-a55b', true, Date.now() + QUARANTINE_DEGRADED_MS + 5000),
    false
  );

  // Turn 2 skips the quarantined degraded model completely!
  const turn2Calls: string[] = [];
  const turn2Events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    routerProvider,
    {
      req: { model: 'nvidia', messages: [{ role: 'user', content: 'hello again' }] },
      onEvent: (ev) => turn2Events.push(ev),
    },
    {
      aiRouter: router,
      onAiRouterChange: (next) => { router = next; },
      fetchImpl: makeMockFetch(turn2Calls),
    }
  );
  assert.deepEqual(turn2Calls, ['nvidia/nemotron-3.5-super-vl-120b-a12b']);
  assert.equal(turn2Events.some((e) => e.type === 'text' && e.delta === 'Hello.'), true);
});

test('generic HTTP 400 client errors still do NOT retry or quarantine models', () => {
  const nowMs = Date.now();
  const clientErrors = [
    'invalid schema for response_format',
    'malformed JSON in request body',
    'context_length_exceeded: maximum context length is 8192 tokens',
    'request blocked by safety policy',
  ];
  for (const msg of clientErrors) {
    const cls = classifyRouterError({ providerId: 'nvidia', status: 400, message: msg, nowMs });
    assert.equal(cls.rotate, false, `Expected non-retryable for: ${msg}`);
    assert.equal(cls.globalBlock, false);
    assert.equal(cls.kind, 'non_key_error');
    const cache = recordModelHealthFailure({}, 'nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b', 400, msg, nowMs);
    assert.equal(isModelQuarantined(cache, 'nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b', true, nowMs), false);
  }
});

test('zero leftover error hint strings mentioning retired meta/llama-3.3-70b-instruct or bigcode/starcoder2-15b in src/', () => {
  const srcRoot = path.resolve(process.cwd(), 'src');
  const walk = (dir: string): string[] => {
    const out: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const file of walk(srcRoot)) {
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      // Allow Cloudflare @cf/ model slugs and RETIRED_NVIDIA_MODELS blocklist entries
      const isCloudflare = line.includes('@cf/meta/llama-3.3-70b-instruct');
      const isRetiredBlocklist =
        file.endsWith('routerProviders.ts') &&
        ((lines[idx - 1] || '').includes('RETIRED_NVIDIA_MODELS') ||
          (lines[idx - 2] || '').includes('RETIRED_NVIDIA_MODELS'));
      const isRegex = line.includes('starcoder2') && line.includes('NVIDIA_NON_CHAT_RE');
      if (isCloudflare || isRetiredBlocklist) return;
      assert.equal(
        line.includes('meta/llama-3.3-70b-instruct'),
        false,
        `Unexpected meta/llama-3.3-70b-instruct reference in ${file}:${idx + 1}`
      );
      if (!isRegex) {
        assert.equal(
          line.includes('bigcode/starcoder2-15b'),
          false,
          `Unexpected bigcode/starcoder2-15b reference in ${file}:${idx + 1}`
        );
      }
    });
  }
});
