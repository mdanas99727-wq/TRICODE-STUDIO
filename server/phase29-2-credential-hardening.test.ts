import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  CLIENT_PASSPHRASE_MODE,
  decryptLegacyDeviceBlobForMigration,
  decryptLocalPassphraseBundle,
  decryptSecretPayload,
  decryptWithPassphrase,
  describeCredentialPersistenceMode,
  encryptLocalPassphraseBundle,
  encryptSecretPayload,
  encryptWithPassphrase,
  hasLegacyDeviceSalt,
  isLegacyDeviceEncryptedBlob,
  isPassphraseLocalEnvelope,
} from '../src/lib/crypto.js';
import {
  clearGlobalAiRouterCredentials,
  getGlobalAiRouter,
  setGlobalAiRouter,
} from '../src/lib/aiRouterStore.js';
import {
  clearGlobalGeminiPoolCredentials,
  getGlobalGeminiPool,
  setGlobalGeminiPool,
} from '../src/lib/geminiPoolStore.js';
import {
  createDefaultAiRouter,
  createRouterEntry,
  selectRouterCandidates,
} from '../src/lib/aiRouter.js';
import { DEFAULT_GEMINI_POOL } from '../src/lib/geminiKeyPool.js';
import {
  decryptVaultEnvelope,
  encryptVaultEnvelope,
  getVaultMasterKeyStatus,
  parseVaultMasterKey,
  VaultConfigurationError,
} from './vaultCrypto.js';
import { getAdminUids, isAdminUid } from './security/adminAuth.js';
import { redactSecrets } from '../src/lib/security.js';
import { redactServerSecrets } from './security/redact.js';

function withMockLocalStorage(
  initial: Record<string, string>,
  fn: (store: Map<string, string>) => Promise<void> | void
): Promise<void> | void {
  const store = new Map(Object.entries(initial));
  const prev = (globalThis as { localStorage?: Storage }).localStorage;
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  (globalThis as { localStorage?: Storage }).localStorage = mockStorage;
  const restore = () => {
    if (prev === undefined) delete (globalThis as { localStorage?: Storage }).localStorage;
    else (globalThis as { localStorage?: Storage }).localStorage = prev;
  };
  try {
    const out = fn(store);
    if (out && typeof (out as Promise<void>).then === 'function') {
      return (out as Promise<void>).finally(restore);
    }
    restore();
  } catch (err) {
    restore();
    throw err;
  }
}

test('Phase 29.2: encryptSecretPayload & decryptSecretPayload refuse silent device-salt fallback', async () => {
  await withMockLocalStorage({}, async (store) => {
    await assert.rejects(
      () => encryptSecretPayload('nvapi-synthetic-never-store-weakly'),
      /Passphrase required/i
    );
    await assert.rejects(
      () => encryptSecretPayload('nvapi-synthetic-never-store-weakly', '123'),
      /Passphrase required/i
    );
    // Must NEVER write a device salt into localStorage
    assert.equal(store.has('tricode_studio_device_salt_v1'), false);
    assert.equal(hasLegacyDeviceSalt(), false);

    // decryptSecretPayload fails closed without passphrase even if salt exists
    store.set('tricode_studio_device_salt_v1', 'deadbeefdeadbeefdeadbeefdeadbeef');
    assert.equal(await decryptSecretPayload('AAAA', 'BBBB'), null);
    assert.equal(await decryptSecretPayload('AAAA', 'BBBB', ''), null);
  });
});

test('Phase 29.2: legacy migration reader is strictly read-only and never creates salts', async () => {
  await withMockLocalStorage({}, async (store) => {
    // Missing legacy salt -> returns null and does NOT create one
    const missing = await decryptLegacyDeviceBlobForMigration('AAAA', 'BBBB');
    assert.equal(missing, null);
    assert.equal(store.has('tricode_studio_device_salt_v1'), false);
  });

  // Synthesize a pre-Phase-29.2 legacy blob encrypted with a pre-existing salt
  const legacySalt = '0123456789abcdef0123456789abcdef';
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(legacySalt), { name: 'PBKDF2' }, false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('tricode-studio-byok-v1'), iterations: 60_000, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = JSON.stringify({ openrouter: 'sk-or-v1-syntheticLegacyMigrationKey' });
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(payload));
  const legacyBlob = {
    ciphertext: Buffer.from(cipher).toString('base64'),
    iv: Buffer.from(iv).toString('base64'),
  };

  assert.equal(isLegacyDeviceEncryptedBlob(legacyBlob), true);
  assert.equal(isPassphraseLocalEnvelope(legacyBlob), false);

  await withMockLocalStorage({ tricode_studio_device_salt_v1: legacySalt }, async (store) => {
    const recovered = await decryptLegacyDeviceBlobForMigration(legacyBlob.ciphertext, legacyBlob.iv);
    assert.equal(recovered, payload);
    // Salt must remain untouched (read-only)
    assert.equal(store.get('tricode_studio_device_salt_v1'), legacySalt);
    assert.equal(store.size, 1);
  });
});

test('Phase 29.2: local passphrase v2 bundle uses random salt, rejects wrong passphrase & tampering', async () => {
  const secret = JSON.stringify({ nvidia: 'nvapi-syntheticLocalPassphrase1234' });
  const env1 = await encryptLocalPassphraseBundle(secret, 'Strong-Passphrase!42');
  const env2 = await encryptLocalPassphraseBundle(secret, 'Strong-Passphrase!42');

  assert.equal(env1.encryptionMode, CLIENT_PASSPHRASE_MODE);
  assert.equal(isPassphraseLocalEnvelope(env1), true);
  assert.equal(isLegacyDeviceEncryptedBlob(env1), false);
  // Fresh salt and IV on every write
  assert.notEqual(env1.wrappedDek, env2.wrappedDek);
  assert.notEqual(env1.iv, env2.iv);
  assert.notEqual(env1.ciphertext, env2.ciphertext);
  assert.equal(env1.ciphertext.includes('nvapi-syntheticLocalPassphrase1234'), false);

  assert.equal(await decryptLocalPassphraseBundle(env1, 'Strong-Passphrase!42'), secret);
  assert.equal(await decryptLocalPassphraseBundle(env1, 'Wrong-Passphrase!99'), null);

  // Tamper ciphertext byte
  const buf = Buffer.from(env1.ciphertext, 'base64');
  buf[0] ^= 0xff;
  assert.equal(
    await decryptLocalPassphraseBundle({ ...env1, ciphertext: buf.toString('base64') }, 'Strong-Passphrase!42'),
    null
  );

  // Persistence mode metadata labels stay honest
  assert.equal(describeCredentialPersistenceMode('session_only').label, 'Session-only');
  assert.equal(describeCredentialPersistenceMode('passphrase_encrypted').label, 'Passphrase-protected');
  assert.equal(describeCredentialPersistenceMode('server_vault').label, 'Server Vault');
});

test('Phase 29.2: cloud passphrase encryption binds UID and secretId via AAD', async () => {
  const secret = JSON.stringify({ groq: 'gsk_syntheticCloudPassphrase1234' });
  const enc = await encryptWithPassphrase({
    plaintext: secret,
    passphrase: 'Cloud-Passphrase!99',
    uid: 'user_alpha',
    secretId: 'byok',
  });
  assert.equal(
    await decryptWithPassphrase({
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      wrappedDek: enc.wrappedDek,
      passphrase: 'Cloud-Passphrase!99',
      uid: 'user_alpha',
      secretId: 'byok',
    }),
    secret
  );
  // Cross-account UID rejected
  assert.equal(
    await decryptWithPassphrase({
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      wrappedDek: enc.wrappedDek,
      passphrase: 'Cloud-Passphrase!99',
      uid: 'user_beta',
      secretId: 'byok',
    }),
    null
  );
  // Wrong secretId rejected
  assert.equal(
    await decryptWithPassphrase({
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      wrappedDek: enc.wrappedDek,
      passphrase: 'Cloud-Passphrase!99',
      uid: 'user_alpha',
      secretId: 'other',
    }),
    null
  );
});

test('Phase 29.2: server Vault enforces strict master key validation, cross-account isolation, and encryptionMode check', () => {
  const prevKey = process.env.VAULT_MASTER_KEY;
  try {
    // Missing key fails closed with HTTP 503
    delete process.env.VAULT_MASTER_KEY;
    assert.throws(
      () => parseVaultMasterKey(process.env.VAULT_MASTER_KEY),
      (err: unknown) =>
        err instanceof VaultConfigurationError &&
        err.status === 503 &&
        err.code === 'VAULT_MASTER_KEY_MISSING'
    );
    assert.equal(getVaultMasterKeyStatus().configured, false);

    // Invalid key fails closed without echoing the secret value
    const badValue = 'not-a-valid-master-key-do-not-echo-99999';
    process.env.VAULT_MASTER_KEY = badValue;
    assert.throws(
      () => parseVaultMasterKey(process.env.VAULT_MASTER_KEY),
      (err: unknown) =>
        err instanceof VaultConfigurationError &&
        err.status === 503 &&
        err.code === 'VAULT_MASTER_KEY_INVALID' &&
        !err.message.includes(badValue)
    );

    // Valid synthetic 32-byte key round-trip
    const syntheticMaster = crypto.randomBytes(32);
    const plaintext = JSON.stringify({ nvidia: 'nvapi-syntheticVaultSecret123456' });
    const record = encryptVaultEnvelope({
      uid: 'uid_owner_1',
      secretId: 'byok',
      plaintext,
      masterKey: syntheticMaster,
    });
    assert.equal(record.ciphertext.includes('nvapi-syntheticVaultSecret123456'), false);
    assert.equal(
      decryptVaultEnvelope({
        uid: 'uid_owner_1',
        secretId: 'byok',
        record,
        masterKey: syntheticMaster,
      }),
      plaintext
    );

    // Cross-account owner mismatch rejected
    assert.throws(
      () =>
        decryptVaultEnvelope({
          uid: 'uid_attacker_2',
          secretId: 'byok',
          record,
          masterKey: syntheticMaster,
        }),
      /Cross-account vault access denied/i
    );

    // Mismatched encryptionMode rejected
    assert.throws(
      () =>
        decryptVaultEnvelope({
          uid: 'uid_owner_1',
          secretId: 'byok',
          record: { ...record, encryptionMode: CLIENT_PASSPHRASE_MODE },
          masterKey: syntheticMaster,
        }),
      /Unsupported vault encryption mode/i
    );
  } finally {
    if (prevKey === undefined) delete process.env.VAULT_MASTER_KEY;
    else process.env.VAULT_MASTER_KEY = prevKey;
  }
});

test('Phase 29.2: sign-out memory scrubbers clear decrypted router and Gemini pool keys', () => {
  const nv = createRouterEntry('nvidia', 'nvapi-syntheticScrubTest123456', { id: 'nv_scrub' });
  const gem = createRouterEntry('gemini', 'AIzaSySyntheticScrubTest123456', { id: 'gem_scrub' });
  setGlobalAiRouter({ ...createDefaultAiRouter(), entries: [nv, gem] }, false, false);
  setGlobalGeminiPool(
    {
      ...DEFAULT_GEMINI_POOL,
      activeKeyId: 'k1',
      keys: [
        {
          id: 'k1',
          label: 'Test',
          apiKey: 'AIzaSySyntheticScrubTest123456',
          enabled: true,
          health: 'healthy',
          priorityOrder: 0,
          requestsToday: 0,
          requestsDayKey: '2026-12-26',
          failCount: 0,
        },
      ],
    },
    false
  );
  assert.equal(getGlobalAiRouter().entries.length, 2);
  assert.equal(getGlobalGeminiPool().keys.length, 1);

  clearGlobalAiRouterCredentials(false);
  clearGlobalGeminiPoolCredentials(false);

  assert.equal(getGlobalAiRouter().entries.length, 0);
  assert.equal(getGlobalGeminiPool().keys.length, 0);
});

test('Phase 29.2: provider-specific key isolation, secret redaction, and ADMIN_UIDS fail-closed', () => {
  const nv = createRouterEntry('nvidia', 'nvapi-syntheticOnlyNvidiaKey1234', {
    id: 'nv_iso',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    priorityOrder: 0,
  });
  const or = createRouterEntry('openrouter', 'sk-or-v1-syntheticOnlyOrKey123456', {
    id: 'or_iso',
    defaultModel: 'openrouter/free',
    priorityOrder: 1,
  });
  const router = { ...createDefaultAiRouter(), entries: [nv, or] };
  const nvidiaOnly = selectRouterCandidates(router, { filterProviderId: 'nvidia' }).candidates;
  assert.equal(nvidiaOnly.length, 1);
  assert.equal(nvidiaOnly[0].providerId, 'nvidia');
  assert.equal(nvidiaOnly[0].apiKey, 'nvapi-syntheticOnlyNvidiaKey1234');
  assert.notEqual(nvidiaOnly[0].apiKey, or.apiKey);

  // Redaction strips synthetic provider keys from client & server diagnostics
  const samples = [
    'nvapi-syntheticOnlyNvidiaKey1234',
    'sk-or-v1-syntheticOnlyOrKey123456',
    'gsk_syntheticGroqKey1234567890',
    'AIzaSySyntheticGeminiKey1234567890',
  ];
  for (const s of samples) {
    assert.equal(redactSecrets(`Error using ${s}`).includes(s), false);
    assert.equal(redactServerSecrets(`Error using ${s}`).includes(s), false);
  }

  // ADMIN_UIDS fails closed when missing, empty, or wildcard
  assert.equal(getAdminUids({}).size, 0);
  assert.equal(getAdminUids({ ADMIN_UIDS: '  ,  ' }).size, 0);
  assert.equal(getAdminUids({ ADMIN_UIDS: '*' }).size, 0);
  assert.equal(isAdminUid('any_uid', { ADMIN_UIDS: '*' }), false);
  assert.equal(isAdminUid('uid_admin', { ADMIN_UIDS: 'uid_admin,uid_other' }), true);
  assert.equal(isAdminUid('uid_user', { ADMIN_UIDS: 'uid_admin' }), false);
});
