import crypto from 'node:crypto';

const DEFAULT_TICKET_TTL_MS = 10 * 60 * 1000;
const EPHEMERAL_MCP_TRUST_KEY = crypto.randomBytes(32);

export interface McpTrustTicketPayload {
  v: 1;
  uid: string;
  origin: string;
  exp: number;
}

function getTicketSigningKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const configured = String(env.MCP_TRUST_SECRET || env.VAULT_MASTER_KEY || '').trim();
  if (configured) {
    return crypto.createHash('sha256').update(`tricode-mcp-trust-v1:${configured}`).digest();
  }
  return EPHEMERAL_MCP_TRUST_KEY;
}

function parseStrictOrigin(rawUrl: string): string | null {
  try {
    const u = new URL(String(rawUrl || '').trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.username || u.password) return null;
    if (u.origin === 'null') return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Parses server-configured comma-separated `TRUSTED_MCP_ORIGINS`.
 * Only exact `http://host[:port]` or `https://host[:port]` origins are accepted.
 */
export function getTrustedMcpOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  const raw = String(env.TRUSTED_MCP_ORIGINS || '').trim();
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const s = part.trim();
    if (!s || s.includes('*') || !/^https?:\/\//i.test(s)) continue;
    try {
      const u = new URL(s);
      if (u.username || u.password) continue;
      if ((u.pathname && u.pathname !== '/') || u.search || u.hash) continue;
      if (u.origin === 'null') continue;
      out.add(u.origin.toLowerCase());
    } catch {
      // Ignore malformed entry
    }
  }
  return out;
}

export function isMcpOriginServerTrusted(targetUrl: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const origin = parseStrictOrigin(targetUrl);
  if (!origin) return false;
  return getTrustedMcpOrigins(env).has(origin);
}

export function issueMcpTrustTicket(
  params: { uid: string; targetUrl: string; ttlMs?: number; nowMs?: number },
  env: NodeJS.ProcessEnv = process.env
): { token: string; origin: string; expiresAt: number } {
  const uid = String(params.uid || '').trim();
  if (!uid) {
    throw new Error('Verified user UID is required to issue an MCP trust ticket.');
  }
  const origin = parseStrictOrigin(params.targetUrl);
  if (!origin) {
    throw new Error('Invalid MCP target URL for trust ticket.');
  }
  const now = params.nowMs ?? Date.now();
  const ttl = Math.min(Math.max(params.ttlMs ?? DEFAULT_TICKET_TTL_MS, 30_000), 60 * 60 * 1000);
  const expiresAt = now + ttl;
  const payload: McpTrustTicketPayload = { v: 1, uid, origin, exp: expiresAt };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getTicketSigningKey(env)).update(payloadB64).digest('base64url');
  return {
    token: `${payloadB64}.${sig}`,
    origin,
    expiresAt,
  };
}

export function verifyMcpTrustTicket(
  params: { token: string; expectedUid: string; targetUrl: string; nowMs?: number },
  env: NodeJS.ProcessEnv = process.env
): { ok: true; payload: McpTrustTicketPayload } | { ok: false; error: string } {
  const rawToken = String(params.token || '').trim();
  const dot = rawToken.indexOf('.');
  if (!rawToken || dot <= 0 || dot !== rawToken.lastIndexOf('.')) {
    return { ok: false, error: 'Missing or malformed server MCP trust ticket.' };
  }
  const payloadB64 = rawToken.slice(0, dot);
  const providedSig = rawToken.slice(dot + 1);
  if (!payloadB64 || !providedSig) {
    return { ok: false, error: 'Malformed server MCP trust ticket.' };
  }
  const expectedSig = crypto.createHmac('sha256', getTicketSigningKey(env)).update(payloadB64).digest('base64url');
  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.byteLength !== b.byteLength || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, error: 'Invalid MCP trust ticket signature.' };
  }
  let payload: Partial<McpTrustTicketPayload>;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<McpTrustTicketPayload>;
  } catch {
    return { ok: false, error: 'Invalid MCP trust ticket payload.' };
  }
  if (
    payload.v !== 1 ||
    typeof payload.uid !== 'string' ||
    typeof payload.origin !== 'string' ||
    typeof payload.exp !== 'number'
  ) {
    return { ok: false, error: 'Invalid MCP trust ticket claims.' };
  }
  const now = params.nowMs ?? Date.now();
  if (now >= payload.exp) {
    return { ok: false, error: 'MCP trust ticket has expired. Re-authorize this MCP server.' };
  }
  if (payload.uid !== params.expectedUid) {
    return { ok: false, error: 'MCP trust ticket does not belong to the authenticated caller.' };
  }
  const targetOrigin = parseStrictOrigin(params.targetUrl);
  if (!targetOrigin || payload.origin !== targetOrigin) {
    return { ok: false, error: 'MCP trust ticket does not match the requested server origin.' };
  }
  return { ok: true, payload: payload as McpTrustTicketPayload };
}
