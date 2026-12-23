/**
 * Client-side AES-GCM encryption helper for BYOK API keys stored in
 * browser storage or multi-device encrypted Firestore sync.
 *
 * Supports:
 * - Legacy device-local encryption (encryptSecretPayload / decryptSecretPayload)
 *   for browser-only encrypted cache compatibility.
 * - Passphrase-based zero-knowledge multi-device encryption (client-passphrase-v1)
 *   using random per-record salt, PBKDF2-SHA256 (120,000 iterations), and
 *   account-bound AES-256-GCM AAD (`uid|secretId`).
 *
 * Keys are NEVER logged or sent anywhere except the user's configured provider proxy route.
 */

const STORAGE_SALT_KEY = 'tricode_studio_device_salt_v1';
export const CLIENT_PASSPHRASE_MODE = 'client-passphrase-v1' as const;
export const CLIENT_LEGACY_MODE = 'client-legacy-v1' as const;

function getOrCreateDeviceSalt(): string {
  try {
    let existing = localStorage.getItem(STORAGE_SALT_KEY);
    if (!existing) {
      const bytes = crypto.getRandomValues(new Uint8Array(16));
      existing = Array.from(bytes)
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
      localStorage.setItem(STORAGE_SALT_KEY, existing);
    }
    return existing;
  } catch {
    return 'tricode-ephemeral-salt';
  }
}

async function deriveKey(passphrase: string, saltBytes?: Uint8Array, iterations = 60000): Promise<CryptoKey> {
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

export async function encryptSecretPayload(
  plaintext: string,
  userSecret?: string
): Promise<{ ciphertext: string; iv: string }> {
  const pass = userSecret || getOrCreateDeviceSalt();
  const key = await deriveKey(pass);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return {
    ciphertext: bytesToBase64(new Uint8Array(cipher)),
    iv: bytesToBase64(iv),
  };
}

export async function decryptSecretPayload(
  ciphertext: string,
  ivB64: string,
  userSecret?: string
): Promise<string | null> {
  try {
    const pass = userSecret || getOrCreateDeviceSalt();
    const key = await deriveKey(pass);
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
 * Multi-device zero-knowledge encryption using a user-supplied Vault Passphrase
 * (or account-bound secret) with a random per-record salt, 120k PBKDF2-SHA256
 * iterations, and AES-256-GCM AAD bound to `uid|secretId`.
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
  if (!passphrase || passphrase.length < 6) {
    throw new Error('Vault passphrase must be at least 6 characters.');
  }
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(passphrase, salt, 120_000);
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
    dekIv: 'pbkdf2-sha256-120000',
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
  try {
    const salt = base64ToBytes(params.wrappedDek);
    const key = await deriveKey(params.passphrase, salt, 120_000);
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
