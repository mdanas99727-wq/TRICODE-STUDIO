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

export function buildProductionCspHeader(nonce: string): string {
  const safeNonce = String(nonce || '').replace(/[^a-zA-Z0-9+/=]/g, '');
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${safeNonce}' https://apis.google.com https://www.gstatic.com`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    "connect-src 'self' https: wss: http://127.0.0.1:* http://localhost:*",
    "frame-src 'self' https://accounts.google.com https://*.firebaseapp.com https://*.web.app",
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
