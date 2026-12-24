# TriCode Studio — Security Hardening Documentation (Phase 25)

This document summarizes the server-side security controls, authorization boundaries, outbound network protections, environment variables, and known operational constraints.

## 1. Environment Variables (Names Only — Never Commit Values)

| Variable | Default | Purpose |
| --- | --- | --- |
| `ADMIN_UIDS` | *(empty — fail closed)* | Comma-separated verified Firebase UIDs allowed to consume server-managed LLM keys, server-owned web search keys, and server-owned deployment tokens. Missing/empty disables all server-managed key usage. |
| `SELF_HOSTED` | `false` | When `false` (hosted mode), server outbound requests block loopback (`127.0.0.1`, `::1`, `localhost`) and private LAN ranges. Set to `true` only on a trusted self-hosted machine. |
| `LOCAL_DESTINATION_ALLOWLIST` | *(empty)* | Optional comma-separated exact origins/hosts/host:port entries allowed for local runtime probes. Cloud metadata and link-local ranges remain unconditionally blocked. |
| `TRUST_PROXY_HOPS` | `1` | Trusted reverse-proxy hop count for Express `trust proxy` and rate-limiting client IP extraction. Set to `0`/`false` when directly exposed; values above `10`, `true`, or `*` fail safe to `1`. |
| `FREELLMAPI_BASE_URL` | *(empty)* | Canonical FreeLLMAPI server base URL (takes precedence over legacy `FREELMMAPI_BASE_URL`). |
| `FREELLMAPI_API_KEY` | *(empty)* | Canonical FreeLLMAPI server API key (takes precedence over legacy `FREELMMAPI_API_KEY`). |
| `VAULT_MASTER_KEY` | *(required for Vault)* | 32-byte server envelope-encryption key (64-char hex or canonical 32-byte Base64). Unchanged in Phase 25. |

### Deprecated Legacy Names (Temporary Compatibility Fallback)
- `FREELMMAPI_BASE_URL` -> migrate to `FREELLMAPI_BASE_URL`
- `FREELMMAPI_API_KEY` -> migrate to `FREELLMAPI_API_KEY`

When both canonical and legacy variables are set, the canonical `FREELLMAPI_*` variable always wins.

## 2. Authorization & Credential Isolation
- Privileged server operations require cryptographic verification of a Firebase ID token (`Authorization: Bearer <token>`) with `email_verified === true` and membership in `ADMIN_UIDS`.
- Client-supplied flags (`isAdmin`, `uid`, `x-admin`) and URL query tokens are never trusted.
- Anonymous and non-admin callers cannot consume server-owned OpenAI, Anthropic, FreeLLMAPI, Tavily, Firecrawl, Brave, Vercel, Netlify, Cloudflare, GitHub, GitLab, or Firebase tokens.
- Personal Bring-Your-Own-Key (BYOK) workflows remain available independently for Gemini (`x-gemini-api-key`), AI Router (`x-provider-api-key`), Search (`x-search-api-key`), and Deployment checks (`x-provider-token`).
- `fallbackChain` targets in `/server/providers/router.ts` never inherit the primary target's API key or base URL across providers or origins.

## 3. Server-Key Destination Pinning
Server-managed API keys are sent strictly to pinned trusted origins:
- `openai`: `https://api.openai.com` (or exact server `OPENAI_BASE_URL` origin)
- `claude`: `https://api.anthropic.com` (or exact server `ANTHROPIC_BASE_URL` origin)
- `freellmapi`: exact server `FREELLMAPI_BASE_URL` (or legacy `FREELMMAPI_BASE_URL`) origin

Redirect following is disabled (`allowRedirects: false`) on credentialed outbound requests.

## 4. Outbound SSRF, DNS Rebinding & Redirect Defenses
`/server/security/outboundFetch.ts` enforces:
- Strict `http:` / `https:` scheme allowlist and embedded credential rejection (`user:pass@host`).
- Detection and blocking of decimal, hex, octal, and shortened IPv4 obfuscations (`2130706433`, `0x7f000001`, `0177.0.0.1`, `127.1`).
- Full 8-hextet IPv6 expansion covering `::ffff:169.254.169.254`, `::ffff:a9fe:a9fe`, `0:0:0:0:0:ffff:7f00:1`, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`, `fe80::/10`, `fc00::/7`, `::`, and `::1`.
- Unconditional blocking of cloud metadata (`169.254.0.0/16`, `100.100.100.200`, `metadata.google.internal`, `metadata.goog`, `metadata.azure.com`), link-local, unspecified, multicast, and reserved ranges — even when `SELF_HOSTED=true`.
- Resolution of all A/AAAA records via `dns.promises.lookup(..., { all: true, verbatim: true })`; if **any** record is forbidden, the request fails closed.
- Socket pinning via Node `http`/`https` custom `lookup` callback returning the pre-validated IP with `agent: false` (no unrestricted pool reuse), preserving `Host` header and TLS SNI (`servername`) validation.
- Manual redirect validation across every hop with automatic stripping of sensitive headers (`Authorization`, `Cookie`, `x-api-key`, `x-provider-token`, `x-search-api-key`, `PRIVATE-TOKEN`, `X-Subscription-Token`, etc.) on cross-origin hops.

## 5. Production CSP Hardening
- Production `Content-Security-Policy` removes `'unsafe-inline'` from `script-src`.
- Each response receives a fresh cryptographic nonce injected into served `dist/index.html` `<script>` tags (`express.static` runs with `{ index: false }`).
- Firebase Auth scripts/frames, Google Fonts, AI Studio preview compatibility, and local Companion Bridge loopback connections remain permitted.

## 6. Secret Redaction
`/server/security/redact.ts` redacts known API key prefixes, JWT/Firebase ID tokens, Authorization/Cookie/Bridge/Vault/Integration headers, URL query secrets, embedded URL userinfo, and active known server environment secret values from logs and error responses.

## 7. Reverse Proxy Topology Requirement
`TRUST_PROXY_HOPS` defaults to `1` (matching a single Cloud Run / AI Studio reverse proxy hop). Verify your deployment proxy hop count before exposing publicly:
- Direct internet exposure (no proxy): set `TRUST_PROXY_HOPS=0`.
- Single load balancer / Cloud Run: keep `TRUST_PROXY_HOPS=1`.
- Multi-layer proxy (e.g. CDN + LB): set exact hop count `2` (never wildcard or `true`).

## 8. Repository & Operational Notes
- This workspace directory does not contain a `.git` repository or `.github/workflows` directory, so creating branch `security/phase-25-hardening` or editing GitHub CI workflows could not be performed inside this environment.
- No production deployment, live exploit probe, or real-credential test was performed during Phase 25.
- Run `npm run security:test` to execute the mocked Phase 25 security verification suite.
