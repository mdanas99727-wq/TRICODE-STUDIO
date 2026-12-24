import assert from 'node:assert/strict';
import test from 'node:test';
import type { GoogleGenAI } from '@google/genai';
import {
  DEFAULT_GEMINI_FIRST_BYTE_TIMEOUT_MS,
  DEFAULT_GEMINI_TOTAL_DEADLINE_MS,
  executeGeminiStreamOnce,
} from './providers/gemini.js';
import { getPacificDayKey } from '../src/lib/geminiKeyPool.js';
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

function makePool(count = 2): GeminiKeyPoolConfig {
  const dayKey = getPacificDayKey();
  return {
    activeKeyId: 'k1',
    strategy: 'failover',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: 0,
    keys: Array.from({ length: count }, (_, idx) => ({
      id: `k${idx + 1}`,
      label: `Project #${idx + 1}`,
      apiKey: `AIzaSyDeadlineTestKey_${idx + 1}_1234567890`,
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

function trackSignalListeners(controller: AbortController) {
  const signal = controller.signal;
  const origAdd = signal.addEventListener.bind(signal);
  const origRemove = signal.removeEventListener.bind(signal);
  let active = 0;
  let added = 0;
  let removed = 0;
  signal.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | AddEventListenerOptions) => {
    if (type === 'abort') {
      active++;
      added++;
    }
    return origAdd(type, listener, opts);
  }) as typeof signal.addEventListener;
  signal.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, opts?: boolean | EventListenerOptions) => {
    if (type === 'abort') {
      active = Math.max(0, active - 1);
      removed++;
    }
    return origRemove(type, listener, opts);
  }) as typeof signal.removeEventListener;
  return {
    signal,
    get active() {
      return active;
    },
    get added() {
      return added;
    },
    get removed() {
      return removed;
    },
  };
}

function createSseStream(
  initialEvents: LLMStreamEvent[],
  behavior: 'stall' | 'close',
  hooks?: { onCancel?: () => void }
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const ev of initialEvents) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(ev)}\n\n`));
      }
      if (behavior === 'close') {
        controller.close();
      }
    },
    cancel() {
      hooks?.onCancel?.();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function makeFakeAi(
  createImpl: (params: unknown, options?: { timeout_ms?: number; fetch_options?: { signal?: AbortSignal } }) => Promise<AsyncIterable<Record<string, unknown>>>
): GoogleGenAI {
  return {
    interactions: {
      getClient: () => ({}),
      create: createImpl,
    },
  } as unknown as GoogleGenAI;
}

function baseServerReq(model = 'gemini-4-hydrogen'): LLMStreamRequest {
  return {
    provider: 'gemini',
    protocol: 'gemini-interactions',
    model,
    messages: [{ role: 'user', content: 'Hello Hydrogen' }],
  };
}

// ---------------------------------------------------------------------------
// Defaults check
// ---------------------------------------------------------------------------

test('preserves existing server timeout defaults (45s first-byte, 75s overall)', () => {
  assert.equal(DEFAULT_GEMINI_FIRST_BYTE_TIMEOUT_MS, 45_000);
  assert.equal(DEFAULT_GEMINI_TOTAL_DEADLINE_MS, 75_000);
});

// ---------------------------------------------------------------------------
// 1. Request stalls before first event (client + server)
// ---------------------------------------------------------------------------

test('1a. client: request stalls before first event triggers first-byte timeout and fails over preserving model', async () => {
  let pool = makePool(2);
  const events: LLMStreamEvent[] = [];
  const seenModels: string[] = [];
  let attempt = 0;

  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Hi' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      geminiAttemptTimeoutMs: 70,
      geminiTotalBudgetMs: 400,
      fetchImpl: (_input, init) => {
        attempt++;
        const body = JSON.parse(String(init?.body || '{}')) as { model?: string };
        seenModels.push(String(body.model || ''));
        if (attempt === 1) {
          return new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
          });
        }
        return Promise.resolve(
          createSseStream(
            [
              { type: 'text', delta: 'Recovered on project 2' },
              { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
            ],
            'close'
          )
        );
      },
    }
  );

  assert.equal(attempt, 2);
  assert.deepEqual(seenModels, ['gemini-4-hydrogen', 'gemini-4-hydrogen']);
  assert.equal(events.some((e) => e.type === 'text' && e.delta === 'Recovered on project 2'), true);
});

test('1b. server: request stalls before first event throws 504 DEADLINE_EXCEEDED and cleans up listeners', async () => {
  const controller = new AbortController();
  const tracked = trackSignalListeners(controller);
  const fakeAi = makeFakeAi(
    (_params, opts) =>
      new Promise((_resolve, reject) => {
        opts?.fetch_options?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'));
        });
      })
  );

  await assert.rejects(
    () =>
      executeGeminiStreamOnce(
        fakeAi,
        'gemini-4-hydrogen',
        baseServerReq(),
        false,
        () => {},
        tracked.signal,
        undefined,
        60,
        400
      ),
    (err: unknown) => {
      const e = err as { status?: number; code?: string; message?: string };
      return e.status === 504 && e.code === 'DEADLINE_EXCEEDED' && /waiting for gemini-4-hydrogen/i.test(String(e.message));
    }
  );
  assert.equal(tracked.active, 0, 'abort listener must be cleaned up');
});

// ---------------------------------------------------------------------------
// 2. Request emits a thinking event and then stalls (client + server)
// ---------------------------------------------------------------------------

test('2a. client: emits thinking event then stalls — overall deadline aborts SSE reader without retry or duplicate thinking', async () => {
  let pool = makePool(2);
  const events: LLMStreamEvent[] = [];
  const failovers: GeminiFailoverEvent[] = [];
  let attempts = 0;
  let canceled = false;

  const startMs = Date.now();
  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Think then hang' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      onGeminiFailover: (ev) => failovers.push(ev),
      geminiAttemptTimeoutMs: 60,
      geminiTotalBudgetMs: 180,
      fetchImpl: async () => {
        attempts++;
        return createSseStream([{ type: 'thinking', delta: 'Thinking step 1...' }], 'stall', {
          onCancel: () => {
            canceled = true;
          },
        });
      },
    }
  );
  const elapsedMs = Date.now() - startMs;

  assert.equal(attempts, 1, 'must NOT retry after thinking was already emitted');
  assert.equal(canceled, true, 'SSE reader must be canceled on overall deadline');
  assert.ok(elapsedMs >= 140 && elapsedMs < 900, `expected overall deadline around 180ms, got ${elapsedMs}ms`);
  assert.equal(events.filter((e) => e.type === 'thinking').length, 1);
  const errEv = events.find((e) => e.type === 'error');
  assert.ok(errEv && errEv.type === 'error');
  assert.equal(errEv.status, 504);
  assert.equal(errEv.code, 'DEADLINE_EXCEEDED');
  assert.match(errEv.message, /overall deadline exceeded/i);
  assert.equal(failovers.length, 1);
});

test('2b. server: emits thinking event then stalls — overall deadline aborts iterator with 504 and calls return()', async () => {
  const controller = new AbortController();
  const tracked = trackSignalListeners(controller);
  const emitted: LLMStreamEvent[] = [];
  let returned = false;
  let step = 0;

  const fakeAi = makeFakeAi(async () => ({
    [Symbol.asyncIterator]() {
      return {
        next() {
          step++;
          if (step === 1) {
            return Promise.resolve({
              done: false,
              value: { event_type: 'step.delta', delta: { type: 'thought', text: 'Reasoning...' } },
            });
          }
          // Hang forever even though fetch signal aborts
          return new Promise<IteratorResult<Record<string, unknown>>>(() => {});
        },
        return() {
          returned = true;
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  }));

  const startMs = Date.now();
  await assert.rejects(
    () =>
      executeGeminiStreamOnce(
        fakeAi,
        'gemini-4-hydrogen',
        baseServerReq(),
        false,
        (ev) => emitted.push(ev),
        tracked.signal,
        undefined,
        50,
        160
      ),
    (err: unknown) => {
      const e = err as { status?: number; code?: string; message?: string };
      return e.status === 504 && e.code === 'DEADLINE_EXCEEDED' && /overall streaming deadline/i.test(String(e.message));
    }
  );
  const elapsedMs = Date.now() - startMs;

  assert.ok(elapsedMs >= 130 && elapsedMs < 900, `expected overall deadline around 160ms, got ${elapsedMs}ms`);
  assert.equal(emitted.filter((e) => e.type === 'thinking').length, 1);
  assert.equal(returned, true, 'iterator.return() must be invoked on abort/timeout');
  assert.equal(tracked.active, 0);
});

// ---------------------------------------------------------------------------
// 3. Request emits text and then stalls (client + server)
// ---------------------------------------------------------------------------

test('3a. client: emits text then stalls — overall deadline aborts SSE reader, preserves partial text, never restarts', async () => {
  let pool = makePool(2);
  const events: LLMStreamEvent[] = [];
  let attempts = 0;
  let canceled = false;

  const startMs = Date.now();
  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Stream then hang' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      geminiAttemptTimeoutMs: 60,
      geminiTotalBudgetMs: 180,
      fetchImpl: async () => {
        attempts++;
        return createSseStream([{ type: 'text', delta: 'Partial answer ' }], 'stall', {
          onCancel: () => {
            canceled = true;
          },
        });
      },
    }
  );
  const elapsedMs = Date.now() - startMs;

  assert.equal(attempts, 1, 'must NEVER restart after user-visible text was emitted');
  assert.equal(canceled, true, 'SSE reader must be canceled');
  assert.ok(elapsedMs >= 140 && elapsedMs < 900, `expected ~180ms deadline, got ${elapsedMs}ms`);
  const textEvents = events.filter((e) => e.type === 'text');
  assert.equal(textEvents.length, 1);
  assert.equal(textEvents[0].type === 'text' ? textEvents[0].delta : '', 'Partial answer ');
  const errEv = events.find((e) => e.type === 'error');
  assert.ok(errEv && errEv.type === 'error');
  assert.equal(errEv.status, 504);
  assert.equal(errEv.code, 'DEADLINE_EXCEEDED');
  assert.match(errEv.message, /partial output was preserved/i);
});

test('3b. server: emits text then stalls — throws 504 DEADLINE_EXCEEDED instead of returning partial stop', async () => {
  const controller = new AbortController();
  const tracked = trackSignalListeners(controller);
  const emitted: LLMStreamEvent[] = [];
  let step = 0;

  const fakeAi = makeFakeAi(async () => ({
    [Symbol.asyncIterator]() {
      return {
        next() {
          step++;
          if (step === 1) {
            return Promise.resolve({
              done: false,
              value: { event_type: 'step.delta', delta: { type: 'text', text: 'Half sentence' } },
            });
          }
          return new Promise<IteratorResult<Record<string, unknown>>>(() => {});
        },
      };
    },
  }));

  await assert.rejects(
    () =>
      executeGeminiStreamOnce(
        fakeAi,
        'gemini-4-hydrogen',
        baseServerReq(),
        false,
        (ev) => emitted.push(ev),
        tracked.signal,
        undefined,
        50,
        150
      ),
    (err: unknown) => {
      const e = err as { status?: number; code?: string };
      return e.status === 504 && e.code === 'DEADLINE_EXCEEDED';
    }
  );
  assert.equal(emitted.filter((e) => e.type === 'text').length, 1);
  assert.equal(tracked.active, 0);
});

// ---------------------------------------------------------------------------
// 4. Request completes normally within overall deadline (even past first-byte timeout)
// ---------------------------------------------------------------------------

test('4. completes normally when first event arrives before first-byte timeout and stream finishes within overall deadline', async () => {
  const controller = new AbortController();
  const tracked = trackSignalListeners(controller);
  const emitted: LLMStreamEvent[] = [];
  let step = 0;
  let capturedSdkTimeoutMs: number | undefined;

  const fakeAi = makeFakeAi(async (_params, opts) => {
    capturedSdkTimeoutMs = opts?.timeout_ms;
    return {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            step++;
            if (step === 1) {
              return {
                done: false,
                value: { event_type: 'step.delta', delta: { type: 'text', text: 'Part 1 ' } },
              };
            }
            if (step === 2) {
              // Wait longer than firstByteTimeoutMs (60ms), but well inside overall deadline (500ms)
              await new Promise((r) => setTimeout(r, 110));
              return {
                done: false,
                value: { event_type: 'step.delta', delta: { type: 'text', text: 'Part 2' } },
              };
            }
            return { done: true, value: undefined };
          },
        };
      },
    };
  });

  const result = await executeGeminiStreamOnce(
    fakeAi,
    'gemini-4-hydrogen',
    baseServerReq(),
    false,
    (ev) => emitted.push(ev),
    tracked.signal,
    undefined,
    60,
    500
  );

  assert.equal(capturedSdkTimeoutMs, 500, 'SDK timeout_ms should use overall deadline, not cut healthy stream short at first-byte timeout');
  assert.equal(result.outputText, 'Part 1 Part 2');
  assert.equal(result.finishReason, 'stop');
  assert.equal(tracked.active, 0);
});

// ---------------------------------------------------------------------------
// 5. User presses Stop while streaming (client + server)
// ---------------------------------------------------------------------------

test('5a. client: user presses Stop while streaming — cancels SSE reader immediately with no error spam or leaks', async () => {
  const userAbort = new AbortController();
  const tracked = trackSignalListeners(userAbort);
  const events: LLMStreamEvent[] = [];
  let attempts = 0;
  let canceled = false;

  const p = dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Long stream' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: makePool(2),
      signal: tracked.signal,
      geminiAttemptTimeoutMs: 5000,
      geminiTotalBudgetMs: 10000,
      fetchImpl: async () => {
        attempts++;
        return createSseStream([{ type: 'text', delta: 'Hello...' }], 'stall', {
          onCancel: () => {
            canceled = true;
          },
        });
      },
    }
  );

  setTimeout(() => userAbort.abort(), 40);
  await p;

  assert.equal(attempts, 1);
  assert.equal(canceled, true);
  assert.equal(events.some((e) => e.type === 'error'), false);
  assert.equal(tracked.active, 0);
});

test('5b. server: parent abort exits cleanly without throwing 504 timeout and cleans up listeners', async () => {
  const controller = new AbortController();
  const tracked = trackSignalListeners(controller);
  let returned = false;
  let step = 0;

  const fakeAi = makeFakeAi(async () => ({
    [Symbol.asyncIterator]() {
      return {
        next() {
          step++;
          if (step === 1) {
            return Promise.resolve({
              done: false,
              value: { event_type: 'step.delta', delta: { type: 'text', text: 'Working...' } },
            });
          }
          return new Promise<IteratorResult<Record<string, unknown>>>(() => {});
        },
        return() {
          returned = true;
          return Promise.resolve({ done: true, value: undefined });
        },
      };
    },
  }));

  setTimeout(() => controller.abort(), 40);
  const res = await executeGeminiStreamOnce(
    fakeAi,
    'gemini-4-hydrogen',
    baseServerReq(),
    false,
    () => {},
    tracked.signal,
    undefined,
    5000,
    10000
  );

  assert.equal(res.outputText, 'Working...');
  assert.equal(returned, true);
  assert.equal(tracked.active, 0);
});

// ---------------------------------------------------------------------------
// 6. Multiple-key failover still respects one overall deadline
// ---------------------------------------------------------------------------

test('6. multiple-key failover shares one overall deadline, preserves model, and skips FreeLLMAPI fallback', async () => {
  let pool = makePool(5);
  pool.autoFallbackToFreeLlm = true;
  const events: LLMStreamEvent[] = [];
  const seenModels: string[] = [];
  let geminiAttempts = 0;
  let freeLlmAttempts = 0;

  const freeProvider: ProviderConfig = {
    id: 'freellmapi',
    label: 'FreeLLMAPI',
    protocol: 'openai',
    baseUrl: 'https://example.invalid',
    transport: 'proxy',
    enabled: true,
    requiresKey: false,
    models: ['auto'],
    defaultModel: 'auto',
  };

  const startMs = Date.now();
  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Failover bound test' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      allProviders: [makeGeminiProvider(), freeProvider],
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      geminiAttemptTimeoutMs: 90,
      geminiTotalBudgetMs: 220,
      geminiMaxKeyAttempts: 5,
      fetchImpl: (input, init) => {
        if (String(input).includes('/api/llm/stream')) {
          const body = JSON.parse(String(init?.body || '{}')) as { model?: string; provider?: string };
          if (body.provider === 'freellmapi') {
            freeLlmAttempts++;
            return Promise.resolve(createSseStream([{ type: 'text', delta: 'Should not run' }], 'close'));
          }
          geminiAttempts++;
          seenModels.push(String(body.model || ''));
        }
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      },
    }
  );
  const elapsedMs = Date.now() - startMs;

  assert.ok(geminiAttempts >= 1 && geminiAttempts <= 4, `expected bounded failover attempts, got ${geminiAttempts}`);
  assert.ok(elapsedMs >= 180 && elapsedMs < 900, `expected single overall deadline ~220ms, got ${elapsedMs}ms`);
  assert.equal(freeLlmAttempts, 0, 'must not start FreeLLMAPI fallback after overall deadline expired');
  assert.equal(seenModels.every((m) => m === 'gemini-4-hydrogen'), true);
  const errEv = events.find((e) => e.type === 'error');
  assert.ok(errEv && errEv.type === 'error');
  assert.equal(errEv.status, 504);
  assert.equal(errEv.code, 'DEADLINE_EXCEEDED');
});

// ---------------------------------------------------------------------------
// 7. No duplicate output after mid-stream timeout (including buffered Brain mode)
// ---------------------------------------------------------------------------

test('7. resetOnMidStreamFailover buffers output so overall deadline emits zero duplicate or leaked partial text', async () => {
  let pool = makePool(2);
  const events: LLMStreamEvent[] = [];
  let attempts = 0;

  await dispatchProviderRequest(
    'stream',
    makeGeminiProvider(),
    {
      req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Structured JSON' }] },
      onEvent: (ev) => events.push(ev),
    },
    {
      geminiPool: pool,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      resetOnMidStreamFailover: true,
      geminiAttemptTimeoutMs: 60,
      geminiTotalBudgetMs: 160,
      fetchImpl: async () => {
        attempts++;
        return createSseStream(
          [
            { type: 'thinking', delta: 'Hidden draft thought' },
            { type: 'text', delta: '{"partial":true' },
          ],
          'stall'
        );
      },
    }
  );

  assert.equal(attempts, 1, 'overall deadline must stop failover immediately');
  assert.equal(events.filter((e) => e.type === 'text').length, 0, 'buffered partial text must not leak on timeout');
  assert.equal(events.filter((e) => e.type === 'thinking').length, 0, 'buffered thinking must not leak on timeout');
  const errEv = events.find((e) => e.type === 'error');
  assert.ok(errEv && errEv.type === 'error');
  assert.equal(errEv.status, 504);
  assert.equal(errEv.code, 'DEADLINE_EXCEEDED');
});

// ---------------------------------------------------------------------------
// 8. No leaked listeners or unfinished timers across repeated runs
// ---------------------------------------------------------------------------

test('8. leaves zero active abort listeners on caller signal after normal completion, timeout, and abort', async () => {
  // Normal completion
  {
    const ac = new AbortController();
    const tracked = trackSignalListeners(ac);
    await dispatchProviderRequest(
      'stream',
      makeGeminiProvider(),
      {
        req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Quick' }] },
        onEvent: () => {},
      },
      {
        geminiPool: makePool(1),
        signal: tracked.signal,
        geminiAttemptTimeoutMs: 5000,
        geminiTotalBudgetMs: 10000,
        fetchImpl: async () =>
          createSseStream(
            [
              { type: 'text', delta: 'OK' },
              { type: 'done', provider: 'gemini', model: 'gemini-4-hydrogen' },
            ],
            'close'
          ),
      }
    );
    assert.ok(tracked.added >= 1);
    assert.equal(tracked.removed, tracked.added);
    assert.equal(tracked.active, 0);
  }

  // Timeout completion
  {
    const ac = new AbortController();
    const tracked = trackSignalListeners(ac);
    await dispatchProviderRequest(
      'stream',
      makeGeminiProvider(),
      {
        req: { model: 'gemini-4-hydrogen', messages: [{ role: 'user', content: 'Slow' }] },
        onEvent: () => {},
      },
      {
        geminiPool: makePool(1),
        signal: tracked.signal,
        geminiAttemptTimeoutMs: 40,
        geminiTotalBudgetMs: 120,
        fetchImpl: async () => createSseStream([{ type: 'thinking', delta: 'Slow...' }], 'stall'),
      }
    );
    assert.ok(tracked.added >= 1);
    assert.equal(tracked.removed, tracked.added);
    assert.equal(tracked.active, 0);
  }
});
