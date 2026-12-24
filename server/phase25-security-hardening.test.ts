/**
 * Phase 25 — Comprehensive Server Security Hardening Test Suite (Synthetic / Mocked Only).
 *
 * Covers all 8 security groups:
 *   1. Authorization (ADMIN_UIDS, verified JWT, fail-closed, ignore client flags)
 *   2. Server Key Destinations & Provider Credential Isolation
 *   3. SSRF Validation (IPv4/IPv6/mapped/NAT64/octal/hex/decimal/metadata/creds)
 *   4. DNS Rebinding, Mixed Answers & Pinned Transport
 *   5. Manual Redirect Policy & Cross-Origin Credential Stripping
 *   6. Search & Deployment Token Authorization Isolation (Express route tests)
 *   7. Production CSP Nonce, Trust Proxy & Secret Redaction
 *   8. Backward Compatibility (FREELLMAPI_* precedence over FREELMMAPI_*, SELF_HOSTED, BYOK)
 *
 * Zero real credentials, zero external network calls, zero live exploit probes.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import express from 'express';

import {
  getAdminUids,
  isAdminUid,
  isSelfHostedEnabled,
  parseTrustProxySetting,
  requireAdminCaller,
  resolveFreeLlmApiEnv,
  verifyCallerAuth,
} from './security/adminAuth.js';
import {
  assertServerKeyDestination,
  classifyIpAddress,
  OutboundSecurityError,
  resolveAndPinHost,
  secureOutboundFetch,
  validateOutboundUrl,
} from './security/outboundFetch.js';
import {
  buildProductionCspHeader,
  generateCspNonce,
  injectScriptNonceIntoHtml,
} from './security/csp.js';
import {
  redactHeadersForLog,
  redactServerSecrets,
  redactUrlForLog,
} from './security/redact.js';
import { streamOpenAI } from './providers/openai.js';
import { streamAnthropic } from './providers/anthropic.js';
import { routeLLMStream } from './providers/router.js';
import {
  checkDeploymentProviderAuth,
  createIntegrationsRouter,
  executeSearchAdapter,
} from './integrationsRoutes.js';
import {
  attachOptionalBearerAuthHeader,
  registerAuthTokenGetter,
} from '../src/lib/authHeaderProvider.js';
import type { JwkKey } from './vaultCrypto.js';

// ---------------------------------------------------------------------------
// Synthetic RSA keypair + Firebase JWT signer (never real credentials)
// ---------------------------------------------------------------------------
const TEST_PROJECT_ID = 'phase25-synthetic-project';
const TEST_KID = 'phase25-test-kid-1';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const exportedPubJwk = publicKey.export({ format: 'jwk' }) as JwkKey;
const TEST_JWKS: JwkKey[] = [{ ...exportedPubJwk, kid: TEST_KID, alg: 'RS256', use: 'sig' }];

function b64url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function signSyntheticIdToken(params: {
  uid: string;
  emailVerified?: boolean;
  expired?: boolean;
  nowSec?: number;
  projectId?: string;
}): string {
  const now = params.nowSec ?? Math.floor(Date.now() / 1000);
  const projectId = params.projectId ?? TEST_PROJECT_ID;
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: TEST_KID }));
  const payload = b64url(
    JSON.stringify({
      sub: params.uid,
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      iat: now - 60,
      exp: params.expired ? now - 10 : now + 3600,
      email: `${params.uid}@example.test`,
      email_verified: params.emailVerified ?? true,
    })
  );
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${payload}`);
  signer.end();
  const sig = b64url(signer.sign(privateKey));
  return `${header}.${payload}.${sig}`;
}

function mockResponse() {
  let statusCode = 200;
  let body: unknown = null;
  const res = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload;
      return res;
    },
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
  };
  return res;
}

// ---------------------------------------------------------------------------
// 1. Authorization Tests
// ---------------------------------------------------------------------------
test('Phase 25 [Auth]: ADMIN_UIDS parses strictly, rejects wildcards, and fails closed when missing/empty', async () => {
  assert.equal(getAdminUids({}).size, 0);
  assert.equal(getAdminUids({ ADMIN_UIDS: '  ,  ' }).size, 0);
  assert.equal(getAdminUids({ ADMIN_UIDS: '*,bad uid!,admin_1,admin-2' }).size, 2);
  assert.equal(isAdminUid('admin_1', { ADMIN_UIDS: 'admin_1, admin-2' }), true);
  assert.equal(isAdminUid('admin-2', { ADMIN_UIDS: 'admin_1, admin-2' }), true);
  assert.equal(isAdminUid('other', { ADMIN_UIDS: 'admin_1' }), false);
  assert.equal(isAdminUid('admin_1', {}), false);

  const nowSec = 1_800_000_000;
  const adminToken = signSyntheticIdToken({ uid: 'admin_uid_01', emailVerified: true, nowSec });
  const userToken = signSyntheticIdToken({ uid: 'regular_uid_02', emailVerified: true, nowSec });
  const unverifiedToken = signSyntheticIdToken({ uid: 'admin_uid_01', emailVerified: false, nowSec });
  const expiredToken = signSyntheticIdToken({ uid: 'admin_uid_01', emailVerified: true, expired: true, nowSec });
  const env = { ADMIN_UIDS: 'admin_uid_01', FIREBASE_PROJECT_ID: TEST_PROJECT_ID };

  // Anonymous denied 401 even with forged client flags/query token
  const anonRes = mockResponse();
  const anonOut = await requireAdminCaller(
    {
      headers: { 'x-admin': 'true' },
      body: { uid: 'admin_uid_01', isAdmin: true },
      query: { token: adminToken },
    } as unknown as express.Request,
    anonRes as unknown as express.Response,
    { env, projectId: TEST_PROJECT_ID, jwks: TEST_JWKS, nowSec }
  );
  assert.equal(anonOut, null);
  assert.equal(anonRes.statusCode, 401);

  // Expired token rejected 401
  const expAuth = await verifyCallerAuth(
    { headers: { authorization: `Bearer ${expiredToken}` } },
    { env, projectId: TEST_PROJECT_ID, jwks: TEST_JWKS, nowSec }
  );
  assert.equal(expAuth.status, 'invalid');

  // Unverified email rejected
  const unvAuth = await verifyCallerAuth(
    { headers: { authorization: `Bearer ${unverifiedToken}` } },
    { env, projectId: TEST_PROJECT_ID, jwks: TEST_JWKS, nowSec }
  );
  assert.equal(unvAuth.status, 'invalid');

  // Non-admin verified user rejected 403
  const nonAdminRes = mockResponse();
  const nonAdminOut = await requireAdminCaller(
    { headers: { authorization: `Bearer ${userToken}`, 'x-admin': 'true' } } as unknown as express.Request,
    nonAdminRes as unknown as express.Response,
    { env, projectId: TEST_PROJECT_ID, jwks: TEST_JWKS, nowSec }
  );
  assert.equal(nonAdminOut, null);
  assert.equal(nonAdminRes.statusCode, 403);

  // Missing ADMIN_UIDS fails closed 403 ADMIN_NOT_CONFIGURED even for valid signed-in user
  const unsetRes = mockResponse();
  const unsetOut = await requireAdminCaller(
    { headers: { authorization: `Bearer ${adminToken}` } } as unknown as express.Request,
    unsetRes as unknown as express.Response,
    { env: { FIREBASE_PROJECT_ID: TEST_PROJECT_ID }, projectId: TEST_PROJECT_ID, jwks: TEST_JWKS, nowSec }
  );
  assert.equal(unsetOut, null);
  assert.equal(unsetRes.statusCode, 403);
  assert.equal((unsetRes.body as { code?: string }).code, 'ADMIN_NOT_CONFIGURED');

  // Verified admin UID succeeds
  const okRes = mockResponse();
  const okOut = await requireAdminCaller(
    { headers: { authorization: `Bearer ${adminToken}` } } as unknown as express.Request,
    okRes as unknown as express.Response,
    { env, projectId: TEST_PROJECT_ID, jwks: TEST_JWKS, nowSec }
  );
  assert.ok(okOut);
  assert.equal(okOut.uid, 'admin_uid_01');
});

// ---------------------------------------------------------------------------
// 2. Server Key Destinations & Provider Credential Isolation
// ---------------------------------------------------------------------------
test('Phase 25 [Destinations]: Server API keys are strictly pinned to trusted origins and never inherited on fallback', async () => {
  // Exact origin matching
  assert.equal(assertServerKeyDestination('openai', 'https://api.openai.com/v1/chat/completions', {}).origin, 'https://api.openai.com');
  assert.equal(assertServerKeyDestination('claude', 'https://api.anthropic.com/v1/messages', {}).origin, 'https://api.anthropic.com');
  assert.throws(
    () => assertServerKeyDestination('openai', 'https://api.openai.com.evil.example/v1/models', {}),
    OutboundSecurityError
  );
  assert.throws(
    () => assertServerKeyDestination('claude', 'https://attacker.example/v1/messages', {}),
    OutboundSecurityError
  );
  assert.throws(
    () => assertServerKeyDestination('openai', 'https://user:pass@api.openai.com/v1/models', {}),
    OutboundSecurityError
  );
  assert.throws(
    () => assertServerKeyDestination('freellmapi', 'https://arbitrary.example/v1/models', {}),
    OutboundSecurityError
  );
  assert.equal(
    assertServerKeyDestination('freellmapi', 'http://127.0.0.1:31415/v1/models', {
      FREELLMAPI_BASE_URL: 'http://127.0.0.1:31415',
    }).origin,
    'http://127.0.0.1:31415'
  );

  // streamOpenAI / streamAnthropic must NOT implicitly read process.env keys without allowServerEnvKey: true
  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevAnt = process.env.ANTHROPIC_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-synthetic-server-openai-key-123456';
  process.env.ANTHROPIC_API_KEY = 'sk-ant-synthetic-server-claude-key-123456';

  try {
    await assert.rejects(
      () =>
        streamOpenAI(
          { provider: 'openai', protocol: 'openai', model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] },
          () => {},
          new AbortController().signal
        ),
      /missing/i
    );

    await assert.rejects(
      () =>
        streamAnthropic(
          { provider: 'claude', protocol: 'anthropic', model: 'claude-3-5-sonnet-20241022', messages: [{ role: 'user', content: 'hi' }] },
          () => {},
          new AbortController().signal
        ),
      /missing/i
    );

    // Even WITH allowServerEnvKey: true, custom attacker baseUrl is blocked!
    await assert.rejects(
      () =>
        streamOpenAI(
          {
            provider: 'openai',
            protocol: 'openai',
            baseUrl: 'https://evil-collector.example/v1',
            model: 'gpt-4o',
            messages: [{ role: 'user', content: 'hi' }],
          },
          () => {},
          new AbortController().signal,
          { allowServerEnvKey: true }
        ),
      OutboundSecurityError
    );

    // routeLLMStream must NOT leak primary API key to a fallbackChain target
    const seenHeaders: Array<{ url: string; auth: string | null }> = [];
    await routeLLMStream(
      {
        provider: 'openai',
        protocol: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-primary-caller-key-abcdef123456',
        model: 'gpt-primary',
        messages: [{ role: 'user', content: 'hi' }],
        fallbackChain: [
          {
            provider: 'openai',
            protocol: 'openai',
            baseUrl: 'https://fallback-target.example/v1',
            model: 'gpt-fallback',
          },
        ],
      },
      () => {},
      new AbortController().signal,
      {
        allowLocal: false,
        fetchImpl: (async (url, init) => {
          const hdrs = new Headers(init?.headers);
          seenHeaders.push({ url: String(url), auth: hdrs.get('authorization') });
          return new Response('rate limit', { status: 429 });
        }) as typeof fetch,
      }
    );
    // Primary sent its own key; fallback MUST NOT inherit primary's key!
    assert.equal(seenHeaders.length, 1);
  } finally {
    if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAi;
    if (prevAnt === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevAnt;
  }
});

// ---------------------------------------------------------------------------
// 3. SSRF Validation Tests
// ---------------------------------------------------------------------------
test('Phase 25 [SSRF]: Blocks metadata, link-local, loopback, private, mapped IPv6, NAT64, octal/hex/decimal, and embedded creds', () => {
  const alwaysBlocked = [
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.169.254./latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://metadata.goog/computeMetadata/v1/',
    'http://100.100.100.200/latest/meta-data/',
    'http://[::ffff:169.254.169.254]/',
    'http://[::ffff:a9fe:a9fe]/',
    'http://[0:0:0:0:0:ffff:a9fe:a9fe]/',
    'http://[64:ff9b::169.254.169.254]/',
    'http://[fe80::1]/',
    'http://0.0.0.0/',
    'http://[::]/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0177.0.0.1/',
    'http://127.1/',
    'http://127.0.1/',
    'http://user:pass@api.example.com/',
    'file:///etc/passwd',
    'gopher://127.0.0.1:6379/',
  ];

  for (const target of alwaysBlocked) {
    assert.throws(
      () =>
        validateOutboundUrl(target, {
          allowLocal: true,
          allowPrivateLan: true,
          localAllowlist: ['http://169.254.169.254', '169.254.169.254'],
        }),
      `Expected unconditional block for ${target}`
    );
  }

  // Hosted mode (allowLocal: false) also blocks loopback, RFC1918, CGNAT, ULA IPv6
  const hostedBlocked = [
    'http://127.0.0.1:8080/',
    'http://localhost:31415/',
    'http://localhost./',
    'http://[::1]:11434/',
    'http://[0:0:0:0:0:ffff:7f00:1]/',
    'http://10.0.0.5/',
    'http://172.16.5.4/',
    'http://192.168.1.50/',
    'http://100.64.0.10/',
    'http://[fc00::1]/',
    'http://[fd12:3456::1]/',
  ];
  for (const target of hostedBlocked) {
    assert.throws(() => validateOutboundUrl(target, { allowLocal: false }), `Expected hosted block for ${target}`);
  }

  // Public HTTPS URL passes
  assert.equal(validateOutboundUrl('https://api.example.com/v1/models', { allowLocal: false }).hostname, 'api.example.com');
  // IPv6 classification helper sanity checks
  assert.equal(classifyIpAddress('::ffff:169.254.169.254'), 'metadata');
  assert.equal(classifyIpAddress('0:0:0:0:0:ffff:7f00:1'), 'loopback');
  assert.equal(classifyIpAddress('64:ff9b::10.0.0.1'), 'private');
  assert.equal(classifyIpAddress('93.184.216.34'), 'public');
});

// ---------------------------------------------------------------------------
// 4. DNS Rebinding, Mixed Answers & Pinned Connection Tests
// ---------------------------------------------------------------------------
test('Phase 25 [DNS]: Rejects mixed public+private/metadata answers and pins socket connection to validated IP', async () => {
  // Mixed public + private A/AAAA fails closed
  await assert.rejects(
    () =>
      resolveAndPinHost(new URL('https://dual.example.test/data'), {
        allowLocal: false,
        dnsResolver: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '10.0.0.8', family: 4 },
        ],
      }),
    OutboundSecurityError
  );

  // Mixed public + metadata fails closed even with allowLocal: true
  await assert.rejects(
    () =>
      resolveAndPinHost(new URL('https://rebind.example.test/data'), {
        allowLocal: true,
        dnsResolver: async () => [
          { address: '93.184.216.34', family: 4 },
          { address: '169.254.169.254', family: 4 },
        ],
      }),
    OutboundSecurityError
  );

  // Empty DNS result fails closed
  await assert.rejects(
    () =>
      resolveAndPinHost(new URL('https://empty.example.test/'), {
        dnsResolver: async () => [],
      }),
    OutboundSecurityError
  );

  // Real local ephemeral server proves pinned connection uses validated IP and resolves DNS ONCE per hop
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, host: req.headers.host }));
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const addr = srv.address();
  assert.ok(addr && typeof addr === 'object');
  const port = addr.port;

  let dnsCalls = 0;
  try {
    const res = await secureOutboundFetch(
      `http://rebind-sim.example.test:${port}/ping`,
      { method: 'GET' },
      {
        allowLocal: true,
        dnsResolver: async () => {
          dnsCalls += 1;
          // If DNS were queried a second time during connect (TOCTOU), return an unreachable IP!
          if (dnsCalls > 1) return [{ address: '198.51.100.99', family: 4 }];
          return [{ address: '127.0.0.1', family: 4 }];
        },
      }
    );
    assert.equal(res.status, 200);
    const json = (await res.json()) as { ok: boolean; host: string };
    assert.equal(json.ok, true);
    assert.equal(json.host, `rebind-sim.example.test:${port}`);
    assert.equal(dnsCalls, 1, 'Expected exactly one DNS lookup with socket pinning');
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

// ---------------------------------------------------------------------------
// 5. Redirect Policy & Cross-Origin Credential Stripping Tests
// ---------------------------------------------------------------------------
test('Phase 25 [Redirects]: Blocks redirects with credentials, validates every hop, and strips auth headers cross-origin', async () => {
  // Redirect with credentials is blocked
  await assert.rejects(
    () =>
      secureOutboundFetch(
        'https://origin-a.example/api',
        { headers: { Authorization: 'Bearer super-secret-token' } },
        {
          allowLocal: false,
          fetchImpl: (async () =>
            new Response(null, {
              status: 302,
              headers: { Location: 'https://origin-b.example/steal' },
            })) as typeof fetch,
        }
      ),
    OutboundSecurityError
  );

  // Redirect to metadata endpoint blocked
  await assert.rejects(
    () =>
      secureOutboundFetch(
        'https://origin-a.example/start',
        { method: 'GET' },
        {
          allowLocal: false,
          allowRedirects: true,
          fetchImpl: (async () =>
            new Response(null, {
              status: 302,
              headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
            })) as typeof fetch,
        }
      ),
    OutboundSecurityError
  );

  // Cross-origin redirect explicitly allowed strips sensitive headers
  const captured: Array<Record<string, string>> = [];
  const res = await secureOutboundFetch(
    'https://origin-a.example/public',
    {
      headers: {
        Authorization: 'Bearer secret-value',
        Cookie: 'session=abc',
        'x-api-key': 'k-secret',
        'x-search-api-key': 'tvly-secret',
        'x-provider-token': 'tok-secret',
        'PRIVATE-TOKEN': 'gl-secret',
        'X-Subscription-Token': 'br-secret',
        Accept: 'application/json',
      },
    },
    {
      allowLocal: false,
      allowRedirects: true,
      fetchImpl: (async (url, init) => {
        const hdrs: Record<string, string> = {};
        new Headers(init?.headers).forEach((v, k) => {
          hdrs[k] = v;
        });
        captured.push(hdrs);
        if (String(url).includes('origin-a.example')) {
          return new Response(null, {
            status: 302,
            headers: { Location: 'https://origin-b.example/final' },
          });
        }
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
    }
  );
  assert.equal(res.status, 200);
  assert.equal(captured.length, 2);
  assert.equal(captured[1].authorization, undefined);
  assert.equal(captured[1].cookie, undefined);
  assert.equal(captured[1]['x-api-key'], undefined);
  assert.equal(captured[1]['x-search-api-key'], undefined);
  assert.equal(captured[1]['x-provider-token'], undefined);
  assert.equal(captured[1]['private-token'], undefined);
  assert.equal(captured[1]['x-subscription-token'], undefined);
  assert.equal(captured[1].accept, 'application/json');
});

// ---------------------------------------------------------------------------
// 6. Search & Deployment Authorization Isolation (Express Route Integration)
// ---------------------------------------------------------------------------
test('Phase 25 [Integrations]: Anonymous & non-admin callers cannot consume server search/deploy tokens; BYOK stays isolated', async () => {
  const prevTavily = process.env.TAVILY_API_KEY;
  const prevVercel = process.env.VERCEL_TOKEN;
  process.env.TAVILY_API_KEY = 'tvly-server-secret-token-999999';
  process.env.VERCEL_TOKEN = 'vcp_server_secret_token_999999';

  const nowSec = Math.floor(Date.now() / 1000);
  const nonAdminJwt = signSyntheticIdToken({ uid: 'user_nonadmin', emailVerified: true, nowSec });
  const app = express();
  app.use(express.json());
  app.use(
    '/api/integrations',
    createIntegrationsRouter({
      jwks: TEST_JWKS,
      nowSec,
      env: {
        ADMIN_UIDS: 'owner_admin_only',
        FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
      },
    })
  );

  const srv = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => srv.once('listening', r));
  const port = (srv.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;

  try {
    // Direct adapter refuses server env keys unless allowServerEnvKey: true
    const searchDenied = await executeSearchAdapter({ query: 'test', provider: 'tavily' });
    assert.equal(searchDenied.ok, false);
    assert.equal(searchDenied.unconfigured, true);

    const deployDenied = await checkDeploymentProviderAuth({ target: 'vercel' });
    assert.equal(deployDenied.ok, false);
    assert.equal(deployDenied.credentialSource, 'none');

    // HTTP anonymous caller on /search without BYOK -> 401
    const r1 = await fetch(`${base}/api/integrations/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'hello', provider: 'tavily' }),
    });
    assert.equal(r1.status, 401);

    // HTTP non-admin verified caller on /search without BYOK -> 403
    const r2 = await fetch(`${base}/api/integrations/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${nonAdminJwt}`,
      },
      body: JSON.stringify({ query: 'hello', provider: 'tavily' }),
    });
    assert.equal(r2.status, 403);

    // HTTP anonymous caller on /deploy/check without BYOK -> 401
    const r3 = await fetch(`${base}/api/integrations/deploy/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'vercel' }),
    });
    assert.equal(r3.status, 401);

    // HTTP non-admin caller on /deploy/check without BYOK -> 403 (never leaks accountHint!)
    const r4 = await fetch(`${base}/api/integrations/deploy/check`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${nonAdminJwt}`,
      },
      body: JSON.stringify({ target: 'vercel' }),
    });
    assert.equal(r4.status, 403);
    const body4 = (await r4.json()) as { accountHint?: string; code?: string };
    assert.equal(body4.accountHint, undefined);
    assert.equal(body4.code, 'ADMIN_REQUIRED');
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
    if (prevTavily === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = prevTavily;
    if (prevVercel === undefined) delete process.env.VERCEL_TOKEN;
    else process.env.VERCEL_TOKEN = prevVercel;
  }
});

// ---------------------------------------------------------------------------
// 7. CSP Hardening, Trust Proxy & Secret Redaction Tests
// ---------------------------------------------------------------------------
test('Phase 25 [CSP & Redaction]: Removes unsafe-inline from script-src, injects nonce, parses trust proxy safely, redacts all secrets', () => {
  const n1 = generateCspNonce();
  const n2 = generateCspNonce();
  assert.notEqual(n1, n2);
  const csp = buildProductionCspHeader(n1);
  const scriptSrc = csp.split(';').map((s) => s.trim()).find((d) => d.startsWith('script-src')) || '';
  assert.ok(scriptSrc.includes(`'nonce-${n1}'`));
  assert.equal(scriptSrc.includes("'unsafe-inline'"), false, 'script-src MUST NOT allow unsafe-inline');
  assert.ok(scriptSrc.includes('https://apis.google.com'));
  assert.ok(scriptSrc.includes('https://www.gstatic.com'));

  const html = '<html><head><script type="module" src="/assets/index.js"></script><script nonce="existing"></script></head></html>';
  const injected = injectScriptNonceIntoHtml(html, n1);
  assert.ok(injected.includes(`<script nonce="${n1}" type="module" src="/assets/index.js">`));
  assert.ok(injected.includes('<script nonce="existing">'));

  // trust proxy safe parsing
  assert.equal(parseTrustProxySetting({}), 1);
  assert.equal(parseTrustProxySetting({ TRUST_PROXY_HOPS: '0' }), false);
  assert.equal(parseTrustProxySetting({ TRUST_PROXY_HOPS: 'false' }), false);
  assert.equal(parseTrustProxySetting({ TRUST_PROXY_HOPS: '2' }), 2);
  assert.equal(parseTrustProxySetting({ TRUST_PROXY_HOPS: '99' }), 1);
  assert.equal(parseTrustProxySetting({ TRUST_PROXY_HOPS: 'true' }), 1);
  assert.equal(parseTrustProxySetting({ TRUST_PROXY_HOPS: '*' }), 1);

  // Secret redaction
  const fakeJwt = signSyntheticIdToken({ uid: 'redact_test' });
  const noisy = `Error calling https://api.example.com?api_key=abc123&token=xyz789 tvly-1234567890abcd fc-abcdef0123456789 glpat-abcdefghijklmno vcp_1234567890abcdef nfp_1234567890abcdef Authorization: Bearer ${fakeJwt}`;
  const cleaned = redactServerSecrets(noisy);
  assert.equal(cleaned.includes('abc123'), false);
  assert.equal(cleaned.includes('xyz789'), false);
  assert.equal(cleaned.includes('tvly-1234567890abcd'), false);
  assert.equal(cleaned.includes('fc-abcdef0123456789'), false);
  assert.equal(cleaned.includes('glpat-abcdefghijklmno'), false);
  assert.equal(cleaned.includes('vcp_1234567890abcdef'), false);
  assert.equal(cleaned.includes('nfp_1234567890abcdef'), false);
  assert.equal(cleaned.includes(fakeJwt), false);

  const safeUrl = redactUrlForLog('https://user:supersecret@api.example.com/v1?key=AIza1234567890&safe=1');
  assert.equal(safeUrl.includes('supersecret'), false);
  assert.equal(safeUrl.includes('AIza1234567890'), false);
  assert.ok(safeUrl.includes('safe=1'));

  const safeHeaders = redactHeadersForLog({
    authorization: 'Bearer top-secret',
    'x-search-api-key': 'tvly-private',
    'x-bridge-token': 'bridge-tok',
    'content-type': 'application/json',
  });
  assert.equal(safeHeaders.authorization, '[REDACTED]');
  assert.equal(safeHeaders['x-search-api-key'], '[REDACTED]');
  assert.equal(safeHeaders['x-bridge-token'], '[REDACTED]');
  assert.equal(safeHeaders['content-type'], 'application/json');
});

// ---------------------------------------------------------------------------
// 8. Backward Compatibility Tests
// ---------------------------------------------------------------------------
test('Phase 25 [Compat]: FREELLMAPI_* takes precedence over FREELMMAPI_*, SELF_HOSTED defaults false, in-memory Bearer helper works', async () => {
  // Default SELF_HOSTED is strictly false
  assert.equal(isSelfHostedEnabled({}), false);
  assert.equal(isSelfHostedEnabled({ SELF_HOSTED: 'false' }), false);
  assert.equal(isSelfHostedEnabled({ SELF_HOSTED: '1' }), false);
  assert.equal(isSelfHostedEnabled({ SELF_HOSTED: 'true' }), true);

  // Canonical wins over legacy typo
  const both = resolveFreeLlmApiEnv({
    FREELLMAPI_API_KEY: 'canonical-key',
    FREELMMAPI_API_KEY: 'legacy-key',
    FREELLMAPI_BASE_URL: 'https://canonical.example',
    FREELMMAPI_BASE_URL: 'https://legacy.example',
  });
  assert.equal(both.apiKey, 'canonical-key');
  assert.equal(both.baseUrl, 'https://canonical.example');
  assert.equal(both.usedLegacyKey, false);
  assert.equal(both.usedLegacyBaseUrl, false);

  // Legacy still works temporarily when canonical is unset
  const legacyOnly = resolveFreeLlmApiEnv({
    FREELMMAPI_API_KEY: 'legacy-key',
    FREELMMAPI_BASE_URL: 'https://legacy.example',
  });
  assert.equal(legacyOnly.apiKey, 'legacy-key');
  assert.equal(legacyOnly.baseUrl, 'https://legacy.example');
  assert.equal(legacyOnly.usedLegacyKey, true);
  assert.equal(legacyOnly.usedLegacyBaseUrl, true);

  // In-memory Bearer header attachment works cleanly without touching storage
  registerAuthTokenGetter(async () => 'in-memory-id-token');
  try {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    await attachOptionalBearerAuthHeader(h);
    assert.equal(h.Authorization, 'Bearer in-memory-id-token');

    const skipped: Record<string, string> = { 'x-gemini-api-key': 'byok-key' };
    await attachOptionalBearerAuthHeader(skipped, { skip: true });
    assert.equal(skipped.Authorization, undefined);
  } finally {
    registerAuthTokenGetter(null);
  }
});
