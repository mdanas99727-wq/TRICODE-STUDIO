/**
 * Dedicated capability-typed adapters for non-chat APIs (Search/Research, Audio/Speech,
 * Vision/Video). Ensures non-OpenAI-compatible services are never mislabeled or routed
 * as chat-completion models.
 */

import { getCatalogEntryById, ProviderCatalogEntry } from './providerCatalog';

export interface CapabilityDescriptor {
  providerId: string;
  name: string;
  adapterType: ProviderCatalogEntry['adapterType'];
  endpointUrl: string;
  authHeader: string;
  isChatCompatible: boolean;
  cardRequired: boolean;
  allowedUnderFreeLock: boolean;
  quotaSummary: string;
}

export function getCapabilityDescriptor(providerId: string): CapabilityDescriptor | null {
  const entry = getCatalogEntryById(providerId);
  if (!entry) return null;
  const authHeader =
    entry.id === 'gemini'
      ? 'x-gemini-api-key'
      : entry.id === 'cartesia'
      ? 'X-API-Key'
      : entry.id === 'exa'
      ? 'x-api-key'
      : entry.id === 'moondream'
      ? 'X-Moondream-Auth'
      : 'Authorization';
  return {
    providerId: entry.id,
    name: entry.name,
    adapterType: entry.adapterType,
    endpointUrl: entry.baseUrl || '',
    authHeader,
    isChatCompatible: entry.category === 'inference' && entry.adapterType !== 'excluded',
    cardRequired: entry.freeEligibility.cardRequired,
    allowedUnderFreeLock: entry.freeEligibility.allowedUnderFreeLock,
    quotaSummary: entry.freeEligibility.quotaSummary,
  };
}

export function isChatInferenceProvider(providerId: string): boolean {
  const entry = getCatalogEntryById(providerId);
  return Boolean(entry && entry.category === 'inference' && entry.freeEligibility.allowedUnderFreeLock);
}

/**
 * Validates that a provider request uses the matching capability adapter
 * (prevents accidentally dispatching search/audio/vision providers to /chat/completions).
 */
export function assertCapabilityMatch(
  providerId: string,
  expectedCategory: ProviderCatalogEntry['category']
): { ok: boolean; error?: string } {
  const entry = getCatalogEntryById(providerId);
  if (!entry) {
    return { ok: false, error: `Unknown provider "${providerId}".` };
  }
  if (entry.category === 'excluded' || !entry.freeEligibility.allowedUnderFreeLock) {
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
