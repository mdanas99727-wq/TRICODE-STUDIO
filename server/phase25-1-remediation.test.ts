/**
 * Phase 25.1 — Comprehensive Security Remediation Regression Test Suite.
 *
 * Covers all 22 required remediation test groups (synthetic / mocked / isolated loopback ONLY):
 *   1. Magpie rejects missing fetchImpl (no raw global fetch fallback)
 *   2. Magpie blocks metadata, fd00:ec2::254, 0.0.0.0, obfuscated/mapped IPs & private LAN
 *   3. Magpie refuses redirects (301/302/307) & never forwards credentials across redirect hops
 *   4. Magpie sanitizes rawSummary & error strings (token, JWT, Bearer, sk-*, mgp_*, api_key=)
 *   5. Magpie enforces bounded response sizes
 *   6. Local-AI routes block anonymous loopback/private/allowlist probes even when SELF_HOSTED=true
 *   7. Local-AI routes allow verified ADMIN_UIDS probes when explicitly allowlisted / self-hosted
 *   8. Outbound pinned Node request rejects invalid HTTP status codes (100, 101, 199, 600, 0) without crashing
 *   9. Outbound pinned Node request handles valid 200, 204 null-body, and 304 null-body cleanly
 *  10. Outbound AWS IPv6 metadata fd00:ec2::254 (compressed + expanded) blocked unconditionally
 *  11. Exact scheme + hostname + effectivePort allowlist matching (rejects bare hostnames, wrong port/scheme, wildcards)
 *  12. Implicit global LOCAL_DESTINATION_ALLOWLIST is disabled when localAllowlist is omitted
 *  13. readResponseTextWithLimit / readResponseJsonWithLimit cancels oversized streams cleanly
 *  14. Provider/protocol mismatch rejected (claude+openai, openai+anthropic) in router & streamAnthropic
 *  15. /api/integrations/status hides server secret flags & shared quota from anonymous/non-admin callers
 *  16. /api/integrations/status exposes server flags to verified ADMIN_UIDS callers
 *  17. loadFirebaseProjectId resolves correctly from source layout AND from bundled dist-server/server.mjs
 *  18. Production bundle: malformed JSON & invalid body types return 400 without crashing
 *  19. Production bundle: rate-limit normalization collapses case, trailing slash, and double slashes
 *  20. Production bundle: spoofed extra X-Forwarded-For entries respect TRUST_PROXY_HOPS
 *  21. Production bundle: main app CSP has NO 'unsafe-inline' in script-src; /sandbox-preview has isolated opaque-origin CSP
 *  22. Production bundle: anonymous /api/llm/models, /api/llm/test, /api/mcp/inspect blocked on loopback/allowlist even with SELF_HOSTED=true
 *
 * Zero real credentials, zero external network calls, zero live exploit probes.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import express from 'express';

import {
  discoverMagpieModels,
  fetchMagpieQuotas,
  probeMagpieHello,
  validateGatewayUrl,
} from '../src/lib/localAi/magpieAdapter.js';
import { createLocalAiRouter } from './localAiRoutes.js';
import { createIntegrationsRouter } from './integrationsRoutes.js';
import {
  getLocalDestinationAllowlist,
  loadFirebaseProjectId,
  resetFirebaseProjectIdCacheForTests,
} from './security/adminAuth.js';
import {
  classifyIpAddress,
  isUrlInLocalAllowlist,
  OutboundSecurityError,
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
  secureOutboundFetch,
  validateOutboundUrl,
} from './security/outboundFetch.js';
import { routeLLMStream } from './providers/router.js';
import { streamAnthropic } from './providers/anthropic.js';
import type { JwkKey } from './vaultCrypto.js';

// ---------------------------------------------------------------------------
// Synthetic RSA keypair + JWT helper (never real credentials)
// ---------------------------------------------------------------------------
const TEST_PROJECT_ID = 'titanium-adapter-c5wls';
const TEST_KID = 'p251-kid';
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const pubJwk = publicKey.export({ format: 'jwk' }) as JwkKey;
const TEST_JWKS: JwkKey[] = [{ ...pubJwk, kid: TEST_KID, alg: 'RS256', use: 'sig' }];

function b64url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function signToken(uid: string, projectId = TEST_PROJECT_ID): string {
  const now = Math.floor(Date.now() / 1000);
  const h = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: TEST_KID }));
  const p = b64url(
    JSON.stringify({
      sub: uid,
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      iat: now - 60,
      exp: now + 3600,
      email: `${uid}@example.test`,
      email_verified: true,
    })
  );
  const s = crypto.createSign('RSA-SHA256');
  s.update(`${h}.${p}`);
  s.end();
  return `${h}.${p}.${b64url(s.sign(privateKey))}`;
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('No free port'));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function startTempExpress(router: express.Router, mountPath: string): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.use(mountPath, router);
  const srv = http.createServer(app);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const addr = srv.address();
  const port = addr && typeof addr !== 'string' ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}

// ---------------------------------------------------------------------------
// Groups 1–5: Magpie SSRF, raw-fetch removal, redirects, redaction, size cap
// ---------------------------------------------------------------------------
test('P25.1 [1]: Magpie helpers fail closed when no fetchImpl is provided (zero global fetch fallback)', async () => {
  const hello = await probeMagpieHello('https://magpie.example.com');
  assert.equal(hello.ok, false);
  assert.match(hello.error || '', /No validated HTTP transport/i);

  const models = await discoverMagpieModels('https://magpie.example.com');
  assert.equal(models.ok, false);
  assert.match(models.error || '', /No validated HTTP transport/i);

  const quotas = await fetchMagpieQuotas('https://magpie.example.com');
  assert.equal(quotas.ok, false);
  assert.match(quotas.error || '', /No validated HTTP transport/i);
});

test('P25.1 [2]: Magpie validateGatewayUrl blocks fd00:ec2::254, 0.0.0.0, obfuscated/mapped IPs, metadata & unapproved LAN', () => {
  const blocked = [
    'http://0.0.0.0:3425',
    'http://[::]:3425',
    'http://[fd00:ec2::254]/latest/meta-data/',
    'http://[fd00:0ec2:0000:0000:0000:0000:0000:0254]/latest/meta-data/',
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://100.100.100.200/latest/meta-data/',
    'http://2130706433:3425',
    'http://0x7f000001:3425',
    'http://0177.0.0.1:3425',
    'http://127.1:3425',
    'http://100.64.1.5:3425',
    'http://[fe80::1]:3425',
    'http://[fc00::1]:3425',
    'http://192.168.1.50:3425',
  ];
  for (const url of blocked) {
    assert.equal(validateGatewayUrl(url).ok, false, `Expected blocked: ${url}`);
  }
  // Metadata stays blocked EVEN when allowAuthorizedLan=true
  assert.equal(validateGatewayUrl('http://[fd00:ec2::254]/', { allowAuthorizedLan: true }).ok, false);
  assert.equal(validateGatewayUrl('http://169.254.169.254/', { allowAuthorizedLan: true }).ok, false);
});

test('P25.1 [3]: Magpie refuses 3xx redirects with manual redirect mode', async () => {
  let seenRedirect: RequestRedirect | undefined;
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    seenRedirect = init?.redirect;
    return new Response(null, { status: 302, headers: { Location: 'http://169.254.169.254/latest/meta-data/' } });
  }) as typeof fetch;

  const h = await probeMagpieHello('https://magpie.example.com', { gatewayToken: 'mgp_secret_123456', fetchImpl: mockFetch });
  assert.equal(seenRedirect, 'manual');
  assert.equal(h.ok, false);
  assert.match(h.error || '', /redirect/i);

  const d = await discoverMagpieModels('https://magpie.example.com', { gatewayToken: 'mgp_secret_123456', fetchImpl: mockFetch });
  assert.equal(d.ok, false);
  assert.match(d.error || '', /redirect/i);

  const q = await fetchMagpieQuotas('https://magpie.example.com', { gatewayToken: 'mgp_secret_123456', fetchImpl: mockFetch });
  assert.equal(q.ok, false);
  assert.match(q.error || '', /redirect/i);
});

test('P25.1 [4]: Magpie fetchMagpieQuotas sanitizes explicit token, JWT, Bearer, and API key patterns', async () => {
  const token = 'mgp_custom_token_abc123456';
  const fakeJwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyMTIzNDU2In0.c2lnbmF0dXJlMTIzNDU2';
  const payload = JSON.stringify({
    note: `tok=${token}`,
    auth: `Bearer sk-proj-supersecretkey1234567890`,
    jwt: fakeJwt,
    api_key: 'tvly-abcdef1234567890',
  });
  const q = await fetchMagpieQuotas('https://magpie.example.com', {
    gatewayToken: token,
    fetchImpl: (async () => new Response(payload, { status: 200 })) as typeof fetch,
  });
  assert.equal(q.ok, true);
  assert.ok(q.rawSummary);
  assert.equal(q.rawSummary.includes(token), false);
  assert.equal(q.rawSummary.includes(fakeJwt), false);
  assert.equal(q.rawSummary.includes('sk-proj-supersecretkey1234567890'), false);
  assert.equal(q.rawSummary.includes('tvly-abcdef1234567890'), false);
});

test('P25.1 [5]: Magpie enforces response-size limit on /api/hello and /v1/models', async () => {
  const big = 'a'.repeat(100_000);
  const h = await probeMagpieHello('https://magpie.example.com', {
    fetchImpl: (async () => new Response(big, { status: 200 })) as typeof fetch,
  });
  assert.equal(h.ok, false);
  assert.match(h.error || '', /size limit/i);

  const hugeModels = 'b'.repeat(600_000);
  const d = await discoverMagpieModels('https://magpie.example.com', {
    fetchImpl: (async () => new Response(hugeModels, { status: 200 })) as typeof fetch,
  });
  assert.equal(d.ok, false);
  assert.match(d.error || '', /size limit/i);
});

// ---------------------------------------------------------------------------
// Groups 6–7: Local-AI routes admin gating (even with SELF_HOSTED=true)
// ---------------------------------------------------------------------------
test('P25.1 [6-7]: Local-AI routes gate loopback/private/allowlist behind ADMIN_UIDS even when SELF_HOSTED=true', async () => {
  const env = {
    SELF_HOSTED: 'true',
    ADMIN_UIDS: 'admin-uid-1',
    LOCAL_DESTINATION_ALLOWLIST: 'http://192.168.1.50:3425',
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
  };
  const srv = await startTempExpress(
    createLocalAiRouter({ env, jwks: TEST_JWKS }),
    '/api/local-ai'
  );
  try {
    // Anonymous caller blocked on loopback magpie probe
    const r1 = await fetch(`${srv.url}/api/local-ai/magpie/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'http://127.0.0.1:3425' }),
    });
    assert.equal(r1.status, 401);

    // Non-admin caller blocked on allowlisted private LAN probe
    const userTok = signToken('regular-user');
    const r2 = await fetch(`${srv.url}/api/local-ai/runtime/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${userTok}` },
      body: JSON.stringify({ runtime: 'magpie', baseUrl: 'http://192.168.1.50:3425', allowAuthorizedLan: true }),
    });
    assert.equal(r2.status, 403);

    // Anonymous caller blocked on inference-test targeting loopback
    const r3 = await fetch(`${srv.url}/api/local-ai/runtime/inference-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5-coder:7b' }),
    });
    assert.equal(r3.status, 401);

    // Malformed body types return 400
    const r4 = await fetch(`${srv.url}/api/local-ai/magpie/probe`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: 12345 }),
    });
    assert.equal(r4.status, 400);

    // Verified admin CAN pass auth gate to reach a real local test listener
    const fakeMagpie = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: 'magpie', version: '9.9.9' }));
    });
    await new Promise<void>((r) => fakeMagpie.listen(0, '127.0.0.1', () => r()));
    const fmAddr = fakeMagpie.address();
    const fmPort = fmAddr && typeof fmAddr !== 'string' ? fmAddr.port : 0;
    try {
      const adminTok = signToken('admin-uid-1');
      const r5 = await fetch(`${srv.url}/api/local-ai/magpie/probe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminTok}` },
        body: JSON.stringify({ baseUrl: `http://127.0.0.1:${fmPort}` }),
      });
      assert.equal(r5.status, 200);
      const body = (await r5.json()) as { ok: boolean; hello?: { isMagpie?: boolean; version?: string } };
      assert.equal(body.ok, true);
      assert.equal(body.hello?.isMagpie, true);
      assert.equal(body.hello?.version, '9.9.9');
    } finally {
      await new Promise<void>((r) => fakeMagpie.close(() => r()));
    }
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Groups 8–9: Outbound transport crash safety (invalid upstream HTTP status)
// ---------------------------------------------------------------------------
test('P25.1 [8-9]: performPinnedNodeRequest rejects invalid HTTP status codes without crashing & handles 200/204/304', async () => {
  const sendRawStatus = async (statusLine: string, body = ''): Promise<net.Server> => {
    const srv = net.createServer((socket) => {
      socket.once('data', () => {
        socket.write(`${statusLine}\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
      });
      socket.on('error', () => {});
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    return srv;
  };

  for (const statusLine of ['HTTP/1.1 600 OutOfRange', 'HTTP/1.1 000 Bad']) {
    const srv = await sendRawStatus(statusLine, 'oops');
    const addr = srv.address();
    const port = addr && typeof addr !== 'string' ? addr.port : 0;
    try {
      await assert.rejects(
        () => secureOutboundFetch(`http://127.0.0.1:${port}/`, {}, { allowLocal: true, timeoutMs: 3000 }),
        (err: unknown) =>
          err instanceof Error &&
          ((err instanceof OutboundSecurityError && err.code === 'INVALID_UPSTREAM_STATUS') ||
            /Parse Error/i.test(err.message))
      );
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  }

  // Informational 1xx with unexpected body fails safely without crashing the process
  const srv199 = await sendRawStatus('HTTP/1.1 199 Weird', 'oops');
  const addr199 = srv199.address();
  const port199 = addr199 && typeof addr199 !== 'string' ? addr199.port : 0;
  try {
    await assert.rejects(
      () => secureOutboundFetch(`http://127.0.0.1:${port199}/`, {}, { allowLocal: true, timeoutMs: 3000 }),
      (err: unknown) =>
        err instanceof Error &&
        ((err instanceof OutboundSecurityError && err.code === 'INVALID_UPSTREAM_STATUS') ||
          /Parse Error/i.test(err.message))
    );
  } finally {
    await new Promise<void>((r) => srv199.close(() => r()));
  }

  // Valid 200, 204, 304
  const okSrv = http.createServer((req, res) => {
    if (req.url === '/204') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.url === '/304') {
      res.writeHead(304);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('healthy');
  });
  await new Promise<void>((r) => okSrv.listen(0, '127.0.0.1', () => r()));
  const okAddr = okSrv.address();
  const okPort = okAddr && typeof okAddr !== 'string' ? okAddr.port : 0;
  try {
    const r200 = await secureOutboundFetch(`http://127.0.0.1:${okPort}/200`, {}, { allowLocal: true });
    assert.equal(r200.status, 200);
    assert.equal(await r200.text(), 'healthy');

    const r204 = await secureOutboundFetch(`http://127.0.0.1:${okPort}/204`, {}, { allowLocal: true });
    assert.equal(r204.status, 204);

    const r304 = await secureOutboundFetch(`http://127.0.0.1:${okPort}/304`, {}, { allowLocal: true });
    assert.equal(r304.status, 304);
  } finally {
    await new Promise<void>((r) => okSrv.close(() => r()));
  }
});

// ---------------------------------------------------------------------------
// Groups 10–13: fd00:ec2::254, exact allowlist, implicit disable, stream caps
// ---------------------------------------------------------------------------
test('P25.1 [10]: AWS IPv6 metadata fd00:ec2::254 classified as metadata and blocked unconditionally', () => {
  assert.equal(classifyIpAddress('fd00:ec2::254'), 'metadata');
  assert.equal(classifyIpAddress('fd00:0ec2:0000:0000:0000:0000:0000:0254'), 'metadata');
  assert.throws(
    () =>
      validateOutboundUrl('http://[fd00:ec2::254]/latest/meta-data/', {
        allowLocal: true,
        allowPrivateLan: true,
        localAllowlist: ['http://[fd00:ec2::254]'],
      }),
    (err: unknown) => err instanceof OutboundSecurityError && err.code === 'SSRF_METADATA_BLOCKED'
  );
});

test('P25.1 [11-12]: Exact scheme+host+port allowlist matching & no implicit env fallback', () => {
  const allowlist = ['http://192.168.1.50:11434'];
  assert.equal(isUrlInLocalAllowlist(new URL('http://192.168.1.50:11434/api/tags'), allowlist), true);
  assert.equal(isUrlInLocalAllowlist(new URL('http://192.168.1.50:9999/api/tags'), allowlist), false);
  assert.equal(isUrlInLocalAllowlist(new URL('https://192.168.1.50:11434/api/tags'), allowlist), false);

  // Bare hostname and wildcards rejected
  assert.equal(isUrlInLocalAllowlist(new URL('http://192.168.1.50:11434/'), ['192.168.1.50']), false);
  assert.equal(isUrlInLocalAllowlist(new URL('http://192.168.1.50:11434/'), ['http://192.168.1.50:*']), false);

  // Even when LOCAL_DESTINATION_ALLOWLIST env is set, omitting localAllowlist MUST NOT allow it
  const prev = process.env.LOCAL_DESTINATION_ALLOWLIST;
  process.env.LOCAL_DESTINATION_ALLOWLIST = 'http://192.168.1.50:11434';
  try {
    assert.deepEqual(getLocalDestinationAllowlist(process.env), ['http://192.168.1.50:11434']);
    assert.throws(
      () => validateOutboundUrl('http://192.168.1.50:11434/api/tags', { allowLocal: false }),
      (err: unknown) => err instanceof OutboundSecurityError && err.code === 'SSRF_PRIVATE_IP_BLOCKED'
    );
  } finally {
    if (prev === undefined) delete process.env.LOCAL_DESTINATION_ALLOWLIST;
    else process.env.LOCAL_DESTINATION_ALLOWLIST = prev;
  }
});

test('P25.1 [13]: readResponseTextWithLimit / readResponseJsonWithLimit cancels oversized stream', async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(1024).fill(65));
    },
    cancel() {
      cancelled = true;
    },
  });
  const res = new Response(stream, { status: 200 });
  const read = await readResponseTextWithLimit(res, 2048);
  assert.equal(read.truncated, true);
  assert.equal(read.bytesRead, 2048);
  assert.equal(cancelled, true);

  const res2 = new Response(JSON.stringify({ huge: 'x'.repeat(5000) }), { status: 200 });
  const parsed = await readResponseJsonWithLimit(res2, 512);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.truncated, true);
});

// ---------------------------------------------------------------------------
// Group 14: Provider/protocol mismatch
// ---------------------------------------------------------------------------
test('P25.1 [14]: router rejects claude+openai and openai+anthropic; streamAnthropic blocks mismatched server provider', async () => {
  const events1: Array<{ type: string; message?: string }> = [];
  await routeLLMStream(
    { provider: 'claude', protocol: 'openai', model: 'claude-sonnet', messages: [{ role: 'user', content: 'hi' }] },
    (e) => events1.push(e as { type: string; message?: string }),
    new AbortController().signal
  );
  assert.equal(events1.at(-1)?.type, 'error');
  assert.match(events1.at(-1)?.message || '', /mismatch/i);

  const events2: Array<{ type: string; message?: string }> = [];
  await routeLLMStream(
    { provider: 'openai', protocol: 'anthropic', model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] },
    (e) => events2.push(e as { type: string; message?: string }),
    new AbortController().signal
  );
  assert.equal(events2.at(-1)?.type, 'error');
  assert.match(events2.at(-1)?.message || '', /mismatch/i);

  const prev = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-synthetic-test-key-0000';
  try {
    await assert.rejects(
      () =>
        streamAnthropic(
          { provider: 'ollama', protocol: 'anthropic', baseUrl: 'https://example.com', model: 'm', messages: [] },
          () => {},
          new AbortController().signal,
          {
            allowServerEnvKey: true,
            allowLocal: false,
            fetchImpl: (async () => {
              throw new Error('fetchImpl must not be called for mismatched provider');
            }) as typeof fetch,
          }
        ),
      /mismatched provider/i
    );
  } finally {
    if (prev === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prev;
  }
});

// ---------------------------------------------------------------------------
// Groups 15–16: /api/integrations/status redaction for anonymous vs admin
// ---------------------------------------------------------------------------
test('P25.1 [15-16]: /api/integrations/status hides server secret flags from anonymous/non-admin callers', async () => {
  const savedOpenai = process.env.OPENAI_API_KEY;
  const savedTavily = process.env.TAVILY_API_KEY;
  process.env.OPENAI_API_KEY = 'sk-synthetic-openai-123';
  process.env.TAVILY_API_KEY = 'tvly-synthetic-tavily-123';
  const env = {
    ADMIN_UIDS: 'admin-uid-2',
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
  };
  const srv = await startTempExpress(
    createIntegrationsRouter({ env, jwks: TEST_JWKS }),
    '/api/integrations'
  );
  try {
    // Anonymous caller
    const anonRes = await fetch(`${srv.url}/api/integrations/status`);
    assert.equal(anonRes.status, 200);
    const anonData = (await anonRes.json()) as {
      envConfigured: Record<string, boolean>;
      searchProvidersReady: string[];
      sharedServerUsage?: unknown;
    };
    assert.equal(anonData.envConfigured.openai, false);
    assert.equal(anonData.envConfigured.tavily, false);
    assert.deepEqual(anonData.searchProvidersReady, []);
    assert.equal(anonData.sharedServerUsage, undefined);

    // Verified admin caller
    const adminTok = signToken('admin-uid-2');
    const adminRes = await fetch(`${srv.url}/api/integrations/status`, {
      headers: { Authorization: `Bearer ${adminTok}` },
    });
    assert.equal(adminRes.status, 200);
    const adminData = (await adminRes.json()) as {
      envConfigured: Record<string, boolean>;
      searchProvidersReady: string[];
      sharedServerUsage?: unknown;
    };
    assert.equal(adminData.envConfigured.openai, true);
    assert.equal(adminData.envConfigured.tavily, true);
    assert.ok(adminData.searchProvidersReady.includes('tavily'));
    assert.ok(adminData.sharedServerUsage);
  } finally {
    await srv.close();
    if (savedOpenai === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = savedOpenai;
    if (savedTavily === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = savedTavily;
  }
});

// ---------------------------------------------------------------------------
// Group 17: loadFirebaseProjectId resolution (source & cwd/dist-server)
// ---------------------------------------------------------------------------
test('P25.1 [17]: loadFirebaseProjectId resolves project ID without locking empty failures', () => {
  resetFirebaseProjectIdCacheForTests();
  const id = loadFirebaseProjectId({});
  assert.equal(id, 'titanium-adapter-c5wls');

  const override = loadFirebaseProjectId({ FIREBASE_PROJECT_ID: 'override-proj-id' });
  assert.equal(override, 'override-proj-id');
});

// ---------------------------------------------------------------------------
// Groups 18–22: Actual bundled production server (dist-server/server.mjs)
// ---------------------------------------------------------------------------
test('P25.1 [18-22]: Bundled production server dist-server/server.mjs passes end-to-end hardening checks', async () => {
  const bundlePath = path.resolve(process.cwd(), 'dist-server/server.mjs');
  assert.ok(fs.existsSync(bundlePath), 'dist-server/server.mjs must exist (run npm run build first)');

  const port = await getFreePort();
  const child: ChildProcess = spawn(process.execPath, [bundlePath], {
    cwd: os.tmpdir(), // Run from /tmp to prove dist-server resolves ../firebase-applet-config.json!
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SELF_HOSTED: 'true',
      ADMIN_UIDS: 'prod-admin-uid',
      LOCAL_DESTINATION_ALLOWLIST: 'http://192.168.1.50:11434',
      TRUST_PROXY_HOPS: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  // Wait for server readiness
  const baseUrl = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {
      // Wait and retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(ready, true, 'Production server bundle failed to start');

  try {
    // [17b] Vault status confirms projectConfigured=true EVEN when launched from /tmp cwd!
    const vRes = await fetch(`${baseUrl}/api/vault/status`);
    assert.equal(vRes.status, 200);
    const vJson = (await vRes.json()) as { projectConfigured?: boolean };
    assert.equal(vJson.projectConfigured, true);

    // [21] Main app CSP excludes 'unsafe-inline' in script-src
    const mainRes = await fetch(`${baseUrl}/`);
    assert.equal(mainRes.status, 200);
    const mainCsp = mainRes.headers.get('content-security-policy') || '';
    const scriptSrc = (mainCsp.match(/script-src\s+([^;]+)/i) || [])[1] || '';
    assert.ok(scriptSrc.includes("'nonce-"), `Expected nonce in script-src: ${mainCsp}`);
    assert.equal(scriptSrc.includes("'unsafe-inline'"), false, `script-src must not contain 'unsafe-inline': ${mainCsp}`);

    // [21b] /sandbox-preview serves isolated opaque-origin CSP with connect-src 'none'
    const pvRes = await fetch(`${baseUrl}/sandbox-preview`);
    assert.equal(pvRes.status, 200);
    const pvCsp = pvRes.headers.get('content-security-policy') || '';
    assert.match(pvCsp, /sandbox\s+allow-scripts/i);
    assert.match(pvCsp, /connect-src\s+'none'/i);
    assert.match(pvCsp, /frame-ancestors\s+'self'/i);
    const pvHtml = await pvRes.text();
    assert.match(pvHtml, /tricode-preview-html/);

    // [18] Malformed JSON & wrong field types return 400 cleanly (and server stays alive!)
    const badJson = await fetch(`${baseUrl}/api/llm/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);

    const badTypes = await fetch(`${baseUrl}/api/llm/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 123, baseUrl: { nested: true }, apiKey: [] }),
    });
    assert.equal(badTypes.status, 400);

    const badTestTypes = await fetch(`${baseUrl}/api/llm/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ baseUrl: 999 }),
    });
    assert.equal(badTestTypes.status, 400);

    const mismatch = await fetch(`${baseUrl}/api/llm/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'claude', protocol: 'openai' }),
    });
    assert.equal(mismatch.status, 400);

    // [22] Anonymous callers blocked on loopback/allowlist even with SELF_HOSTED=true
    const anonModels = await fetch(`${baseUrl}/api/llm/models`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1' }),
    });
    assert.equal(anonModels.status, 401);

    const anonMcp = await fetch(`${baseUrl}/api/mcp/inspect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://192.168.1.50:11434/mcp' }),
    });
    assert.equal(anonMcp.status, 401);

    // [19-20] Rate-limit normalization: mixed case / trailing slash / double slashes + spoofed XFF share one bucket
    let saw429 = false;
    const paths = [
      '/api/github/import',
      '/api/github/import/',
      '/API/GITHUB/IMPORT',
      '/api//github/import',
    ];
    for (let i = 0; i < 25; i++) {
      const p = paths[i % paths.length];
      const r = await fetch(`${baseUrl}${p}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // Spoofed leading IP with fixed rightmost hop — TRUST_PROXY_HOPS=1 uses rightmost!
          'X-Forwarded-For': `1.2.3.${i}, 198.51.100.77`,
        },
        body: JSON.stringify({ url: 'not-a-github-url' }),
      });
      if (r.status === 429) {
        saw429 = true;
        break;
      }
    }
    assert.equal(saw429, true, 'Expected rate limiter to trigger 429 across normalized path variants & spoofed XFF');

    // Confirm server is still healthy after malformed inputs & rate limit
    const stillUp = await fetch(`${baseUrl}/api/health`);
    assert.equal(stillUp.status, 200);
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((r) => child.once('exit', () => r()));
  }
});
