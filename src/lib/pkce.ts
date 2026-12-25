import { PkceConfig } from '../shared/types';

const HOST_ID_STORAGE_KEY = 'tricode_ext_agent_host_id';
const PKCE_STATE_STORAGE_KEY = 'tricode_openai_pkce_state';

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function getOrCreateExtAgentHostId(): string {
  if (typeof window === 'undefined') return 'tricode-host-server';
  const existing = window.localStorage.getItem(HOST_ID_STORAGE_KEY);
  if (existing && existing.length >= 8) return existing;
  const random = new Uint8Array(12);
  window.crypto.getRandomValues(random);
  const created = `tricode_${base64UrlEncode(random)}`;
  window.localStorage.setItem(HOST_ID_STORAGE_KEY, created);
  return created;
}

export async function generatePkcePair(): Promise<{ verifier: string; challenge: string; state: string }> {
  const verifierBytes = new Uint8Array(32);
  const stateBytes = new Uint8Array(16);
  const webCrypto = globalThis.crypto;
  webCrypto.getRandomValues(verifierBytes);
  webCrypto.getRandomValues(stateBytes);
  const verifier = base64UrlEncode(verifierBytes);
  const state = base64UrlEncode(stateBytes);
  const digest = await webCrypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge, state };
}

export function buildLoopbackCallbackUrl(port: number): string {
  const safePort = Number.isInteger(port) && port > 1024 && port < 65535 ? port : 1455;
  return `http://127.0.0.1:${safePort}/auth/openai/callback`;
}

export const OPENAI_DYNAMIC_CLIENT_ID = 'dynamic_agent_client';

export async function buildChatGptPkceAuthUrl(pkce: PkceConfig): Promise<{ url: string; state: string; clientId: string }> {
  const clientId = (pkce.clientId || '').trim() || OPENAI_DYNAMIC_CLIENT_ID;
  const issuer = (pkce.issuer || 'https://auth.openai.com').replace(/\/+$/, '');
  const redirectUri = buildLoopbackCallbackUrl(pkce.callbackPort);
  const hostId = pkce.extAgentHostId || getOrCreateExtAgentHostId();
  const { verifier, challenge, state } = await generatePkcePair();

  if (typeof window !== 'undefined') {
    window.sessionStorage.setItem(
      PKCE_STATE_STORAGE_KEY,
      JSON.stringify({ verifier, state, redirectUri, issuer, clientId, createdAt: Date.now() })
    );
  }

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: pkce.scopes || 'openid profile email offline_access',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
    ext_agent_host_id: hostId,
    agent_name_hint: 'TriCode Studio',
  });

  return { url: `${issuer}/oauth/authorize?${params.toString()}`, state, clientId };
}

export function generateBridgePairingToken(): string {
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(18);
    webCrypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  throw new Error('Secure random number generator is unavailable in this environment.');
}
