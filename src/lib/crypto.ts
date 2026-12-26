/**
 * Client-side AES-256-GCM encryption helper for BYOK API keys stored in
 * browser storage or multi-device encrypted Firestore sync.
 *
 * Security model (Phase 29.2):
 * - NEVER encrypts new credentials with a salt or secret stored alongside the
 *   ciphertext in localStorage.
 * - `encryptSecretPayload` / `decryptSecretPayload` require a genuine
 *   user-supplied passphrase and fail closed when omitted.
 * - `encryptLocalPassphraseBundle` / `decryptLocalPassphraseBundle` use random
 *   per-record 16-byte salt, PBKDF2-SHA256 (120,000 iterations), and
 *   AES-256-GCM AAD bound to `tricode-local-v2|byok`.
 * - `encryptWithPassphrase` / `decryptWithPassphrase` provide zero-knowledge
 *   multi-device cloud sync bound to `uid|secretId`.
 * - `decryptLegacyDeviceBlobForMigration` is strictly READ-ONLY and exists
 *   solely so users with older device-local blobs can recover access and
 *   migrate non-destructively to a passphrase, server Vault, or session-only
 *   memory. It never writes new salts or ciphertext.
 *
 * Browser-side BYOK boundary: once a credential is decrypted into runtime JS
 * memory for browser-side requests, malicious same-origin JavaScript (XSS)
 * could access it. Encryption protects credentials at rest, not against XSS.
 */

const STORAGE_SALT_KEY = 'tricode_studio_device_salt_v1';
export const CLIENT_PASSPHRASE_MODE = 'client-passphrase-v1' as const;
export const CLIENT_LEGACY_MODE = 'client-legacy-v1' as const;
export const MIN_VAULT_PASSPHRASE_LENGTH = 12;
export const LEGACY_MIN_VAULT_PASSPHRASE_LENGTH = 6;
const LOCAL_BUNDLE_AAD = 'tricode-local-v2|byok';
const PBKDF2_ITERATIONS = 120_000;

export function sanitizeBridgeConfigForStorage<T extends { token?: string; connected?: boolean }>(
  cfg: T
): T {
  return {
    ...cfg,
    token: '',
    connected: false,
  };
}

export function sanitizeMcpServerForStorage<T extends Record<string, unknown>>(server: T): T {
  const out: Record<string, unknown> = { ...server };
  if ('env' in out) delete out.env;
  if ('headers' in out) delete out.headers;
  if ('apiKey' in out) delete out.apiKey;
  if ('token' in out) delete out.token;
  if ('secret' in out) delete out.secret;
  if ('authorization' in out) delete out.authorization;
  return out as T;
}

export type CredentialPersistenceMode =
  | 'session_only'
  | 'passphrase_encrypted'
  | 'server_vault';

export interface CredentialPersistenceMeta {
  label: string;
  shortLabel: string;
  description: string;
  tone: 'neutral' | 'success' | 'info';
}

export function describeCredentialPersistenceMode(
  mode: CredentialPersistenceMode
): CredentialPersistenceMeta {
  switch (mode) {
    case 'passphrase_encrypted':
      return {
        label: 'Passphrase-protected',
        shortLabel: 'Passphrase',
        description:
          'Encrypted at rest with your personal Vault Passphrase (PBKDF2-SHA256 + AES-256-GCM). Your passphrase stays in session memory only.',
        tone: 'success',
      };
    case 'server_vault':
      return {
        label: 'Server Vault',
        shortLabel: 'Server Vault',
        description:
          'Encrypted with authenticated server-side envelope encryption (VAULT_MASTER_KEY) bound to your signed-in account.',
        tone: 'info',
      };
    default:
      return {
        label: 'Session-only',
        shortLabel: 'Session-only',
        description:
          'Kept in runtime memory for this tab only. Not written to localStorage without a 12+ character Vault Passphrase or authenticated Server Vault. Note: browser-side keys in memory are never immune to same-origin XSS.',
        tone: 'neutral',
      };
  }
}

export interface StoredLocalSecretEnvelope {
  version: 2;
  encryptionMode: typeof CLIENT_PASSPHRASE_MODE;
  ciphertext: string;
  iv: string;
  wrappedDek: string; // base64 random 16-byte salt
  dekIv: string; // derivation identifier ('pbkdf2-sha256-120000')
  keyVersion: number;
  updatedAt: string;
}

export function isPassphraseLocalEnvelope(
  value: unknown
): value is StoredLocalSecretEnvelope {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.encryptionMode === CLIENT_PASSPHRASE_MODE &&
    typeof obj.ciphertext === 'string' &&
    typeof obj.iv === 'string' &&
    typeof obj.wrappedDek === 'string'
  );
}

export function isLegacyDeviceEncryptedBlob(
  value: unknown
): value is { ciphertext: string; iv: string } {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  return (
    obj.encryptionMode !== CLIENT_PASSPHRASE_MODE &&
    obj.encryptionMode !== 'server-envelope-v1' &&
    typeof obj.ciphertext === 'string' &&
    obj.ciphertext.length > 0 &&
    typeof obj.iv === 'string' &&
    obj.iv.length > 0
  );
}

/**
 * Read-only check for legacy device salt presence. Never creates or mutates localStorage.
 */
export function hasLegacyDeviceSalt(): boolean {
  try {
    return Boolean(localStorage.getItem(STORAGE_SALT_KEY));
  } catch {
    return false;
  }
}

function readExistingDeviceSaltReadOnly(): string | null {
  try {
    const existing = localStorage.getItem(STORAGE_SALT_KEY);
    return existing && existing.length > 0 ? existing : null;
  } catch {
    return null;
  }
}

async function deriveKey(
  passphrase: string,
  saltBytes?: Uint8Array,
  iterations = 60_000
): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: (saltBytes ?? enc.encode('tricode-studio-byok-v1')) as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function maskApiKeyPreview(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••';
  const dash = clean.indexOf('-');
  const prefix = dash > 0 && dash < 6 ? clean.slice(0, dash + 1) : clean.slice(0, 4);
  return `${prefix}••••${clean.slice(-4)}`;
}

/**
 * Encrypts a secret payload with an explicit user-supplied passphrase.
 * Fails closed (throws) when no passphrase is supplied — NEVER derives a key
 * from a salt/secret stored alongside the ciphertext in localStorage.
 */
export async function encryptSecretPayload(
  plaintext: string,
  userSecret?: string
): Promise<{ ciphertext: string; iv: string; encryptionMode: typeof CLIENT_PASSPHRASE_MODE; wrappedDek: string }> {
  const pass = String(userSecret ?? '').trim();
  if (!pass || pass.length < MIN_VAULT_PASSPHRASE_LENGTH) {
    throw new Error(
      `Passphrase required (minimum ${MIN_VAULT_PASSPHRASE_LENGTH} characters). Refusing to encrypt credentials with a key stored alongside ciphertext.`
    );
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(pass, salt, PBKDF2_ITERATIONS);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return {
    ciphertext: bytesToBase64(new Uint8Array(cipher)),
    iv: bytesToBase64(iv),
    wrappedDek: bytesToBase64(salt),
    encryptionMode: CLIENT_PASSPHRASE_MODE,
  };
}

/**
 * Decrypts a secret payload using an explicit user-supplied passphrase.
 * Fails closed (returns null) when no passphrase is provided — NEVER falls
 * back to a device salt stored alongside the ciphertext.
 */
export async function decryptSecretPayload(
  ciphertext: string,
  ivB64: string,
  userSecret?: string,
  saltB64?: string
): Promise<string | null> {
  const pass = String(userSecret ?? '').trim();
  if (!pass) {
    return null;
  }
  try {
    const salt = saltB64 ? base64ToBytes(saltB64) : undefined;
    const iterations = salt ? PBKDF2_ITERATIONS : 60_000;
    const key = await deriveKey(pass, salt, iterations);
    const iv = base64ToBytes(ivB64);
    const data = base64ToBytes(ciphertext);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      data as BufferSource
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    return null;
  }
}

/**
 * Strictly READ-ONLY legacy migration helper.
 * Reads an existing pre-Phase-29.2 device-local ciphertext bundle ONLY if the
 * legacy salt already exists in localStorage. Never creates a new salt and is
 * never used to encrypt or persist credentials.
 */
export async function decryptLegacyDeviceBlobForMigration(
  ciphertext: string,
  ivB64: string
): Promise<string | null> {
  const existingSalt = readExistingDeviceSaltReadOnly();
  if (!existingSalt) return null;
  try {
    const key = await deriveKey(existingSalt, undefined, 60_000);
    const iv = base64ToBytes(ivB64);
    const data = base64ToBytes(ciphertext);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      data as BufferSource
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    return null;
  }
}

/**
 * Durable local browser persistence protected by a genuine user passphrase.
 * Uses a fresh random 16-byte salt per write, 120,000 PBKDF2-SHA256 iterations,
 * and AES-256-GCM authenticated data bound to `tricode-local-v2|byok`.
 */
export async function encryptLocalPassphraseBundle(
  plaintext: string,
  passphrase: string
): Promise<StoredLocalSecretEnvelope> {
  const pass = String(passphrase ?? '').trim();
  if (!pass || pass.length < MIN_VAULT_PASSPHRASE_LENGTH) {
    throw new Error(`Vault passphrase must be at least ${MIN_VAULT_PASSPHRASE_LENGTH} characters.`);
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(pass, salt, PBKDF2_ITERATIONS);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(LOCAL_BUNDLE_AAD);
  const encoded = new TextEncoder().encode(plaintext);
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    encoded
  );
  return {
    version: 2,
    encryptionMode: CLIENT_PASSPHRASE_MODE,
    ciphertext: bytesToBase64(new Uint8Array(cipher)),
    iv: bytesToBase64(iv),
    wrappedDek: bytesToBase64(salt),
    dekIv: `pbkdf2-sha256-${PBKDF2_ITERATIONS}`,
    keyVersion: 2,
    updatedAt: new Date().toISOString(),
  };
}

export async function decryptLocalPassphraseBundle(
  envelope: Pick<StoredLocalSecretEnvelope, 'ciphertext' | 'iv' | 'wrappedDek'>,
  passphrase: string
): Promise<string | null> {
  const pass = String(passphrase ?? '').trim();
  if (!pass || !envelope?.ciphertext || !envelope?.iv || !envelope?.wrappedDek) {
    return null;
  }
  try {
    const salt = base64ToBytes(envelope.wrappedDek);
    const key = await deriveKey(pass, salt, PBKDF2_ITERATIONS);
    const iv = base64ToBytes(envelope.iv);
    const data = base64ToBytes(envelope.ciphertext);
    const aad = new TextEncoder().encode(LOCAL_BUNDLE_AAD);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
      key,
      data as BufferSource
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    return null;
  }
}

/**
 * Multi-device zero-knowledge encryption using a user-supplied Vault Passphrase
 * with a random per-record salt, 120k PBKDF2-SHA256 iterations, and
 * AES-256-GCM AAD bound to `uid|secretId`.
 */
export async function encryptWithPassphrase(params: {
  plaintext: string;
  passphrase: string;
  uid: string;
  secretId: string;
}): Promise<{
  ciphertext: string;
  iv: string;
  wrappedDek: string; // stores random base64 salt for passphrase derivation
  dekIv: string;
  keyVersion: number;
  encryptionMode: typeof CLIENT_PASSPHRASE_MODE;
}> {
  const { plaintext, passphrase, uid, secretId } = params;
  const pass = String(passphrase ?? '').trim();
  if (!pass || pass.length < MIN_VAULT_PASSPHRASE_LENGTH) {
    throw new Error(`Vault passphrase must be at least ${MIN_VAULT_PASSPHRASE_LENGTH} characters.`);
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(pass, salt, PBKDF2_ITERATIONS);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const aad = new TextEncoder().encode(`tricode-client-v1|${uid}|${secretId}`);
  const encoded = new TextEncoder().encode(plaintext);
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: aad },
    key,
    encoded
  );
  return {
    ciphertext: bytesToBase64(new Uint8Array(cipher)),
    iv: bytesToBase64(iv),
    wrappedDek: bytesToBase64(salt),
    dekIv: `pbkdf2-sha256-${PBKDF2_ITERATIONS}`,
    keyVersion: 1,
    encryptionMode: CLIENT_PASSPHRASE_MODE,
  };
}

export async function decryptWithPassphrase(params: {
  ciphertext: string;
  iv: string;
  wrappedDek: string; // base64 salt
  passphrase: string;
  uid: string;
  secretId: string;
}): Promise<string | null> {
  const pass = String(params.passphrase ?? '').trim();
  if (!pass) return null;
  try {
    const salt = base64ToBytes(params.wrappedDek);
    const key = await deriveKey(pass, salt, PBKDF2_ITERATIONS);
    const iv = base64ToBytes(params.iv);
    const data = base64ToBytes(params.ciphertext);
    const aad = new TextEncoder().encode(`tricode-client-v1|${params.uid}|${params.secretId}`);
    const decrypted = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource, additionalData: aad as BufferSource },
      key,
      data as BufferSource
    );
    return new TextDecoder().decode(decrypted);
  } catch {
    return null;
  }
}
