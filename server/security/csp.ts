/**
 * Phase 25 — Production Content-Security-Policy (CSP) Nonce Helper.
 *
 * Eliminates `'unsafe-inline'` from `script-src` in production using a fresh
 * per-request cryptographic nonce while preserving Vite ES module scripts,
 * Firebase Auth popups/SDKs, Google Fonts, AI Studio preview compatibility,
 * and Local Companion Bridge loopback connections.
 */

import crypto from 'node:crypto';

export function generateCspNonce(): string {
  return crypto.randomBytes(16).toString('base64');
}

const UNSAFE_CSP_CHARS_RE = /[\s;,'"`\\]/;

/**
 * Parses comma-separated `ALLOWED_FRAME_ANCESTORS` exact origins from server env.
 * Accepts ONLY exact `http://host[:port]` or `https://host[:port]` origins.
 * Rejects wildcards, malformed URLs, embedded credentials, paths, queries,
 * hashes, and unsafe schemes.
 */
export function parseFrameAncestorsAllowlist(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = String(env.ALLOWED_FRAME_ANCESTORS || '').trim();
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const s = part.trim();
    if (!s || s.includes('*') || UNSAFE_CSP_CHARS_RE.test(s)) continue;
    if (!/^https?:\/\//i.test(s)) continue;
    try {
      const u = new URL(s);
      if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
      if (!u.hostname) continue;
      if (u.username || u.password) continue;
      if ((u.pathname && u.pathname !== '/') || u.search || u.hash) continue;
      const origin = u.origin.toLowerCase();
      if (!origin || origin === 'null' || UNSAFE_CSP_CHARS_RE.test(origin)) continue;
      if (seen.has(origin)) continue;
      seen.add(origin);
      out.push(origin);
    } catch {
      // Reject malformed origin entries
    }
  }
  return out;
}

export function buildFrameAncestorsDirective(env: NodeJS.ProcessEnv = process.env): string {
  const extra = parseFrameAncestorsAllowlist(env);
  return extra.length > 0 ? `frame-ancestors 'self' ${extra.join(' ')}` : "frame-ancestors 'self'";
}

export function buildProductionCspHeader(nonce: string, env: NodeJS.ProcessEnv = process.env): string {
  const safeNonce = String(nonce || '').replace(/[^a-zA-Z0-9+/=]/g, '');
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${safeNonce}' https://apis.google.com https://www.gstatic.com`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:*",
    "frame-src 'self' https://accounts.google.com https://*.firebaseapp.com https://*.web.app",
    buildFrameAncestorsDirective(env),
    "object-src 'none'",
    "base-uri 'self'",
  ].join('; ');
}

/**
 * Injects `nonce="<value>"` onto every `<script ...>` opening tag in HTML
 * that does not already carry a nonce attribute.
 */
export function injectScriptNonceIntoHtml(html: string, nonce: string): string {
  const safeNonce = String(nonce || '').replace(/[^a-zA-Z0-9+/=]/g, '');
  if (!safeNonce) return html;
  return html.replace(/<script\b(?![^>]*\bnonce=)([^>]*)>/gi, `<script nonce="${safeNonce}"$1>`);
}
