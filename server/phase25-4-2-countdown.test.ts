import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getOverloadBannerActionMeta,
  startCooldownCountdownController,
} from '../src/components/GeminiModelOverloadBanner.js';
import { getPacificDayKey } from '../src/lib/geminiKeyPool.js';
import type { GeminiKeyPoolConfig } from '../src/shared/types.js';

interface FakeTimers {
  activeCount: () => number;
  clearCount: () => number;
  tick: () => void;
  setIntervalFn: (cb: () => void, ms: number) => ReturnType<typeof setInterval>;
  clearIntervalFn: (id: ReturnType<typeof setInterval>) => void;
  intervalsCreated: () => number;
  lastIntervalMs: () => number | undefined;
}

function createFakeTimers(): FakeTimers {
  let nextId = 1;
  let cleared = 0;
  let created = 0;
  let lastMs: number | undefined;
  const active = new Map<number, () => void>();

  return {
    activeCount: () => active.size,
    clearCount: () => cleared,
    intervalsCreated: () => created,
    lastIntervalMs: () => lastMs,
    setIntervalFn: (cb, ms) => {
      const id = nextId++;
      created++;
      lastMs = ms;
      active.set(id, cb);
      return id as unknown as ReturnType<typeof setInterval>;
    },
    clearIntervalFn: (id) => {
      const numId = id as unknown as number;
      if (active.delete(numId)) {
        cleared++;
      }
    },
    tick: () => {
      // Snapshot callbacks matching browser timer behavior
      const callbacks = Array.from(active.values());
      for (const cb of callbacks) {
        cb();
      }
    },
  };
}

test('P25.4.2 [1-2]: ticks every second while active and stops automatically at expiry', () => {
  const timers = createFakeTimers();
  let fakeNow = 10_000;
  const ticks: number[] = [];

  const cleanup = startCooldownCountdownController({
    cooldownUntil: 13_000,
    now: () => fakeNow,
    onTick: (v) => ticks.push(v),
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
  });

  assert.equal(timers.lastIntervalMs(), 1000);
  assert.equal(timers.activeCount(), 1);
  assert.deepEqual(ticks, [10_000]);

  fakeNow = 11_000;
  timers.tick();
  assert.equal(timers.activeCount(), 1);

  fakeNow = 12_000;
  timers.tick();
  assert.equal(timers.activeCount(), 1);

  // Reaching deadline emits the expiry tick and immediately clears the interval.
  fakeNow = 13_000;
  timers.tick();
  assert.equal(timers.activeCount(), 0);
  assert.equal(timers.clearCount(), 1);
  assert.deepEqual(ticks, [10_000, 11_000, 12_000, 13_000]);

  // Further timer firings produce zero updates.
  fakeNow = 20_000;
  timers.tick();
  assert.deepEqual(ticks, [10_000, 11_000, 12_000, 13_000]);

  cleanup();
  assert.equal(timers.activeCount(), 0);
});

test('P25.4.2 [3-4]: already-expired cooldown starts no interval and prevents stray updates', () => {
  const timers = createFakeTimers();
  const ticks: number[] = [];

  const cleanup = startCooldownCountdownController({
    cooldownUntil: 5_000,
    now: () => 5_500,
    onTick: (v) => ticks.push(v),
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
  });

  assert.equal(timers.intervalsCreated(), 0);
  assert.equal(timers.activeCount(), 0);
  assert.deepEqual(ticks, [5_500]);

  cleanup();
  assert.equal(timers.activeCount(), 0);
});

test('P25.4.2 [5]: cleanup on unmount, model change, or deadline change stops updates immediately', () => {
  const timers = createFakeTimers();
  let fakeNow = 10_000;
  const ticks: number[] = [];

  // Mount for model A / deadline 20_000
  const cleanupA = startCooldownCountdownController({
    cooldownUntil: 20_000,
    now: () => fakeNow,
    onTick: (v) => ticks.push(v),
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
  });
  assert.equal(timers.activeCount(), 1);

  // Switch model/deadline: old cleanup runs before new controller mounts
  cleanupA();
  assert.equal(timers.activeCount(), 0);

  const ticksB: number[] = [];
  const cleanupB = startCooldownCountdownController({
    cooldownUntil: 12_000,
    now: () => fakeNow,
    onTick: (v) => ticksB.push(v),
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
  });
  assert.equal(timers.activeCount(), 1);

  fakeNow = 11_000;
  timers.tick();
  assert.deepEqual(ticks, [10_000]); // Old timer never fired after cleanup
  assert.deepEqual(ticksB, [10_000, 11_000]);

  // Unmount stops updates and calling cleanup twice is idempotent
  cleanupB();
  cleanupB();
  assert.equal(timers.activeCount(), 0);
  fakeNow = 15_000;
  timers.tick();
  assert.deepEqual(ticksB, [10_000, 11_000]);
});

test('P25.4.2 [6]: React StrictMode double mount/unmount leaves exactly one active interval', () => {
  const timers = createFakeTimers();
  let fakeNow = 10_000;
  const ticks: number[] = [];

  // First mount
  const cleanup1 = startCooldownCountdownController({
    cooldownUntil: 20_000,
    now: () => fakeNow,
    onTick: (v) => ticks.push(v),
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
  });
  // Simulated StrictMode unmount
  cleanup1();
  assert.equal(timers.activeCount(), 0);

  // Second mount
  const cleanup2 = startCooldownCountdownController({
    cooldownUntil: 20_000,
    now: () => fakeNow,
    onTick: (v) => ticks.push(v),
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
  });
  assert.equal(timers.activeCount(), 1);

  fakeNow = 11_000;
  timers.tick();
  // Exactly one tick for the second mount at 11_000
  assert.equal(ticks.filter((t) => t === 11_000).length, 1);

  cleanup2();
  assert.equal(timers.activeCount(), 0);
});

test('P25.4.2 [7-8]: never deletes expired cooldown records and preserves Terminal Retry & Settings Clear pause', () => {
  const expiredAt = 5_000;
  const now = 10_000;
  const pool: GeminiKeyPoolConfig = {
    activeKeyId: 'k1',
    strategy: 'failover',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: 0,
    keys: [
      {
        id: 'k1',
        label: 'Key #1',
        apiKey: 'AIzaSyCountdownTestKey_123456',
        priorityOrder: 0,
        enabled: true,
        health: 'healthy',
        failCount: 0,
        requestsToday: 0,
        requestsDayKey: getPacificDayKey(),
      },
    ],
    sharedModelOverloads: {
      'gemini-4-hydrogen': {
        modelId: 'gemini-4-hydrogen',
        cooldownUntil: expiredAt,
        status: 503,
        failCount: 1,
        retryDelay: '15s',
        lastError: '503 high demand',
        updatedAt: expiredAt - 15_000,
      },
    },
  };

  const timers = createFakeTimers();
  const cleanup = startCooldownCountdownController({
    cooldownUntil: pool.sharedModelOverloads?.['gemini-4-hydrogen']?.cooldownUntil,
    now: () => now,
    onTick: () => {},
    setIntervalFn: timers.setIntervalFn,
    clearIntervalFn: timers.clearIntervalFn,
  });
  cleanup();

  // Expired record must remain intact in pool (never auto-deleted by timer controller).
  assert.ok(pool.sharedModelOverloads?.['gemini-4-hydrogen']);
  assert.equal(pool.sharedModelOverloads['gemini-4-hydrogen'].cooldownUntil, expiredAt);

  // Terminal Retry remains enabled after expiry; Settings Clear pause remains honest.
  const terminalRetry = getOverloadBannerActionMeta({
    hasManualRetry: true,
    isCooling: false,
    displayName: 'Gemini Hydrogen',
    cooldownUntil: expiredAt,
    nowMs: now,
  });
  assert.equal(terminalRetry.mode, 'retry');
  assert.equal(terminalRetry.disabled, false);
  assert.equal(terminalRetry.label, 'Retry Gemini Hydrogen');

  const settingsClear = getOverloadBannerActionMeta({
    hasManualRetry: false,
    isCooling: false,
    displayName: 'Gemini Hydrogen',
    cooldownUntil: expiredAt,
    nowMs: now,
  });
  assert.equal(settingsClear.mode, 'clear_pause');
  assert.equal(settingsClear.disabled, false);
  assert.equal(settingsClear.label, 'Clear pause');
});
