import {
  GeminiFailoverEvent,
  GeminiKeyPoolConfig,
} from '../shared/types';
import { DEFAULT_GEMINI_POOL } from './geminiKeyPool';

type PoolListener = (pool: GeminiKeyPoolConfig) => void;
type FailoverListener = (event: GeminiFailoverEvent) => void;

let currentPool: GeminiKeyPoolConfig = DEFAULT_GEMINI_POOL;
const poolListeners = new Set<PoolListener>();
const failoverListeners = new Set<FailoverListener>();

export function getGlobalGeminiPool(): GeminiKeyPoolConfig {
  return currentPool;
}

export function setGlobalGeminiPool(next: GeminiKeyPoolConfig, notify = true): void {
  currentPool = next;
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
