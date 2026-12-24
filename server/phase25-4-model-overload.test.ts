import assert from 'node:assert/strict';
import test from 'node:test';
import {
  clearSharedModelOverload,
  formatSharedOverloadBannerMessage,
  GEMINI_SHARED_OVERLOAD_STORAGE_KEY,
  getActiveSharedModelOverload,
  getEarliestModelCooldown,
  getPacificDayKey,
  loadPersistedSharedModelOverloads,
  recordSharedModelOverload,
  refreshPoolCooldowns,
  savePersistedSharedModelOverloads,
  selectCandidateKeys,
} from '../src/lib/geminiKeyPool.js';
import {
  createDefaultAiRouter,
  createRouterEntry,
  extractGeminiPoolFromRouter,
  syncGeminiPoolUpdateIntoRouter,
} from '../src/lib/aiRouter.js';
import { getGlobalGeminiPool, setGlobalGeminiPool } from '../src/lib/geminiPoolStore.js';
import { dispatchProviderRequest } from '../src/lib/llmClient.js';
import type {
  GeminiFailoverEvent,
  GeminiKeyPoolConfig,
  LLMStreamEvent,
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
    models: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
    defaultModel: 'gemini-4-hydrogen',
  };
}

function makePool(count = 12): GeminiKeyPoolConfig {
  const dayKey = getPacificDayKey();
  return {
    activeKeyId: 'k1',
    strategy: 'failover',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: 0,
    keys: Array.from({ length: count }, (_, idx) => ({
      id: `k${idx + 1}`,
      label: `Gemini #${idx + 1}`,
      apiKey: `AIzaSyPhase254Key_${String(idx + 1).padStart(2, '0')}_1234567890`,
      priorityOrder: idx,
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

function sseResponse(events: LLMStreamEvent[], status = 200): Response {
  const body = events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join('');
  return new Response(body, {
    status,
    headers: { 'Content-Type': 'text/event-stream' },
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

function installMockWindowLocalStorage() {
  const store = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { localStorage: mockLocalStorage };
  return {
    store,
    restore: () => {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWindow;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// 1 & 2. Explicit Hydrogen 503 immediately stops rotation & keeps all 12 keys healthy
// ---------------------------------------------------------------------------

test('1 & 2. explicit Hydrogen 503 high demand stops cross-key rotation immediately and keeps all 12 keys healthy', async () => {
  let pool = makePool(12);
  let attempts = 0;
  const events: LLMStreamEvent[] = [];
  const failovers: GeminiFailoverEvent[] = [];

  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Hello Hydrogen' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      onGeminiFailover: (ev) => failovers.push(ev),
      fetchImpl: async () => {
        attempts++;
        return jsonErrorResponse(
          {
            error:
              '503 UNAVAILABLE: This model is currently experiencing high demand. Spikes in demand are usually temporary.',
          },
          503,
          { 'retry-after': '45' }
        );
      },
    }
  );

  // Must stop after the FIRST explicit model-overload response — never rotate through 12 keys
  assert.equal(attempts, 1);

  // Every single one of the 12 API keys remains enabled, healthy, untouched
  assert.equal(pool.keys.length, 12);
  for (const k of pool.keys) {
    assert.equal(k.enabled, true);
    assert.equal(k.health, 'healthy');
    assert.equal(k.failCount, 0);
    assert.equal(Object.keys(k.modelCooldowns || {}).length, 0);
  }

  // Shared cooldown is active on gemini-4-hydrogen
  const shared = getActiveSharedModelOverload(pool, 'gemini-4-hydrogen', Date.now());
  assert.ok(shared);
  assert.equal(shared.status, 503);

  // UI/error message confirms 12 keys remain available and does NOT say exhausted quota
  const errEv = events.find((e) => e.type === 'error');
  assert.ok(errEv && errEv.type === 'error');
  assert.equal(errEv.status, 503);
  assert.equal(errEv.code, 'MODEL_OVERLOADED');
  assert.match(errEv.message, /Gemini Hydrogen is temporarily experiencing high demand/i);
  assert.match(errEv.message, /Your 12 API keys remain available/i);
  assert.match(errEv.message, /Automatic retries are paused until/i);
  assert.equal(/quota.*exhausted|exhausted.*quota/i.test(errEv.message), false);
  assert.equal(failovers.length, 1);
  assert.equal(failovers[0].sharedModelCooldown, true);
});

// ---------------------------------------------------------------------------
// 3 & 4. Helium and Flash-Lite remain fully usable during Hydrogen cooldown
// ---------------------------------------------------------------------------

test('3 & 4. Helium and Gemini 3.5 Flash-Lite remain usable with all 12 keys during Hydrogen cooldown', async () => {
  const now = Date.now();
  const pool = recordSharedModelOverload(makePool(12), {
    modelId: 'gemini-4-hydrogen',
    status: 503,
    message: 'This model is currently experiencing high demand.',
    retryAfterHeader: '60',
    nowMs: now,
  });

  // Hydrogen blocked
  assert.equal(selectCandidateKeys(pool, now, 'gemini-4-hydrogen').candidates.length, 0);
  // Helium & Flash-Lite unaffected (all 12 keys available)
  assert.equal(selectCandidateKeys(pool, now, 'gemini-helium').candidates.length, 12);
  assert.equal(selectCandidateKeys(pool, now, 'gemini-3.5-flash-lite').candidates.length, 12);

  for (const model of ['gemini-helium', 'gemini-3.5-flash-lite']) {
    const events: LLMStreamEvent[] = [];
    await dispatchProviderRequest(
      'stream',
      makeGeminiProvider(),
      {
        req: { model, messages: [{ role: 'user', content: 'Hi' }] },
        onEvent: (ev) => events.push(ev),
      },
      {
        geminiPool: pool,
        fetchImpl: async () =>
          sseResponse([
            { type: 'text', delta: `OK from ${model}` },
            { type: 'done', provider: 'gemini', model },
          ]),
      }
    );
    assert.equal(events.some((e) => e.type === 'text' && e.delta === `OK from ${model}`), true);
  }
});

// ---------------------------------------------------------------------------
// 5. 429 still allows independent project failover
// ---------------------------------------------------------------------------

test('5. HTTP 429 still performs independent per-project failover without activating shared model cooldown', async () => {
  let pool = makePool(3);
  let attempts = 0;
  const events: LLMStreamEvent[] = [];

  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Test 429' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      fetchImpl: async () => {
        attempts++;
        if (attempts === 1) {
          return jsonErrorResponse({ error: '429 RESOURCE_EXHAUSTED: Requests per minute exceeded.' }, 429, {
            'retry-after': '30',
          });
        }
        return sseResponse([
          { type: 'text', delta: 'Succeeded on project #2' },
          { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
        ]);
      },
    }
  );

  assert.equal(attempts, 2);
  assert.equal(getActiveSharedModelOverload(pool, 'gemini-4-hydrogen', Date.now()), undefined);
  assert.equal(events.some((e) => e.type === 'text' && e.delta === 'Succeeded on project #2'), true);
});

// ---------------------------------------------------------------------------
// 6. 401 invalid keys are still handled independently
// ---------------------------------------------------------------------------

test('6. HTTP 401 marks only the invalid key and fails over independently to healthy projects', async () => {
  let pool = makePool(3);
  let attempts = 0;
  const events: LLMStreamEvent[] = [];

  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Test 401' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      fetchImpl: async () => {
        attempts++;
        if (attempts === 1) {
          return jsonErrorResponse({ error: '401 API_KEY_INVALID: API key not valid.' }, 401);
        }
        return sseResponse([
          { type: 'text', delta: 'Succeeded on valid key #2' },
          { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
        ]);
      },
    }
  );

  assert.equal(attempts, 2);
  assert.equal(pool.keys[0].health, 'invalid');
  assert.equal(pool.keys[1].health, 'healthy');
  assert.equal(pool.keys[2].health, 'healthy');
  assert.equal(getActiveSharedModelOverload(pool, 'gemini-4-hydrogen', Date.now()), undefined);
});

// ---------------------------------------------------------------------------
// 7. General 503 is NOT treated as explicit model overload
// ---------------------------------------------------------------------------

test('7. general 503 Service Unavailable without explicit overload text retains independent failover', async () => {
  let pool = makePool(3);
  let attempts = 0;
  const events: LLMStreamEvent[] = [];

  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Test general 503' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      fetchImpl: async () => {
        attempts++;
        if (attempts === 1) {
          return jsonErrorResponse({ error: '503 UNAVAILABLE: The service is currently unavailable.' }, 503);
        }
        return sseResponse([
          { type: 'text', delta: 'Project #2 succeeded after general 503' },
          { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
        ]);
      },
    }
  );

  assert.equal(attempts, 2);
  assert.equal(getActiveSharedModelOverload(pool, 'gemini-4-hydrogen', Date.now()), undefined);
  assert.equal(pool.keys[0].modelCooldowns?.['gemini-4-hydrogen']?.kind, 'service_unavailable');
  assert.equal(events.some((e) => e.type === 'text' && e.delta.includes('Project #2 succeeded')), true);
});

// ---------------------------------------------------------------------------
// 8. Retry-After, RetryInfo & bounded exponential backoff
// ---------------------------------------------------------------------------

test('8. respects Retry-After and RetryInfo and applies bounded exponential backoff when no delay given', () => {
  const base = 1_700_000_000_000;

  // Retry-After header
  const pHeader = recordSharedModelOverload(makePool(2), {
    modelId: 'gemini-4-hydrogen',
    status: 503,
    message: 'Model currently experiencing high demand.',
    retryAfterHeader: '90',
    nowMs: base,
  });
  assert.equal(getActiveSharedModelOverload(pHeader, 'gemini-4-hydrogen', base)?.cooldownUntil, base + 90_000);

  // Google RetryInfo in message
  const pInfo = recordSharedModelOverload(makePool(2), {
    modelId: 'gemini-4-hydrogen',
    status: 503,
    message: 'Model overloaded {"retryDelay":"42s"}',
    nowMs: base,
  });
  assert.equal(getActiveSharedModelOverload(pInfo, 'gemini-4-hydrogen', base)?.cooldownUntil, base + 42_000);

  // Bounded exponential backoff: 15s -> 30s -> 60s -> 120s -> 240s -> 300s (cap)
  let p = makePool(2);
  let t = base;
  const expectedWaits = [15_000, 30_000, 60_000, 120_000, 240_000, 300_000, 300_000];
  for (const expected of expectedWaits) {
    p = recordSharedModelOverload(p, {
      modelId: 'gemini-4-hydrogen',
      status: 503,
      message: 'This model is currently experiencing high demand.',
      nowMs: t,
    });
    const entry = getActiveSharedModelOverload(p, 'gemini-4-hydrogen', t);
    assert.ok(entry);
    assert.equal(entry.cooldownUntil - t, expected, `expected ${expected}ms backoff`);
    // Advance past expiry (still inside 15-min reset window)
    t = entry.cooldownUntil + 1000;
  }
});

// ---------------------------------------------------------------------------
// 9. Persistence across refresh and clean expiry
// ---------------------------------------------------------------------------

test('9. shared model cooldown persists across refresh (localStorage + router sync) and expires cleanly', () => {
  const env = installMockWindowLocalStorage();
  try {
    const now = 1_700_000_000_000;
    const pool = recordSharedModelOverload(makePool(4), {
      modelId: 'gemini-4-hydrogen',
      status: 503,
      message: 'Model is experiencing high demand.',
      retryAfterHeader: '30',
      nowMs: now,
    });

    // Save & reload via localStorage
    savePersistedSharedModelOverloads(pool.sharedModelOverloads, now);
    const reloaded = loadPersistedSharedModelOverloads(now + 1000);
    assert.ok(reloaded?.['gemini-4-hydrogen']);
    assert.equal(reloaded['gemini-4-hydrogen'].cooldownUntil, now + 30_000);

    // Survives router sync round-trip
    let router = createDefaultAiRouter();
    router = {
      ...router,
      entries: [createRouterEntry('gemini', 'AIzaSyRouterKey111111111111', { id: 'g1', label: 'G1', priorityOrder: 0 })],
    };
    const syncedRouter = syncGeminiPoolUpdateIntoRouter(router, pool);
    const extractedPool = extractGeminiPoolFromRouter(syncedRouter);
    assert.equal(extractedPool.sharedModelOverloads?.['gemini-4-hydrogen']?.cooldownUntil, now + 30_000);

    // Expires cleanly after cooldownUntil
    const afterExpiry = refreshPoolCooldowns(extractedPool, now + 31_000);
    assert.equal(afterExpiry.sharedModelOverloads, undefined);
    assert.equal(loadPersistedSharedModelOverloads(now + 31_000), undefined);
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 10. Concurrent Hydrogen requests do not repeatedly rotate keys
// ---------------------------------------------------------------------------

test('10. concurrent Hydrogen requests share global cooldown and stop rotating after first 503 overload', async () => {
  const prevPool = getGlobalGeminiPool();
  const env = installMockWindowLocalStorage();
  try {
    setGlobalGeminiPool(makePool(12), false);
    let totalAttempts = 0;
    let firstSaw503!: () => void;
    const firstHit503 = new Promise<void>((resolve) => {
      firstSaw503 = resolve;
    });

    const eventsA: LLMStreamEvent[] = [];
    const eventsB: LLMStreamEvent[] = [];

    const reqA = dispatchProviderRequest(
      'stream',
      makeGeminiProvider(),
      {
        req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'A' }] },
        onEvent: (ev) => eventsA.push(ev),
      },
      {
        fetchImpl: async () => {
          totalAttempts++;
          firstSaw503();
          return jsonErrorResponse(
            { error: '503 UNAVAILABLE: This model is currently experiencing high demand.' },
            503,
            { 'retry-after': '40' }
          );
        },
      }
    );

    const reqB = dispatchProviderRequest(
      'stream',
      makeGeminiProvider(),
      {
        req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'B' }] },
        onEvent: (ev) => eventsB.push(ev),
      },
      {
        fetchImpl: async () => {
          // Wait until Request A records the shared overload before returning a transient failure on key #1
          await firstHit503;
          totalAttempts++;
          for (let wait = 0; wait < 20; wait++) {
            if (getActiveSharedModelOverload(getGlobalGeminiPool(), 'gemini-4-hydrogen', Date.now())) {
              break;
            }
            await new Promise((r) => setTimeout(r, 5));
          }
          return jsonErrorResponse({ error: '503 UNAVAILABLE: The service is currently unavailable.' }, 503);
        },
      }
    );

    await Promise.all([reqA, reqB]);

    // Total attempts across BOTH concurrent requests on a 12-key pool must be strictly 2 (1 each, zero rotation!)
    assert.equal(totalAttempts, 2, `expected 2 total attempts (no rotation), got ${totalAttempts}`);
    const errB = eventsB.find((e) => e.type === 'error');
    assert.ok(errB && errB.type === 'error');
    assert.equal(errB.code, 'MODEL_OVERLOADED');
    assert.ok(getGlobalGeminiPool().keys.every((k) => k.enabled && k.health === 'healthy'));
  } finally {
    setGlobalGeminiPool(prevPool, false);
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 11. Manual retry works after cooldown (and clears shared overload on success)
// ---------------------------------------------------------------------------

test('11. manual retry succeeds after cooldown expires and clears shared overload state', async () => {
  const past = Date.now() - 5000;
  let pool = makePool(3);
  pool = {
    ...pool,
    sharedModelOverloads: {
      'gemini-4-hydrogen': {
        modelId: 'gemini-4-hydrogen',
        cooldownUntil: past, // expired
        status: 503,
        failCount: 1,
        retryDelay: '15s',
        lastError: '503 high demand',
        updatedAt: past - 15_000,
      },
    },
  };

  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Retry now' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      fetchImpl: async () =>
        sseResponse([
          { type: 'text', delta: 'Hydrogen recovered' },
          { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
        ]),
    }
  );

  assert.equal(pool.sharedModelOverloads, undefined);
  assert.equal(events.some((e) => e.type === 'text' && e.delta === 'Hydrogen recovered'), true);

  // Explicit manual retry flag also works even before expiry
  const activePool = recordSharedModelOverload(makePool(2), {
    modelId: 'gemini-4-hydrogen',
    status: 503,
    message: 'High demand',
    retryAfterHeader: '120',
    nowMs: Date.now(),
  });
  let afterManual = activePool;
  const manualEvents: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Manual override' }] },
      onEvent: (ev) => manualEvents.push(ev),
    },
    {
      geminiPool: activePool,
      bypassSharedModelCooldown: true,
      onGeminiPoolChange: (next) => {
        afterManual = next;
      },
      fetchImpl: async () =>
        sseResponse([
          { type: 'text', delta: 'Manual retry succeeded' },
          { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
        ]),
    }
  );
  assert.equal(afterManual.sharedModelOverloads, undefined);
  assert.equal(manualEvents.some((e) => e.type === 'text' && e.delta === 'Manual retry succeeded'), true);
});

// ---------------------------------------------------------------------------
// 12. API keys and project identifiers never leak
// ---------------------------------------------------------------------------

test('12. API keys and project identifiers never leak in persisted overload state, banner, or failover events', () => {
  const env = installMockWindowLocalStorage();
  try {
    const secretKey = 'AIzaSyTopSecretKeyValue_999999999999';
    const pool = makePool(3);
    pool.keys[0].apiKey = secretKey;

    const updated = recordSharedModelOverload(pool, {
      modelId: 'gemini-4-hydrogen',
      status: 503,
      message: `503 high demand for projects/my-private-proj-888/consumers/777666555 using ${secretKey} project_id: secret-id-42 Bearer tok_xyz123`,
      retryAfterHeader: '30',
      nowMs: Date.now(),
    });

    savePersistedSharedModelOverloads(updated.sharedModelOverloads);
    const rawSaved = env.store.get(GEMINI_SHARED_OVERLOAD_STORAGE_KEY) || '';
    const st = getEarliestModelCooldown(updated, 'gemini-4-hydrogen', Date.now());
    const banner = formatSharedOverloadBannerMessage({
      modelId: 'gemini-4-hydrogen',
      healthyKeyCount: st.healthyKeyCount ?? 3,
      cooldownUntil: st.earliestResetMs ?? Date.now() + 30_000,
    });
    const combined = `${rawSaved}\n${JSON.stringify(updated.sharedModelOverloads)}\n${banner}`;

    assert.equal(combined.includes(secretKey), false);
    assert.equal(combined.includes('my-private-proj-888'), false);
    assert.equal(combined.includes('777666555'), false);
    assert.equal(combined.includes('secret-id-42'), false);
    assert.equal(combined.includes('tok_xyz123'), false);
  } finally {
    env.restore();
  }
});
