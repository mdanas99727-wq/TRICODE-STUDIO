import {
  AiRouterConfig,
  ProviderFreeCatalog,
  RouterFailoverEvent,
  RouterProviderId,
} from '../shared/types';
import { createDefaultAiRouter, extractGeminiPoolFromRouter } from './aiRouter';
import { FREE_CATALOG_TTL_MS } from './freeCatalogEngine';
import { setGlobalGeminiPool } from './geminiPoolStore';

let currentRouter: AiRouterConfig = createDefaultAiRouter();
const routerListeners = new Set<(next: AiRouterConfig) => void>();
const failoverListeners = new Set<(ev: RouterFailoverEvent) => void>();

const MODEL_CACHE_TTL_MS = FREE_CATALOG_TTL_MS;
const providerModelsCache = new Map<RouterProviderId, { models: string[]; fetchedAt: number }>();
const providerFreeCatalogCache = new Map<RouterProviderId, ProviderFreeCatalog>();

export function getGlobalAiRouter(): AiRouterConfig {
  return currentRouter;
}

export function setGlobalAiRouter(next: AiRouterConfig, notify = true, syncGemini = true): void {
  currentRouter = next;
  if (next.providerCatalogs) {
    for (const [pid, cat] of Object.entries(next.providerCatalogs)) {
      if (cat && cat.models.length > 0) {
        providerFreeCatalogCache.set(pid as RouterProviderId, cat);
        providerModelsCache.set(pid as RouterProviderId, {
          models: cat.models.map((m) => m.id),
          fetchedAt: cat.fetchedAt,
        });
      }
    }
  }
  if (syncGemini) {
    setGlobalGeminiPool(extractGeminiPoolFromRouter(next), notify);
  }
  if (notify) {
    for (const listener of routerListeners) {
      listener(next);
    }
  }
}

export function updateGlobalAiRouter(
  updater: (prev: AiRouterConfig) => AiRouterConfig,
  notify = true,
  syncGemini = true
): AiRouterConfig {
  const next = updater(currentRouter);
  setGlobalAiRouter(next, notify, syncGemini);
  return next;
}

export function getCachedRouterModels(providerId: RouterProviderId, nowMs = Date.now()): string[] {
  const cached = providerModelsCache.get(providerId);
  if (!cached) return [];
  if (nowMs - cached.fetchedAt > MODEL_CACHE_TTL_MS) {
    providerModelsCache.delete(providerId);
    return [];
  }
  return cached.models;
}

export function setCachedRouterModels(providerId: RouterProviderId, models: string[], nowMs = Date.now()): void {
  const unique = Array.from(new Set(models.map((m) => m.trim()).filter(Boolean)));
  providerModelsCache.set(providerId, { models: unique, fetchedAt: nowMs });
}

export function getCachedProviderFreeCatalog(
  providerId: RouterProviderId,
  nowMs = Date.now()
): ProviderFreeCatalog | null {
  const mem = providerFreeCatalogCache.get(providerId);
  if (mem && nowMs - mem.fetchedAt <= MODEL_CACHE_TTL_MS) {
    return mem;
  }
  const fromRouter = currentRouter.providerCatalogs?.[providerId];
  if (fromRouter && nowMs - fromRouter.fetchedAt <= MODEL_CACHE_TTL_MS) {
    providerFreeCatalogCache.set(providerId, fromRouter);
    return fromRouter;
  }
  return null;
}

export function setCachedProviderFreeCatalog(catalog: ProviderFreeCatalog): void {
  providerFreeCatalogCache.set(catalog.providerId, catalog);
  providerModelsCache.set(catalog.providerId, {
    models: catalog.models.map((m) => m.id),
    fetchedAt: catalog.fetchedAt,
  });
}

export function subscribeAiRouter(listener: (next: AiRouterConfig) => void): () => void {
  routerListeners.add(listener);
  return () => {
    routerListeners.delete(listener);
  };
}

export function emitRouterFailoverEvent(ev: RouterFailoverEvent): void {
  for (const listener of failoverListeners) {
    listener(ev);
  }
}

export function subscribeRouterFailover(listener: (ev: RouterFailoverEvent) => void): () => void {
  failoverListeners.add(listener);
  return () => {
    failoverListeners.delete(listener);
  };
}

/**
 * Scrubs all decrypted API keys and cached catalog metadata from runtime memory
 * (called on explicit sign-out). Never touches persisted storage or cloud data.
 */
export function clearGlobalAiRouterCredentials(notify = false): void {
  currentRouter = createDefaultAiRouter();
  providerModelsCache.clear();
  providerFreeCatalogCache.clear();
  if (notify) {
    for (const listener of routerListeners) {
      listener(currentRouter);
    }
  }
}
