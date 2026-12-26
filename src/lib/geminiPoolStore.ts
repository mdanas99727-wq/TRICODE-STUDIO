import {
  GeminiFailoverEvent,
  GeminiKeyPoolConfig,
} from '../shared/types';
import {
  DEFAULT_GEMINI_POOL,
  loadPersistedSharedModelOverloads,
  mergeSharedModelOverloads,
  savePersistedSharedModelOverloads,
} from './geminiKeyPool';

type PoolListener = (pool: GeminiKeyPoolConfig) => void;
type FailoverListener = (event: GeminiFailoverEvent) => void;

let hydratedOverloads = false;
let currentPool: GeminiKeyPoolConfig = DEFAULT_GEMINI_POOL;
const poolListeners = new Set<PoolListener>();
const failoverListeners = new Set<FailoverListener>();

function ensureHydrated(): void {
  if (hydratedOverloads) return;
  hydratedOverloads = true;
  const persisted = loadPersistedSharedModelOverloads();
  if (persisted) {
    currentPool = {
      ...currentPool,
      sharedModelOverloads: mergeSharedModelOverloads(currentPool.sharedModelOverloads, persisted),
    };
  }
}

export function getGlobalGeminiPool(): GeminiKeyPoolConfig {
  ensureHydrated();
  return currentPool;
}

export function setGlobalGeminiPool(next: GeminiKeyPoolConfig, notify = true): void {
  hydratedOverloads = true;
  currentPool = next;
  savePersistedSharedModelOverloads(next.sharedModelOverloads);
  if (notify) {
    for (const listener of poolListeners) {
      listener(next);
    }
  }
}

export function subscribeGeminiPool(listener: PoolListener): () => void {
  poolListeners.add(listener);
  return () => poolListeners.delete(listener);
}

export function emitGeminiFailoverEvent(event: GeminiFailoverEvent): void {
  for (const listener of failoverListeners) {
    listener(event);
  }
}

export function subscribeGeminiFailover(listener: FailoverListener): () => void {
  failoverListeners.add(listener);
  return () => failoverListeners.delete(listener);
}

/**
 * Scrubs all decrypted Gemini keys from runtime memory (called on explicit sign-out).
 * Never deletes persisted storage or cloud records.
 */
export function clearGlobalGeminiPoolCredentials(notify = false): void {
  currentPool = { ...DEFAULT_GEMINI_POOL, keys: [] };
  if (notify) {
    for (const listener of poolListeners) {
      listener(currentPool);
    }
  }
}
