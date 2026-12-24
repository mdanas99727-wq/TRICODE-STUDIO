/**
 * Phase 25.2 — Final Security Cleanup & Regression Hardening Test Suite.
 *
 * Covers:
 *   1. Main application CSP `frame-ancestors` defaults to `'self'` and allows exact trusted origins
 *   2. Wildcard, malformed, credentialed, path/query/hash, and unsafe-scheme embedding origins rejected
 *   3. Main production `script-src` still contains nonce and NO `'unsafe-inline'`
 *   4. `/sandbox-preview` preserves isolated opaque-origin CSP (`sandbox allow-scripts`, `connect-src 'none'`, `frame-ancestors 'self'`)
 *   5. Anonymous and non-admin callers cannot access detailed server-host `/api/local-ai/hardware` (and unset ADMIN_UIDS fails closed)
 *   6. Verified administrators retain `/api/local-ai/hardware` inspection with explicit `source: 'server_host'`
 *   7. Local Companion Bridge hardware detection helper produces explicit `source: 'companion_bridge'` and drives model fit
 *   8. Public `/api/health` returns minimal liveness only — zero private provider config, deployment mode, or internal URLs
 *   9. Authorized `/api/integrations/status` retains server flags while anonymous/non-admin callers receive redacted status
 *  10. `/api/desktop/capabilities` hides host RAM metrics from anonymous/non-admin callers while returning them to verified admins
 *
 * Uses synthetic RSA keys, synthetic JWTs, mocked/ephemeral local servers only.
 * Zero real credentials, zero external network calls.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

import {
  buildFrameAncestorsDirective,
  buildProductionCspHeader,
  generateCspNonce,
  parseFrameAncestorsAllowlist,
} from './security/csp.js';
import { createLocalAiRouter } from './localAiRoutes.js';
import { createDesktopRouter } from './desktopRoutes.js';
import { createIntegrationsRouter } from './integrationsRoutes.js';
import {
  buildHardwareProfileFromBridgeResources,
  evaluateModelHardwareFit,
  OPEN_SOURCE_MODEL_CATALOG,
} from '../src/lib/localAi/openSourceCatalog.js';
import type { JwkKey } from './vaultCrypto.js';

// ---------------------------------------------------------------------------
// Synthetic RSA keypair + JWT signer (never real credentials)
// ---------------------------------------------------------------------------
const TEST_PROJECT_ID = 'phase25-2-synthetic-project';
const TEST_KID = 'phase25-2-kid-1';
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

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Could not bind free port'));
        return;
      }
      const p = addr.port;
      srv.close(() => resolve(p));
    });
  });
}

async function startEphemeralApp(configure: (app: express.Express) => void): Promise<{
  url: string;
  close: () => Promise<void>;
}> {
  const app = express();
  app.use(express.json());
  configure(app);
  const srv = app.listen(0, '127.0.0.1');
  await new Promise<void>((r) => srv.once('listening', r));
  const addr = srv.address();
  assert.ok(addr && typeof addr === 'object');
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}

// ---------------------------------------------------------------------------
// Tests 1–3: Main App CSP `frame-ancestors` & strict nonce `script-src`
// ---------------------------------------------------------------------------
test('P25.2 [1-3]: Main CSP sets frame-ancestors self by default, allows exact origins only, keeps strict nonce script-src', () => {
  const nonce = generateCspNonce();

  // Default: frame-ancestors 'self'
  assert.equal(buildFrameAncestorsDirective({}), "frame-ancestors 'self'");
  const defaultCsp = buildProductionCspHeader(nonce, {});
  assert.match(defaultCsp, /;\s*frame-ancestors 'self'(;|$)/);

  // script-src keeps nonce and excludes 'unsafe-inline'
  const scriptSrc = defaultCsp.split(';').map((s) => s.trim()).find((d) => d.startsWith('script-src')) || '';
  assert.ok(scriptSrc.includes(`'nonce-${nonce}'`));
  assert.equal(scriptSrc.includes("'unsafe-inline'"), false);

  // Firebase Auth frame-src stays intact
  const frameSrc = defaultCsp.split(';').map((s) => s.trim()).find((d) => d.startsWith('frame-src')) || '';
  assert.ok(frameSrc.includes('https://accounts.google.com'));
  assert.ok(frameSrc.includes('https://*.firebaseapp.com'));

  // Exact valid origins (including uppercase normalization, trailing slash normalized by URL.origin, deduplication)
  const validEnv = {
    ALLOWED_FRAME_ANCESTORS:
      'https://portal.example.com, https://PORTAL.example.com/, https://embed.example.com:8443, http://localhost:4173',
  };
  assert.deepEqual(parseFrameAncestorsAllowlist(validEnv), [
    'https://portal.example.com',
    'https://embed.example.com:8443',
    'http://localhost:4173',
  ]);
  const configuredCsp = buildProductionCspHeader(nonce, validEnv);
  assert.ok(
    configuredCsp.includes(
      "frame-ancestors 'self' https://portal.example.com https://embed.example.com:8443 http://localhost:4173"
    )
  );

  // Reject wildcards, malformed URLs, credentials, paths, queries, hashes, CSP injection, and unsafe schemes
  const rejected = [
    '*',
    'https://*.example.com',
    'http://*',
    'not-a-url',
    'portal.example.com',
    'https://user:pass@evil.example.com',
    'https://user@evil.example.com',
    'https://evil.example.com/subpath',
    'https://evil.example.com?x=1',
    'https://evil.example.com#frag',
    'javascript:alert(1)',
    'data:text/html,hi',
    'file:///etc/passwd',
    'ftp://files.example.com',
    'wss://ws.example.com',
    "https://evil.example.com; script-src 'unsafe-inline'",
    "https://a.example.com 'unsafe-inline'",
  ];
  assert.deepEqual(parseFrameAncestorsAllowlist({ ALLOWED_FRAME_ANCESTORS: rejected.join(',') }), []);
  assert.equal(
    buildFrameAncestorsDirective({ ALLOWED_FRAME_ANCESTORS: rejected.join(',') }),
    "frame-ancestors 'self'"
  );
});

// ---------------------------------------------------------------------------
// Tests 5–6: `/api/local-ai/hardware` admin authorization & explicit source
// ---------------------------------------------------------------------------
test('P25.2 [5-6]: /api/local-ai/hardware blocks anonymous/non-admin callers and returns explicit server_host source to admins', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const adminJwt = signSyntheticIdToken({ uid: 'hw-admin-uid', emailVerified: true, nowSec });
  const userJwt = signSyntheticIdToken({ uid: 'hw-user-uid', emailVerified: true, nowSec });

  const srv = await startEphemeralApp((app) => {
    app.use(
      '/api/local-ai',
      createLocalAiRouter({
        jwks: TEST_JWKS,
        nowSec,
        env: { ADMIN_UIDS: 'hw-admin-uid', FIREBASE_PROJECT_ID: TEST_PROJECT_ID },
      })
    );
  });

  const unsetSrv = await startEphemeralApp((app) => {
    app.use(
      '/api/local-ai',
      createLocalAiRouter({
        jwks: TEST_JWKS,
        nowSec,
        env: { FIREBASE_PROJECT_ID: TEST_PROJECT_ID },
      })
    );
  });

  try {
    // Anonymous rejected 401 (no host specs leaked)
    const anonRes = await fetch(`${srv.url}/api/local-ai/hardware`);
    assert.equal(anonRes.status, 401);
    const anonBody = (await anonRes.json()) as Record<string, unknown>;
    assert.equal(anonBody.hardware, undefined);

    // Verified non-admin rejected 403
    const userRes = await fetch(`${srv.url}/api/local-ai/hardware`, {
      headers: { Authorization: `Bearer ${userJwt}` },
    });
    assert.equal(userRes.status, 403);
    const userBody = (await userRes.json()) as Record<string, unknown>;
    assert.equal(userBody.hardware, undefined);

    // Unset ADMIN_UIDS fails closed 403 even for valid signed-in user
    const unsetRes = await fetch(`${unsetSrv.url}/api/local-ai/hardware`, {
      headers: { Authorization: `Bearer ${adminJwt}` },
    });
    assert.equal(unsetRes.status, 403);

    // Verified admin succeeds with explicit source: 'server_host'
    const adminRes = await fetch(`${srv.url}/api/local-ai/hardware`, {
      headers: { Authorization: `Bearer ${adminJwt}` },
    });
    assert.equal(adminRes.status, 200);
    const adminBody = (await adminRes.json()) as {
      ok: boolean;
      source?: string;
      hardware?: { source?: string; cpuCores?: number; totalRamGb?: number };
    };
    assert.equal(adminBody.ok, true);
    assert.equal(adminBody.source, 'server_host');
    assert.equal(adminBody.hardware?.source, 'server_host');
    assert.ok((adminBody.hardware?.cpuCores || 0) >= 1);
    assert.ok((adminBody.hardware?.totalRamGb || 0) > 0);
  } finally {
    await Promise.all([srv.close(), unsetSrv.close()]);
  }
});

// ---------------------------------------------------------------------------
// Test 7: Local Companion Bridge hardware detection helper stays functional
// ---------------------------------------------------------------------------
test('P25.2 [7]: Companion Bridge /resources converts to explicit companion_bridge HardwareProfile for model fit', () => {
  const hw = buildHardwareProfileFromBridgeResources({
    os: 'win32',
    arch: 'x64',
    cpuCount: 16,
    cpuModel: 'Synthetic Windows Desktop CPU',
    totalMemoryMb: 32768,
    freeMemoryMb: 20480,
    diskFreeMb: 120 * 1024,
    collectedAt: 1_800_000_000_000,
  });

  assert.equal(hw.source, 'companion_bridge');
  assert.equal(hw.platform, 'win32');
  assert.equal(hw.arch, 'x64');
  assert.equal(hw.cpuCores, 16);
  assert.equal(hw.totalRamGb, 32);
  assert.equal(hw.freeRamGb, 20);
  assert.equal(hw.diskFreeGb, 120);
  assert.equal(hw.recommendedMaxConcurrentLargeModels, 2);
  assert.ok(hw.supportedBackends.includes('companion_bridge'));

  const firstModel = OPEN_SOURCE_MODEL_CATALOG[0];
  assert.ok(firstModel);
  const fit = evaluateModelHardwareFit(firstModel, hw);
  assert.equal(fit.diskOk, true);
  assert.equal(fit.fit, 'recommended');
});

// ---------------------------------------------------------------------------
// Test 9: Authorized /api/integrations/status retains admin server flags
// ---------------------------------------------------------------------------
test('P25.2 [9]: /api/integrations/status exposes server flags to verified admin and redacts for anonymous/non-admin', async () => {
  const prevTavily = process.env.TAVILY_API_KEY;
  process.env.TAVILY_API_KEY = 'tvly-synthetic-p25-2-check';
  const nowSec = Math.floor(Date.now() / 1000);
  const adminJwt = signSyntheticIdToken({ uid: 'int-admin-uid', emailVerified: true, nowSec });
  const userJwt = signSyntheticIdToken({ uid: 'int-user-uid', emailVerified: true, nowSec });

  const srv = await startEphemeralApp((app) => {
    app.use(
      '/api/integrations',
      createIntegrationsRouter({
        jwks: TEST_JWKS,
        nowSec,
        env: { ADMIN_UIDS: 'int-admin-uid', FIREBASE_PROJECT_ID: TEST_PROJECT_ID },
      })
    );
  });

  try {
    const anonRes = await fetch(`${srv.url}/api/integrations/status`);
    assert.equal(anonRes.status, 200);
    const anonJson = (await anonRes.json()) as {
      envConfigured: Record<string, boolean>;
      searchProvidersReady: string[];
      sharedServerUsage?: unknown;
    };
    assert.equal(anonJson.envConfigured.tavily, false);
    assert.ok(Object.values(anonJson.envConfigured).every((v) => v === false));
    assert.deepEqual(anonJson.searchProvidersReady, []);
    assert.equal(anonJson.sharedServerUsage, undefined);

    const userRes = await fetch(`${srv.url}/api/integrations/status`, {
      headers: { Authorization: `Bearer ${userJwt}` },
    });
    assert.equal(userRes.status, 200);
    const userJson = (await userRes.json()) as {
      envConfigured: Record<string, boolean>;
      searchProvidersReady: string[];
      sharedServerUsage?: unknown;
    };
    assert.equal(userJson.envConfigured.tavily, false);
    assert.ok(Object.values(userJson.envConfigured).every((v) => v === false));
    assert.deepEqual(userJson.searchProvidersReady, []);
    assert.equal(userJson.sharedServerUsage, undefined);

    const adminRes = await fetch(`${srv.url}/api/integrations/status`, {
      headers: { Authorization: `Bearer ${adminJwt}` },
    });
    assert.equal(adminRes.status, 200);
    const adminJson = (await adminRes.json()) as {
      envConfigured?: { tavily?: boolean };
      searchProvidersReady?: string[];
      sharedServerUsage?: unknown;
    };
    assert.equal(adminJson.envConfigured?.tavily, true);
    assert.ok(adminJson.searchProvidersReady?.includes('tavily'));
    assert.ok(adminJson.sharedServerUsage);
  } finally {
    await srv.close();
    if (prevTavily === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = prevTavily;
  }
});

// ---------------------------------------------------------------------------
// Test 10: /api/desktop/capabilities hides RAM metrics from non-admin callers
// ---------------------------------------------------------------------------
test('P25.2 [10]: /api/desktop/capabilities omits server RAM from anonymous/non-admin callers and includes it for admins', async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const adminJwt = signSyntheticIdToken({ uid: 'desk-admin-uid', emailVerified: true, nowSec });
  const userJwt = signSyntheticIdToken({ uid: 'desk-user-uid', emailVerified: true, nowSec });

  const srv = await startEphemeralApp((app) => {
    app.use(
      '/api/desktop',
      createDesktopRouter({
        jwks: TEST_JWKS,
        nowSec,
        env: { ADMIN_UIDS: 'desk-admin-uid', FIREBASE_PROJECT_ID: TEST_PROJECT_ID },
      })
    );
  });

  try {
    const anonRes = await fetch(`${srv.url}/api/desktop/capabilities`);
    assert.equal(anonRes.status, 200);
    const anonJson = (await anonRes.json()) as { serverHost: Record<string, unknown> };
    assert.equal(anonJson.serverHost.totalRamGb, undefined);
    assert.equal(anonJson.serverHost.freeRamGb, undefined);

    const userRes = await fetch(`${srv.url}/api/desktop/capabilities`, {
      headers: { Authorization: `Bearer ${userJwt}` },
    });
    assert.equal(userRes.status, 200);
    const userJson = (await userRes.json()) as { serverHost: Record<string, unknown> };
    assert.equal(userJson.serverHost.totalRamGb, undefined);
    assert.equal(userJson.serverHost.freeRamGb, undefined);

    const adminRes = await fetch(`${srv.url}/api/desktop/capabilities`, {
      headers: { Authorization: `Bearer ${adminJwt}` },
    });
    assert.equal(adminRes.status, 200);
    const adminJson = (await adminRes.json()) as { serverHost: { totalRamGb?: number; freeRamGb?: number } };
    assert.ok(typeof adminJson.serverHost.totalRamGb === 'number' && adminJson.serverHost.totalRamGb > 0);
    assert.ok(typeof adminJson.serverHost.freeRamGb === 'number' && adminJson.serverHost.freeRamGb >= 0);
  } finally {
    await srv.close();
  }
});

// ---------------------------------------------------------------------------
// Tests 1, 3, 4, 8: Bundled production server header & /api/health verification
// ---------------------------------------------------------------------------
test('P25.2 [1,3,4,8]: Production bundle serves frame-ancestors, keeps isolated /sandbox-preview, and minimizes /api/health', async () => {
  const port = await getFreePort();
  const serverEntry = path.resolve(process.cwd(), 'dist-server/server.mjs');
  const child = spawn(process.execPath, [serverEntry], {
    cwd: os.tmpdir(),
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(port),
      SELF_HOSTED: 'true',
      OPENAI_API_KEY: 'sk-synthetic-never-disclose',
      ANTHROPIC_API_KEY: 'sk-ant-synthetic-never-disclose',
      FREELLMAPI_API_KEY: 'freellmapi-synthetic-never-disclose',
      ALLOWED_FRAME_ANCESTORS: 'https://trusted-host.example.com, https://*.evil.example.com, javascript:alert(1)',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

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
    // [8] /api/health returns minimal liveness only (even with synthetic provider keys & SELF_HOSTED=true)
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    assert.match(healthRes.headers.get('cache-control') || '', /no-store/i);
    const healthJson = (await healthRes.json()) as Record<string, unknown>;
    assert.equal(healthJson.selfHosted, undefined);
    assert.equal(healthJson.providers, undefined);
    assert.equal(healthJson.models, undefined);
    assert.deepEqual(healthJson, { ok: true, status: 'ok' });

    // [1,3] Main app CSP includes exact validated frame-ancestors only + nonce script-src without unsafe-inline
    const mainRes = await fetch(`${baseUrl}/`);
    assert.equal(mainRes.status, 200);
    const mainCsp = mainRes.headers.get('content-security-policy') || '';
    const scriptSrc = mainCsp.split(';').map((s) => s.trim()).find((d) => d.startsWith('script-src')) || '';
    assert.ok(scriptSrc.includes("'nonce-"));
    assert.equal(scriptSrc.includes("'unsafe-inline'"), false);
    assert.ok(mainCsp.includes("frame-ancestors 'self' https://trusted-host.example.com"));
    assert.equal(mainCsp.includes('evil.example.com'), false);
    assert.equal(mainCsp.includes('javascript:'), false);

    // [4] /sandbox-preview stays isolated to opaque origin and frame-ancestors 'self' ONLY
    const pvRes = await fetch(`${baseUrl}/sandbox-preview`);
    assert.equal(pvRes.status, 200);
    const pvCsp = pvRes.headers.get('content-security-policy') || '';
    assert.match(pvCsp, /sandbox\s+allow-scripts/i);
    assert.match(pvCsp, /connect-src\s+'none'/i);
    assert.match(pvCsp, /frame-ancestors\s+'self'(;|$)/i);
    assert.equal(pvCsp.includes('trusted-host.example.com'), false);

    // [5] Production bundle /api/local-ai/hardware rejects anonymous callers
    const hwRes = await fetch(`${baseUrl}/api/local-ai/hardware`);
    assert.equal(hwRes.status, 401);
  } finally {
    child.kill('SIGTERM');
    await new Promise<void>((r) => child.once('exit', () => r()));
  }
});
