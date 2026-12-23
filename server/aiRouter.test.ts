import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyRouterError,
  createDefaultAiRouter,
  createRouterEntry,
  extractGeminiPoolFromRouter,
  formatRouterEntryStatusPill,
  formatRouterModelValue,
  getRouterStatusSummary,
  markRouterEntryFailure,
  migrateGeminiPoolToRouter,
  normalizeMessagesForTargetProvider,
  normalizeRouterPriorities,
  parseOpenRouterKeyQuota,
  parseRateLimitHeaders,
  parseRouterTarget,
  selectRouterCandidates,
  setModelForRouterGroup,
  syncGeminiPoolUpdateIntoRouter,
} from '../src/lib/aiRouter.js';
import {
  createGeminiKeyEntry,
  DEFAULT_GEMINI_POOL,
  formatCooldownRemaining,
  formatGeminiExhaustedMessage,
  getPoolSummary,
  parseDurationMs,
  parseRetryAfterMs,
} from '../src/lib/geminiKeyPool.js';
import {
  CLOUDFLARE_10000_HINT,
  filterActiveChatModels,
  getRouterPreset,
  isOpenRouterPaidModelSlug,
  isRetiredNvidiaModel,
  isRouterProviderPresetListClean,
  pickPreferredChatModel,
  ROUTER_PROVIDER_PRESETS,
  ROUTER_PROXY_ALLOWED_HOSTNAMES,
} from '../src/lib/routerProviders.js';
import { sanitizeApiKey } from '../src/lib/urlUtils.js';
import { redactSecrets } from '../src/lib/security.js';
import { dispatchProviderRequest, testRouterEntry } from '../src/lib/llmClient.js';
import { getFreeProviderBadge, pickDefaultFreeProvider } from '../src/lib/webLauncher.js';
import { preflightAutoCliCheck } from '../src/lib/autoCliEngine.js';
import { DEFAULT_PROVIDERS } from '../src/lib/defaults.js';
import {
  buildKeyDiagnostic,
  buildRouterProxyUpstreamHeaders,
  validateRouterProxyTarget,
} from './routerProxy.js';
import { AiRouterConfig, GeminiKeyPoolConfig, NormalizedMessage } from '../src/shared/types.js';

test('1. legacy Gemini key auto-migrates into AI Router with zero data loss', () => {
  const legacyPool: GeminiKeyPoolConfig = {
    ...DEFAULT_GEMINI_POOL,
    strategy: 'round-robin',
    autoFallbackToFreeLlm: true,
    keys: [
      createGeminiKeyEntry('AIzaSyLegacyTestKey111111111111', {
        id: 'gem_1',
        label: 'Key #1',
        projectTag: 'proj-a',
        priorityOrder: 0,
      }),
      createGeminiKeyEntry('AIzaSyLegacyTestKey222222222222', {
        id: 'gem_2',
        label: 'Key #2',
        priorityOrder: 1,
      }),
    ],
  };

  const migrated = migrateGeminiPoolToRouter(legacyPool, null, 'AIzaSyLegacyTestKey333333333333');
  assert.equal(migrated.entries.length, 3);
  assert.equal(migrated.entries[0].providerId, 'gemini');
  assert.equal(migrated.entries[0].id, 'gem_1');
  assert.equal(migrated.entries[0].orgOrProjectTag, 'proj-a');
  assert.equal(migrated.entries[2].apiKey, 'AIzaSyLegacyTestKey333333333333');
  assert.equal(migrated.mode, 'round-robin');
  assert.equal(migrated.autoFallbackToFreeLlm, true);

  // Re-migrating is idempotent (no duplicates)
  const twice = migrateGeminiPoolToRouter(legacyPool, migrated, 'AIzaSyLegacyTestKey333333333333');
  assert.equal(twice.entries.length, 3);

  // Round-trip Gemini subset extraction preserves keys
  const extracted = extractGeminiPoolFromRouter(migrated);
  assert.equal(extracted.keys.length, 3);
  assert.equal(extracted.keys[0].label, 'Key #1');
});

test('2. provider registry includes all 10 verified presets + custom and excludes retired providers', () => {
  const ids = new Set(ROUTER_PROVIDER_PRESETS.map((p) => p.id));
  for (const required of [
    'gemini',
    'nvidia',
    'kilo',
    'openrouter',
    'groq',
    'cohere',
    'cloudflare',
    'zai',
    'mistral',
    'siliconflow',
    'custom',
  ]) {
    assert.ok(ids.has(required as never), `Missing preset: ${required}`);
  }
  assert.equal(isRouterProviderPresetListClean(), true);
  assert.equal(ROUTER_PROXY_ALLOWED_HOSTNAMES.has('integrate.api.nvidia.com'), true);
  assert.equal(ROUTER_PROXY_ALLOWED_HOSTNAMES.has('api.groq.com'), true);
  assert.equal(ROUTER_PROXY_ALLOWED_HOSTNAMES.has('ai-gateway.kilo.ai'), true);
  assert.equal(ROUTER_PROXY_ALLOWED_HOSTNAMES.has('api.z.ai'), true);
  assert.equal(ROUTER_PROXY_ALLOWED_HOSTNAMES.has('open.bigmodel.cn'), false);
  assert.equal(ROUTER_PROXY_ALLOWED_HOSTNAMES.has('models.github.ai'), false);
});

test('3. /api/router/proxy validator strictly blocks SSRF, custom endpoints, bad paths, and invalid Cloudflare IDs', () => {
  // Valid built-in routes
  const okNvidia = validateRouterProxyTarget({
    providerId: 'nvidia',
    path: '/chat/completions',
    method: 'POST',
  });
  assert.equal(okNvidia.ok, true);

  const okCf = validateRouterProxyTarget({
    providerId: 'cloudflare',
    accountId: '0123456789abcdef0123456789abcdef',
    path: '/chat/completions',
    method: 'POST',
  });
  assert.equal(okCf.ok, true);

  // Invalid Cloudflare accountId
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'cloudflare',
      accountId: 'not-a-hex-id/../../evil',
      path: '/chat/completions',
      method: 'POST',
    }).ok,
    false
  );

  // Custom provider blocked on server proxy
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'custom',
      targetUrl: 'https://evil.example.com/v1/chat/completions',
      path: '/chat/completions',
      method: 'POST',
    }).ok,
    false
  );

  // SSRF private/metadata targetUrl blocked
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'openrouter',
      targetUrl: 'http://169.254.169.254/latest/meta-data/',
      path: '/models',
      method: 'GET',
    }).ok,
    false
  );

  // Query injection & traversal paths blocked
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'groq',
      path: '/chat/completions?redirect=http://evil.com',
      method: 'POST',
    }).ok,
    false
  );
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'groq',
      path: '/../../etc/passwd',
      method: 'GET',
    }).ok,
    false
  );
  assert.equal(
    validateRouterProxyTarget({
      providerId: 'groq',
      path: '/billing',
      method: 'GET',
    }).ok,
    false
  );
});

test('4. duration parser handles 21h45m52s, 23m49s, Groq 2m59.56s / 7.66s, and Retry-After without 1h cap', () => {
  const expected21h = ((21 * 3600 + 45 * 60 + 52) * 1000);
  assert.equal(parseRetryAfterMs('Please retry in 21h45m52s.'), expected21h);
  assert.equal(parseRetryAfterMs('429 rate limit. Please retry in 23m49s.'), (23 * 60 + 49) * 1000);
  assert.equal(parseRetryAfterMs('Please try again in 2m59.56s.'), Math.round((2 * 60 + 59.56) * 1000));
  assert.equal(parseRetryAfterMs('Please try again in 7.66s.'), 7660);
  assert.equal(parseDurationMs('2m59.56s'), Math.round((2 * 60 + 59.56) * 1000));
  assert.equal(parseRetryAfterMs('', '120'), 120_000);

  const nowMs = Date.UTC(2026, 11, 20, 10, 0, 0);
  const httpDate = new Date(nowMs + 90_000).toUTCString();
  assert.equal(parseRetryAfterMs('', httpDate, nowMs), 90_000);

  // Live Groq header parser
  const parsedHeaders = parseRateLimitHeaders(
    {
      'x-ratelimit-remaining-requests': '42',
      'x-ratelimit-limit-requests': '100',
      'x-ratelimit-remaining-tokens': '6500',
      'x-ratelimit-limit-tokens': '8000',
      'x-ratelimit-reset-requests': '2m59.56s',
      'x-ratelimit-reset-tokens': '7.66s',
    },
    nowMs
  );
  assert.equal(parsedHeaders?.remainingRequests, 42);
  assert.equal(parsedHeaders?.limitRequests, 100);
  assert.equal(parsedHeaders?.remainingTokens, 6500);
  assert.equal(parsedHeaders?.resetRequestsAt, nowMs + Math.round((2 * 60 + 59.56) * 1000));
});

test('5. multi-provider failover (Gemini 429 daily -> NVIDIA 503 -> OpenRouter 200 OK), round-robin, lowest-usage, single-provider', async () => {
  const gemEntry = createRouterEntry('gemini', 'AIzaSyTestGeminiKey1234567890', {
    id: 'e_gem',
    label: 'Gem #1',
    defaultModel: 'gemini-4-hydrogen',
    priorityOrder: 0,
  });
  const nvEntry = createRouterEntry('nvidia', 'nvapi-testNvidiaKey1234567890', {
    id: 'e_nv',
    label: 'NV #1',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    priorityOrder: 1,
  });
  const orEntry = createRouterEntry('openrouter', 'sk-or-v1-testOpenRouterKey1234567890', {
    id: 'e_or',
    label: 'OR #1',
    defaultModel: 'openrouter/free',
    priorityOrder: 2,
  });

  let routerState: AiRouterConfig = {
    ...createDefaultAiRouter(),
    mode: 'failover',
    autoFallbackToFreeLlm: false,
    entries: [gemEntry, nvEntry, orEntry],
  };

  const calls: string[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const bodyText = typeof init?.body === 'string' ? init.body : '';
    if (url === '/api/llm/stream') {
      calls.push('gemini');
      return new Response(
        JSON.stringify({ error: '429 Rate limit exceeded. Please retry in 21h45m52s.' }),
        { status: 429, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url === '/api/router/proxy' && bodyText.includes('"providerId":"nvidia"')) {
      calls.push('nvidia');
      return new Response(
        JSON.stringify({ error: { message: 'Service temporarily overloaded (503)' } }),
        { status: 503, headers: { 'Content-Type': 'application/json' } }
      );
    }
    if (url === '/api/router/proxy' && bodyText.includes('"providerId":"openrouter"')) {
      calls.push('openrouter');
      const sse = [
        'data: {"choices":[{"delta":{"content":"Hello from OpenRouter"}}]}',
        'data: [DONE]',
        '',
      ].join('\n\n');
      return new Response(sse, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream',
          'x-ratelimit-remaining-requests': '49',
          'x-ratelimit-limit-requests': '50',
        },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const events: Array<{ type: string; delta?: string; servedByProvider?: string }> = [];
  await dispatchProviderRequest(
    'stream',
    {
      id: 'router',
      label: 'AI Router · Auto',
      enabled: true,
      protocol: 'openai',
      baseUrl: 'router://auto',
      defaultModel: 'auto',
      models: ['auto'],
      transport: 'proxy',
      requiresKey: false,
    },
    {
      req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] },
      onEvent: (ev) => events.push(ev as never),
    },
    {
      aiRouter: routerState,
      onAiRouterChange: (next) => {
        routerState = next;
      },
      fetchImpl: mockFetch,
    }
  );

  assert.deepEqual(calls, ['gemini', 'nvidia', 'openrouter']);
  assert.ok(events.some((e) => e.type === 'text' && e.delta === 'Hello from OpenRouter'));
  assert.ok(events.some((e) => e.type === 'meta' && e.servedByProvider === 'openrouter'));
  assert.equal(routerState.entries.find((e) => e.id === 'e_gem')?.status, 'daily_exhausted');
  // NVIDIA 503 overload MUST NOT poison global entry status!
  assert.notEqual(routerState.entries.find((e) => e.id === 'e_nv')?.status, 'invalid');
  assert.equal(routerState.entries.find((e) => e.id === 'e_or')?.rateHeaders?.remainingRequests, 49);

  // Round-robin rotates order
  const rrConfig: AiRouterConfig = {
    ...createDefaultAiRouter(),
    mode: 'round-robin',
    lastRoundRobinIndex: 0,
    entries: [
      createRouterEntry('nvidia', 'nvapi-aaaaaaaaaaaaaaaa', { id: 'a', priorityOrder: 0 }),
      createRouterEntry('groq', 'gsk_bbbbbbbbbbbbbbbb', { id: 'b', priorityOrder: 1 }),
    ],
  };
  assert.equal(selectRouterCandidates(rrConfig).candidates[0].id, 'b');

  // Lowest usage % picks entry with lower usage ratio
  const luConfig: AiRouterConfig = {
    ...createDefaultAiRouter(),
    mode: 'lowest-usage',
    entries: [
      createRouterEntry('openrouter', 'sk-or-cccccccccccccccc', {
        id: 'high',
        priorityOrder: 0,
        requestsToday: 45,
        rpdLimit: 50,
      }),
      createRouterEntry('groq', 'gsk_dddddddddddddddd', {
        id: 'low',
        priorityOrder: 1,
        requestsToday: 5,
        rpdLimit: 100,
      }),
    ],
  };
  assert.equal(selectRouterCandidates(luConfig).candidates[0].id, 'low');

  // Single-provider pool filters strictly to requested providerId
  const sp = selectRouterCandidates(luConfig, { filterProviderId: 'groq' });
  assert.equal(sp.candidates.length, 1);
  assert.equal(sp.candidates[0].providerId, 'groq');
});

test('6. cross-provider history normalization keeps thoughtSignature for Gemini and strips it for OpenAI-compatible targets', () => {
  const history: NormalizedMessage[] = [
    { role: 'user', content: 'List files' },
    {
      role: 'assistant',
      content: '',
      rawSteps: [{ role: 'model', parts: [{ functionCall: { name: 'Bash', args: { command: 'ls' } }, thoughtSignature: 'sig_secret_123' }] }],
      toolCalls: [
        {
          id: 'call_1',
          name: 'Bash',
          arguments: { command: 'ls' },
          thoughtSignature: 'sig_secret_123',
          rawStep: { name: 'Bash' },
        },
      ],
    },
    { role: 'tool', toolCallId: 'call_1', toolName: 'Bash', content: 'index.ts' },
  ];

  // Gemini preserves verbatim
  const forGemini = normalizeMessagesForTargetProvider(history, 'gemini');
  assert.equal(forGemini[1].rawSteps?.length, 1);
  assert.equal(forGemini[1].toolCalls?.[0].thoughtSignature, 'sig_secret_123');

  // OpenAI-compatible strips thoughtSignature & rawSteps while keeping toolCalls/tool role intact
  const forNvidia = normalizeMessagesForTargetProvider(history, 'nvidia');
  assert.equal(forNvidia[1].rawSteps, undefined);
  assert.equal(forNvidia[1].toolCalls?.[0].thoughtSignature, undefined);
  assert.equal(forNvidia[1].toolCalls?.[0].rawStep, undefined);
  assert.equal(forNvidia[1].toolCalls?.[0].name, 'Bash');
  assert.equal(forNvidia[2].role, 'tool');
  assert.equal(forNvidia[2].content, 'index.ts');
});

test('7. redactSecrets scrubs NVIDIA, OpenRouter, Groq keys and x-provider-api-key header', () => {
  const raw =
    'fail nvapi-AbCdEf1234567890 sk-or-v1-ZzYyXx1234567890 gsk_QqWwEe1234567890 x-provider-api-key: secretTokenXYZ';
  const cleaned = redactSecrets(raw);
  assert.ok(!cleaned.includes('AbCdEf1234567890'));
  assert.ok(!cleaned.includes('ZzYyXx1234567890'));
  assert.ok(!cleaned.includes('QqWwEe1234567890'));
  assert.ok(!cleaned.includes('secretTokenXYZ'));
  assert.ok(cleaned.includes('nvapi-[REDACTED]'));
  assert.ok(cleaned.includes('sk-or-[REDACTED]'));
  assert.ok(cleaned.includes('gsk_[REDACTED]'));
  assert.ok(cleaned.includes('x-provider-api-key: [REDACTED]'));
});

test('8. banner countdown matches 21h45m52s verbatim without 1h cap and badges/grammar are accurate', () => {
  const nowMs = Date.UTC(2026, 11, 20, 12, 0, 0);
  const msg21h = '429 Quota exceeded. Please retry in 21h45m52s.';
  const cls = classifyRouterError({ providerId: 'gemini', status: 429, message: msg21h, nowMs });
  assert.equal(cls.kind, 'daily_quota');
  assert.equal(cls.cooldownMs, (21 * 3600 + 45 * 60 + 52) * 1000);

  let router = createDefaultAiRouter();
  const entry = createRouterEntry('gemini', 'AIzaSyOneKeyOnly12345678901234', {
    id: 'one',
    defaultModel: 'gemini-4-hydrogen',
  }, nowMs);
  router = { ...router, entries: [entry] };
  router = markRouterEntryFailure(router, 'one', cls, msg21h, 429, {
    nowMs,
    modelId: 'gemini-4-hydrogen',
  });

  const summary = getRouterStatusSummary(router, { nowMs, targetModelId: 'gemini-4-hydrogen' });
  assert.ok(summary.earliestResetMs);
  const formatted = formatCooldownRemaining(summary.earliestResetMs, nowMs);
  // Must show ~21h 46m (NEVER clamped to 1h or 25m 7s!)
  assert.match(formatted, /^21h 4[56]m$/);
  assert.ok(summary.summaryPill.includes('healthy on other models'));

  // Singular grammar fix for 1 key vs plural for 3 keys
  const singleMsg = formatGeminiExhaustedMessage({
    eligibleCount: 1,
    modelId: 'gemini-4-hydrogen',
    lastErrorMsg: '429 quota exceeded',
    earliestResetMs: summary.earliestResetMs,
    nowMs,
  });
  assert.match(singleMsg, /^1\/1 eligible Gemini key failed for gemini-4-hydrogen/);
  assert.ok(!singleMsg.includes('All 1 eligible Gemini key failed'));

  // Legacy getPoolSummary badge also reflects active-model cooldown honestly
  const gemPool = extractGeminiPoolFromRouter(router);
  const poolBadge = getPoolSummary(gemPool, nowMs, 'gemini-4-hydrogen');
  assert.ok(poolBadge.badgeText.includes('0/1 ready for gemini-4-hydrogen'));
  assert.ok(poolBadge.badgeText.includes('1 healthy on other models'));
});

test('9. Cloudflare Workers AI uses /ai/models/search, rejects error 7001, and marks route as error', async () => {
  const cfAcc = '0123456789abcdef0123456789abcdef';
  const proxyCheck = validateRouterProxyTarget({
    providerId: 'cloudflare',
    accountId: cfAcc,
    path: `/client/v4/accounts/${cfAcc}/ai/models/search`,
    method: 'GET',
  });
  assert.equal(proxyCheck.ok, true);
  if (proxyCheck.ok) {
    assert.equal(
      proxyCheck.url,
      `https://api.cloudflare.com/client/v4/accounts/${cfAcc}/ai/models/search`
    );
  }

  let requestedBody: Record<string, unknown> | null = null;
  const mockFetch: typeof fetch = async (_url, init) => {
    requestedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(
      JSON.stringify({ success: false, errors: [{ code: 7001, message: 'GET not supported for requested URI' }] }),
      { status: 400, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const entry = createRouterEntry('cloudflare', 'cf-secret-token-12345678', {
    id: 'cf_1',
    accountId: cfAcc,
    defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
  });
  const res = await testRouterEntry(entry, { fetchImpl: mockFetch });
  assert.equal(res.ok, false);
  assert.equal(res.status, 400);
  assert.equal(requestedBody?.['path'], `/client/v4/accounts/${cfAcc}/ai/models/search`);
  assert.equal(requestedBody?.['method'], 'GET');
  assert.match(res.error || '', /7001/);

  let rt: AiRouterConfig = { ...createDefaultAiRouter(), entries: [entry] };
  assert.equal(getRouterStatusSummary(rt).readyCount, 1);
  const cls = classifyRouterError({ providerId: 'cloudflare', status: res.status, message: res.error });
  rt = markRouterEntryFailure(rt, 'cf_1', cls, res.error || '7001', res.status, { isTestProbe: true });
  assert.equal(rt.entries[0].status, 'error');
  assert.equal(getRouterStatusSummary(rt).readyCount, 0);
  assert.equal(formatRouterEntryStatusPill(rt.entries[0]).tone, 'red');
});

test('10. OpenRouter test uses authenticated GET /api/v1/key, parses quota, rejects blank keys, and forwards Bearer header', async () => {
  const blankEntry = createRouterEntry('openrouter', '   ', { id: 'or_empty' });
  const blankRes = await testRouterEntry(blankEntry);
  assert.equal(blankRes.ok, false);
  assert.equal(blankRes.status, 401);
  assert.match(blankRes.error || '', /Saved key is empty or unreadable/i);

  const upHeaders = buildRouterProxyUpstreamHeaders('openrouter', 'sk-or-v1-testKey12345', 'GET', 'https://tricode.app');
  assert.equal(upHeaders.Authorization, 'Bearer sk-or-v1-testKey12345');
  assert.equal(upHeaders['HTTP-Referer'], 'https://tricode.app');
  assert.equal(upHeaders['X-Title'], 'TriCode Studio');

  const proxyTarget = validateRouterProxyTarget({
    providerId: 'openrouter',
    path: '/api/v1/key',
    method: 'GET',
  });
  assert.equal(proxyTarget.ok, true);
  if (proxyTarget.ok) {
    assert.equal(proxyTarget.url, 'https://openrouter.ai/api/v1/key');
  }

  let capturedPath = '';
  let capturedHeader = '';
  const mockFetch: typeof fetch = async (_url, init) => {
    const hdrs = new Headers(init?.headers);
    capturedHeader = hdrs.get('x-provider-api-key') || '';
    const parsed = JSON.parse(String(init?.body || '{}')) as { path?: string };
    capturedPath = parsed.path || '';
    return new Response(
      JSON.stringify({
        data: {
          label: 'test',
          free_model_daily_requests: { used: 12, limit: 50 },
        },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  const entry = createRouterEntry('openrouter', 'sk-or-v1-validKey987654', { id: 'or_ok' });
  const res = await testRouterEntry(entry, { fetchImpl: mockFetch });
  assert.equal(res.ok, true);
  assert.equal(capturedPath, '/api/v1/key');
  assert.equal(capturedHeader, 'sk-or-v1-validKey987654');
  assert.equal(res.rateHeaders?.freeModelDailyUsed, 12);
  assert.equal(res.rateHeaders?.freeModelDailyLimit, 50);

  const parsedQuota = parseOpenRouterKeyQuota({ data: { free_model_daily_requests: { used: 3, limit: 20 } } });
  assert.equal(parsedQuota?.freeModelDailyUsed, 3);
  assert.equal(parsedQuota?.freeModelDailyLimit, 20);
});

test('11. NVIDIA NIM resolves exact URL, prefers active Nemotron models over retired/non-chat entries, and 404 fails over to route #2', async () => {
  const nvTarget = validateRouterProxyTarget({
    providerId: 'nvidia',
    path: '/chat/completions',
    method: 'POST',
  });
  assert.equal(nvTarget.ok, true);
  if (nvTarget.ok) {
    assert.equal(nvTarget.url, 'https://integrate.api.nvidia.com/v1/chat/completions');
  }

  const picked = pickPreferredChatModel('nvidia', [
    'bigcode/starcoder2-15b',
    'meta/llama-3.3-70b-instruct',
    'nvidia/embed-qa-4',
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
  ]);
  assert.equal(picked, 'nvidia/nemotron-3.5-super-vl-120b-a12b');

  const cls404 = classifyRouterError({ providerId: 'nvidia', status: 404, message: '404 page not found' });
  assert.equal(cls404.kind, 'model_not_found');
  assert.equal(cls404.rotate, true);
  assert.equal(cls404.globalBlock, false);
  assert.equal(cls404.hint?.includes('meta/llama-3.3-70b-instruct'), false);
  assert.equal(cls404.hint?.includes('starcoder2'), false);

  const nvEntry = createRouterEntry('nvidia', 'nvapi-badmodel1234567890', {
    id: 'nv_1',
    defaultModel: 'nvidia/nemotron-3-ultra-550b-a55b',
    priorityOrder: 0,
  });
  const groqEntry = createRouterEntry('groq', 'gsk_goodfallback12345678', {
    id: 'gq_2',
    defaultModel: 'llama-3.3-70b-versatile',
    priorityOrder: 1,
  });
  let rt: AiRouterConfig = {
    ...createDefaultAiRouter(),
    mode: 'failover',
    autoFallbackToFreeLlm: false,
    entries: [nvEntry, groqEntry],
  };

  const calls: string[] = [];
  const mockFetch: typeof fetch = async (_url, init) => {
    const body = String(init?.body || '');
    if (body.includes('"providerId":"nvidia"')) {
      calls.push('nvidia');
      return new Response(JSON.stringify({ error: '404 page not found' }), { status: 404 });
    }
    calls.push('groq');
    return new Response(
      'data: {"choices":[{"delta":{"content":"Recovered on Groq"}}]}\n\ndata: [DONE]\n\n',
      { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
    );
  };

  const events: Array<{ type: string; delta?: string }> = [];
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
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (ev) => events.push(ev as never) },
    {
      aiRouter: rt,
      onAiRouterChange: (next) => {
        rt = next;
      },
      fetchImpl: mockFetch,
    }
  );
  assert.deepEqual(calls, ['nvidia', 'groq']);
  assert.ok(events.some((e) => e.type === 'text' && e.delta === 'Recovered on Groq'));
});

test('12. reactive readiness count drops immediately on test error / 401 and syncGeminiPoolUpdateIntoRouter keeps pools in sync', () => {
  const gemA = createRouterEntry('gemini', 'AIzaSySyncKeyA1111111111111', { id: 'ga', priorityOrder: 0 });
  const gemB = createRouterEntry('gemini', 'AIzaSySyncKeyB2222222222222', { id: 'gb', priorityOrder: 1 });
  const nv = createRouterEntry('nvidia', 'nvapi-syncKeyC3333333333333', { id: 'nc', priorityOrder: 2 });
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), entries: [gemA, gemB, nv] };
  assert.equal(getRouterStatusSummary(rt).readyCount, 3);

  const authErr = classifyRouterError({ providerId: 'nvidia', status: 401, message: 'Unauthorized' });
  rt = markRouterEntryFailure(rt, 'nc', authErr, '401 Unauthorized', 401, { isTestProbe: true });
  assert.equal(getRouterStatusSummary(rt).readyCount, 2);

  // Simulate standalone Gemini pool cooldown update syncing back into AI Router
  const pool = extractGeminiPoolFromRouter(rt);
  const updatedPool: GeminiKeyPoolConfig = {
    ...pool,
    keys: pool.keys.map((k) =>
      k.id === 'ga'
        ? {
            ...k,
            modelCooldowns: {
              'gemini-helium': {
                cooldownUntil: Date.now() + 60_000,
                lastError: '429',
                kind: 'rate_limit' as const,
              },
            },
          }
        : k
    ),
  };
  const syncedRt = syncGeminiPoolUpdateIntoRouter(rt, updatedPool);
  assert.equal(
    getRouterStatusSummary(syncedRt, { filterProviderId: 'gemini', targetModelId: 'gemini-helium' }).readyCount,
    1
  );
  // Non-Gemini route remains intact
  assert.ok(syncedRt.entries.some((e) => e.id === 'nc'));
});

test('13. normalizeRouterPriorities produces unique consecutive 0..N-1 order without duplicate #18', () => {
  const entries = [
    createRouterEntry('gemini', 'AIzaSyOrderKey1111111111111', { id: 'k1', priorityOrder: 17 }),
    createRouterEntry('nvidia', 'nvapi-orderKey2222222222222', { id: 'k2', priorityOrder: 17 }),
    createRouterEntry('openrouter', 'sk-or-orderKey3333333333333', { id: 'k3', priorityOrder: 5 }),
    createRouterEntry('groq', 'gsk_orderKey444444444444444', { id: 'k4', priorityOrder: 17 }),
  ];
  const normalized = normalizeRouterPriorities(entries);
  assert.deepEqual(
    normalized.map((e) => e.priorityOrder),
    [0, 1, 2, 3]
  );
  assert.equal(normalized[0].id, 'k3');
});

test('14. parseRouterTarget handles auto, provider, and colon-tagged model IDs cleanly', () => {
  assert.deepEqual(parseRouterTarget('auto'), { mode: 'auto', canonical: 'router:auto' });
  assert.deepEqual(parseRouterTarget('router:auto'), { mode: 'auto', canonical: 'router:auto' });
  assert.deepEqual(parseRouterTarget('router:gemini'), {
    mode: 'provider',
    filterProviderId: 'gemini',
    canonical: 'router:gemini',
  });
  assert.deepEqual(parseRouterTarget('router:gemini:gemini-3.5-flash-lite'), {
    mode: 'provider-model',
    filterProviderId: 'gemini',
    pinnedModelId: 'gemini-3.5-flash-lite',
    canonical: 'router:gemini:gemini-3.5-flash-lite',
  });
  assert.deepEqual(parseRouterTarget('openrouter:nvidia/nemotron:free'), {
    mode: 'provider-model',
    filterProviderId: 'openrouter',
    pinnedModelId: 'nvidia/nemotron:free',
    canonical: 'router:openrouter:nvidia/nemotron:free',
  });
  assert.equal(formatRouterModelValue('openrouter', 'nvidia/nemotron:free'), 'openrouter:nvidia/nemotron:free');
});

test('15. Compare Arena pickDefaultFreeProvider, getFreeProviderBadge, and AutoCLI preflight support AI Router targets', () => {
  assert.equal(getFreeProviderBadge('router'), 'Free · AI Router');
  assert.equal(getFreeProviderBadge('gemini', true), 'Free · Own Key');
  assert.equal(getFreeProviderBadge('freellmapi'), 'Free · Local');

  const pickedAuto = pickDefaultFreeProvider(DEFAULT_PROVIDERS, undefined, undefined, {
    routerReadyCount: 5,
    bridgeConnected: false,
  });
  assert.equal(pickedAuto.provider.id, 'router');
  assert.equal(pickedAuto.ready, true);
  assert.equal(pickedAuto.badge, 'Free · AI Router');

  const pickedSpecific = pickDefaultFreeProvider(
    DEFAULT_PROVIDERS,
    'router',
    'openrouter:nvidia/nemotron:free',
    { routerReadyCount: 2 }
  );
  assert.equal(pickedSpecific.provider.id, 'router');
  assert.equal(pickedSpecific.model, 'openrouter:nvidia/nemotron:free');

  const rt: AiRouterConfig = {
    ...createDefaultAiRouter(),
    autoFallbackToFreeLlm: false,
    autoFallbackToOllama: false,
    entries: [
      createRouterEntry('openrouter', 'sk-or-cliTest12345678901234', {
        id: 'or_cli',
        defaultModel: 'nvidia/nemotron:free',
      }),
    ],
  };
  const preflight = preflightAutoCliCheck({
    brainProvider: 'router',
    brainModel: 'openrouter:nvidia/nemotron:free',
    executorEngine: 'tricode',
    executorProvider: 'router',
    executorModel: 'openrouter:nvidia/nemotron:free',
    geminiPool: DEFAULT_GEMINI_POOL,
    aiRouter: rt,
    bridge: { connected: false, claudeCliAvailable: false },
  });
  assert.equal(preflight.ok, true);
  assert.equal(preflight.brainBlocked, false);
});

test('16. pinned-model exhaustion scoping, runtime 404 model isolation, error reset, and sync error preservation', async () => {
  const nowMs = Date.now();
  // 1) Runtime 404 model_not_found MUST NOT globally poison all models on the entry
  const nv = createRouterEntry('nvidia', 'nvapi-runtime404test123456', {
    id: 'nv_rt',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  }, nowMs);
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), autoFallbackToFreeLlm: false, entries: [nv] };
  const cls404 = classifyRouterError({ providerId: 'nvidia', status: 404, message: '404 model not found', nowMs });
  rt = markRouterEntryFailure(rt, 'nv_rt', cls404, '404 model not found', 404, {
    nowMs,
    modelId: 'nvidia/retired-demo-model',
    isTestProbe: false,
  });
  assert.notEqual(rt.entries[0].status, 'error');
  assert.equal(selectRouterCandidates(rt, { nowMs, targetModelId: 'nvidia/retired-demo-model' }).candidates.length, 0);
  assert.equal(selectRouterCandidates(rt, { nowMs, targetModelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }).candidates.length, 1);

  // 2) Test probe 404 marks status 'error', and resetAllRouterCooldowns recovers it to 'untested'
  const rtProbe = markRouterEntryFailure(rt, 'nv_rt', cls404, '404 model not found', 404, {
    nowMs,
    modelId: 'nvidia/retired-demo-model',
    isTestProbe: true,
  });
  assert.equal(rtProbe.entries[0].status, 'error');
  assert.equal(getRouterStatusSummary(rtProbe, { nowMs }).readyCount, 0);
  const { resetAllRouterCooldowns } = await import('../src/lib/aiRouter.js');
  const recovered = resetAllRouterCooldowns(rtProbe);
  assert.equal(recovered.entries[0].status, 'untested');
  assert.equal(getRouterStatusSummary(recovered, { nowMs }).readyCount, 1);

  // 3) syncGeminiPoolUpdateIntoRouter preserves 'error' when Gemini pool health is 'untested'
  const gemErr = createRouterEntry('gemini', 'AIzaSyErrPreserve1234567890', {
    id: 'gem_err',
    status: 'error',
    lastStatus: 400,
  }, nowMs);
  const rtWithGemErr: AiRouterConfig = { ...createDefaultAiRouter(), entries: [gemErr] };
  const extracted = extractGeminiPoolFromRouter(rtWithGemErr);
  assert.equal(extracted.keys[0].health, 'untested');
  const resynced = syncGeminiPoolUpdateIntoRouter(rtWithGemErr, extracted);
  assert.equal(resynced.entries[0].status, 'error');

  // 4) dispatchProviderRequest with pinned model scopes exhaustion message & earliestResetMs strictly to pinned model
  const gemA = createRouterEntry('gemini', 'AIzaSyPinnedModelTest123456', {
    id: 'gem_p',
    defaultModel: 'gemini-3.5-flash-lite',
    modelCooldowns: {
      'gemini-4-hydrogen': {
        cooldownUntil: nowMs + 10 * 60_000,
        kind: 'rate_limit',
        lastError: '429',
        lastStatus: 429,
      },
    },
  }, nowMs);
  const rtPinned: AiRouterConfig = {
    ...createDefaultAiRouter(),
    autoFallbackToFreeLlm: false,
    autoFallbackToOllama: false,
    entries: [gemA],
  };
  const capturedFailovers: Array<{ modelId?: string; fromProviderId?: string; reason?: string; earliestResetMs?: number }> = [];
  const events: Array<{ type: string; message?: string }> = [];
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
      req: { model: 'gemini:gemini-4-hydrogen', messages: [{ role: 'user', content: 'hi' }] },
      onEvent: (ev) => events.push(ev as never),
    },
    {
      aiRouter: rtPinned,
      onAiRouterFailover: (ev) => {
        capturedFailovers.push(ev);
      },
    }
  );
  const capturedFailover = capturedFailovers[0];
  assert.ok(events.some((e) => e.type === 'error' && e.message?.includes('gemini-4-hydrogen')));
  assert.equal(capturedFailover?.modelId, 'gemini-4-hydrogen');
  assert.equal(capturedFailover?.fromProviderId, 'gemini');
  assert.ok((capturedFailover?.earliestResetMs ?? 0) > nowMs);
});

test('17. retired NVIDIA 410 EOL isolation, group model switch, OpenRouter diagnostics, sanitizeApiKey, paid-slug warning, and Cloudflare 10000 hint', async () => {
  const nowMs = Date.now();

  // 1) Zero retired models in NVIDIA preset defaults/suggestions/hints
  const nvPreset = getRouterPreset('nvidia');
  assert.equal(nvPreset.defaultModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.equal(nvPreset.suggestedModels[0], 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.equal(nvPreset.suggestedModels.includes('nvidia/nemotron-3-ultra-550b-a55b'), false);
  assert.equal(isRetiredNvidiaModel(nvPreset.defaultModel), false);
  for (const m of nvPreset.suggestedModels) {
    assert.equal(m.includes('meta/llama-3.3-70b-instruct'), false);
    assert.equal(m.includes('starcoder2'), false);
  }
  const activeOnly = filterActiveChatModels('nvidia', [
    'meta/llama-3.3-70b-instruct',
    'bigcode/starcoder2-15b',
    'nvidia/nv-embedqa-e5-v5',
    'nvidia/rerank-qa-mistral-4b',
    'nvidia/some-reward-model',
    'nvidia/old-deprecated-chat',
    'nvidia/nemotron-3.5-super-vl-120b-a12b',
  ]);
  assert.deepEqual(activeOnly, ['nvidia/nemotron-3.5-super-vl-120b-a12b']);

  // 2) HTTP 410 EOL classified as Model Retired (410), never invalid key, never globally poisons key
  const eolMsg = "The model 'meta/llama-3.3-70b-instruct' has reached its end of life on 2026-06-30T07:00:00Z and is no longer available.";
  const cls410 = classifyRouterError({ providerId: 'nvidia', status: 410, message: eolMsg, nowMs });
  assert.equal(cls410.kind, 'model_retired');
  assert.equal(cls410.label, 'Model Retired (410)');
  assert.equal(cls410.globalBlock, false);
  assert.equal(cls410.rotate, true);
  assert.equal(cls410.hint?.includes('meta/llama-3.3-70b-instruct'), false);
  assert.equal(cls410.hint?.includes('starcoder2'), false);

  const nv1 = createRouterEntry('nvidia', 'nvapi-eolKeyOne11111111111', {
    id: 'nv_eol_1',
    defaultModel: 'meta/llama-3.3-70b-instruct',
  }, nowMs);
  const nv2 = createRouterEntry('nvidia', 'nvapi-eolKeyTwo22222222222', {
    id: 'nv_eol_2',
    defaultModel: 'meta/llama-3.3-70b-instruct',
  }, nowMs);
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), entries: [nv1, nv2] };
  rt = markRouterEntryFailure(rt, 'nv_eol_1', cls410, eolMsg, 410, {
    nowMs,
    modelId: 'meta/llama-3.3-70b-instruct',
    isTestProbe: true,
  });
  assert.notEqual(rt.entries[0].status, 'invalid');
  assert.equal(formatRouterEntryStatusPill(rt.entries[0], nowMs).label, 'Model Retired (410)');
  // Under Free-Only Lock ON (default) and 7-day 410 auto-quarantine, retired models are blocked across all keys
  assert.equal(selectRouterCandidates(rt, { nowMs, targetModelId: 'meta/llama-3.3-70b-instruct' }).candidates.length, 0);
  assert.equal(selectRouterCandidates(rt, { nowMs, targetModelId: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }).candidates.length, 2);

  // 3) setModelForRouterGroup switches all routes in the provider group and clears retired errors
  const switched = setModelForRouterGroup(rt, 'nvidia', 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.equal(switched.entries[0].defaultModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.equal(switched.entries[1].defaultModel, 'nvidia/nemotron-3.5-super-vl-120b-a12b');
  assert.equal(switched.entries[0].status, 'untested');
  assert.equal(switched.entries[0].lastError, undefined);
  assert.equal(getRouterStatusSummary(switched, { nowMs, filterProviderId: 'nvidia' }).readyCount, 2);

  // 4) OpenRouter & Cloudflare proxy Authorization forwarding + non-secret key diagnostics
  const orKey = 'sk-or-v1-secretTestValue987654321';
  const orHeadersGet = buildRouterProxyUpstreamHeaders('openrouter', `Bearer "${orKey}"\n`, 'GET', 'https://example.app');
  assert.equal(orHeadersGet.Authorization, `Bearer ${orKey}`);
  const orHeadersPost = buildRouterProxyUpstreamHeaders('openrouter', orKey, 'POST', 'https://example.app');
  assert.equal(orHeadersPost.Authorization, `Bearer ${orKey}`);
  const cfToken = 'cf_token_test_1234567890abcdef';
  const cfHeaders = buildRouterProxyUpstreamHeaders('cloudflare', cfToken, 'GET');
  assert.equal(cfHeaders.Authorization, `Bearer ${cfToken}`);
  const cfTarget = validateRouterProxyTarget({
    providerId: 'cloudflare',
    accountId: '0123456789abcdef0123456789abcdef',
    path: '/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/models/search',
    method: 'GET',
  });
  assert.equal(cfTarget.ok, true);

  const diag = buildKeyDiagnostic(orKey);
  assert.deepEqual(diag, {
    clientKeyPresent: true,
    clientKeyLength: orKey.length,
    hasSkOrPrefix: true,
  });
  assert.equal(JSON.stringify(diag).includes(orKey), false);
  const emptyDiag = buildKeyDiagnostic('   ');
  assert.deepEqual(emptyDiag, {
    clientKeyPresent: false,
    clientKeyLength: 0,
    hasSkOrPrefix: false,
  });

  // sanitizeApiKey strips invisible chars, newlines, quotes, angle brackets, Authorization:/Bearer prefix
  assert.equal(sanitizeApiKey(`\u200BAuthorization: Bearer <"${orKey}">\r\n`), orKey);

  // OpenRouter test probe surfaces non-secret diagnostic hint on 401
  const orEntry = createRouterEntry('openrouter', 'not-an-openrouter-key-12345', { id: 'or_diag' }, nowMs);
  const orTestRes = await testRouterEntry(orEntry, {
    fetchImpl: async () =>
      new Response(
        JSON.stringify({
          error: { message: 'Missing Authentication header', code: 401 },
          clientKeyPresent: true,
          clientKeyLength: 27,
          hasSkOrPrefix: false,
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      ),
  });
  assert.equal(orTestRes.ok, false);
  assert.ok(orTestRes.error?.includes('missing sk-or- prefix'));
  assert.equal(orTestRes.error?.includes('not-an-openrouter-key-12345'), false);

  // 5) OpenRouter paid-model slug detection
  assert.equal(isOpenRouterPaidModelSlug('prime-intellect/intellect-4'), true);
  assert.equal(isOpenRouterPaidModelSlug('prime-intellect/intellect-4:free'), false);
  assert.equal(isOpenRouterPaidModelSlug('openrouter/free'), false);

  // 6) Cloudflare [10000] hint
  const cfCls = classifyRouterError({
    providerId: 'cloudflare',
    status: 401,
    message: '[10000] Authentication error',
    nowMs,
  });
  assert.equal(cfCls.hint, CLOUDFLARE_10000_HINT);
  assert.ok(cfCls.hint?.includes('Workers AI Read'));
});

