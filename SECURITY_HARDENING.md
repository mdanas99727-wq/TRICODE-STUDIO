# TriCode Studio — Security Hardening Documentation (Phase 25.2)

This document summarizes the server-side security controls, authorization boundaries, outbound network protections, environment variables, preview isolation, disclosure boundaries, and known operational constraints.

## 1. Environment Variables (Names Only — Never Commit Values)

| Variable | Default | Purpose |
| --- | --- | --- |
| `ADMIN_UIDS` | *(empty — fail closed)* | Comma-separated verified Firebase UIDs allowed to consume server-managed LLM keys, server-owned web search keys, server-owned deployment tokens, detailed server-host hardware/RAM inspection, or server-side probes targeting local/private/allowlisted destinations. Missing/empty disables all privileged server features. |
| `SELF_HOSTED` | `false` | When `false` (hosted mode), server outbound requests block loopback (`127.0.0.1`, `::1`, `localhost`) and private LAN ranges. Even when `true`, server-side routes targeting loopback, private LAN, or allowlisted destinations still require verified `ADMIN_UIDS` authorization. |
| `LOCAL_DESTINATION_ALLOWLIST` | *(empty)* | Optional comma-separated **exact origins** (`http://host:port` or `https://host:port`) permitted for **verified administrator** local/LAN runtime probes. Bare hostnames, wildcards, embedded credentials, paths, and queries are rejected. Cloud metadata and link-local ranges remain unconditionally blocked. |
| `ALLOWED_FRAME_ANCESTORS` | *(empty — `'self'` only)* | Optional comma-separated **exact origins** (`http://host[:port]` or `https://host[:port]`) permitted to frame the main application via CSP `frame-ancestors`. Default is `frame-ancestors 'self'`. Wildcards, malformed URLs, embedded credentials, paths, queries, hashes, and unsafe schemes are rejected. |
| `TRUST_PROXY_HOPS` | `1` | Trusted reverse-proxy hop count for Express `trust proxy` and rate-limiting client IP extraction. Set to `0`/`false` when directly exposed; values above `10`, `true`, or `*` fail safe to `1`. |
| `FREELLMAPI_BASE_URL` | *(empty)* | Canonical FreeLLMAPI server base URL (takes precedence over legacy `FREELMMAPI_BASE_URL`). |
| `FREELLMAPI_API_KEY` | *(empty)* | Canonical FreeLLMAPI server API key (takes precedence over legacy `FREELMMAPI_API_KEY`). |
| `VAULT_MASTER_KEY` | *(required for Vault)* | 32-byte server envelope-encryption key (64-char hex or canonical 32-byte Base64). Unchanged. |

### Deprecated Legacy Names (Temporary Compatibility Fallback)
- `FREELMMAPI_BASE_URL` -> migrate to `FREELLMAPI_BASE_URL`
- `FREELMMAPI_API_KEY` -> migrate to `FREELLMAPI_API_KEY`

When both canonical and legacy variables are set, the canonical `FREELLMAPI_*` variable always wins.

## 2. Authorization & Credential Isolation
- Privileged server operations require cryptographic verification of a Firebase ID token (`Authorization: Bearer <token>`) with `email_verified === true` and membership in `ADMIN_UIDS`.
- Firebase project ID resolution checks `FIREBASE_PROJECT_ID` / `VITE_FIREBASE_PROJECT_ID`, then `cwd/firebase-applet-config.json`, `../firebase-applet-config.json` (bundled `dist-server/server.mjs`), and `../../firebase-applet-config.json` (source `server/security/adminAuth.ts`). Empty resolution failures are never permanently cached.
- **Token Expiration & Revocation Strategy**: `verifyFirebaseIdToken` cryptographically validates the RS256 signature against Google's public JWKS, plus `iss`, `aud`, `iat`, `exp`, and `email_verified`. Real-time revocation checks (`checkRevoked` via Identity Toolkit / Firebase Admin SDK) are **not** enabled in this zero-IAM deployment because no Firebase Admin service-account credentials are stored on the server; revoked tokens therefore remain technically acceptable until natural `exp` expiry (typically ≤ 1 hour).
- Client-supplied flags (`isAdmin`, `uid`, `x-admin`) and URL query tokens are never trusted.
- Anonymous and non-admin callers cannot consume server-owned OpenAI, Anthropic, FreeLLMAPI, Tavily, Firecrawl, Brave, Vercel, Netlify, Cloudflare, GitHub, GitLab, or Firebase tokens, and `/api/integrations/status` hides server secret-configuration flags, CLI availability, and shared quota info from non-admin callers.
- **Health Endpoint Disclosure Boundary (`GET /api/health`)**: Returns only minimal liveness JSON (`{ ok: true, status: 'ok' }`, `Cache-Control: no-store`). Private provider configuration flags, `selfHosted` mode, default model lists, and internal URLs are never exposed publicly. Authenticated administrator integration availability remains at `GET /api/integrations/status`.
- **Hardware & Desktop Capabilities Disclosure Boundary**:
  - `GET /api/local-ai/hardware` requires verified `ADMIN_UIDS` authorization (`401` anonymous, `403` non-admin or unset `ADMIN_UIDS`) and explicitly returns `source: 'server_host'`.
  - `GET /api/desktop/capabilities` omits server-host `totalRamGb`/`freeRamGb` metrics for anonymous and non-admin callers while preserving honest platform capability metadata.
  - The user's own Windows/local computer hardware is inspected strictly locally through the authenticated Companion Bridge (`GET /resources` on `127.0.0.1`) with explicit `source: 'companion_bridge'`. Cloud/server host specs are never silently substituted for local-computer hardware.
- Server routes targeting loopback, private LAN, or `LOCAL_DESTINATION_ALLOWLIST` destinations require verified `ADMIN_UIDS` authorization even when `SELF_HOSTED=true`.
- Personal Bring-Your-Own-Key (BYOK) workflows remain available independently for Gemini (`x-gemini-api-key`), AI Router (`x-provider-api-key`), Search (`x-search-api-key`), and Deployment checks (`x-provider-token`).
- Provider/protocol pairing is enforced: `claude` refuses `openai` protocol and `openai` refuses `anthropic` protocol; `fallbackChain` targets never inherit the primary target's API key or base URL across providers or origins.

## 3. Server-Key Destination Pinning
Server-managed API keys are sent strictly to pinned trusted origins:
- `openai`: `https://api.openai.com` (or exact server `OPENAI_BASE_URL` origin)
- `claude`: `https://api.anthropic.com` (or exact server `ANTHROPIC_BASE_URL` origin)
- `freellmapi`: exact server `FREELLMAPI_BASE_URL` (or legacy `FREELMMAPI_BASE_URL`) origin

Redirect following is disabled (`allowRedirects: false`) on credentialed outbound requests.

## 4. Outbound SSRF, DNS Rebinding, Crash Safety & Bounded Reads
`/server/security/outboundFetch.ts` enforces:
- Strict `http:` / `https:` scheme allowlist and embedded credential rejection (`user:pass@host`).
- Detection and blocking of decimal, hex, octal, and shortened IPv4 obfuscations (`2130706433`, `0x7f000001`, `0177.0.0.1`, `127.1`).
- Full 8-hextet IPv6 expansion covering `::ffff:169.254.169.254`, `::ffff:a9fe:a9fe`, `0:0:0:0:0:ffff:7f00:1`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`, `fe80::/10`, `fc00::/7`, `::`, and `::1`.
- Unconditional blocking of cloud metadata (`169.254.0.0/16`, `100.100.100.200`, AWS IPv6 **`fd00:ec2::254`**, `metadata.google.internal`, `metadata.goog`, `metadata.azure.com`, `metadata.aws.internal`, `metadata.internal`), link-local, unspecified (`0.0.0.0/8`, `::`), multicast, and reserved ranges — even when `SELF_HOSTED=true` or listed in an allowlist.
- `LOCAL_DESTINATION_ALLOWLIST` is **opt-in per authorized call** and matches exact `scheme + hostname + effectivePort` only (never bare hostnames or implicit global fallback).
- Resolution of all A/AAAA records via `dns.promises.lookup(..., { all: true, verbatim: true })`; if **any** record is forbidden, the request fails closed.
- Socket pinning via Node `http`/`https` custom `lookup` callback returning the pre-validated IP with `agent: false` (no unrestricted pool reuse), preserving `Host` header and TLS SNI (`servername`) validation.
- Safe HTTP response handling in `performPinnedNodeRequest`: validates integer status codes in `[200, 599]` before constructing `new Response(...)`, handles null-body statuses (`204`, `205`, `304`, `HEAD`), sanitizes `statusText`, catches callback exceptions, and attaches `res.on('error', ...)` so malformed upstream responses never crash the Node process.
- Streaming byte-limit readers (`readResponseTextWithLimit` / `readResponseJsonWithLimit`) cancel oversized upstream bodies immediately on `/api/webfetch`, live deployment URL verification, Magpie endpoints, and local runtime probes.
- Every Magpie server call routes exclusively through `secureOutboundFetch` (raw `fetch` fallback removed, redirects refused, `rawSummary` redacted and truncated).

## 5. Production CSP Hardening, Clickjacking Protection & Isolated Preview Sandbox
- Main app production `Content-Security-Policy` strictly excludes `'unsafe-inline'` from `script-src`, using a fresh per-request cryptographic nonce injected into served `dist/index.html` `<script>` tags (`express.static` runs with `{ index: false }`).
- Main app clickjacking protection sets `frame-ancestors 'self'` by default via `buildFrameAncestorsDirective()`. Explicit exact embedding origins may be opted in via `ALLOWED_FRAME_ANCESTORS` (strictly validated `http://` / `https://` exact origins only; wildcards, malformed URLs, credentials, paths, queries, hashes, and unsafe schemes are rejected).
- Virtual workspace live preview renders inside `<iframe sandbox="allow-scripts" src="/sandbox-preview">` (strictly without `allow-same-origin`).
- `GET /sandbox-preview` serves a minimal static shell with its own isolated CSP (`sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' blob: data:; style-src 'unsafe-inline'; img-src data: blob: https:; font-src data: https:; connect-src 'none'; form-action 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'self'`). Preview scripts run inside an opaque origin with zero access to parent DOM, cookies, storage, IndexedDB, `/api/*`, or outbound network requests.

## 6. Secret Redaction & Output Integrity
- `/server/security/redact.ts` redacts known API key prefixes, JWT/Firebase ID tokens, Authorization/Cookie/Bridge/Vault/Integration headers, URL query secrets, embedded URL userinfo, and active known server environment secret values from logs and **error responses**.
- `/api/router/proxy` preserves legitimate `200 OK` model outputs untouched (redacting error bodies only) so code snippets containing example tokens (e.g., `sk-...`, `Bearer ...`) are never corrupted.

## 7. Rate Limiting & Reverse Proxy Topology
- `createRateLimiter` assigns static normalized route bucket keys so path casing, double slashes, and trailing slashes cannot reset quotas.
- `TRUST_PROXY_HOPS` defaults to `1` (matching a single Cloud Run / AI Studio reverse proxy hop). Verify your deployment proxy hop count before exposing publicly:
  - Direct internet exposure (no proxy): set `TRUST_PROXY_HOPS=0`.
  - Single load balancer / Cloud Run: keep `TRUST_PROXY_HOPS=1`.
  - Multi-layer proxy (e.g. CDN + LB): set exact hop count `2` (never wildcard or `true`).

## 8. Input Validation & Error Handling
- Route handlers validate JSON body shapes and primitive field types explicitly (`400` on malformed types) and use `asyncHandler` plus a global Express error middleware (`400` malformed JSON, `413` oversized body, generic `500` with no stack traces or environment leaks).

## 9. Repository & Operational Notes
- This workspace directory does not contain a `.git` repository or `.github/workflows` directory, so parity with GitHub commit `ebecae262dfe0fcf7d3e1d68aeea06b005134cf9` cannot be verified here, and no Git commit or push was performed.
- Pre-Phase-25.1 backup saved at `/tmp/tricode-backup-phase25/`.
- No production deployment, live exploit probe, or real-credential test was performed.
- Run:
  - `npm run security:test` (Phase 25 security tests)
  - `npx tsx --test server/phase25-1-remediation.test.ts` (Phase 25.1 remediation tests)
  - `npx tsx --test server/phase25-2-security-cleanup.test.ts` (Phase 25.2 cleanup tests)
  - `npm test` (full automated suite)
