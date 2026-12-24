import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildGeminiStreamParams,
  extractGeminiUpstreamDiagnostic,
  redactGeminiUpstreamText,
} from './providers/gemini.js';
import { routeLLMStream } from './providers/router.js';
import {
  classifyGeminiKeyError,
  formatGeminiExhaustedMessage,
  getPacificDayKey,
  getPoolSummary,
  markKeyFailure,
  markKeySuccess,
  selectCandidateKeys,
} from '../src/lib/geminiKeyPool.js';
import { dispatchProviderRequest } from '../src/lib/llmClient.js';
import type {
  GeminiFailoverEvent,
  GeminiKeyPoolConfig,
  LLMStreamEvent,
  LLMStreamRequest,
  ProviderConfig,
} from '../src/shared/types.js';

function makeGeminiProvider(): ProviderConfig {
  return {
    id: 'gemini',
    label: 'Gemini',
    protocol: 'gemini-interactions',
    baseUrl: 'https://generativelanguage.googleapis.com',
    transport: 'proxy',
    enabled: true,
    requiresKey: true,
    models: ['gemini-helium', 'gemini-4-hydrogen'],
    defaultModel: 'gemini-4-hydrogen',
  };
}

function makePool(
  keys: Array<{ id: string; label: string; apiKey: string; priorityOrder: number }>
): GeminiKeyPoolConfig {
  const dayKey = getPacificDayKey();
  return {
    activeKeyId: keys[0]?.id,
    strategy: 'failover',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: 0,
    keys: keys.map((k) => ({
      ...k,
      enabled: true,
      health: 'healthy',
      failCount: 0,
      requestsToday: 0,
      requestsDayKey: dayKey,
      totalRequests: 0,
      totalSuccesses: 0,
      totalFailures: 0,
      modelCooldowns: {},
    })),
  };
}

function sseResponse(events: LLMStreamEvent[], status = 200, headers: Record<string, string> = {}): Response {
  const body = events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join('');
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/event-stream', ...headers },
  });
}

function jsonErrorResponse(
  body: Record<string, unknown>,
  status: number,
  headers: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

// ---------------------------------------------------------------------------
// Payload comparison: Helium vs. Hydrogen (text-only & coding-terminal)
// ---------------------------------------------------------------------------

test('buildGeminiStreamParams produces identical structure for Helium and Hydrogen except thinking_level minimal->low', () => {
  const baseReq: LLMStreamRequest = {
    provider: 'gemini',
    protocol: 'gemini-interactions',
    model: 'gemini-helium',
    effort: 'minimal',
    systemInstruction: 'You are a concise coding assistant.',
    messages: [{ role: 'user', content: 'Say hello' }],
  };

  const heliumMinimal = buildGeminiStreamParams('gemini-helium', baseReq);
  const hydrogenMinimal = buildGeminiStreamParams('gemini-4-hydrogen', { ...baseReq, model: 'gemini-4-hydrogen' });

  for (const params of [heliumMinimal, hydrogenMinimal]) {
    assert.equal('temperature' in params, false);
    assert.equal('top_p' in params, false);
    assert.equal('top_k' in params, false);
    assert.equal('cachedContents' in params, false);
    assert.equal(params.store, false);
    assert.equal(params.stream, true);
    assert.equal(params.input, 'Say hello');
  }

  assert.deepEqual(heliumMinimal.generation_config, { thinking_level: 'minimal' });
  assert.deepEqual(hydrogenMinimal.generation_config, { thinking_level: 'low' });

  const terminalReq: LLMStreamRequest = {
    provider: 'gemini',
    protocol: 'gemini-interactions',
    model: 'gemini-helium',
    effort: 'high',
    systemInstruction: 'Use tools carefully.',
    messages: [
      { role: 'user', content: 'Inspect package.json' },
      { role: 'assistant', content: 'Let me check.' },
      { role: 'user', content: 'Proceed' },
    ],
    tools: [
      {
        name: 'read_file',
        description: 'Read a file',
        parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
      },
    ],
  };

  const heliumTerm = buildGeminiStreamParams('gemini-helium', terminalReq);
  const hydrogenTerm = buildGeminiStreamParams('gemini-4-hydrogen', { ...terminalReq, model: 'gemini-4-hydrogen' });
  assert.deepEqual({ ...heliumTerm, model: 'SAME' }, { ...hydrogenTerm, model: 'SAME' });
  assert.deepEqual(hydrogenTerm.generation_config, { thinking_level: 'high' });
});

// ---------------------------------------------------------------------------
// Upstream diagnostic capture & redaction
// ---------------------------------------------------------------------------

test('extractGeminiUpstreamDiagnostic captures metadata and redacts secrets & project IDs', () => {
  const fakeKey = 'AIzaSyTestSecretKeyValue1234567890ABCD';
  const err = Object.assign(
    new Error(
      `503 UNAVAILABLE for projects/my-secret-proj-123/consumers/9876543210 using ${fakeKey} Bearer tok_abc123def456 {"error":{"code":503,"status":"UNAVAILABLE","message":"The service is currently unavailable. project_id: hidden-proj-99","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"42s"}]}}`
    ),
    {
      status: 503,
      headers: new Headers({
        'retry-after': '30',
        'x-goog-request-id': 'req-trace-abc-123',
      }),
    }
  );

  const diag = extractGeminiUpstreamDiagnostic(err, {
    model: 'gemini-4-hydrogen',
    phase: 'pre_stream',
    secret: fakeKey,
    nowIso: '2026-01-01T00:00:00.000Z',
  });

  assert.equal(diag.httpStatus, 503);
  assert.equal(diag.googleErrorCode, 503);
  assert.equal(diag.googleErrorStatus, 'UNAVAILABLE');
  assert.equal(diag.retryAfter, '30');
  assert.equal(diag.retryDelay, '42s');
  assert.equal(diag.requestId, 'req-trace-abc-123');
  assert.equal(diag.model, 'gemini-4-hydrogen');
  assert.equal(diag.phase, 'pre_stream');
  assert.equal(diag.timestamp, '2026-01-01T00:00:00.000Z');
  assert.equal(diag.message.includes(fakeKey), false);
  assert.equal(diag.message.includes('my-secret-proj-123'), false);
  assert.equal(diag.message.includes('9876543210'), false);
  assert.equal(diag.message.includes('hidden-proj-99'), false);
  assert.equal(diag.message.includes('tok_abc123def456'), false);
  assert.match(redactGeminiUpstreamText('projects/alpha-123'), /projects\/\[redacted\]/);
});

// ---------------------------------------------------------------------------
// 1. Hydrogen 503 overload
// ---------------------------------------------------------------------------

test('1. classifies explicit Hydrogen 503 overload separately and scopes cooldown per model', () => {
  const now = 1_700_000_000_000;
  const cls = classifyGeminiKeyError({
    status: 503,
    message: '503 UNAVAILABLE: This model is currently experiencing high demand. Spikes in demand are usually temporary.',
    modelId: 'gemini-4-hydrogen',
    retryAfterHeader: '25',
    nowMs: now,
  });
  assert.equal(cls.kind, 'model_overload');
  assert.equal(cls.rotate, true);
  assert.equal(cls.scope, 'model');
  assert.equal(cls.retryDelayMs, 25_000);
  assert.equal(cls.cooldownUntil, now + 25_000);
  assert.equal(cls.label, 'Temporarily overloaded (503)');
  assert.match(cls.hint || '', /temporarily overloaded \(503 high demand\)/i);

  const pool = makePool([{ id: 'k1', label: 'Project A', apiKey: 'AIzaSyProjA_111111111111', priorityOrder: 0 }]);
  const updated = markKeyFailure(pool, 'k1', cls, '503 high demand', 503, now, 'gemini-4-hydrogen');

  assert.ok(updated.sharedModelOverloads?.['gemini-4-hydrogen']);
  assert.equal(updated.sharedModelOverloads?.['gemini-helium'], undefined);
  assert.equal(updated.keys[0].modelCooldowns?.['gemini-4-hydrogen'], undefined);
  assert.equal(updated.keys[0].modelCooldowns?.['gemini-helium'], undefined);
  assert.equal(getPoolSummary(updated, now, 'gemini-4-hydrogen').isOverloadedOnly, true);
  assert.equal(getPoolSummary(updated, now, 'gemini-4-hydrogen').badgeText, 'Gemini · Overloaded');
});

// ---------------------------------------------------------------------------
// 2. Hydrogen 503 general service unavailable
// ---------------------------------------------------------------------------

test('2. classifies general Hydrogen 503 service unavailable distinct from high demand overload', () => {
  const now = 1_700_000_000_000;
  const cls = classifyGeminiKeyError({
    status: 503,
    message: '503 UNAVAILABLE: The service is currently unavailable.',
    modelId: 'gemini-4-hydrogen',
    retryAfterHeader: '18s',
    nowMs: now,
  });
  assert.equal(cls.kind, 'service_unavailable');
  assert.equal(cls.rotate, true);
  assert.equal(cls.scope, 'model');
  assert.equal(cls.retryDelayMs, 18_000);
  assert.equal(cls.cooldownUntil, now + 18_000);
  assert.equal(cls.label, 'Service temporarily unavailable (503)');
  assert.equal(/high demand/i.test(cls.label), false);
  assert.equal(/exhausted/i.test(cls.label), false);

  const pool = makePool([{ id: 'k1', label: 'Project A', apiKey: 'AIzaSyProjA_111111111111', priorityOrder: 0 }]);
  const updated = markKeyFailure(pool, 'k1', cls, '503 Service Unavailable', 503, now, 'gemini-4-hydrogen');
  assert.equal(getPoolSummary(updated, now, 'gemini-4-hydrogen').isUnavailableOnly, true);
  assert.equal(getPoolSummary(updated, now, 'gemini-4-hydrogen').badgeText, 'Gemini · Unavailable');
  assert.equal(updated.keys[0].modelCooldowns?.['gemini-helium'], undefined);
});

// ---------------------------------------------------------------------------
// 3. Hydrogen 429 daily quota (including RetryInfo multi-hour delay)
// ---------------------------------------------------------------------------

test('3. classifies 429 daily quota as daily_quota even when message contains Please retry in 14h22m10s', () => {
  const now = 1_700_000_000_000;
  const cls = classifyGeminiKeyError({
    status: 429,
    message: 'Quota exceeded for quota metric GenerateRequestsPerDayPerProjectPerModel. Please retry in 14h22m10s.',
    modelId: 'gemini-4-hydrogen',
    nowMs: now,
  });
  assert.equal(cls.kind, 'daily_quota');
  assert.equal(cls.health, undefined); // scoped per model, never poisons key globally
  assert.equal(cls.scope, 'model');
  assert.equal(cls.label, 'Daily quota exhausted (429)');

  const pool = makePool([{ id: 'k1', label: 'Project A', apiKey: 'AIzaSyProjA_111111111111', priorityOrder: 0 }]);
  const updated = markKeyFailure(pool, 'k1', cls, 'daily quota exceeded', 429, now, 'gemini-4-hydrogen');
  assert.equal(updated.keys[0].health, 'healthy');
  assert.equal(updated.keys[0].modelCooldowns?.['gemini-4-hydrogen']?.kind, 'daily_quota');
  assert.equal(updated.keys[0].modelCooldowns?.['gemini-helium'], undefined);
});

// ---------------------------------------------------------------------------
// 4. Hydrogen 429 temporary rate limit
// ---------------------------------------------------------------------------

test('4. classifies 429 per-minute rate limit as rate_limit and respects Retry-After', () => {
  const now = 1_700_000_000_000;
  const cls = classifyGeminiKeyError({
    status: 429,
    message: 'Resource exhausted: Requests per minute exceeded.',
    modelId: 'gemini-4-hydrogen',
    retryAfterHeader: '45',
    nowMs: now,
  });
  assert.equal(cls.kind, 'rate_limit');
  assert.equal(cls.health, undefined); // scoped per model, never poisons key globally
  assert.equal(cls.scope, 'model');
  assert.equal(cls.cooldownUntil, now + 45_000);
  assert.match(cls.label, /Model-specific rate limit/);

  const pool = makePool([{ id: 'k1', label: 'Project A', apiKey: 'AIzaSyProjA_111111111111', priorityOrder: 0 }]);
  const updated = markKeyFailure(pool, 'k1', cls, 'RPM exceeded', 429, now, 'gemini-4-hydrogen');
  assert.equal(updated.keys[0].health, 'healthy');
  assert.equal(updated.keys[0].modelCooldowns?.['gemini-4-hydrogen']?.kind, 'rate_limit');
  assert.equal(updated.keys[0].modelCooldowns?.['gemini-helium'], undefined);
});

// ---------------------------------------------------------------------------
// 5 & 8. Independent projects & Helium succeeds while Hydrogen unavailable
// ---------------------------------------------------------------------------

test('5 & 8. projects fail independently and Helium stays usable while Hydrogen is cooling down', () => {
  const now = 1_700_000_000_000;
  let pool = makePool([
    { id: 'projA', label: 'Project A', apiKey: 'AIzaSyProjA_111111111111', priorityOrder: 0 },
    { id: 'projB', label: 'Project B', apiKey: 'AIzaSyProjB_222222222222', priorityOrder: 1 },
  ]);

  const unavail = classifyGeminiKeyError({
    status: 503,
    message: '503 UNAVAILABLE: Service temporarily unavailable.',
    modelId: 'gemini-4-hydrogen',
    nowMs: now,
  });
  pool = markKeyFailure(pool, 'projA', unavail, '503 unavailable', 503, now, 'gemini-4-hydrogen');

  const hydrogenEligible = selectCandidateKeys(pool, now, 'gemini-4-hydrogen').candidates;
  assert.deepEqual(
    hydrogenEligible.map((k) => k.id),
    ['projB']
  );

  const heliumEligible = selectCandidateKeys(pool, now, 'gemini-helium').candidates;
  assert.deepEqual(
    heliumEligible.map((k) => k.id),
    ['projA', 'projB']
  );

  pool = markKeySuccess(pool, 'projA', now + 500, true, 'gemini-helium');
  assert.ok(pool.keys[0].modelCooldowns?.['gemini-4-hydrogen']);
  assert.equal(pool.keys[0].modelCooldowns?.['gemini-helium'], undefined);
});

// ---------------------------------------------------------------------------
// 6, 9, 10, 11. Fallback to another project, Retry-After, no model substitution, no key leakage
// ---------------------------------------------------------------------------

test('6, 9, 10, 11. fails over across projects on 503 without changing model or leaking keys', async () => {
  const key1 = 'AIzaSySecretKeyOne_111111111111111';
  const key2 = 'AIzaSySecretKeyTwo_222222222222222';
  let pool = makePool([
    { id: 'k1', label: 'Gemini #1', apiKey: key1, priorityOrder: 0 },
    { id: 'k2', label: 'Gemini #2', apiKey: key2, priorityOrder: 1 },
  ]);

  const seenModels: string[] = [];
  const seenKeys: string[] = [];
  const events: LLMStreamEvent[] = [];
  const failovers: GeminiFailoverEvent[] = [];

  const mockFetch: typeof fetch = async (_input, init) => {
    const hdrs = new Headers(init?.headers);
    const k = hdrs.get('x-gemini-api-key') || '';
    seenKeys.push(k);
    const body = JSON.parse(String(init?.body || '{}')) as { model?: string; apiKey?: string };
    seenModels.push(String(body.model || ''));
    assert.equal(body.apiKey, undefined, 'API key must never appear in request JSON body');

    if (k === key1) {
      return sseResponse([
        {
          type: 'error',
          status: 503,
          code: 'UNAVAILABLE',
          message: `503 UNAVAILABLE using ${key1}`,
          retryAfter: '22',
          diagnostic: {
            httpStatus: 503,
            googleErrorCode: 503,
            googleErrorStatus: 'UNAVAILABLE',
            message: `Service temporarily unavailable (${key1})`,
            retryAfter: '22',
            model: 'gemini-4-hydrogen',
            phase: 'pre_stream',
            timestamp: '2026-01-01T00:00:00.000Z',
          },
        },
      ]);
    }
    return sseResponse([
      { type: 'text', delta: 'Hydrogen replied from Project 2' },
      { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
    ]);
  };

  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Hello' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      onGeminiFailover: (info) => failovers.push(info),
      fetchImpl: mockFetch,
    }
  );

  assert.deepEqual(seenKeys, [key1, key2]);
  assert.deepEqual(seenModels, ['gemini-4-hydrogen', 'gemini-4-hydrogen']);
  assert.equal(
    events.some((e) => e.type === 'text' && e.delta.includes('Project 2')),
    true
  );
  assert.equal(failovers.length, 1);
  assert.equal(failovers[0].diagnostic?.retryAfter, '22');

  const serialized = JSON.stringify({ failovers, events });
  assert.equal(serialized.includes(key1), false);
  assert.equal(serialized.includes(key2), false);

  const cd = pool.keys[0].modelCooldowns?.['gemini-4-hydrogen'];
  assert.ok(cd);
  const remaining = cd.cooldownUntil - Date.now();
  assert.ok(remaining > 15_000 && remaining <= 23_000, `expected ~22s cooldown, got ${remaining}ms`);
});

// ---------------------------------------------------------------------------
// 7. All available projects returning 503 (overload vs general unavailable vs mixed)
// ---------------------------------------------------------------------------

test('7. reports accurate status when all projects fail with 503 or mixed 429+503', async () => {
  const key1 = 'AIzaSyAll503One_1111111111111111';
  const key2 = 'AIzaSyAll503Two_2222222222222222';
  let pool = makePool([
    { id: 'k1', label: 'Gemini #1', apiKey: key1, priorityOrder: 0 },
    { id: 'k2', label: 'Gemini #2', apiKey: key2, priorityOrder: 1 },
  ]);

  const events: LLMStreamEvent[] = [];
  const failovers: GeminiFailoverEvent[] = [];

  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Test' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      onGeminiFailover: (info) => failovers.push(info),
      fetchImpl: async () =>
        jsonErrorResponse({ error: '503 UNAVAILABLE: Service temporarily unavailable.' }, 503, {
          'retry-after': '12',
        }),
    }
  );

  const errEv = events.find((e) => e.type === 'error');
  assert.ok(errEv && errEv.type === 'error');
  assert.equal(errEv.status, 503);
  assert.match(errEv.message, /gemini-4-hydrogen/);
  assert.match(errEv.message, /temporarily unavailable \(503 — not an exhausted API key\)/i);
  assert.equal(failovers.at(-1)?.isServiceUnavailable, true);
  assert.equal(failovers.at(-1)?.isOverload, false);

  const mixedEvents: LLMStreamEvent[] = [];
  const mixedFailovers: GeminiFailoverEvent[] = [];
  let mixedCall = 0;
  let mixedPool = makePool([
    { id: 'k1', label: 'Gemini #1', apiKey: key1, priorityOrder: 0 },
    { id: 'k2', label: 'Gemini #2', apiKey: key2, priorityOrder: 1 },
  ]);
  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Test' }] },
      onEvent: (ev) => mixedEvents.push(ev),
    },
    {
      geminiPool: mixedPool,
      onGeminiPoolChange: (next) => {
        mixedPool = next;
      },
      onGeminiFailover: (info) => mixedFailovers.push(info),
      fetchImpl: async () => {
        mixedCall++;
        return mixedCall === 1
          ? jsonErrorResponse({ error: '503 UNAVAILABLE: Service temporarily unavailable.' }, 503)
          : jsonErrorResponse({ error: '429 RESOURCE_EXHAUSTED: Requests per minute exceeded.' }, 429);
      },
    }
  );
  assert.equal(mixedFailovers.at(-1)?.isServiceUnavailable, false);
  assert.equal(mixedFailovers.at(-1)?.isOverload, false);

  const overloadMsg = formatGeminiExhaustedMessage({
    eligibleCount: 2,
    modelId: 'gemini-4-hydrogen',
    isOverload: true,
    lastErrorMsg: 'high demand spike',
  });
  assert.match(overloadMsg, /temporarily overloaded \(503 high demand\)/i);
  assert.match(overloadMsg, /high demand spike/);
});

// ---------------------------------------------------------------------------
// 12. Bounded request duration, max key attempts & clean cancellation
// ---------------------------------------------------------------------------

test('12. enforces per-key timeout, total budget, max attempts, and clean abort cancellation', async () => {
  const keys = Array.from({ length: 4 }, (_, idx) => ({
    id: `k${idx + 1}`,
    label: `Key #${idx + 1}`,
    apiKey: `AIzaSyTimeoutKey_${idx + 1}_1111111111111`,
    priorityOrder: idx,
  }));
  let pool = makePool(keys);
  const events: LLMStreamEvent[] = [];
  let attempts = 0;

  const startMs = Date.now();
  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Hang' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      geminiAttemptTimeoutMs: 120,
      geminiTotalBudgetMs: 280,
      geminiMaxKeyAttempts: 3,
      fetchImpl: (_input, init) => {
        attempts++;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      },
    }
  );
  const elapsedMs = Date.now() - startMs;
  assert.ok(attempts >= 1 && attempts <= 3, `expected bounded attempts (1..3), got ${attempts}`);
  assert.ok(elapsedMs < 1500, `expected bounded elapsed time, got ${elapsedMs}ms`);
  const errEv = events.find((e) => e.type === 'error');
  assert.ok(errEv && errEv.type === 'error');
  assert.equal(errEv.status, 504);

  const userAbort = new AbortController();
  const abortEvents: LLMStreamEvent[] = [];
  let abortAttempts = 0;
  const p = dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Cancel me' }] },
      onEvent: (ev) => abortEvents.push(ev),
    },
    {
      geminiPool: makePool(keys.slice(0, 2)),
      signal: userAbort.signal,
      geminiAttemptTimeoutMs: 5000,
      fetchImpl: (_input, init) => {
        abortAttempts++;
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      },
    }
  );
  setTimeout(() => userAbort.abort(), 30);
  await p;
  assert.equal(abortAttempts, 1);
  assert.equal(abortEvents.length, 0);
});

// ---------------------------------------------------------------------------
// Router metadata forwarding
// ---------------------------------------------------------------------------

test('routeLLMStream preserves code, retryAfter, and diagnostic on emitted error events', async () => {
  const emitted: LLMStreamEvent[] = [];
  const ac = new AbortController();
  await routeLLMStream(
    {
      provider: 'gemini',
      protocol: 'gemini-interactions',
      model: 'gemini-4-hydrogen',
      messages: [{ role: 'user', content: 'Hi' }],
      apiKey: undefined,
    },
    (ev) => emitted.push(ev),
    ac.signal
  );

  const errEv = emitted.find((e) => e.type === 'error');
  assert.ok(errEv && errEv.type === 'error');
  assert.equal(errEv.status, 401);
  assert.ok(errEv.code, 'expected router to preserve error code');
});
