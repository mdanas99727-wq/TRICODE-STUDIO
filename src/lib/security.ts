/**
 * Shared client/server security, redaction, sanitization, and resilient I/O helpers.
 * Never logs or exposes raw API keys or pairing tokens.
 */

const WINDOWS_RESERVED_BASENAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

/**
 * Redacts API keys, Bearer tokens, auth headers, query-param secrets, and explicit values.
 */
export function redactSecrets(input: unknown, extraSecrets?: readonly (string | undefined | null)[]): string {
  let out = input instanceof Error ? input.message : String(input ?? '');
  if (!out) return '';

  if (Array.isArray(extraSecrets)) {
    for (const secret of extraSecrets) {
      if (typeof secret === 'string' && secret.trim().length >= 6) {
        out = out.split(secret.trim()).join('[REDACTED]');
      }
    }
  }

  return out
    // PEM private key blocks
    .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
    // Known provider & platform key formats
    .replace(/AIza[a-zA-Z0-9\-_]{16,}/g, 'AIza[REDACTED]')
    .replace(/nvapi-[a-zA-Z0-9\-_]{12,}/gi, 'nvapi-[REDACTED]')
    .replace(/sk-or-(?:v1-)?[a-zA-Z0-9\-_]{12,}/gi, 'sk-or-[REDACTED]')
    .replace(/gsk_[a-zA-Z0-9\-_]{12,}/gi, 'gsk_[REDACTED]')
    .replace(/freellmapi-[a-zA-Z0-9\-_]{8,}/gi, 'freellmapi-[REDACTED]')
    .replace(/sk-ant-[a-zA-Z0-9\-_]{12,}/gi, 'sk-ant-[REDACTED]')
    .replace(/sk-proj-[a-zA-Z0-9\-_]{16,}/g, 'sk-proj-[REDACTED]')
    .replace(/sk-[a-zA-Z0-9\-_]{16,}/g, 'sk-[REDACTED]')
    .replace(/\bhf_[a-zA-Z0-9]{16,}\b/g, 'hf_[REDACTED]')
    .replace(/\bcsk-[a-zA-Z0-9\-_]{16,}\b/gi, 'csk-[REDACTED]')
    .replace(/\br8_[a-zA-Z0-9]{16,}\b/g, 'r8_[REDACTED]')
    .replace(/\bexa[-_][a-zA-Z0-9\-_]{12,}\b/gi, 'exa_[REDACTED]')
    .replace(/\btvly-[a-zA-Z0-9\-_]{10,}\b/gi, 'tvly-[REDACTED]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr)_[a-zA-Z0-9]{20,}\b/g, 'gh_[REDACTED]')
    .replace(/\bgithub_pat_[a-zA-Z0-9_]{20,}\b/g, 'github_pat_[REDACTED]')
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, 'AKIA[REDACTED]')
    // JWT / Firebase ID tokens (three base64url segments starting with eyJ)
    .replace(/\beyJ[a-zA-Z0-9\-_]{8,}\.eyJ[a-zA-Z0-9\-_]{8,}\.[a-zA-Z0-9\-_]{8,}\b/g, '[REDACTED_JWT]')
    // Bearer / header / config secrets (including vault master key & bridge pairing tokens)
    .replace(/Bearer\s+[a-zA-Z0-9\-_.=:+/]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/((?:x-gemini-api-key|x-provider-api-key|x-api-key|x-bridge-token|authorization|proxy-authorization|cookie|set-cookie|vault_master_key|pairingtoken|pairing_token|bridgetoken|bridge_token)["']?\s*[:=]\s*["']?)(?!Bearer\b)[^\s"',;}\]]+/gi, '$1[REDACTED]')
    // Query-param tokens
    .replace(/([?&](?:key|api_key|apikey|token|access_token|id_token|auth|secret|pairingToken)=)[^&#\s"'<>]+/gi, '$1[REDACTED]');
}

/**
 * Sanitizes filenames for browser downloads (strips path traversal, control chars,
 * illegal Windows characters, and reserved device names like CON, NUL, PRN).
 */
export function sanitizeFilename(rawName: string, fallback = 'download'): string {
  let clean = String(rawName || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[/\\]+/g, '-')
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"|?*]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^[.\-\s]+|[.\-\s]+$/g, '')
    .slice(0, 96);

  if (!clean) clean = fallback;

  // Check stem before first dot for Windows reserved names (e.g. "CON.txt" or "nul")
  const dotIdx = clean.indexOf('.');
  const stem = (dotIdx >= 0 ? clean.slice(0, dotIdx) : clean).toLowerCase();
  if (WINDOWS_RESERVED_BASENAMES.has(stem)) {
    clean = `_${clean}`;
  }
  return clean || fallback;
}

/**
 * Validates external URLs for links and window.open calls.
 */
export function isSafeExternalUrl(
  rawUrl: string | undefined | null,
  options?: { allowMailto?: boolean; allowHash?: boolean }
): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (options?.allowHash && trimmed.startsWith('#')) return true;
  // Block protocol-relative URLs unless explicitly desired
  if (trimmed.startsWith('//')) return false;
  try {
    const parsed = new URL(trimmed);
    const proto = parsed.protocol.toLowerCase();
    if (proto === 'https:' || proto === 'http:') return true;
    if (options?.allowMailto && proto === 'mailto:') return true;
    return false;
  } catch {
    return false;
  }
}

/**
 * Checks whether a path segment or filename stem is a Windows reserved device name.
 */
export function isWindowsReservedName(rawPath: string): boolean {
  const s = String(rawPath || '').trim();
  if (!s) return false;
  const segments = s.split(/[\\/]+/).filter(Boolean);
  for (const seg of segments) {
    // Strip trailing dots/spaces (Windows ignores them) and extension
    const normalized = seg.replace(/[. ]+$/, '');
    if (!normalized) continue;
    // Skip drive letters like "C:"
    if (/^[a-zA-Z]:$/.test(normalized)) continue;
    const dotIdx = normalized.indexOf('.');
    const stem = (dotIdx >= 0 ? normalized.slice(0, dotIdx) : normalized).toLowerCase();
    if (WINDOWS_RESERVED_BASENAMES.has(stem)) return true;
  }
  return false;
}

/**
 * Checks whether a path is a Windows UNC / device namespace path (\\server\share, \\?\..., \\.\...).
 */
export function isUncPath(rawPath: string): boolean {
  const s = String(rawPath || '').trim();
  return /^(\\\\|\/\/)/.test(s) || /^\\\\[?.]\\/.test(s);
}

/**
 * DNS-rebinding defense for local loopback HTTP servers (companion-bridge.mjs).
 * Allows only 127.0.0.1, localhost, or [::1] with optional matching port.
 */
export function isValidLoopbackHost(hostHeader: string | undefined | null, expectedPort?: number): boolean {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return false;

  let hostname = '';
  let portStr = '';
  if (raw.startsWith('[')) {
    const closeIdx = raw.indexOf(']');
    if (closeIdx < 0) return false;
    hostname = raw.slice(0, closeIdx + 1);
    const rest = raw.slice(closeIdx + 1);
    if (rest) {
      if (!rest.startsWith(':')) return false;
      portStr = rest.slice(1);
    }
  } else {
    const colonIdx = raw.lastIndexOf(':');
    if (colonIdx >= 0) {
      hostname = raw.slice(0, colonIdx);
      portStr = raw.slice(colonIdx + 1);
    } else {
      hostname = raw;
    }
  }

  if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '[::1]') {
    return false;
  }
  if (portStr) {
    if (!/^\d+$/.test(portStr)) return false;
    const portNum = Number(portStr);
    if (portNum < 1 || portNum > 65535) return false;
    if (expectedPort !== undefined && portNum !== expectedPort) return false;
  }
  return true;
}

/**
 * Guards JSON.parse against malformed strings.
 */
export function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Safely reads a Response body as JSON, returning structured error text if upstream
 * returned an HTML error page (e.g., 502/504 gateway timeout) instead of JSON.
 */
export async function safeReadJson<T = Record<string, unknown>>(
  res: Response
): Promise<{ ok: boolean; data: T | null; rawText: string; parseError?: string }> {
  let rawText = '';
  try {
    rawText = await res.text();
  } catch (err) {
    return {
      ok: false,
      data: null,
      rawText: '',
      parseError: err instanceof Error ? err.message : String(err),
    };
  }
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: true, data: null, rawText: '' };
  }
  if (trimmed.startsWith('<')) {
    return {
      ok: false,
      data: null,
      rawText: trimmed.slice(0, 300),
      parseError: `Received HTML instead of JSON (HTTP ${res.status}).`,
    };
  }
  try {
    return { ok: true, data: JSON.parse(trimmed) as T, rawText };
  } catch {
    return {
      ok: false,
      data: null,
      rawText: trimmed.slice(0, 300),
      parseError: `Invalid JSON response (HTTP ${res.status}).`,
    };
  }
}

/**
 * Consistent, actionable user-facing message for common HTTP error codes.
 */
export function formatHttpStatusMessage(status?: number, fallback?: string): string {
  const cleanFallback = fallback ? redactSecrets(fallback).trim() : '';
  switch (status) {
    case 401:
      return cleanFallback || 'Authentication failed (HTTP 401). Check your API key or pairing token.';
    case 402:
      return cleanFallback || 'Quota or billing limit reached (HTTP 402). Switch to a free model or another key.';
    case 403:
      return cleanFallback || 'Access forbidden (HTTP 403). Check key permissions or approved folder roots.';
    case 404:
      return cleanFallback || 'Endpoint or model not found (HTTP 404). Verify the Base URL and selected model ID.';
    case 408:
      return cleanFallback || 'Request timed out (HTTP 408). Retry shortly or reduce prompt size.';
    case 413:
      return cleanFallback || 'Payload too large (HTTP 413). Shorten the prompt or remove large attachments.';
    case 429:
      return cleanFallback || 'Rate limit exceeded (HTTP 429). Retry shortly or switch key/model.';
    case 500:
      return cleanFallback || 'Upstream server error (HTTP 500). Retry shortly.';
    case 502:
      return cleanFallback || 'Bad gateway (HTTP 502). Upstream returned an invalid response or is restarting.';
    case 503:
      return cleanFallback || 'Service temporarily overloaded or unavailable (HTTP 503). Retry shortly or switch model.';
    case 504:
      return cleanFallback || 'Gateway timeout (HTTP 504). The upstream model took too long to respond.';
    default:
      return cleanFallback || (status ? `Request failed (HTTP ${status}).` : 'Unexpected request error.');
  }
}

/**
 * Safe localStorage getter that tolerates corrupted JSON and restricted storage environments.
 */
export function safeStorageGet<T>(key: string, fallback: T, storage?: Pick<Storage, 'getItem'>): T {
  try {
    const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!target) return fallback;
    const raw = target.getItem(key);
    return raw ? safeParseJson<T>(raw, fallback) : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Safe localStorage setter that handles QuotaExceededError by calling an optional
 * trim callback (returning a smaller serialized string to retry) and never throws.
 */
export function safeStorageSet(
  key: string,
  value: unknown,
  options?: {
    storage?: Pick<Storage, 'setItem'>;
    onQuotaTrim?: () => string | null;
  }
): { ok: boolean; trimmed: boolean; error?: string } {
  const target = options?.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
  if (!target) return { ok: false, trimmed: false, error: 'Storage unavailable.' };
  const serialized = typeof value === 'string' ? value : JSON.stringify(value);
  try {
    target.setItem(key, serialized);
    return { ok: true, trimmed: false };
  } catch (err) {
    const isQuota =
      err instanceof Error &&
      (err.name === 'QuotaExceededError' ||
        err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        /quota/i.test(err.message));
    if (isQuota && options?.onQuotaTrim) {
      const trimmedPayload = options.onQuotaTrim();
      if (trimmedPayload !== null) {
        try {
          target.setItem(key, trimmedPayload);
          return { ok: true, trimmed: true };
        } catch (retryErr) {
          return {
            ok: false,
            trimmed: true,
            error: retryErr instanceof Error ? retryErr.message : String(retryErr),
          };
        }
      }
    }
    return {
      ok: false,
      trimmed: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
