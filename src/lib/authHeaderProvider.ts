/**
 * Phase 25 — In-memory Authorization Bearer Header Registry.
 *
 * Keeps client libraries (such as `llmClient.ts`) free of top-level Firebase SDK
 * imports so pure Node unit tests remain lightweight and side-effect free.
 * Tokens are ALWAYS fetched fresh in memory from Firebase Auth (never stored in
 * localStorage, sessionStorage, or URL query parameters).
 */

export type AuthTokenGetter = () => Promise<string | null>;

let registeredGetter: AuthTokenGetter | null = null;

export function registerAuthTokenGetter(getter: AuthTokenGetter | null): void {
  registeredGetter = getter;
}

export async function getActiveAuthBearerToken(): Promise<string | null> {
  if (!registeredGetter) return null;
  try {
    const tok = await registeredGetter();
    return tok && typeof tok === 'string' && tok.trim().length > 0 ? tok.trim() : null;
  } catch {
    return null;
  }
}

export async function attachOptionalBearerAuthHeader(
  headers: Record<string, string>,
  options?: { overrideToken?: string; skip?: boolean }
): Promise<Record<string, string>> {
  if (options?.skip) return headers;
  const existing = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');
  if (existing) return headers;

  const token = options?.overrideToken?.trim() || (await getActiveAuthBearerToken());
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}
