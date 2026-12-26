import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyRouterError,
  computeBoundedBackoffWithJitter,
  createDefaultAiRouter,
  createRouterEntry,
  formatRouterEntryStatusPill,
  getRouterStatusSummary,
  markRouterEntryFailure,
  markRouterEntrySuccess,
  selectRouterCandidates,
} from '../src/lib/aiRouter.js';
import { dispatchProviderRequest } from '../src/lib/llmClient.js';
import {
  DEFAULT_GEMINI_POOL,
  createGeminiKeyEntry,
  markKeyFailure,
  markKeySuccess,
} from '../src/lib/geminiKeyPool.js';
import { DEFAULT_PROVIDERS } from '../src/lib/defaults.js';
import {
  buildAutoCliBrainRequestParams,
  evaluateLoopTransition,
} from '../src/lib/autoCliEngine.js';
import { classifyEmptyBrainResponse } from '../src/lib/streamParsing.js';
import { BUILT_IN_BRAIN_PROFILES, createDefaultBrainConfig } from '../src/lib/brain/profiles.js';
import { mapReasoningEffortForProvider } from '../src/lib/brain/capabilityAdapters.js';
import { AiRouterConfig, LLMStreamEvent, ProviderConfig } from '../src/shared/types.js';

function makeRouterTarget(): ProviderConfig {
  return {
    id: 'router',
    label: 'AI Router · Auto',
    enabled: true,
    protocol: 'openai',
    baseUrl: 'router://auto',
    defaultModel: 'auto',
    models: ['auto'],
    transport: 'proxy',
    requiresKey: false,
  };
}

function makeSseResponse(text: string, extraHeaders: Record<string, string> = {}): Response {
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}`,
    'data: [DONE]',
    '',
  ].join('\n\n');
  return new Response(sse, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', ...extraHeaders },
  });
}

test('1. initial route succeeds and marks entry healthy', async () => {
  const nv = createRouterEntry('nvidia', 'nvapi-initok1234567890', {
    id: 'nv_1',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    priorityOrder: 0,
  });
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), autoFallbackToFreeLlm: false, entries: [nv] };
  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    {
      aiRouter: rt,
      onAiRouterChange: (n) => {
        rt = n;
      },
      fetchImpl: async () => makeSseResponse('{"action":"DONE","summary":"ok"}'),
    }
  );
  assert.ok(events.some((e) => e.type === 'text' && e.delta.includes('DONE')));
  assert.equal(rt.entries[0].status, 'ready');
  assert.equal(rt.entries[0].failCount, 0);
});

test('2. bare HTTP 503 Service Unavailable classifies as service_unavailable and fails over', () => {
  const cls = classifyRouterError({
    providerId: 'openrouter',
    status: 503,
    message: 'Service Unavailable',
  });
  assert.equal(cls.rotate, true);
  assert.equal(cls.globalBlock, false);
  assert.equal(cls.kind, 'service_unavailable');
  assert.ok(cls.cooldownMs >= 15_000);
});

test('3. HTTP 408 and 425 classify as transient_upstream and rotate cleanly', () => {
  for (const status of [408, 425, 500, 502, 504]) {
    const cls = classifyRouterError({ providerId: 'groq', status, message: `HTTP ${status}` });
    assert.equal(cls.rotate, true, `status ${status} must rotate`);
    assert.equal(cls.globalBlock, false);
    assert.equal(cls.kind, 'transient_upstream');
  }
});

test('4. network interruption errors (ECONNREFUSED/ENOTFOUND/EAI_AGAIN/socket hang up) rotate', () => {
  for (const msg of [
    'connect ECONNREFUSED 127.0.0.1:443',
    'getaddrinfo ENOTFOUND api.groq.com',
    'getaddrinfo EAI_AGAIN integrate.api.nvidia.com',
    'socket hang up',
    'Upstream stream interrupted: ECONNRESET',
    'stream ended unexpectedly',
  ]) {
    const cls = classifyRouterError({ providerId: 'nvidia', message: msg });
    assert.equal(cls.rotate, true, `"${msg}" must rotate`);
    assert.equal(cls.kind, 'transient_upstream');
  }
});

test('5. empty HTTP 200 response classifies as transient_upstream, cools route, and fails over', async () => {
  const cls = classifyRouterError({ providerId: 'nvidia', message: 'Provider returned an empty response.' });
  assert.equal(cls.rotate, true);
  assert.equal(cls.kind, 'transient_upstream');

  const nv = createRouterEntry('nvidia', 'nvapi-empty1234567890', {
    id: 'nv_e',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    priorityOrder: 0,
  });
  const gq = createRouterEntry('groq', 'gsk_ok12345678901234', {
    id: 'gq_e',
    defaultModel: 'llama-3.3-70b-versatile',
    priorityOrder: 1,
  });
  let rt: AiRouterConfig = {
    ...createDefaultAiRouter(),
    mode: 'failover',
    autoFallbackToFreeLlm: false,
    entries: [nv, gq],
  };
  const calls: string[] = [];
  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    {
      aiRouter: rt,
      onAiRouterChange: (n) => {
        rt = n;
      },
      resetOnMidStreamFailover: true,
      fetchImpl: async (_url, init) => {
        const body = String(init?.body || '');
        if (body.includes('"providerId":"nvidia"')) {
          calls.push('nvidia');
          return new Response('data: [DONE]\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        calls.push('groq');
        return makeSseResponse('Recovered on Groq');
      },
    }
  );
  assert.deepEqual(calls, ['nvidia', 'groq']);
  assert.ok(events.some((e) => e.type === 'text' && e.delta === 'Recovered on Groq'));
  const metaEvent = events.find((e) => e.type === 'meta');
  assert.equal(metaEvent?.type === 'meta' ? metaEvent.servedByProvider : undefined, 'groq');
  assert.ok(rt.entries[0].modelCooldowns?.['nvidia/nemotron-3.5-super-vl-120b-a12b']);
});

test('6. bounded exponential backoff with jitter respects Retry-After and max cap', () => {
  assert.equal(
    computeBoundedBackoffWithJitter({ attempt: 0, baseMs: 1000, maxMs: 10_000, jitterRatio: 0 }),
    1000
  );
  assert.equal(
    computeBoundedBackoffWithJitter({ attempt: 1, baseMs: 1000, maxMs: 10_000, jitterRatio: 0 }),
    2000
  );
  assert.equal(
    computeBoundedBackoffWithJitter({ attempt: 5, baseMs: 1000, maxMs: 10_000, jitterRatio: 0 }),
    10_000
  );
  assert.equal(
    computeBoundedBackoffWithJitter({ attempt: 0, baseMs: 1000, maxMs: 30_000, retryAfterMs: 7500 }),
    7500
  );
  const jittered = computeBoundedBackoffWithJitter({
    attempt: 1,
    baseMs: 1000,
    maxMs: 10_000,
    jitterRatio: 0.2,
    rng: () => 1,
  });
  assert.equal(jittered, 2400);
});

test('7. classifyRouterError honors Retry-After header on 503 and 502', () => {
  const cls503 = classifyRouterError({
    providerId: 'openrouter',
    status: 503,
    message: 'Service Unavailable',
    retryAfterHeader: '45',
  });
  assert.equal(cls503.cooldownMs, 45_000);
  const cls502 = classifyRouterError({
    providerId: 'groq',
    status: 502,
    message: 'Bad Gateway',
    retryAfterHeader: '25',
  });
  assert.equal(cls502.cooldownMs, 25_000);
});

test('8. transient single-route 503 retries once and recovers transparently', async () => {
  const nv = createRouterEntry('nvidia', 'nvapi-retryonce12345678', {
    id: 'nv_r',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  });
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), autoFallbackToFreeLlm: false, entries: [nv] };
  let count = 0;
  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    {
      aiRouter: rt,
      onAiRouterChange: (n) => {
        rt = n;
      },
      fetchImpl: async () => {
        count++;
        if (count === 1) {
          return new Response(JSON.stringify({ error: 'Service Unavailable' }), {
            status: 503,
            headers: { 'Retry-After': '0' },
          });
        }
        return makeSseResponse('Retry succeeded');
      },
    }
  );
  assert.equal(count, 2);
  assert.ok(events.some((e) => e.type === 'text' && e.delta === 'Retry succeeded'));
  assert.equal(rt.entries[0].status, 'ready');
  assert.equal(rt.entries[0].failCount, 0);
});

test('9. invalid credentials (401) rotate to next key WITHOUT retrying the same bad key', async () => {
  const bad = createRouterEntry('nvidia', 'nvapi-badkey1234567890', {
    id: 'bad_1',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    priorityOrder: 0,
  });
  const good = createRouterEntry('groq', 'gsk_goodkey1234567890', {
    id: 'good_2',
    defaultModel: 'llama-3.3-70b-versatile',
    priorityOrder: 1,
  });
  let rt: AiRouterConfig = {
    ...createDefaultAiRouter(),
    mode: 'failover',
    autoFallbackToFreeLlm: false,
    entries: [bad, good],
  };
  let badCalls = 0;
  let goodCalls = 0;
  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    {
      aiRouter: rt,
      onAiRouterChange: (n) => {
        rt = n;
      },
      fetchImpl: async (_url, init) => {
        const body = String(init?.body || '');
        if (body.includes('"providerId":"nvidia"')) {
          badCalls++;
          return new Response(JSON.stringify({ error: 'Invalid API key' }), { status: 401 });
        }
        goodCalls++;
        return makeSseResponse('From good key');
      },
    }
  );
  assert.equal(badCalls, 1);
  assert.equal(goodCalls, 1);
  assert.equal(rt.entries[0].status, 'invalid');
  assert.ok(events.some((e) => e.type === 'text' && e.delta === 'From good key'));
});

test('10. single invalid 401 route does NOT retry uselessly', async () => {
  const bad = createRouterEntry('groq', 'gsk_onlybad1234567890', {
    id: 'only_bad',
    defaultModel: 'llama-3.3-70b-versatile',
  });
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), autoFallbackToFreeLlm: false, entries: [bad] };
  let calls = 0;
  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    {
      aiRouter: rt,
      onAiRouterChange: (n) => {
        rt = n;
      },
      fetchImpl: async () => {
        calls++;
        return new Response(JSON.stringify({ error: 'Invalid API key' }), { status: 401 });
      },
    }
  );
  assert.equal(calls, 1);
  assert.ok(events.some((e) => e.type === 'error' && e.status === 401));
});

test('11. HTTP 400 non-outage error fails immediately with no retry or failover', async () => {
  const a = createRouterEntry('groq', 'gsk_a123456789012345', { id: 'a', defaultModel: 'llama-3.3-70b-versatile' });
  const b = createRouterEntry('nvidia', 'nvapi-b12345678901234', { id: 'b', defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b' });
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), autoFallbackToFreeLlm: false, entries: [a, b] };
  let calls = 0;
  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    {
      aiRouter: rt,
      onAiRouterChange: (n) => {
        rt = n;
      },
      fetchImpl: async () => {
        calls++;
        return new Response(JSON.stringify({ error: 'Invalid JSON schema in messages' }), { status: 400 });
      },
    }
  );
  assert.equal(calls, 1);
  assert.ok(events.some((e) => e.type === 'error' && e.status === 400));
});

test('12. HTTP 429 with long Retry-After does NOT sleep inline and cools down route', async () => {
  const a = createRouterEntry('groq', 'gsk_rl12345678901234', { id: 'a', defaultModel: 'llama-3.3-70b-versatile' });
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), autoFallbackToFreeLlm: false, entries: [a] };
  let calls = 0;
  const events: LLMStreamEvent[] = [];
  const start = Date.now();
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    {
      aiRouter: rt,
      onAiRouterChange: (n) => {
        rt = n;
      },
      fetchImpl: async () => {
        calls++;
        return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
          status: 429,
          headers: { 'Retry-After': '60' },
        });
      },
    }
  );
  assert.equal(calls, 1);
  assert.ok(Date.now() - start < 1000);
  const errEv = events.find((e) => e.type === 'error');
  assert.equal(errEv?.type === 'error' ? errEv.retryAfter : undefined, '60');
  assert.equal(rt.entries[0].status, 'cooldown');
});

test('13. AbortSignal cancels transient retry backoff immediately', async () => {
  const a = createRouterEntry('nvidia', 'nvapi-abort1234567890', {
    id: 'nv_ab',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  });
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), autoFallbackToFreeLlm: false, entries: [a] };
  const ac = new AbortController();
  let calls = 0;
  const start = Date.now();
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: () => {} },
    {
      aiRouter: rt,
      onAiRouterChange: (n) => {
        rt = n;
      },
      signal: ac.signal,
      fetchImpl: async () => {
        calls++;
        setTimeout(() => ac.abort(), 20);
        return new Response(JSON.stringify({ error: 'Service Unavailable' }), {
          status: 503,
          headers: { 'Retry-After': '2' },
        });
      },
    }
  );
  assert.equal(calls, 1);
  assert.ok(Date.now() - start < 800);
});

test('14. interrupted SSE stream with inline error event is NOT treated as success and fails over', async () => {
  const nv = createRouterEntry('nvidia', 'nvapi-ssefail1234567', {
    id: 'nv_sse',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    priorityOrder: 0,
  });
  const gq = createRouterEntry('groq', 'gsk_sseok12345678901', {
    id: 'gq_sse',
    defaultModel: 'llama-3.3-70b-versatile',
    priorityOrder: 1,
  });
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), autoFallbackToFreeLlm: false, entries: [nv, gq] };
  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    {
      aiRouter: rt,
      onAiRouterChange: (n) => {
        rt = n;
      },
      resetOnMidStreamFailover: true,
      fetchImpl: async (_url, init) => {
        const body = String(init?.body || '');
        if (body.includes('"providerId":"nvidia"')) {
          const sse = [
            'data: {"choices":[{"delta":{"content":"partial"}}]}',
            'event: error\ndata: {"error":{"message":"Upstream stream interrupted: ECONNRESET","code":"STREAM_INTERRUPTED"}}',
            '',
          ].join('\n\n');
          return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        return makeSseResponse('clean fallback');
      },
    }
  );
  const textCombined = events.filter((e) => e.type === 'text').map((e) => (e.type === 'text' ? e.delta : '')).join('');
  assert.equal(textCombined, 'clean fallback');
  assert.equal(events.some((e) => e.type === 'error'), false);
});

test('15. all routes unavailable produces clear error summary and emits exhaustedAll', async () => {
  const a = createRouterEntry('nvidia', 'nvapi-allfail1234567', {
    id: 'a',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  });
  const b = createRouterEntry('groq', 'gsk_allfail123456789', {
    id: 'b',
    defaultModel: 'llama-3.3-70b-versatile',
  });
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), autoFallbackToFreeLlm: false, entries: [a, b] };
  const events: LLMStreamEvent[] = [];
  const failovers: Array<{ exhaustedAll?: boolean }> = [];
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    {
      aiRouter: rt,
      onAiRouterChange: (n) => {
        rt = n;
      },
      onAiRouterFailover: (ev) => failovers.push(ev),
      fetchImpl: async () => new Response(JSON.stringify({ error: 'Service Unavailable' }), { status: 503 }),
    }
  );
  assert.ok(failovers.some((f) => f.exhaustedAll));
  const err = events.find((e) => e.type === 'error');
  assert.ok(err && err.type === 'error' && /failed/i.test(err.message));
});

test('16. local fallback tries Ollama when FreeLLMAPI fails instead of stopping early', async () => {
  const nv = createRouterEntry('nvidia', 'nvapi-fbtest12345678', {
    id: 'nv_fb',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    status: 'invalid',
  });
  let rt: AiRouterConfig = {
    ...createDefaultAiRouter(),
    autoFallbackToFreeLlm: true,
    autoFallbackToOllama: true,
    entries: [nv],
  };
  const providers = DEFAULT_PROVIDERS.map((p) =>
    p.id === 'freellmapi'
      ? { ...p, enabled: true, transport: 'direct' as const }
      : p.id === 'ollama'
      ? { ...p, enabled: true, transport: 'direct' as const, defaultModel: 'llama3.2:latest' }
      : p
  );
  const hitUrls: string[] = [];
  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeRouterTarget(),
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    {
      aiRouter: rt,
      allProviders: providers,
      resetOnMidStreamFailover: true,
      fetchImpl: async (url) => {
        const u = String(url);
        hitUrls.push(u);
        if (u.includes('31415') || u.includes('freellmapi')) {
          return new Response(JSON.stringify({ error: 'FreeLLMAPI offline' }), { status: 502 });
        }
        if (u.includes('11434') || u.includes('ollama')) {
          return makeSseResponse('Ollama rescued');
        }
        return new Response(JSON.stringify({ error: 'Unexpected endpoint' }), { status: 502 });
      },
    }
  );
  assert.ok(hitUrls.length >= 2, `Expected both freellmapi and ollama to be attempted, got ${hitUrls.join(', ')}`);
  assert.ok(events.some((e) => e.type === 'text' && e.delta.includes('Ollama rescued')));
});

test('17. model_not_found cooldown kind is preserved and formatted cleanly', () => {
  const nowMs = Date.now();
  const nv = createRouterEntry('nvidia', 'nvapi-mnf123456789012', {
    id: 'nv_mnf',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
  }, nowMs);
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), entries: [nv] };
  const cls = classifyRouterError({ providerId: 'nvidia', status: 404, message: '404 model not found', nowMs });
  rt = markRouterEntryFailure(rt, 'nv_mnf', cls, '404 model not found', 404, {
    nowMs,
    modelId: 'nvidia/missing-model',
  });
  assert.equal(rt.entries[0].modelCooldowns?.['nvidia/missing-model']?.kind, 'model_not_found');
  const pill = formatRouterEntryStatusPill(rt.entries[0], nowMs, 'nvidia/missing-model');
  assert.equal(pill.label, 'Model N/A (404)');
});

test('18. service_unavailable cooldown pill formats as Unavailable with countdown', () => {
  const nowMs = Date.now();
  const nv = createRouterEntry('openrouter', 'sk-or-503test12345678', {
    id: 'or_503',
    defaultModel: 'openrouter/free',
  }, nowMs);
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), entries: [nv] };
  const cls = classifyRouterError({ providerId: 'openrouter', status: 503, message: 'Service Unavailable', nowMs });
  rt = markRouterEntryFailure(rt, 'or_503', cls, 'Service Unavailable', 503, { nowMs, modelId: 'openrouter/free' });
  const pill = formatRouterEntryStatusPill(rt.entries[0], nowMs, 'openrouter/free');
  assert.match(pill.label, /^Unavailable · /);
});

test('19. router health recovers cleanly on subsequent success and clears model cooldown', () => {
  const nowMs = Date.now();
  const entry = createRouterEntry('groq', 'gsk_recover123456789', {
    id: 'gq_rec',
    defaultModel: 'llama-3.3-70b-versatile',
  }, nowMs);
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), entries: [entry] };
  const cls = classifyRouterError({ providerId: 'groq', status: 503, message: 'Service Unavailable', nowMs });
  rt = markRouterEntryFailure(rt, 'gq_rec', cls, 'Service Unavailable', 503, {
    nowMs,
    modelId: 'llama-3.3-70b-versatile',
  });
  assert.equal(rt.entries[0].failCount, 1);
  assert.ok(rt.entries[0].modelCooldowns?.['llama-3.3-70b-versatile']);

  rt = markRouterEntrySuccess(rt, 'gq_rec', {
    nowMs: nowMs + 1000,
    modelId: 'llama-3.3-70b-versatile',
    latencyMs: 120,
  });
  assert.equal(rt.entries[0].status, 'ready');
  assert.equal(rt.entries[0].failCount, 0);
  assert.equal(rt.entries[0].lastError, undefined);
  assert.equal(rt.entries[0].modelCooldowns, undefined);
});

test('20. cooldown prevents repeated selection of failing route until expired', () => {
  const nowMs = Date.now();
  const a = createRouterEntry('groq', 'gsk_cd12345678901234', { id: 'a', defaultModel: 'llama-3.3-70b-versatile' }, nowMs);
  let rt: AiRouterConfig = { ...createDefaultAiRouter(), entries: [a] };
  const cls = classifyRouterError({ providerId: 'groq', status: 502, message: 'Bad Gateway', nowMs });
  rt = markRouterEntryFailure(rt, 'a', cls, 'Bad Gateway', 502, { nowMs, modelId: 'llama-3.3-70b-versatile' });
  assert.equal(selectRouterCandidates(rt, { nowMs, targetModelId: 'llama-3.3-70b-versatile' }).candidates.length, 0);
  assert.equal(
    selectRouterCandidates(rt, { nowMs: nowMs + cls.cooldownMs + 1000, targetModelId: 'llama-3.3-70b-versatile' })
      .candidates.length,
    1
  );
  const summary = getRouterStatusSummary(rt, { nowMs, targetModelId: 'llama-3.3-70b-versatile' });
  assert.equal(summary.readyCount, 0);
  assert.equal(summary.cooldownCount, 1);
});

test('21. FreeLLMAPI Auto issues strictly ONE POST /chat/completions with model: "auto"', async () => {
  const freeLlm = DEFAULT_PROVIDERS.find((p) => p.id === 'freellmapi')!;
  const calls: Array<{ url: string; model?: string }> = [];
  await dispatchProviderRequest(
    'stream',
    { ...freeLlm, enabled: true, transport: 'direct' },
    { req: { model: 'auto', messages: [{ role: 'user', content: 'ping' }] }, onEvent: () => {} },
    {
      fetchImpl: async (url, init) => {
        const parsed = typeof init?.body === 'string' ? (JSON.parse(init.body) as { model?: string }) : {};
        calls.push({ url: String(url), model: parsed.model });
        return makeSseResponse('pong');
      },
    }
  );
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/chat\/completions$/);
  assert.equal(calls[0].model, 'auto');
});

test('22. Gemini pool failover and recovery remain intact', () => {
  const nowMs = Date.now();
  let pool = {
    ...DEFAULT_GEMINI_POOL,
    keys: [
      createGeminiKeyEntry('AIzaSyPoolTestKey1111111111111', { id: 'k1', priorityOrder: 0 }),
      createGeminiKeyEntry('AIzaSyPoolTestKey2222222222222', { id: 'k2', priorityOrder: 1 }),
    ],
  };
  pool = markKeyFailure(
    pool,
    'k1',
    { rotate: true, kind: 'rate_limit', label: '429', cooldownUntil: nowMs + 60_000 },
    '429',
    429,
    nowMs,
    'gemini-3.5-flash-lite'
  );
  assert.ok(pool.keys[0].modelCooldowns?.['gemini-3.5-flash-lite']);
  pool = markKeySuccess(pool, 'k2', nowMs + 100, true, 'gemini-3.5-flash-lite');
  assert.equal(pool.keys[1].health, 'healthy');
});

test('23. 4 Brain Thinking Styles remain distinct and Ultra reasoning mappings intact', () => {
  assert.equal(BUILT_IN_BRAIN_PROFILES.length, 4);
  const prompts = new Set(BUILT_IN_BRAIN_PROFILES.map((p) => p.planningStrategy.approach));
  assert.equal(prompts.size, 4);

  const mapped = mapReasoningEffortForProvider('gemini', 'gemini-4-hydrogen', 'ultra');
  assert.equal(mapped.orchestrationLevel, 'ultra');
  assert.ok(mapped.sentLevel || mapped.warning);

  const baseBrain = createDefaultBrainConfig();
  const req = buildAutoCliBrainRequestParams({
    brainConfig: {
      ...baseBrain,
      selectedProvider: 'router',
      selectedModel: 'auto',
      reasoningEffort: 'ultra',
    },
    customProfiles: [],
    goal: 'Inspect files',
    userPrompt: 'Check workspace',
  });
  // Router:auto omits unsupported native effort while carrying Ultra rigor in systemInstruction
  assert.equal(req.effort, undefined);
  assert.match(req.systemInstruction, /ultra/i);
  assert.equal(req.temperature, undefined);
});

test('24. empty-brain diagnostic classification reports actionable details without inventing fake text', () => {
  const classified = classifyEmptyBrainResponse({
    providerId: 'router',
    model: 'auto',
    sawMeta: true,
    sawDone: true,
    sawText: false,
    sawThinking: true,
    thinkingChars: 120,
    toolCallCount: 0,
    finishReason: 'length',
  });
  assert.match(classified.message, /reasoning|output budget|truncated/i);
  assert.ok(classified.message.length > 10);
});

test('25. Auto CLI evaluateLoopTransition preserves retryability without wiping fatal errors', () => {
  const res = evaluateLoopTransition({
    mode: 'full-auto',
    currentCycle: 2,
    maxCycles: 6,
    previousPrompt: 'Check LTON_Production',
    consecutiveErrors: 1,
    pauseRequested: false,
    stopRequested: false,
    fatalError: 'All 2 AI Router routes failed (last: 503 Service Unavailable).',
  });
  assert.equal(res.nextStatus, 'error');
  assert.match(res.warning || '', /503 Service Unavailable/);
});
