/**
 * Dedicated capability-typed adapters for non-chat APIs (Search/Research, Audio/Speech,
 * Vision/Video). Ensures non-OpenAI-compatible services are never mislabeled or routed
 * as chat-completion models, and honestly distinguishes executable endpoints from
 * catalog-only entries.
 */

import {
  getCatalogEntryById,
  ProviderCatalogEntry,
  ProviderExecutionStatus,
} from './providerCatalog';

export interface CapabilityDescriptor {
  providerId: string;
  name: string;
  adapterType: ProviderCatalogEntry['adapterType'];
  executionStatus: ProviderExecutionStatus;
  isExecutable: boolean;
  executionRoute: string;
  endpointUrl: string;
  authHeader: string;
  isChatCompatible: boolean;
  cardRequired: boolean;
  allowedUnderFreeLock: boolean;
  quotaSummary: string;
}

export type ServerSearchAdapterId = 'tavily' | 'firecrawl';

export interface ExecuteIntegratedSearchInput {
  provider: string;
  query: string;
  apiKey?: string;
  limit?: number;
  fetchImpl?: typeof fetch;
}

export interface ExecuteIntegratedSearchResult {
  ok: boolean;
  status: number;
  provider?: ServerSearchAdapterId;
  results?: unknown[];
  error?: string;
  raw?: unknown;
}

function resolveExecutionRoute(entry: ProviderCatalogEntry): string {
  if (entry.executionStatus === 'excluded' || entry.executionStatus === 'catalog_only') {
    return '';
  }
  if (entry.executionStatus === 'server_search_endpoint') {
    return '/api/integrations/search';
  }
  if (entry.id === 'gemini') {
    return '/api/llm/models';
  }
  return '/api/router/proxy';
}

export function getCapabilityDescriptor(providerId: string): CapabilityDescriptor | null {
  const entry = getCatalogEntryById(providerId);
  if (!entry) return null;
  const authHeader =
    entry.id === 'gemini'
      ? 'x-gemini-api-key'
      : entry.id === 'tavily' || entry.id === 'firecrawl'
      ? 'x-search-api-key'
      : entry.id === 'cartesia'
      ? 'X-API-Key'
      : entry.id === 'exa'
      ? 'x-api-key'
      : entry.id === 'moondream'
      ? 'X-Moondream-Auth'
      : 'Authorization';
  const isExecutable =
    entry.executionStatus === 'integrated' || entry.executionStatus === 'server_search_endpoint';
  return {
    providerId: entry.id,
    name: entry.name,
    adapterType: entry.adapterType,
    executionStatus: entry.executionStatus,
    isExecutable,
    executionRoute: resolveExecutionRoute(entry),
    endpointUrl: entry.baseUrl || '',
    authHeader,
    isChatCompatible:
      entry.category === 'inference' &&
      entry.executionStatus === 'integrated' &&
      entry.adapterType !== 'excluded',
    cardRequired: entry.freeEligibility.cardRequired,
    allowedUnderFreeLock: entry.freeEligibility.allowedUnderFreeLock,
    quotaSummary: entry.freeEligibility.quotaSummary,
  };
}

export function canExecuteProvider(providerId: string): boolean {
  const entry = getCatalogEntryById(providerId);
  if (!entry) return false;
  return (
    entry.executionStatus === 'integrated' || entry.executionStatus === 'server_search_endpoint'
  );
}

export function isChatInferenceProvider(providerId: string): boolean {
  const entry = getCatalogEntryById(providerId);
  return Boolean(
    entry &&
      entry.category === 'inference' &&
      entry.executionStatus === 'integrated' &&
      entry.freeEligibility.allowedUnderFreeLock
  );
}

/**
 * Validates that a provider request uses the matching capability adapter
 * (prevents accidentally dispatching search/audio/vision or catalog-only providers
 * to /chat/completions or unimplemented routes).
 */
export function assertCapabilityMatch(
  providerId: string,
  expectedCategory: ProviderCatalogEntry['category']
): { ok: boolean; error?: string } {
  const entry = getCatalogEntryById(providerId);
  if (!entry) {
    return { ok: false, error: `Unknown provider "${providerId}".` };
  }
  if (entry.executionStatus === 'catalog_only') {
    return {
      ok: false,
      error: `${entry.name} is catalog-only — no execution adapter is wired yet.`,
    };
  }
  if (entry.category === 'excluded' || entry.executionStatus === 'excluded' || !entry.freeEligibility.allowedUnderFreeLock) {
    return {
      ok: false,
      error: `${entry.name} is excluded or unverified under Free-Only Lock (${entry.freeEligibility.quotaSummary}).`,
    };
  }
  if (entry.category !== expectedCategory) {
    return {
      ok: false,
      error: `${entry.name} is a ${entry.category.replace('_', '/')} service and cannot be invoked as ${expectedCategory.replace('_', '/')}.`,
    };
  }
  return { ok: true };
}

/**
 * Real typed execution helper for integrated non-chat search providers
 * (Tavily & Firecrawl ONLY). Calls /api/integrations/search directly and sends
 * any caller BYOK key strictly via the `x-search-api-key` header (never in the
 * JSON body or URL query string, and never through /chat/completions).
 */
export async function executeIntegratedSearchAdapter(
  input: ExecuteIntegratedSearchInput
): Promise<ExecuteIntegratedSearchResult> {
  const cleanProvider = String(input.provider || '').trim().toLowerCase();
  const check = assertCapabilityMatch(cleanProvider, 'search_research');
  if (!check.ok) {
    return { ok: false, status: 400, error: check.error };
  }
  if (cleanProvider !== 'tavily' && cleanProvider !== 'firecrawl') {
    return {
      ok: false,
      status: 400,
      error: `Search provider "${cleanProvider}" does not have a live server search endpoint.`,
    };
  }
  const cleanQuery = String(input.query || '').trim();
  if (!cleanQuery) {
    return { ok: false, status: 400, error: 'Search query is required.' };
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  const cleanKey = String(input.apiKey || '').trim();
  if (cleanKey) {
    headers['x-search-api-key'] = cleanKey;
  }
  const limit =
    typeof input.limit === 'number' && Number.isFinite(input.limit)
      ? Math.max(1, Math.min(20, Math.round(input.limit)))
      : 5;
  const doFetch = input.fetchImpl ?? fetch;
  const response = await doFetch('/api/integrations/search', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      provider: cleanProvider,
      query: cleanQuery,
      limit,
    }),
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  const obj = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : null;
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      provider: cleanProvider,
      error:
        typeof obj?.error === 'string' && obj.error.trim()
          ? obj.error
          : `Search endpoint returned HTTP ${response.status}.`,
      raw: payload,
    };
  }
  return {
    ok: obj?.ok !== false,
    status: response.status,
    provider: cleanProvider,
    results: Array.isArray(obj?.results) ? obj.results : [],
    raw: payload,
  };
}
