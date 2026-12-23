import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  decryptVaultEnvelope,
  encryptVaultEnvelope,
  getActiveMasterKey,
  getVaultMasterKeyStatus,
  maskSecretValue,
  parseVaultMasterKey,
  summarizeSecretPayloadPreview,
  VaultConfigurationError,
  verifyFirebaseIdToken,
  type JwkKey,
} from './vaultCrypto.js';
import {
  decryptWithPassphrase,
  encryptWithPassphrase,
  maskApiKeyPreview,
} from '../src/lib/crypto.js';
import {
  isDeviceLocalPath,
  sanitizeExtensionsForCloudSync,
  sanitizeProvidersForCloudSync,
  sanitizeRouterSettingsForCloudSync,
  sanitizeWorkspaceForCloudSync,
} from '../src/lib/sync/deviceIdentity.js';
import {
  mergeAiRoutersUnion,
  mergeExtensionsFromCloud,
  mergeGeminiPoolsUnion,
  mergeMemoriesUnion,
  mergePromptsUnion,
} from '../src/lib/sync/conflictResolver.js';
import {
  buildMigrationSummary,
  canSafelyClearLocalSecretBackup,
} from '../src/lib/sync/migrationEngine.js';
import { createEmptyExtensionState } from '../src/lib/extensions/extensionStore.js';
import { createDefaultAiRouter } from '../src/lib/aiRouter.js';
import { DEFAULT_GEMINI_POOL } from '../src/lib/geminiKeyPool.js';
import type { MemoryEntry, PromptTemplate, WorkspaceProject } from '../src/shared/types.js';

function signSyntheticJwt(params: {
  privateKey: crypto.KeyObject;
  kid: string;
  header?: Record<string, unknown>;
  payload: Record<string, unknown>;
}): string {
  const b64u = (buf: Buffer | string) =>
    Buffer.from(buf)
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  const h = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: params.kid, ...(params.header || {}) }));
  const p = b64u(JSON.stringify(params.payload));
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${h}.${p}`);
  signer.end();
  const sig = b64u(signer.sign(params.privateKey));
  return `${h}.${p}.${sig}`;
}

describe('Phase 9 — Secure Key Vault envelope encryption & isolation', () => {
  const masterKey = crypto.randomBytes(32);

  it('encrypts and decrypts payload with unique IV/DEK per record', () => {
    const plaintext = JSON.stringify({ gemini: 'AIzaSyTestKey1234567890', openrouter: 'sk-or-v1-secret9999' });
    const env1 = encryptVaultEnvelope({ uid: 'user_alpha', secretId: 'byok', plaintext, masterKey });
    const env2 = encryptVaultEnvelope({ uid: 'user_alpha', secretId: 'byok', plaintext, masterKey });

    assert.equal(env1.encryptionMode, 'server-envelope-v1');
    assert.notEqual(env1.iv, env2.iv);
    assert.notEqual(env1.wrappedDek, env2.wrappedDek);
    assert.notEqual(env1.ciphertext, env2.ciphertext);
    assert.ok(!env1.ciphertext.includes('AIzaSyTestKey'));
    assert.ok(!env1.maskedPreview.includes('AIzaSyTestKey'));

    const decrypted = decryptVaultEnvelope({ uid: 'user_alpha', secretId: 'byok', record: env1, masterKey });
    assert.equal(decrypted, plaintext);
  });

  it('strictly blocks cross-account decryption and AAD/ciphertext tampering', () => {
    const env = encryptVaultEnvelope({
      uid: 'account_A',
      secretId: 'byok',
      plaintext: '{"gemini":"AIza_A_SECRET"}',
      masterKey,
    });

    // Different UID rejected by owner check
    assert.throws(() =>
      decryptVaultEnvelope({ uid: 'account_B', secretId: 'byok', record: env, masterKey })
    );

    // Even if attacker forges ownerId field, HKDF KEK + AAD rejects decryption!
    assert.throws(() =>
      decryptVaultEnvelope({
        uid: 'account_B',
        secretId: 'byok',
        record: { ...env, ownerId: 'account_B' },
        masterKey,
      })
    );

    // Swapping secretId fails AAD
    assert.throws(() =>
      decryptVaultEnvelope({ uid: 'account_A', secretId: 'other_id', record: env, masterKey })
    );

    // Tampering ciphertext fails AES-GCM auth tag
    const flipped = Buffer.from(env.ciphertext, 'base64');
    flipped[0] ^= 0xff;
    assert.throws(() =>
      decryptVaultEnvelope({
        uid: 'account_A',
        secretId: 'byok',
        record: { ...env, ciphertext: flipped.toString('base64') },
        masterKey,
      })
    );
  });

  it('masks API keys safely without exposing secrets', () => {
    assert.equal(maskSecretValue('sk-or-v1-1234567890abcdef'), 'sk-••••cdef');
    assert.equal(maskApiKeyPreview('AIzaSyD1234567890WXYZ'), 'AIza••••WXYZ');
    assert.equal(maskSecretValue('short'), '••••');
    const summary = summarizeSecretPayloadPreview(JSON.stringify({ gemini: 'AIzaSecretValue1234' }));
    assert.ok(!summary.includes('AIzaSecretValue'));
    assert.ok(summary.includes('1 section'));
  });

  it('reports vault master key status truthfully without secrets', () => {
    const status = getVaultMasterKeyStatus();
    assert.equal(status.encryptionMode, 'server-envelope-v1');
    assert.equal(typeof status.persistentMasterKey, 'boolean');
    assert.equal(status.configured, status.persistentMasterKey);
  });

  it('accepts strict 64-character hex (lower & upper) and canonical 32-byte Base64 without altering key bytes', () => {
    const rawBytes = crypto.randomBytes(32);
    const hexLower = rawBytes.toString('hex');
    const hexUpper = hexLower.toUpperCase();
    const b64 = rawBytes.toString('base64');

    const pLower = parseVaultMasterKey(hexLower);
    assert.equal(pLower.encoding, 'hex');
    assert.equal(pLower.key.length, 32);
    assert.deepEqual(pLower.key, rawBytes);

    const pUpper = parseVaultMasterKey(hexUpper);
    assert.equal(pUpper.encoding, 'hex');
    assert.deepEqual(pUpper.key, rawBytes);

    const pB64 = parseVaultMasterKey(b64);
    assert.equal(pB64.encoding, 'base64');
    assert.equal(pB64.key.length, 32);
    assert.deepEqual(pB64.key, rawBytes);

    // Existing envelope encrypted with Buffer bytes decrypts identically with hex-parsed key
    const env = encryptVaultEnvelope({
      uid: 'uid_compat_1',
      secretId: 'byok',
      plaintext: '{"gemini":"AIza_COMPAT_TEST"}',
      masterKey: rawBytes,
    });
    const decrypted = decryptVaultEnvelope({
      uid: 'uid_compat_1',
      secretId: 'byok',
      record: env,
      masterKey: pLower.key,
    });
    assert.equal(decrypted, '{"gemini":"AIza_COMPAT_TEST"}');
  });

  it('fails closed with explicit VaultConfigurationError on missing or invalid VAULT_MASTER_KEY (no ephemeral key, no secret echo)', () => {
    const prev = process.env.VAULT_MASTER_KEY;
    try {
      delete process.env.VAULT_MASTER_KEY;
      assert.throws(
        () => getActiveMasterKey(),
        (err: unknown) => err instanceof VaultConfigurationError && err.code === 'VAULT_MASTER_KEY_MISSING' && err.status === 503
      );
      const missingStatus = getVaultMasterKeyStatus();
      assert.equal(missingStatus.configured, false);
      assert.equal(missingStatus.errorCode, 'VAULT_MASTER_KEY_MISSING');

      const badValues = [
        'a'.repeat(63), // too short hex
        'a'.repeat(65), // too long hex
        'g'.repeat(64), // non-hex 64 chars
        'a'.repeat(32), // only 16 bytes hex
        'not-a-valid-32-byte-secret-value-at-all', // arbitrary passphrase typo
        Buffer.alloc(31, 1).toString('base64'), // 31-byte base64
      ];
      for (const bad of badValues) {
        process.env.VAULT_MASTER_KEY = bad;
        assert.throws(
          () => getActiveMasterKey(),
          (err: unknown) => {
            if (!(err instanceof VaultConfigurationError)) return false;
            return err.code === 'VAULT_MASTER_KEY_INVALID' && err.status === 503 && !err.message.includes(bad);
          }
        );
      }
    } finally {
      if (prev === undefined) delete process.env.VAULT_MASTER_KEY;
      else process.env.VAULT_MASTER_KEY = prev;
    }
  });
});

describe('Phase 9 — Firebase ID token RS256 verification (zero IAM)', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = { ...(publicKey.export({ format: 'jwk' }) as JwkKey), kid: 'test-kid-1', alg: 'RS256', use: 'sig' };
  const projectId = 'tricode-test-proj';
  const nowSec = Math.floor(Date.now() / 1000);

  it('accepts valid verified Firebase ID token', async () => {
    const token = signSyntheticJwt({
      privateKey,
      kid: 'test-kid-1',
      payload: {
        iss: `https://securetoken.google.com/${projectId}`,
        aud: projectId,
        sub: 'uid_verified_1',
        email: 'user@example.com',
        email_verified: true,
        iat: nowSec - 10,
        exp: nowSec + 3600,
      },
    });
    const verified = await verifyFirebaseIdToken(token, projectId, { jwks: [jwk], nowSec });
    assert.equal(verified.uid, 'uid_verified_1');
    assert.equal(verified.emailVerified, true);
  });

  it('rejects expired, wrong-audience, wrong-issuer, unverified, and tampered tokens', async () => {
    const basePayload = {
      iss: `https://securetoken.google.com/${projectId}`,
      aud: projectId,
      sub: 'uid_1',
      email_verified: true,
      iat: nowSec - 60,
      exp: nowSec + 600,
    };

    const expired = signSyntheticJwt({ privateKey, kid: 'test-kid-1', payload: { ...basePayload, exp: nowSec - 1 } });
    await assert.rejects(() => verifyFirebaseIdToken(expired, projectId, { jwks: [jwk], nowSec }));

    const wrongAud = signSyntheticJwt({ privateKey, kid: 'test-kid-1', payload: { ...basePayload, aud: 'other-proj' } });
    await assert.rejects(() => verifyFirebaseIdToken(wrongAud, projectId, { jwks: [jwk], nowSec }));

    const wrongIss = signSyntheticJwt({ privateKey, kid: 'test-kid-1', payload: { ...basePayload, iss: 'https://evil.example' } });
    await assert.rejects(() => verifyFirebaseIdToken(wrongIss, projectId, { jwks: [jwk], nowSec }));

    const unverified = signSyntheticJwt({ privateKey, kid: 'test-kid-1', payload: { ...basePayload, email_verified: false } });
    await assert.rejects(() => verifyFirebaseIdToken(unverified, projectId, { jwks: [jwk], nowSec }));

    const algNone = signSyntheticJwt({ privateKey, kid: 'test-kid-1', header: { alg: 'none' }, payload: basePayload });
    await assert.rejects(() => verifyFirebaseIdToken(algNone, projectId, { jwks: [jwk], nowSec }));
  });
});

describe('Phase 9 — Client zero-knowledge passphrase encryption (multi-device)', () => {
  it('decrypts on a simulated separate device and rejects wrong passphrase/UID', async () => {
    const secret = JSON.stringify({ groq: 'gsk_test_multi_device_123456' });
    const enc = await encryptWithPassphrase({
      plaintext: secret,
      passphrase: 'correct-horse-battery',
      uid: 'uid_owner_99',
      secretId: 'byok',
    });
    assert.equal(enc.encryptionMode, 'client-passphrase-v1');

    const ok = await decryptWithPassphrase({
      ...enc,
      passphrase: 'correct-horse-battery',
      uid: 'uid_owner_99',
      secretId: 'byok',
    });
    assert.equal(ok, secret);

    const wrongPass = await decryptWithPassphrase({
      ...enc,
      passphrase: 'wrong-passphrase',
      uid: 'uid_owner_99',
      secretId: 'byok',
    });
    assert.equal(wrongPass, null);

    const wrongUid = await decryptWithPassphrase({
      ...enc,
      passphrase: 'correct-horse-battery',
      uid: 'uid_other_account',
      secretId: 'byok',
    });
    assert.equal(wrongUid, null);
  });
});

describe('Phase 9 — Device vs Account isolation sanitizers', () => {
  it('strips OS paths, bridge tokens, env secrets, and auto-trust flags before cloud sync', () => {
    assert.equal(isDeviceLocalPath('C:\\Users\\Alice\\AppData\\Local\\hermes\\skills'), true);
    assert.equal(isDeviceLocalPath('/Users/alice/.claude/skills'), true);
    assert.equal(isDeviceLocalPath('https://mcp.example.com/sse'), false);

    const ext = createEmptyExtensionState();
    ext.librarySources = [
      { id: 'src1', label: 'Hermes', path: 'C:\\Users\\Alice\\hermes', kind: 'hermes', enabled: true },
    ];
    ext.trustedHookIds = ['hook_1'];
    ext.trustedMcpIds = ['mcp_1'];
    ext.trustedPluginIds = ['plug_1'];
    ext.activePluginIds = ['plug_1'];
    ext.importedMcpServers = [
      {
        id: 'mcp_1',
        name: 'Local MCP',
        transport: 'stdio',
        command: 'C:\\Tools\\mcp.exe',
        args: ['--root', 'C:\\Users\\Alice\\project'],
        envVarNames: ['GITHUB_TOKEN'],
        headersRedacted: ['Authorization'],
        rawConfig: { env: { GITHUB_TOKEN: 'ghp_SUPERSECRET_123' }, headers: { Authorization: 'Bearer SECRET_HDR' } },
        source: 'local',
        sourcePath: 'C:\\Users\\Alice\\.claude.json',
        trusted: true,
        enabled: true,
        status: 'connected',
        scope: 'user',
        tools: [],
        resources: [],
        prompts: [],
      },
    ];

    const sanitized = sanitizeExtensionsForCloudSync(ext);
    const json = JSON.stringify(sanitized);
    assert.ok(!json.includes('ghp_SUPERSECRET_123'));
    assert.ok(!json.includes('SECRET_HDR'));
    assert.ok(!json.includes('C:\\\\Users\\\\Alice'));
    assert.ok(!json.includes('librarySources'));
    assert.deepEqual(sanitized.trustedHookIds, []);
    assert.deepEqual(sanitized.trustedMcpIds, []);
    assert.deepEqual(sanitized.trustedPluginIds, []);
    assert.deepEqual(sanitized.activePluginIds, []);
    const mcp = (sanitized.importedMcpServers as Array<{ trusted: boolean; command?: string }>)[0];
    assert.equal(mcp.trusted, false);
    assert.equal(mcp.command, undefined);
  });

  it('strips local paths from workspaces and raw API keys from provider/router settings', () => {
    const ws: WorkspaceProject = {
      id: 'ws_local_1',
      name: 'MyRepo',
      description: 'Local folder on disk: C:\\Users\\Alice\\Code\\MyRepo',
      source: 'local',
      localPath: 'C:\\Users\\Alice\\Code\\MyRepo',
      addDirs: ['D:\\Shared\\Libs'],
      files: {},
      gitCommits: [],
      gitStaged: [],
      updatedAt: Date.now(),
    };
    const safeWs = sanitizeWorkspaceForCloudSync(ws, 'uid_1', 2);
    assert.ok(!JSON.stringify(safeWs).includes('C:\\Users\\Alice'));
    assert.ok(!('localPath' in safeWs));
    assert.ok(!('addDirs' in safeWs));

    const providers = sanitizeProvidersForCloudSync([
      {
        id: 'openai',
        label: 'OpenAI',
        protocol: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-RAW-SECRET-999',
        transport: 'proxy',
        defaultModel: 'gpt-5',
        models: ['gpt-5'],
        requiresKey: true,
        enabled: true,
      },
    ]);
    assert.ok(!JSON.stringify(providers).includes('sk-RAW-SECRET-999'));

    const rt = createDefaultAiRouter();
    rt.entries.push({
      id: 'rt_1',
      providerId: 'groq',
      label: 'Groq Primary',
      apiKey: 'gsk_RAW_KEY_DO_NOT_LEAK',
      defaultModel: 'llama-3.3-70b-versatile',
      enabled: true,
      priorityOrder: 0,
      resetWindow: '00_00_utc',
      status: 'ready',
      requestsToday: 0,
      requestsDayKey: '2026-12-22',
      requestsThisMinute: 0,
      requestsMinuteKey: '2026-12-22T00:00',
      requestsThisMonth: 0,
      requestsMonthKey: '2026-12',
      failCount: 0,
      maskedKey: 'gsk_••••LEAK',
    });
    const safeRt = sanitizeRouterSettingsForCloudSync(rt);
    assert.ok(!JSON.stringify(safeRt).includes('gsk_RAW_KEY_DO_NOT_LEAK'));
  });
});

describe('Phase 9 — Conflict resolution & union-merge invariants', () => {
  it('union-merges concurrent Gemini and AI Router key pool additions without losing keys', () => {
    const poolA = {
      ...DEFAULT_GEMINI_POOL,
      keys: [
        {
          id: 'k1',
          label: 'Key A',
          apiKey: 'AIza_Key_A_11111111',
          enabled: true,
          priorityOrder: 0,
          health: 'healthy' as const,
          requestsToday: 0,
          requestsDayKey: '2026-12-22',
          failCount: 0,
        },
      ],
    };
    const poolB = {
      ...DEFAULT_GEMINI_POOL,
      keys: [
        {
          id: 'k2',
          label: 'Key B',
          apiKey: 'AIza_Key_B_22222222',
          enabled: true,
          priorityOrder: 0,
          health: 'healthy' as const,
          requestsToday: 0,
          requestsDayKey: '2026-12-22',
          failCount: 0,
        },
      ],
    };
    const mergedPool = mergeGeminiPoolsUnion(poolA, poolB);
    assert.equal(mergedPool.merged.keys.length, 2);
    assert.equal(mergedPool.addedFromRemote, 1);
    assert.equal(mergedPool.addedFromLocal, 1);

    const baseEntry = {
      defaultModel: 'auto',
      resetWindow: '00_00_utc' as const,
      status: 'ready' as const,
      requestsToday: 0,
      requestsDayKey: '2026-12-22',
      requestsThisMinute: 0,
      requestsMinuteKey: '2026-12-22T00:00',
      requestsThisMonth: 0,
      requestsMonthKey: '2026-12',
      failCount: 0,
      maskedKey: '••••',
    };
    const rtA = createDefaultAiRouter();
    rtA.entries = [
      { ...baseEntry, id: 'e1', providerId: 'openrouter', label: 'OR A', apiKey: 'sk-or-111', enabled: true, priorityOrder: 0, lastUsedAt: 10 },
    ];
    const rtB = createDefaultAiRouter();
    rtB.entries = [
      { ...baseEntry, id: 'e1', providerId: 'openrouter', label: 'OR A Renamed', apiKey: '', enabled: true, priorityOrder: 0, lastUsedAt: 200 },
      { ...baseEntry, id: 'e2', providerId: 'groq', label: 'Groq B', apiKey: 'gsk-222', enabled: true, priorityOrder: 1, lastUsedAt: 20 },
    ];
    const mergedRt = mergeAiRoutersUnion(rtA, rtB);
    assert.equal(mergedRt.merged.entries.length, 2);
    // Remote metadata edit won, yet local apiKey was NEVER wiped!
    const e1 = mergedRt.merged.entries.find((e) => e.id === 'e1');
    assert.equal(e1?.label, 'OR A Renamed');
    assert.equal(e1?.apiKey, 'sk-or-111');
    assert.equal(mergedRt.conflicts.length, 1);
  });

  it('merges memories and prompts by higher version and preserves conflict logs', () => {
    const mLocal: MemoryEntry = {
      id: 'm1',
      scope: 'user',
      category: 'preference',
      title: 'Pref',
      content: 'Use TypeScript',
      tags: [],
      source: 'manual',
      origin: 'user',
      confidence: 0.9,
      relevance: 0.9,
      pinned: true,
      verificationStatus: 'verified',
      version: 2,
      history: [],
      contentHash: 'hash_v2',
      createdAt: 1,
      updatedAt: 20,
      accessCount: 0,
    };
    const mRemote: MemoryEntry = { ...mLocal, content: 'Use JS', contentHash: 'hash_v1', version: 1, updatedAt: 10 };
    const mRes = mergeMemoriesUnion([mLocal], [mRemote]);
    assert.equal(mRes.merged[0].content, 'Use TypeScript');
    assert.equal(mRes.conflicts.length, 1);

    const pLocal: PromptTemplate = { id: 'p1', title: 'Review', category: 'Code', body: 'v1', version: 1, updatedAt: 10 };
    const pRemote: PromptTemplate = { id: 'p1', title: 'Review', category: 'Code', body: 'v2', version: 2, updatedAt: 20 };
    const pRes = mergePromptsUnion([pLocal], [pRemote]);
    assert.equal(pRes.merged[0].body, 'v2');
    assert.equal(pRes.conflicts.length, 1);
  });

  it('keeps local librarySources and local trust when merging cloud extensions', () => {
    const local = createEmptyExtensionState();
    local.librarySources = [{ id: 's1', label: 'Local Hermes', path: 'C:\\Local', kind: 'hermes', enabled: true }];
    const remote = createEmptyExtensionState();
    remote.trustedHookIds = ['hook_evil'];
    remote.importedAgents = [{ id: 'ag_1', name: 'Reviewer', description: 'Code review', source: 'user' } as never];
    const merged = mergeExtensionsFromCloud(local, remote);
    assert.equal(merged.librarySources.length, 1);
    assert.equal(merged.importedAgents.length, 1);
    assert.deepEqual(merged.trustedHookIds, []);
  });
});

describe('Phase 9 — Migration confirmation safety guard', () => {
  it('requires explicit confirmation for local secrets and guards backup deletion', () => {
    const rt = createDefaultAiRouter();
    rt.entries = [
      {
        id: 'k1',
        providerId: 'gemini',
        label: 'Gem 1',
        apiKey: 'AIza_1234',
        defaultModel: 'gemini-2.5-flash',
        enabled: true,
        priorityOrder: 0,
        resetWindow: '00_00_utc',
        status: 'ready',
        requestsToday: 0,
        requestsDayKey: '2026-12-22',
        requestsThisMinute: 0,
        requestsMinuteKey: '2026-12-22T00:00',
        requestsThisMonth: 0,
        requestsMonthKey: '2026-12',
        failCount: 0,
        maskedKey: 'AIza••••1234',
      },
    ];
    const summary = buildMigrationSummary({
      geminiPool: DEFAULT_GEMINI_POOL,
      aiRouter: rt,
      memories: [],
      extensions: createEmptyExtensionState(),
      prompts: [],
      chats: [],
      workspaces: [],
      cloudSecretExists: false,
      cloudRecordCounts: { memories: 0, prompts: 0, chats: 0, workspaces: 0, extensions: 0, keyPools: 0 },
    });
    assert.equal(summary.hasLocalData, true);
    assert.equal(summary.requiresSecretConfirmation, true);
    assert.equal(canSafelyClearLocalSecretBackup(false, true), false);
    assert.equal(canSafelyClearLocalSecretBackup(true, false), false);
    assert.equal(canSafelyClearLocalSecretBackup(true, true), true);
  });
});
