import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkFreeOnlyProxyBlock,
  validateRouterProxyTarget,
} from './routerProxy.js';
import { redactServerSecrets } from './security/redact.js';
import {
  isRouterProviderPresetListClean,
  ROUTER_PROVIDER_PRESETS,
} from '../src/lib/routerProviders.js';
import {
  EXCLUDED_PROVIDER_INVENTORY,
  getCatalogCounts,
  INDEPENDENT_PROVIDER_CATALOG,
} from '../src/lib/providerCatalog.js';
import {
  assertCapabilityMatch,
  canExecuteProvider,
  executeIntegratedSearchAdapter,
  getCapabilityDescriptor,
  isChatInferenceProvider,
} from '../src/lib/providerAdapters.js';
import {
  filterNvidiaActiveModels,
  isModelAllowedUnderFreeLock,
  isToolUnsupportedMessage,
} from '../src/lib/freeCatalogEngine.js';
import {
  classifyRouterError,
  parseRouterTarget,
} from '../src/lib/aiRouter.js';
import {
  sanitizeNvidiaCompatBody,
  serializeOpenAiCompatMessages,
} from '../src/lib/openAiCompat.js';
import { generateBridgePairingToken } from '../src/lib/pkce.js';
import { redactSecrets } from '../src/lib/security.js';

test('Phase 29: Free-Only Lock fails closed on /api/router/proxy when omitted', () => {
  // Omitting freeOnlyLock (undefined) must enforce Free-Only Lock
  assert.equal(
    checkFreeOnlyProxyBlock('openrouter', 'POST', { model: 'openai/gpt-4o' }, undefined).blocked,
    true
  );
  assert.equal(
    checkFreeOnlyProxyBlock('openrouter', 'POST', { model: 'openrouter/free' }, undefined).blocked,
    false
  );
  assert.equal(
    checkFreeOnlyProxyBlock('routeway', 'POST', { model: 'gpt-4o' }, undefined).blocked,
    true
  );
  assert.equal(
    checkFreeOnlyProxyBlock('routeway', 'POST', { model: 'llama-3.3-70b-instruct:free' }, undefined).blocked,
    false
  );
  // Unverified unknown slugs blocked on server proxy when locked
  assert.equal(
    checkFreeOnlyProxyBlock('siliconflow', 'POST', { model: 'unverified/paid-model' }, true).blocked,
    true
  );
  assert.equal(
    checkFreeOnlyProxyBlock('siliconflow', 'POST', { model: 'Qwen/Qwen2.5-7B-Instruct' }, true).blocked,
    false
  );
  assert.equal(
    checkFreeOnlyProxyBlock('llm7', 'POST', { model: 'default' }, true).blocked,
    true
  );
  // Client-supplied false MUST NEVER disable the server-enforced Free-Only Lock
  assert.equal(
    checkFreeOnlyProxyBlock('openrouter', 'POST', { model: 'openai/gpt-4o' }, false).blocked,
    true
  );
  assert.equal(
    checkFreeOnlyProxyBlock('routeway', 'POST', { model: 'gpt-4o' }, false).blocked,
    true
  );
  assert.equal(
    checkFreeOnlyProxyBlock('siliconflow', 'POST', { model: 'unverified/paid-model' }, false).blocked,
    true
  );
  assert.equal(
    checkFreeOnlyProxyBlock('nvidia', 'POST', { model: 'vendor/paid-mystery-model' }, false).blocked,
    true
  );
  assert.equal(
    checkFreeOnlyProxyBlock('groq', 'POST', { model: 'unverified/groq-paid-model' }, false).blocked,
    true
  );
  assert.equal(
    checkFreeOnlyProxyBlock('gemini', 'POST', { model: 'gemini-unverified-paid' }, false).blocked,
    true
  );
  // Missing/empty model IDs and generic auto aliases MUST be rejected on POST
  assert.equal(checkFreeOnlyProxyBlock('openrouter', 'POST', {}, false).blocked, true);
  assert.equal(checkFreeOnlyProxyBlock('openrouter', 'POST', { model: '   ' }, false).blocked, true);
  assert.equal(checkFreeOnlyProxyBlock('openrouter', 'POST', { model: 'auto' }, false).blocked, true);
  assert.equal(checkFreeOnlyProxyBlock('openrouter', 'POST', { model: 'openrouter/auto' }, false).blocked, true);
  assert.equal(checkFreeOnlyProxyBlock('nvidia', 'POST', { model: 'auto' }, false).blocked, true);
  assert.equal(checkFreeOnlyProxyBlock('kilo', 'POST', { model: 'kilo-auto/free' }, false).blocked, false);

  // Unknown/empty/auto also rejected directly in isModelAllowedUnderFreeLock
  assert.equal(isModelAllowedUnderFreeLock('nvidia', '').allowed, false);
  assert.equal(isModelAllowedUnderFreeLock('nvidia', 'auto').allowed, false);
  assert.equal(isModelAllowedUnderFreeLock('openrouter', 'auto').allowed, false);
  assert.equal(isModelAllowedUnderFreeLock('openrouter', 'openrouter/auto').allowed, false);
  assert.equal(isModelAllowedUnderFreeLock('openrouter', 'openrouter/free').allowed, true);
  assert.equal(isModelAllowedUnderFreeLock('kilo', 'kilo-auto/free').allowed, true);
  assert.equal(isModelAllowedUnderFreeLock('nvidia', 'vendor/paid-mystery-model').allowed, false);
  assert.equal(isModelAllowedUnderFreeLock('siliconflow', 'unknown/model', { allowUnknownCatalog: true }).allowed, false);
  assert.equal(isModelAllowedUnderFreeLock('modelscope', 'unknown/model', { allowCuratedFallback: true }).allowed, false);
});

test('Phase 29: routerProxy allowlist accepts verified new presets and blocks custom/SSRF', () => {
  const verifiedNew = [
    'ovh',
    'aihorde',
    'pollinations',
    'requesty',
    'typhoon',
    'routeway',
    'voidai',
    'modelscope',
    'sealion',
    'llm7',
  ];
  for (const providerId of verifiedNew) {
    const res = validateRouterProxyTarget({
      providerId,
      path: '/chat/completions',
      method: 'POST',
    });
    assert.equal(res.ok, true, `Expected ${providerId} to pass allowlist validation`);
  }

  // Custom must stay rejected from /api/router/proxy
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'custom',
      path: '/chat/completions',
      method: 'POST',
      targetUrl: 'https://example.com/v1/chat/completions',
    }).ok,
    false
  );

  // SSRF host override rejected even for valid provider
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'ovh',
      path: '/chat/completions',
      method: 'POST',
      targetUrl: 'http://169.254.169.254/latest/meta-data/',
    }).ok,
    false
  );

  // Query string injection rejected
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'routeway',
      path: '/models?evil=1',
      method: 'GET',
    }).ok,
    false
  );
});

test('Phase 29: Secret redaction covers new provider key prefixes and env secret values', () => {
  const samples = [
    'hf_abcdefghijklmnopqrstuv1234',
    'csk-abcdefghijklmnopqrstuv1234',
    'r8_abcdefghijklmnopqrstuv1234',
    'exa-abcdefghijklmnop1234',
    'tvly-abcdefghijklmnop1234',
    'sk-proj-abcdefghijklmnopqrstuv1234',
  ];
  for (const sample of samples) {
    const clientOut = redactSecrets(`Upstream error with key ${sample}`);
    assert.equal(clientOut.includes(sample), false, `Client redaction leaked ${sample}`);
    const serverOut = redactServerSecrets(`Upstream error with key ${sample}`);
    assert.equal(serverOut.includes(sample), false, `Server redaction leaked ${sample}`);
  }

  const prev = process.env.EXA_API_KEY;
  process.env.EXA_API_KEY = 'synthetic-exa-env-secret-999999';
  try {
    const out = redactServerSecrets('Debug dump: synthetic-exa-env-secret-999999');
    assert.equal(out.includes('synthetic-exa-env-secret-999999'), false);
  } finally {
    if (prev === undefined) delete process.env.EXA_API_KEY;
    else process.env.EXA_API_KEY = prev;
  }
});

test('Phase 29: CSPRNG bridge pairing token generates unique hex tokens', () => {
  const t1 = generateBridgePairingToken();
  const t2 = generateBridgePairingToken();
  assert.match(t1, /^[a-f0-9]{36}$/);
  assert.match(t2, /^[a-f0-9]{36}$/);
  assert.notEqual(t1, t2);
});

test('Phase 29: Independent provider catalog integrity and Free-Only Lock alignment', () => {
  // Excluded providers must never enter ROUTER_PROVIDER_PRESETS
  assert.equal(isRouterProviderPresetListClean(), true);
  assert.ok(ROUTER_PROVIDER_PRESETS.length >= 21); // 20 inference + custom

  const counts = getCatalogCounts();
  assert.equal(counts.inferencePresets, 20);
  assert.equal(counts.integratedCount, 19);
  assert.equal(counts.serverSearchCount, 2);
  assert.equal(counts.catalogOnlyCount, 8);
  assert.ok(counts.searchResearch >= 4);
  assert.ok(counts.audioSpeech >= 3);
  assert.ok(counts.imageVision >= 2);
  assert.ok(counts.excludedCount >= 6);

  // Every excluded provider must be disallowed under Free-Only Lock
  for (const excluded of EXCLUDED_PROVIDER_INVENTORY) {
    assert.equal(
      excluded.freeEligibility.allowedUnderFreeLock,
      false,
      `Excluded provider ${excluded.id} must not be allowed under Free-Only Lock`
    );
  }

  // Non-chat capability services must never be treated as chat inference providers
  assert.equal(isChatInferenceProvider('tavily'), false);
  assert.equal(isChatInferenceProvider('cartesia'), false);
  assert.equal(isChatInferenceProvider('moondream'), false);
  assert.equal(isChatInferenceProvider('llm7'), false);
  assert.equal(isChatInferenceProvider('nvidia'), true);
  assert.equal(canExecuteProvider('nvidia'), true);
  assert.equal(canExecuteProvider('tavily'), true);
  assert.equal(canExecuteProvider('firecrawl'), true);
  assert.equal(canExecuteProvider('exa'), false);
  assert.equal(canExecuteProvider('cartesia'), false);
  assert.equal(canExecuteProvider('moondream'), false);
  assert.equal(canExecuteProvider('llm7'), false);
  assert.equal(canExecuteProvider('cerebras'), false);
  assert.equal(assertCapabilityMatch('tavily', 'inference').ok, false);
  assert.equal(assertCapabilityMatch('tavily', 'search_research').ok, true);
  assert.equal(assertCapabilityMatch('exa', 'search_research').ok, false);
  assert.equal(assertCapabilityMatch('cerebras', 'inference').ok, false);

  const desc = getCapabilityDescriptor('exa');
  assert.ok(desc);
  assert.equal(desc!.isChatCompatible, false);
  assert.equal(desc!.executionStatus, 'catalog_only');
  assert.equal(desc!.isExecutable, false);
  assert.equal(desc!.executionRoute, '');
  assert.equal(desc!.authHeader, 'x-api-key');

  const tavilyDesc = getCapabilityDescriptor('tavily');
  assert.ok(tavilyDesc);
  assert.equal(tavilyDesc!.executionStatus, 'server_search_endpoint');
  assert.equal(tavilyDesc!.isExecutable, true);
  assert.equal(tavilyDesc!.executionRoute, '/api/integrations/search');
  assert.equal(tavilyDesc!.authHeader, 'x-search-api-key');

  // Verify no unverified/excluded catalog entry is flagged allowedUnderFreeLock
  for (const entry of INDEPENDENT_PROVIDER_CATALOG) {
    if (entry.freeEligibility.status === 'unverified_free') {
      assert.equal(entry.freeEligibility.allowedUnderFreeLock, false);
    }
  }

  // Verify parseRouterTarget resolves new provider IDs cleanly
  assert.deepEqual(parseRouterTarget('router:ovh:Meta-Llama-3_3-70B-Instruct'), {
    mode: 'provider-model',
    filterProviderId: 'ovh',
    pinnedModelId: 'Meta-Llama-3_3-70B-Instruct',
    canonical: 'router:ovh:Meta-Llama-3_3-70B-Instruct',
  });
  assert.equal(isModelAllowedUnderFreeLock('routeway', 'llama-3.3-70b-instruct:free').allowed, true);
  assert.equal(isModelAllowedUnderFreeLock('routeway', 'llama-3.3-70b-instruct').allowed, false);
});

test('Phase 29: OpenAI-compat serializer drops orphaned tool role messages and sanitizes NVIDIA NIM payloads', () => {
  const serialized = serializeOpenAiCompatMessages([
    { role: 'user', content: 'Hello' },
    // Orphaned tool message with no preceding assistant tool_call — must be dropped!
    { role: 'tool', content: 'orphan result', toolCallId: 'call_orphan' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'call_valid_1', name: 'read_file', arguments: { path: 'a.ts' } }],
    },
    { role: 'tool', content: 'file body', toolCallId: 'call_valid_1' },
    // Duplicate tool response for same ID — must be dropped!
    { role: 'tool', content: 'dup body', toolCallId: 'call_valid_1' },
    { role: 'user', content: 'Thanks' },
  ]);

  const roles = serialized.map((m) => m.role);
  assert.deepEqual(roles, ['user', 'assistant', 'tool', 'user']);
  assert.equal(serialized[2].tool_call_id, 'call_valid_1');

  // NVIDIA NIM body sanitizer strips legacy fields, softens required tool_choice, and drops tools on deepseek-r1
  const normalized = sanitizeNvidiaCompatBody(
    {
      model: 'qwen/qwen2.5-coder-32b-instruct',
      functions: [{ name: 'old' }],
      function_call: 'auto',
      tool_choice: 'required',
      tools: [{ type: 'function', function: { name: 'read_file' } }],
    },
    'qwen/qwen2.5-coder-32b-instruct'
  );
  assert.equal('functions' in normalized, false);
  assert.equal('function_call' in normalized, false);
  assert.equal(normalized.tool_choice, 'auto');
  assert.ok(Array.isArray(normalized.tools));

  const r1Body = sanitizeNvidiaCompatBody(
    {
      model: 'deepseek-ai/deepseek-r1',
      tools: [{ type: 'function', function: { name: 'read_file' } }],
      tool_choice: 'auto',
    },
    'deepseek-ai/deepseek-r1'
  );
  assert.equal('tools' in r1Body, false);
  assert.equal('tool_choice' in r1Body, false);
});

test('Phase 29: NVIDIA NIM HTTP 400 error classification distinguishes degraded vs tool-unsupported vs retired', () => {
  assert.equal(
    isToolUnsupportedMessage('Tool use has not been enabled, because it is unsupported by this model'),
    true
  );
  assert.equal(isToolUnsupportedMessage('Invalid JSON syntax in request body'), false);

  const toolErr = classifyRouterError({
    providerId: 'nvidia',
    status: 400,
    message: 'Tool use has not been enabled, because it is unsupported by deepseek-r1',
  });
  assert.equal(toolErr.rotate, false);
  assert.equal(toolErr.label, 'Tool calling unsupported (400)');

  const degradedErr = classifyRouterError({
    providerId: 'nvidia',
    status: 400,
    message: 'DEGRADED function cannot be invoked',
  });
  assert.equal(degradedErr.rotate, true);
  assert.equal(degradedErr.kind, 'model_overload');
  assert.equal(degradedErr.label, 'Degraded (400)');

  const retiredErr = classifyRouterError({
    providerId: 'nvidia',
    status: 410,
    message: 'Model has reached its end of life',
  });
  assert.equal(retiredErr.rotate, true);
  assert.equal(retiredErr.kind, 'model_retired');

  const clientSchemaErr = classifyRouterError({
    providerId: 'nvidia',
    status: 400,
    message: 'messages[0].content must be a string or array',
  });
  assert.equal(clientSchemaErr.rotate, false);
  assert.equal(clientSchemaErr.label, 'Request error (400)');
});

test('Phase 29.1: filterNvidiaActiveModels refuses to mark unverified /v1/models entries as verifiedFree', () => {
  const catalog = filterNvidiaActiveModels({
    data: [
      { id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
      { id: 'vendor/paid-mystery-model' },
      { id: 'vendor/explicit-zero', pricing: { prompt: '0', completion: '0' } },
      { id: 'vendor/explicit-free-flag', is_free: true },
      { id: 'meta/llama-3.3-70b-instruct' }, // retired
      { id: 'nvidia/nv-embedqa-e5-v5' }, // non-chat
    ],
  });
  assert.deepEqual(
    catalog.models.map((m) => m.id),
    [
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
      'vendor/explicit-free-flag',
      'vendor/explicit-zero',
    ]
  );
  assert.equal(catalog.paidBlockedCount, 1);
  assert.equal(catalog.nonChatFilteredCount, 2);
});

test('Phase 29.1: executeIntegratedSearchAdapter routes Tavily to /api/integrations/search with header key and blocks catalog-only Exa', async () => {
  const exaRes = await executeIntegratedSearchAdapter({
    provider: 'exa',
    query: 'test query',
    apiKey: 'exa-synthetic-key-1234',
    fetchImpl: async () => {
      throw new Error('Must never call fetch for catalog-only provider');
    },
  });
  assert.equal(exaRes.ok, false);
  assert.match(exaRes.error || '', /catalog-only/i);

  let capturedUrl = '';
  let capturedHeaders: Record<string, string> = {};
  let capturedBody = '';
  const tavilyRes = await executeIntegratedSearchAdapter({
    provider: 'tavily',
    query: 'tricode studio test',
    apiKey: 'tvly-synthetic-key-123456',
    limit: 3,
    fetchImpl: async (url, init) => {
      capturedUrl = String(url);
      capturedHeaders = (init?.headers as Record<string, string>) || {};
      capturedBody = String(init?.body || '');
      return new Response(
        JSON.stringify({ ok: true, results: [{ title: 'Result 1', url: 'https://example.com' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    },
  });
  assert.equal(tavilyRes.ok, true);
  assert.equal(capturedUrl, '/api/integrations/search');
  assert.equal(capturedHeaders['x-search-api-key'], 'tvly-synthetic-key-123456');
  assert.equal(capturedBody.includes('tvly-synthetic-key-123456'), false);
  assert.deepEqual(JSON.parse(capturedBody), {
    provider: 'tavily',
    query: 'tricode studio test',
    limit: 3,
  });
  assert.equal(tavilyRes.results?.length, 1);
});
