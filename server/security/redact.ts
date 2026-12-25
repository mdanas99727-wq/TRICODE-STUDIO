/**
 * Phase 25 — Centralized Server Secret & Error Redaction Utility.
 *
 * Ensures logs, HTTP responses, error messages, and diagnostic strings NEVER
 * expose API keys, Firebase ID tokens, Authorization headers, Bridge tokens,
 * Vault secrets, deployment tokens, or sensitive URL query parameters.
 */

import { redactSecrets } from '../../src/lib/security.js';

const EXTRA_TOKEN_PATTERNS: Array<[RegExp, string]> = [
  // Tavily / Firecrawl / GitLab / Vercel / Netlify / Brave token prefixes
  [/\btvly-[a-zA-Z0-9\-_]{10,}\b/gi, 'tvly-[REDACTED]'],
  [/\bfc-[a-fA-F0-9]{16,}\b/gi, 'fc-[REDACTED]'],
  [/\bglpat-[a-zA-Z0-9\-_]{12,}\b/gi, 'glpat-[REDACTED]'],
  [/\bvcp_[a-zA-Z0-9]{16,}\b/gi, 'vcp_[REDACTED]'],
  [/\bnfp_[a-zA-Z0-9]{16,}\b/gi, 'nfp_[REDACTED]'],
  [/\bBSA[a-zA-Z0-9\-_]{16,}\b/g, 'BSA[REDACTED]'],
  [/\bcfut_[a-zA-Z0-9\-_]{16,}\b/gi, 'cfut_[REDACTED]'],
  [/\bhf_[a-zA-Z0-9]{16,}\b/g, 'hf_[REDACTED]'],
  [/\bcsk-[a-zA-Z0-9\-_]{16,}\b/gi, 'csk-[REDACTED]'],
  [/\br8_[a-zA-Z0-9]{16,}\b/g, 'r8_[REDACTED]'],
  [/\bexa[-_][a-zA-Z0-9\-_]{12,}\b/gi, 'exa_[REDACTED]'],
  [/\bsk-proj-[a-zA-Z0-9\-_]{16,}\b/g, 'sk-proj-[REDACTED]'],
  [/\bovh[-_][a-zA-Z0-9\-_]{16,}\b/gi, 'ovh_[REDACTED]'],
  // Additional sensitive header / key-value labels
  [
    /((?:x-search-api-key|x-provider-token|x-gateway-token|x-subscription-token|x-auth-token|private-token|firebase_token|vercel_token|netlify_auth_token|cloudflare_api_token|github_token|gitlab_token|tavily_api_key|firecrawl_api_key|brave_search_api_key|exa_api_key|linkup_api_key|openai_api_key|anthropic_api_key|nvidia_api_key|openrouter_api_key|groq_api_key|cohere_api_key|mistral_api_key|siliconflow_api_key|zai_api_key|freellmapi_api_key|freelmmapi_api_key|admin_uids)["']?\s*[:=]\s*["']?)(?!Bearer\b)[^\s"',;}\]]+/gi,
    '$1[REDACTED]',
  ],
  // Additional sensitive query parameters
  [
    /([?&](?:subscription_token|private_token|api[-_]?token|bearer|client_secret|code|signature|sig)=)[^&#\s"'<>]+/gi,
    '$1[REDACTED]',
  ],
];

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-gemini-api-key',
  'x-provider-api-key',
  'x-provider-token',
  'x-search-api-key',
  'x-gateway-token',
  'x-bridge-token',
  'x-subscription-token',
  'x-auth-token',
  'private-token',
]);

/**
 * Redacts all known secret patterns, headers, URL query secrets, and any
 * explicitly supplied secret strings from arbitrary text or Error objects.
 */
export function redactServerSecrets(
  input: unknown,
  extraSecrets?: readonly (string | undefined | null)[]
): string {
  // Also redact active known server env secret values if they happen to appear verbatim
  const envSecrets: string[] = [];
  const envNames = [
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'FREELLMAPI_API_KEY',
    'FREELMMAPI_API_KEY',
    'GEMINI_API_KEY',
    'NVIDIA_API_KEY',
    'OPENROUTER_API_KEY',
    'GROQ_API_KEY',
    'COHERE_API_KEY',
    'MISTRAL_API_KEY',
    'SILICONFLOW_API_KEY',
    'CLOUDFLARE_API_KEY',
    'ZAI_API_KEY',
    'TAVILY_API_KEY',
    'FIRECRAWL_API_KEY',
    'BRAVE_SEARCH_API_KEY',
    'EXA_API_KEY',
    'LINKUP_API_KEY',
    'CARTESIA_API_KEY',
    'RIME_API_KEY',
    'SPEECHIFY_API_KEY',
    'MOONDREAM_API_KEY',
    'REKA_API_KEY',
    'REQUESTY_API_KEY',
    'TYPHOON_API_KEY',
    'ROUTEWAY_API_KEY',
    'VOIDAI_API_KEY',
    'SEA_LION_API_KEY',
    'MODELSCOPE_API_KEY',
    'VERCEL_TOKEN',
    'NETLIFY_AUTH_TOKEN',
    'CLOUDFLARE_API_TOKEN',
    'GITHUB_TOKEN',
    'GITLAB_TOKEN',
    'FIREBASE_TOKEN',
    'VAULT_MASTER_KEY',
  ];
  for (const name of envNames) {
    const val = process.env[name];
    if (typeof val === 'string' && val.trim().length >= 8) {
      envSecrets.push(val.trim());
    }
  }

  const combined = [...(extraSecrets || []), ...envSecrets];
  let out = redactSecrets(input, combined);
  for (const [pattern, replacement] of EXTRA_TOKEN_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/**
 * Strips embedded credentials and redacts secret query parameters from a URL string
 * before returning it in logs or error responses.
 */
export function redactUrlForLog(rawUrl: string): string {
  const input = String(rawUrl || '').trim();
  if (!input) return '';
  try {
    const parsed = new URL(input);
    if (parsed.username) parsed.username = '[REDACTED]';
    if (parsed.password) parsed.password = '[REDACTED]';
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (
        /^(key|api_?key|token|access_?token|id_?token|auth|secret|password|sig|signature|pairingtoken|subscription_?token|private_?token|client_?secret)$/i.test(
          key
        )
      ) {
        parsed.searchParams.set(key, '[REDACTED]');
      }
    }
    return redactServerSecrets(parsed.toString());
  } catch {
    return redactServerSecrets(input);
  }
}

/**
 * Produces a safe copy of a header map with all credential headers redacted.
 */
export function redactHeadersForLog(
  headers: Record<string, string | string[] | undefined>
): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (SENSITIVE_HEADER_NAMES.has(lower)) {
      safe[k] = '[REDACTED]';
    } else {
      const joined = Array.isArray(v) ? v.join(', ') : String(v ?? '');
      safe[k] = redactServerSecrets(joined);
    }
  }
  return safe;
}
