import { ProtocolType, ProviderConfig, ProviderId, TransportMode } from '../shared/types';

/**
 * Strip surrounding whitespace, invisible unicode/control characters, quotes,
 * angle brackets, or accidental `Authorization:` / `Bearer ` prefixes pasted around API keys.
 */
export function sanitizeApiKey(raw?: string): string {
  if (!raw) return '';
  let k = String(raw)
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1F\x7F]+/g, '')
    .trim();
  const unwrap = (val: string): string => {
    let s = val;
    for (let i = 0; i < 3; i++) {
      const prev = s;
      if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
        s = s.slice(1, -1).trim();
      }
      if (s.startsWith('<') && s.endsWith('>')) {
        s = s.slice(1, -1).trim();
      }
      if (s === prev) break;
    }
    return s;
  };
  k = unwrap(k);
  // Strip accidental `Authorization: Bearer ...` or `Bearer ...` prefix
  k = k.replace(/^authorization\s*:\s*/i, '').trim();
  k = k.replace(/^bearer\s+/i, '').trim();
  k = unwrap(k);
  return k;
}

/**
 * Normalize provider Base URLs strictly without ever producing /v1/v1.
 * - openai protocol: returns origin + /v1 (e.g. http://127.0.0.1:31415/v1)
 * - anthropic protocol: returns bare origin without /v1 (e.g. http://127.0.0.1:31415)
 */
export function normalizeProviderUrl(
  rawUrl: string,
  protocol: ProtocolType,
  providerId?: ProviderId
): string {
  const fallback =
    protocol === 'anthropic'
      ? providerId === 'freellmapi'
        ? 'http://127.0.0.1:31415'
        : 'https://api.anthropic.com'
      : providerId === 'ollama'
      ? 'http://127.0.0.1:11434/v1'
      : providerId === 'freellmapi'
      ? 'http://127.0.0.1:31415/v1'
      : 'https://api.openai.com/v1';

  let trimmed = (rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) trimmed = fallback;

  if (protocol === 'gemini-interactions') return trimmed;

  // Remove endpoint suffixes pasted accidentally
  trimmed = trimmed
    .replace(/\/v1\/chat\/completions$/i, '')
    .replace(/\/chat\/completions$/i, '')
    .replace(/\/v1\/messages$/i, '')
    .replace(/\/messages$/i, '')
    .replace(/\/v1\/models$/i, '')
    .replace(/\/models$/i, '')
    .replace(/\/+$/, '');

  // Collapse duplicate /v1 segments (e.g., /v1/v1 -> /v1)
  trimmed = trimmed.replace(/(\/v1)+$/i, '/v1');

  if (protocol === 'anthropic') {
    return trimmed.replace(/\/v1$/i, '').replace(/\/+$/, '');
  }

  // OpenAI-compatible always ends in single /v1
  return /\/v1$/i.test(trimmed) ? trimmed : `${trimmed}/v1`;
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

export function isAppHostedRemotely(): boolean {
  if (typeof window === 'undefined') return true;
  const h = window.location.hostname.toLowerCase();
  return h !== 'localhost' && h !== '127.0.0.1' && h !== '::1';
}

export interface DiagnosticInput {
  provider: ProviderId;
  protocol: ProtocolType;
  transport: TransportMode;
  baseUrl: string;
  status?: number;
  message?: string;
}

export function diagnoseProviderError(input: DiagnosticInput): string {
  const { provider, protocol, transport, baseUrl, status, message = '' } = input;
  const msgLower = message.toLowerCase();
  const isLocal = isLoopbackUrl(baseUrl);
  const hostLabel = (() => {
    try {
      return new URL(baseUrl).host;
    } catch {
      return baseUrl;
    }
  })();

  if (status === 401 || status === 403 || msgLower.includes('invalid api key') || msgLower.includes('authentication_error')) {
    if (provider === 'freellmapi' || hostLabel.includes('31415') || hostLabel.includes('3001')) {
      return `Reached FreeLLMAPI at ${hostLabel}, but API key is missing or rejected. Paste your freellmapi-... unified key (without angle brackets or quotes), or enable open-loopback under Keys → Agents.`;
    }
    return `HTTP ${status || 401}: Authentication failed at ${hostLabel}. Check that your API key is valid and pasted without quotes or angle brackets.`;
  }

  if (status === 404) {
    return `Endpoint returned 404 (${hostLabel}). Verify Base URL (31415 Desktop App) and Protocol (OpenAI-compatible uses /v1; Anthropic Messages uses bare origin without /v1). Current protocol: ${protocol}.`;
  }

  if (isLocal && transport === 'direct' && (msgLower.includes('failed to fetch') || msgLower.includes('networkerror') || msgLower.includes('cors'))) {
    return `Blocked by browser CORS / Cross-Origin-Resource-Policy / Brave Shields / Local Network Access. Connect the Local Companion Bridge (recommended) or run TriCode Studio locally.`;
  }

  if (isLocal && transport === 'proxy' && (msgLower.includes('fetch failed') || msgLower.includes('econnrefused') || msgLower.includes('unable to reach') || msgLower.includes('timed out') || msgLower.includes('aborted') || msgLower.includes('unreachable'))) {
    return `Cloud preview server cannot reach local ${hostLabel} (expected when TriCode runs in a cloud preview container). Connect the Local Companion Bridge, use a reachable HTTPS endpoint, or run TriCode Studio locally.`;
  }

  if (isLocal && (msgLower.includes('econnrefused') || msgLower.includes('connection refused') || msgLower.includes('failed to fetch') || msgLower.includes('timed out'))) {
    return `No response from ${hostLabel}. Confirm FreeLLMAPI / your local server is running and listening on the configured URL/port (normalized base: ${baseUrl}).`;
  }

  if (status === 429) {
    return `Rate limit (HTTP 429) returned by ${hostLabel}. Retry shortly or switch model/provider.`;
  }

  return message || `Request failed against ${hostLabel}.`;
}

export function getAuthModeBadge(p: ProviderConfig): string {
  if (p.id === 'gemini') {
    return sanitizeApiKey(p.apiKey) ? 'Own Key' : 'BYOK Required';
  }
  if (p.id === 'claude') {
    if (p.authMode === 'free-web') return 'Free Web';
    if (p.authMode === 'claude-cli') return 'Paid CLI';
    if (p.authMode === 'custom-anthropic') return 'FreeLLMAPI Anthropic';
    return 'Anthropic API Key';
  }
  if (p.id === 'openai') {
    if (p.authMode === 'free-web') return 'Free Web';
    if (p.authMode === 'chatgpt-pkce') return 'Paid PKCE';
    if (p.authMode === 'custom-openai') return 'FreeLLMAPI OpenAI';
    return 'OpenAI API Key';
  }
  if (p.id === 'freellmapi') return 'FreeLLMAPI';
  if (p.id === 'ollama') return 'Ollama Local';
  return 'API Key';
}

export function isProviderReady(p: ProviderConfig, bridgeConnected: boolean): boolean {
  if (p.id === 'gemini') return Boolean(sanitizeApiKey(p.apiKey));
  if ((p.id === 'claude' || p.id === 'openai') && p.authMode === 'free-web') return true;
  if (p.id === 'claude' && p.authMode === 'claude-cli') return bridgeConnected;
  if (p.id === 'openai' && p.authMode === 'chatgpt-pkce') return Boolean(p.pkce?.connected);
  if (p.id === 'ollama' || p.id === 'freellmapi') return true;
  if (!p.requiresKey) return true;
  return Boolean(sanitizeApiKey(p.apiKey));
}

export function buildAuthHeaders(
  providerId: ProviderId,
  protocol: ProtocolType,
  rawKey?: string
): Record<string, string> {
  const key = sanitizeApiKey(rawKey);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (protocol === 'anthropic') {
    headers['anthropic-version'] = '2023-06-01';
  }
  if (key) {
    headers['Authorization'] = `Bearer ${key}`;
    if (providerId === 'freellmapi' || protocol === 'anthropic') {
      headers['x-api-key'] = key;
    }
  }
  return headers;
}
