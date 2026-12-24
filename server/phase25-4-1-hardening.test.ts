import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  classifyGeminiKeyError,
  clearSharedModelOverload,
  getActiveSharedModelOverload,
  getPacificDayKey,
  loadPersistedSharedModelOverloads,
  markKeyFailure,
  markKeySuccess,
  recordSharedModelOverload,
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
import { getOverloadBannerActionMeta } from '../src/components/GeminiModelOverloadBanner.js';
import type {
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

function makePool(count = 4): GeminiKeyPoolConfig {
  const dayKey = getPacificDayKey();
  return {
    activeKeyId: 'k1',
    strategy: 'failover',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: 0,
    keys: Array.from({ length: count }, (_, idx) => ({
      id: `k${idx + 1}`,
      label: `Gemini #${idx + 1}`,
      apiKey: `AIzaSyPhase2541Key_${String(idx + 1).padStart(2, '0')}_1234567890`,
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
// 1. Concurrent request succeeds after sibling records shared overload
// ---------------------------------------------------------------------------

test('1. older in-flight request completing successfully does not erase a newer shared overload cooldown', async () => {
  const prevPool = getGlobalGeminiPool();
  const env = installMockWindowLocalStorage();
  try {
    setGlobalGeminiPool(makePool(4), false);

    let releaseOlderSuccess!: () => void;
    const olderCanFinish = new Promise<void>((resolve) => {
      releaseOlderSuccess = resolve;
    });
    let olderStarted!: () => void;
    const olderIsInFlight = new Promise<void>((resolve) => {
      olderStarted = resolve;
    });

    const eventsA: LLMStreamEvent[] = [];
    const eventsB: LLMStreamEvent[] = [];

    // Request A starts BEFORE Request B records the shared overload.
    const reqA = dispatchProviderRequest(
      'stream',
      makeGeminiProvider(),
      {
        req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'older-ok' }] },
        onEvent: (ev) => eventsA.push(ev),
      },
      {
        fetchImpl: async () => {
          olderStarted();
          await olderCanFinish;
          return sseResponse([
            { type: 'text', delta: 'Older request succeeded' },
            { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
          ]);
        },
      }
    );

    await olderIsInFlight;

    // Request B encounters explicit HTTP 503 high demand and records a newer shared cooldown.
    const reqB = dispatchProviderRequest(
      'stream',
      makeGeminiProvider(),
      {
        req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'newer-503' }] },
        onEvent: (ev) => eventsB.push(ev),
      },
      {
        fetchImpl: async () =>
          jsonErrorResponse(
            { error: '503 UNAVAILABLE: This model is currently experiencing high demand.' },
            503,
            { 'retry-after': '60' }
          ),
      }
    );

    await reqB;
    const recordedBeforeAFinishes = getActiveSharedModelOverload(
      getGlobalGeminiPool(),
      'gemini-4-hydrogen',
      Date.now()
    );
    assert.ok(recordedBeforeAFinishes, 'Request B must have recorded the shared cooldown');

    // Now allow Request A (with its stale initial pool snapshot) to succeed.
    releaseOlderSuccess();
    await reqA;

    assert.equal(eventsA.some((e) => e.type === 'text' && e.delta === 'Older request succeeded'), true);

    const poolAfter = getGlobalGeminiPool();
    const survivingOverload = getActiveSharedModelOverload(poolAfter, 'gemini-4-hydrogen', Date.now());
    assert.ok(survivingOverload, 'Newer shared cooldown must survive older concurrent success');
    assert.equal(survivingOverload.cooldownUntil, recordedBeforeAFinishes.cooldownUntil);
    assert.equal(survivingOverload.updatedAt, recordedBeforeAFinishes.updatedAt);

    // Key health and usage updates from Request A must still be preserved.
    const key1 = poolAfter.keys.find((k) => k.id === 'k1');
    assert.ok(key1);
    assert.equal(key1.health, 'healthy');
    assert.equal(key1.lastStatus, 200);
    assert.equal(key1.requestsToday, 1);
    assert.equal(poolAfter.activeKeyId, 'k1');
  } finally {
    setGlobalGeminiPool(prevPool, false);
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 2. Ordinary markKeySuccess does not erase a newer shared cooldown
// ---------------------------------------------------------------------------

test('2. ordinary markKeySuccess updates key health/usage without erasing shared model cooldown', () => {
  const now = 1_700_000_000_000;
  let pool = makePool(2);
  pool = recordSharedModelOverload(pool, {
    modelId: 'gemini-4-hydrogen',
    status: 503,
    message: 'This model is currently experiencing high demand.',
    retryAfterHeader: '45',
    nowMs: now,
  });

  const updated = markKeySuccess(pool, 'k1', now + 2_000, true, 'gemini-4-hydrogen');
  const active = getActiveSharedModelOverload(updated, 'gemini-4-hydrogen', now + 2_000);
  assert.ok(active, 'Ordinary markKeySuccess must preserve active sharedModelOverloads');
  assert.equal(active.cooldownUntil, now + 45_000);

  const key1 = updated.keys.find((k) => k.id === 'k1');
  assert.ok(key1);
  assert.equal(key1.health, 'healthy');
  assert.equal(key1.lastStatus, 200);
  assert.equal(key1.requestsToday, 1);
  assert.equal(key1.lastUsedAt, now + 2_000);
  assert.equal(updated.activeKeyId, 'k1');
});

// ---------------------------------------------------------------------------
// 3. Explicit manual recovery clears cooldown safely
// ---------------------------------------------------------------------------

test('3. explicit manual recovery clears shared cooldown via clearSharedModelOverload, opt-in markKeySuccess, or bypassSharedModelCooldown', async () => {
  const now = Date.now();
  const baseOverloaded = recordSharedModelOverload(makePool(2), {
    modelId: 'gemini-4-hydrogen',
    status: 503,
    message: 'This model is currently experiencing high demand.',
    retryAfterHeader: '120',
    nowMs: now,
  });

  // (a) Direct clearSharedModelOverload
  const clearedDirect = clearSharedModelOverload(baseOverloaded, 'gemini-4-hydrogen');
  assert.equal(getActiveSharedModelOverload(clearedDirect, 'gemini-4-hydrogen', now), undefined);

  // (b) Intentional opt-in markKeySuccess({ clearSharedOverload: true })
  const clearedOptIn = markKeySuccess(baseOverloaded, 'k1', now + 1000, true, 'gemini-4-hydrogen', {
    clearSharedOverload: true,
  });
  assert.equal(getActiveSharedModelOverload(clearedOptIn, 'gemini-4-hydrogen', now + 1000), undefined);
  assert.equal(clearedOptIn.keys[0].health, 'healthy');

  // (c) Explicit manual retry via bypassSharedModelCooldown
  let afterManual = baseOverloaded;
  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'manual retry' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: baseOverloaded,
      bypassSharedModelCooldown: true,
      onGeminiPoolChange: (next) => {
        afterManual = next;
      },
      fetchImpl: async () =>
        sseResponse([
          { type: 'text', delta: 'Recovered manually' },
          { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
        ]),
    }
  );
  assert.equal(getActiveSharedModelOverload(afterManual, 'gemini-4-hydrogen', Date.now()), undefined);
  assert.equal(events.some((e) => e.type === 'text' && e.delta === 'Recovered manually'), true);
});

// ---------------------------------------------------------------------------
// 4 & 5. HTTP 500 and HTTP 504 with high-demand wording must NOT trigger shared cooldown
// ---------------------------------------------------------------------------

test('4. HTTP 500 containing high-demand wording does not create a shared model cooldown', async () => {
  const now = 1_700_000_000_000;
  const cls = classifyGeminiKeyError({
    status: 500,
    message: 'Internal server error: This model is currently experiencing high demand.',
    modelId: 'gemini-4-hydrogen',
    nowMs: now,
  });
  assert.notEqual(cls.sharedModelScope, true);
  assert.equal(cls.kind, 'transient_upstream');
  assert.equal(cls.rotate, true);

  let pool = makePool(2);
  pool = markKeyFailure(pool, 'k1', cls, '500 high demand', 500, now, 'gemini-4-hydrogen');
  assert.equal(getActiveSharedModelOverload(pool, 'gemini-4-hydrogen', now), undefined);

  // Full dispatch must rotate independently from key #1 to key #2 instead of pausing the pool.
  let dispatchPool = makePool(2);
  let attempts = 0;
  const events: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'test-500' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: dispatchPool,
      onGeminiPoolChange: (next) => {
        dispatchPool = next;
      },
      fetchImpl: async () => {
        attempts++;
        if (attempts === 1) {
          return jsonErrorResponse({ error: 'Internal error: currently experiencing high demand' }, 500);
        }
        return sseResponse([
          { type: 'text', delta: 'Key #2 succeeded after 500' },
          { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
        ]);
      },
    }
  );
  assert.equal(attempts, 2);
  assert.equal(getActiveSharedModelOverload(dispatchPool, 'gemini-4-hydrogen', Date.now()), undefined);
  assert.equal(events.some((e) => e.type === 'text' && e.delta.includes('Key #2 succeeded')), true);
});

test('5. HTTP 504 containing high-demand wording does not create a shared model cooldown', async () => {
  const now = 1_700_000_000_000;
  const cls = classifyGeminiKeyError({
    status: 504,
    message: 'Gateway timeout: spikes in demand / high demand upstream.',
    modelId: 'gemini-4-hydrogen',
    nowMs: now,
  });
  assert.notEqual(cls.sharedModelScope, true);
  assert.equal(cls.kind, 'transient_upstream');
  assert.equal(cls.rotate, true);

  let pool = makePool(2);
  pool = markKeyFailure(pool, 'k1', cls, '504 high demand', 504, now, 'gemini-4-hydrogen');
  assert.equal(getActiveSharedModelOverload(pool, 'gemini-4-hydrogen', now), undefined);

  // Even a statusless high-demand message without HTTP 503 must NOT trigger shared cooldown.
  const noStatusCls = classifyGeminiKeyError({
    message: 'This model is currently experiencing high demand.',
    modelId: 'gemini-4-hydrogen',
    nowMs: now,
  });
  assert.notEqual(noStatusCls.sharedModelScope, true);
});

// ---------------------------------------------------------------------------
// 6. Explicit HTTP 503 high demand still creates shared cooldown
// ---------------------------------------------------------------------------

test('6. explicit HTTP 503 high demand still creates shared model cooldown and preserves healthy keys', () => {
  const now = 1_700_000_000_000;
  const cls = classifyGeminiKeyError({
    status: 503,
    message: '503 UNAVAILABLE: This model is currently experiencing high demand. Spikes in demand are usually temporary.',
    modelId: 'gemini-4-hydrogen',
    retryAfterHeader: '35',
    nowMs: now,
  });
  assert.equal(cls.kind, 'model_overload');
  assert.equal(cls.sharedModelScope, true);
  assert.equal(cls.cooldownUntil, now + 35_000);

  const updated = markKeyFailure(makePool(3), 'k1', cls, '503 high demand', 503, now, 'gemini-4-hydrogen');
  const active = getActiveSharedModelOverload(updated, 'gemini-4-hydrogen', now);
  assert.ok(active);
  assert.equal(active.status, 503);
  assert.equal(active.cooldownUntil, now + 35_000);
  assert.ok(updated.keys.every((k) => k.enabled && k.health === 'healthy' && k.failCount === 0));
});

// ---------------------------------------------------------------------------
// 7. Generic HTTP 503 remains independently retryable
// ---------------------------------------------------------------------------

test('7. generic HTTP 503 Service Unavailable remains independently retryable across keys', async () => {
  let pool = makePool(2);
  let attempts = 0;
  const events: LLMStreamEvent[] = [];

  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'generic-503' }] },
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
          { type: 'text', delta: 'Independent retry succeeded' },
          { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
        ]);
      },
    }
  );

  assert.equal(attempts, 2);
  assert.equal(getActiveSharedModelOverload(pool, 'gemini-4-hydrogen', Date.now()), undefined);
  assert.equal(events.some((e) => e.type === 'text' && e.delta.includes('Independent retry succeeded')), true);
});

// ---------------------------------------------------------------------------
// 8. Helium remains usable during Hydrogen cooldown
// ---------------------------------------------------------------------------

test('8. Gemini Helium remains usable while Gemini Hydrogen has an active shared cooldown', () => {
  const now = 1_700_000_000_000;
  const pool = recordSharedModelOverload(makePool(3), {
    modelId: 'gemini-4-hydrogen',
    status: 503,
    message: 'This model is currently experiencing high demand.',
    retryAfterHeader: '60',
    nowMs: now,
  });

  assert.equal(selectCandidateKeys(pool, now, 'gemini-4-hydrogen').candidates.length, 0);
  assert.equal(selectCandidateKeys(pool, now, 'gemini-helium').candidates.length, 3);
  assert.equal(selectCandidateKeys(pool, now, 'gemini-3.5-flash-lite').candidates.length, 3);
});

// ---------------------------------------------------------------------------
// 9. Persistence and router synchronization remain correct
// ---------------------------------------------------------------------------

test('9. shared overload persistence and router synchronization remain accurate and expire cleanly', () => {
  const env = installMockWindowLocalStorage();
  try {
    const now = 1_700_000_000_000;
    const pool = recordSharedModelOverload(makePool(2), {
      modelId: 'gemini-4-hydrogen',
      status: 503,
      message: 'This model is currently experiencing high demand.',
      retryAfterHeader: '50',
      nowMs: now,
    });

    savePersistedSharedModelOverloads(pool.sharedModelOverloads, now);
    const loaded = loadPersistedSharedModelOverloads(now + 1_000);
    assert.ok(loaded?.['gemini-4-hydrogen']);
    assert.equal(loaded['gemini-4-hydrogen'].cooldownUntil, now + 50_000);
    assert.equal(loadPersistedSharedModelOverloads(now + 60_000), undefined);

    const baseRouter = createDefaultAiRouter();
    const routerWithGemini = {
      ...baseRouter,
      entries: [
        createRouterEntry('gemini', pool.keys[0].apiKey, {
          id: 'g1',
          label: 'Gemini #1',
          priorityOrder: 0,
        }),
      ],
    };
    const synced = syncGeminiPoolUpdateIntoRouter(routerWithGemini, pool);
    const extracted = extractGeminiPoolFromRouter(synced);
    assert.equal(extracted.sharedModelOverloads?.['gemini-4-hydrogen']?.cooldownUntil, now + 50_000);
  } finally {
    env.restore();
  }
});

// ---------------------------------------------------------------------------
// 10. Settings banner actions accurately describe what they do
// ---------------------------------------------------------------------------

test('10. settings overload banner labels its pause-clearing button honestly as Clear pause while keeping Terminal Retry intact', () => {
  const now = 1_700_000_000_000;

  // Settings mode (no onManualRetry callback): honest "Clear pause" action, enabled, never claims to retry/test.
  const settingsMetaCooling = getOverloadBannerActionMeta({
    hasManualRetry: false,
    isCooling: true,
    displayName: 'Gemini Hydrogen',
    cooldownUntil: now + 30_000,
    nowMs: now,
  });
  assert.equal(settingsMetaCooling.mode, 'clear_pause');
  assert.equal(settingsMetaCooling.label, 'Clear pause');
  assert.equal(settingsMetaCooling.disabled, false);
  assert.match(settingsMetaCooling.title, /without sending a test request/i);

  const settingsMetaExpired = getOverloadBannerActionMeta({
    hasManualRetry: false,
    isCooling: false,
    displayName: 'Gemini Hydrogen',
    cooldownUntil: now - 1_000,
    nowMs: now,
  });
  assert.equal(settingsMetaExpired.mode, 'clear_pause');
  assert.equal(settingsMetaExpired.label, 'Clear pause');
  assert.equal(settingsMetaExpired.disabled, false);

  // Terminal mode (with onManualRetry callback): preserves original-prompt Retry action.
  const terminalCooling = getOverloadBannerActionMeta({
    hasManualRetry: true,
    isCooling: true,
    displayName: 'Gemini Hydrogen',
    cooldownUntil: now + 30_000,
    nowMs: now,
  });
  assert.equal(terminalCooling.mode, 'retry');
  assert.equal(terminalCooling.disabled, true);
  assert.match(terminalCooling.label, /^Retry in /);

  const terminalExpired = getOverloadBannerActionMeta({
    hasManualRetry: true,
    isCooling: false,
    displayName: 'Gemini Hydrogen',
    cooldownUntil: now - 1_000,
    nowMs: now,
  });
  assert.equal(terminalExpired.mode, 'retry');
  assert.equal(terminalExpired.disabled, false);
  assert.equal(terminalExpired.label, 'Retry Gemini Hydrogen');

  // Verify GeminiKeyPoolCard passes onClearCooldown without fabricating a retry callback.
  const cardSource = fs.readFileSync(path.join(process.cwd(), 'src/components/GeminiKeyPoolCard.tsx'), 'utf8');
  assert.match(cardSource, /<GeminiModelOverloadBanner[\s\S]*?onClearCooldown=/);
  assert.equal(/<GeminiModelOverloadBanner[\s\S]*?onManualRetry=/.test(cardSource), false);
  assert.match(cardSource, /no test request was sent/i);

  // Verify ClaudeCodeTerminal still wires onManualRetry for original-prompt retries.
  const terminalSource = fs.readFileSync(path.join(process.cwd(), 'src/components/ClaudeCodeTerminal.tsx'), 'utf8');
  assert.match(terminalSource, /<GeminiModelOverloadBanner[\s\S]*?onManualRetry=/);
});
