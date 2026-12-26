import crypto from 'crypto';

export const VAULT_ENCRYPTION_MODE = 'server-envelope-v1' as const;
export const VAULT_KEY_VERSION = 1;
const MAX_PAYLOAD_BYTES = 128_000;
const FIREBASE_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

export interface VaultEnvelopeRecord {
  ownerId: string;
  secretId: string;
  ciphertext: string;
  iv: string;
  wrappedDek: string;
  dekIv: string;
  keyVersion: number;
  encryptionMode: typeof VAULT_ENCRYPTION_MODE;
  maskedPreview: string;
  updatedAt: string;
}

export interface VerifiedFirebaseToken {
  uid: string;
  email?: string;
  emailVerified: boolean;
  issuer: string;
  audience: string;
  issuedAt: number;
  expiresAt: number;
}

export interface JwkKey {
  kid?: string;
  kty: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
  [key: string]: unknown;
}

interface JwksCache {
  keys: JwkKey[];
  expiresAtMs: number;
}

let jwksCache: JwksCache | null = null;

export type VaultConfigErrorCode = 'VAULT_MASTER_KEY_MISSING' | 'VAULT_MASTER_KEY_INVALID';

export class VaultConfigurationError extends Error {
  readonly code: VaultConfigErrorCode;
  readonly status = 503;

  constructor(code: VaultConfigErrorCode, message: string) {
    super(message);
    this.name = 'VaultConfigurationError';
    this.code = code;
  }
}

export type MasterKeyEncoding = 'hex' | 'base64';

/**
 * Strictly parses a 32-byte server vault master key from:
 *  - 64-character hexadecimal (preferred): ^[0-9a-fA-F]{64}$ -> exactly 32 bytes
 *  - Canonical Base64 decoding to exactly 32 bytes (43-44 chars with strict round-trip)
 *
 * NEVER logs or echoes the input secret, NEVER derives a key from arbitrary strings,
 * and NEVER generates or rotates an ephemeral key when missing or invalid.
 */
export function parseVaultMasterKey(raw: string | undefined): {
  key: Buffer;
  encoding: MasterKeyEncoding;
} {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) {
    throw new VaultConfigurationError(
      'VAULT_MASTER_KEY_MISSING',
      'VAULT_MASTER_KEY is not configured in server Secrets. Set a 64-character hexadecimal (32-byte) or canonical 32-byte Base64 VAULT_MASTER_KEY to enable server-side envelope encryption.'
    );
  }

  // Strict 64-char hexadecimal -> exactly 32 bytes
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    const buf = Buffer.from(trimmed, 'hex');
    if (buf.length === 32) {
      return { key: buf, encoding: 'hex' };
    }
  }

  // Strict canonical Base64 -> exactly 32 bytes (must round-trip cleanly)
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed)) {
    const asB64 = Buffer.from(trimmed, 'base64');
    if (
      asB64.length === 32 &&
      asB64.toString('base64').replace(/=+$/, '') === trimmed.replace(/=+$/, '')
    ) {
      return { key: asB64, encoding: 'base64' };
    }
  }

  throw new VaultConfigurationError(
    'VAULT_MASTER_KEY_INVALID',
    'VAULT_MASTER_KEY is invalid. Expected a 64-character hexadecimal string (32 bytes) or canonical Base64 encoding of exactly 32 bytes.'
  );
}

export function getVaultMasterKeyStatus(): {
  persistentMasterKey: boolean;
  configured: boolean;
  encoding?: MasterKeyEncoding;
  keyVersion: number;
  encryptionMode: typeof VAULT_ENCRYPTION_MODE;
  errorCode?: VaultConfigErrorCode;
  warning?: string;
} {
  try {
    const { encoding } = parseVaultMasterKey(process.env.VAULT_MASTER_KEY);
    return {
      persistentMasterKey: true,
      configured: true,
      encoding,
      keyVersion: VAULT_KEY_VERSION,
      encryptionMode: VAULT_ENCRYPTION_MODE,
    };
  } catch (err) {
    const configErr =
      err instanceof VaultConfigurationError
        ? err
        : new VaultConfigurationError(
            'VAULT_MASTER_KEY_INVALID',
            'VAULT_MASTER_KEY configuration is invalid.'
          );
    return {
      persistentMasterKey: false,
      configured: false,
      keyVersion: VAULT_KEY_VERSION,
      encryptionMode: VAULT_ENCRYPTION_MODE,
      errorCode: configErr.code,
      warning: configErr.message,
    };
  }
}

export function getActiveMasterKey(overrideMasterKey?: Buffer): Buffer {
  if (overrideMasterKey) {
    if (overrideMasterKey.length !== 32) {
      throw new VaultConfigurationError(
        'VAULT_MASTER_KEY_INVALID',
        'Vault master key must be exactly 32 bytes.'
      );
    }
    return overrideMasterKey;
  }
  return parseVaultMasterKey(process.env.VAULT_MASTER_KEY).key;
}

function deriveUserKek(masterKey: Buffer, uid: string): Buffer {
  return Buffer.from(
    crypto.hkdfSync(
      'sha256',
      masterKey,
      Buffer.from('tricode-dek-wrap-salt-v1', 'utf8'),
      Buffer.from(`uid:${uid}:v${VAULT_KEY_VERSION}`, 'utf8'),
      32
    )
  );
}

export function buildVaultAad(uid: string, secretId: string): Buffer {
  return Buffer.from(`tricode-vault-v${VAULT_KEY_VERSION}|${uid}|${secretId}`, 'utf8');
}

export function maskSecretValue(raw: string): string {
  const clean = String(raw || '').trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••';
  const prefix = clean.slice(0, Math.min(4, clean.indexOf('-') > 0 ? Math.min(clean.indexOf('-') + 1, 6) : 4));
  const suffix = clean.slice(-4);
  return `${prefix}••••${suffix}`;
}

export function summarizeSecretPayloadPreview(plaintext: string): string {
  try {
    const parsed = JSON.parse(plaintext) as Record<string, unknown>;
    const count = Object.entries(parsed).filter(([k, v]) => {
      if (k === 'geminiPool' && v && typeof v === 'object') {
        const keys = (v as { keys?: unknown[] }).keys;
        return Array.isArray(keys) && keys.length > 0;
      }
      if (k === 'aiRouter' && v && typeof v === 'object') {
        const entries = (v as { entries?: unknown[] }).entries;
        return Array.isArray(entries) && entries.length > 0;
      }
      return typeof v === 'string' && v.trim().length > 0;
    }).length;
    if (count === 0) return 'Encrypted vault (empty)';
    return `Encrypted vault (${count} section${count === 1 ? '' : 's'})`;
  } catch {
    return 'Encrypted secret record';
  }
}

export function isValidVaultId(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(id);
}

export function encryptVaultEnvelope(params: {
  uid: string;
  secretId: string;
  plaintext: string;
  masterKey?: Buffer;
}): VaultEnvelopeRecord {
  const { uid, secretId, plaintext } = params;
  if (!isValidVaultId(uid)) throw new Error('Invalid owner UID.');
  if (!isValidVaultId(secretId)) throw new Error('Invalid secret record ID.');
  const payloadBytes = Buffer.from(plaintext, 'utf8');
  if (payloadBytes.length === 0 || payloadBytes.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Vault payload must be between 1 and ${MAX_PAYLOAD_BYTES} bytes.`);
  }

  const masterKey = getActiveMasterKey(params.masterKey);
  const kek = deriveUserKek(masterKey, uid);
  const dek = crypto.randomBytes(32);
  const aad = buildVaultAad(uid, secretId);

  // Encrypt payload with random DEK + AES-256-GCM + account-bound AAD
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', dek, iv);
  cipher.setAAD(aad);
  const encryptedPayload = Buffer.concat([cipher.update(payloadBytes), cipher.final()]);
  const payloadTag = cipher.getAuthTag();
  const ciphertext = Buffer.concat([encryptedPayload, payloadTag]).toString('base64');

  // Wrap DEK with user-scoped KEK + AES-256-GCM + same AAD
  const dekIv = crypto.randomBytes(12);
  const wrapCipher = crypto.createCipheriv('aes-256-gcm', kek, dekIv);
  wrapCipher.setAAD(aad);
  const wrappedBytes = Buffer.concat([wrapCipher.update(dek), wrapCipher.final()]);
  const wrapTag = wrapCipher.getAuthTag();
  const wrappedDek = Buffer.concat([wrappedBytes, wrapTag]).toString('base64');

  // Zero DEK buffer defensively
  dek.fill(0);

  return {
    ownerId: uid,
    secretId,
    ciphertext,
    iv: iv.toString('base64'),
    wrappedDek,
    dekIv: dekIv.toString('base64'),
    keyVersion: VAULT_KEY_VERSION,
    encryptionMode: VAULT_ENCRYPTION_MODE,
    maskedPreview: summarizeSecretPayloadPreview(plaintext),
    updatedAt: new Date().toISOString(),
  };
}

export function decryptVaultEnvelope(params: {
  uid: string;
  secretId: string;
  record: {
    ownerId: string;
    ciphertext: string;
    iv: string;
    wrappedDek: string;
    dekIv: string;
    encryptionMode?: string;
  };
  masterKey?: Buffer;
}): string {
  const { uid, secretId, record } = params;
  if (!isValidVaultId(uid)) throw new Error('Invalid owner UID.');
  if (!isValidVaultId(secretId)) throw new Error('Invalid secret record ID.');
  if (!record || record.ownerId !== uid) {
    throw new Error('Cross-account vault access denied.');
  }
  if (record.encryptionMode && record.encryptionMode !== VAULT_ENCRYPTION_MODE) {
    throw new Error(`Unsupported vault encryption mode: expected ${VAULT_ENCRYPTION_MODE}.`);
  }
  if (!record.ciphertext || !record.iv || !record.wrappedDek || !record.dekIv) {
    throw new Error('Malformed encrypted vault envelope.');
  }

  const masterKey = getActiveMasterKey(params.masterKey);
  const kek = deriveUserKek(masterKey, uid);
  const aad = buildVaultAad(uid, secretId);

  // Unwrap DEK
  const wrappedBuf = Buffer.from(record.wrappedDek, 'base64');
  if (wrappedBuf.length < 17) {
    throw new Error('Corrupted wrapped key.');
  }
  const wrapData = wrappedBuf.subarray(0, wrappedBuf.length - 16);
  const wrapTag = wrappedBuf.subarray(wrappedBuf.length - 16);
  const unwrapDecipher = crypto.createDecipheriv('aes-256-gcm', kek, Buffer.from(record.dekIv, 'base64'));
  unwrapDecipher.setAAD(aad);
  unwrapDecipher.setAuthTag(wrapTag);
  const dek = Buffer.concat([unwrapDecipher.update(wrapData), unwrapDecipher.final()]);

  try {
    // Decrypt payload
    const cipherBuf = Buffer.from(record.ciphertext, 'base64');
    if (cipherBuf.length < 17) {
      throw new Error('Corrupted vault ciphertext.');
    }
    const payloadData = cipherBuf.subarray(0, cipherBuf.length - 16);
    const payloadTag = cipherBuf.subarray(cipherBuf.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', dek, Buffer.from(record.iv, 'base64'));
    decipher.setAAD(aad);
    decipher.setAuthTag(payloadTag);
    return Buffer.concat([decipher.update(payloadData), decipher.final()]).toString('utf8');
  } finally {
    dek.fill(0);
  }
}

function decodeBase64Url(segment: string): Buffer {
  const padded = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  return Buffer.from(padded + '='.repeat(padLen), 'base64');
}

function parseMaxAgeSeconds(cacheControl: string | null): number {
  if (!cacheControl) return 3600;
  const match = cacheControl.match(/max-age=(\d+)/i);
  const parsed = match ? Number(match[1]) : 3600;
  return Number.isFinite(parsed) && parsed > 60 ? Math.min(parsed, 86400) : 3600;
}

async function fetchFirebaseJwks(forceRefresh = false): Promise<JwkKey[]> {
  if (!forceRefresh && jwksCache && Date.now() < jwksCache.expiresAtMs) {
    return jwksCache.keys;
  }
  const res = await fetch(FIREBASE_JWKS_URL, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) {
    throw new Error(`Failed to fetch Firebase public signing keys (HTTP ${res.status}).`);
  }
  const body = (await res.json()) as { keys?: JwkKey[] };
  if (!Array.isArray(body.keys) || body.keys.length === 0) {
    throw new Error('Firebase JWKS endpoint returned no keys.');
  }
  const ttlSec = parseMaxAgeSeconds(res.headers.get('cache-control'));
  jwksCache = {
    keys: body.keys,
    expiresAtMs: Date.now() + ttlSec * 1000,
  };
  return body.keys;
}

export async function verifyFirebaseIdToken(
  rawToken: string,
  expectedProjectId: string,
  options?: {
    jwks?: JwkKey[];
    nowSec?: number;
    requireEmailVerified?: boolean;
  }
): Promise<VerifiedFirebaseToken> {
  const token = String(rawToken || '').trim();
  if (!token) throw new Error('Missing Firebase ID token.');
  const parts = token.split('.');
  if (parts.length !== 3) throw new Error('Malformed JWT.');

  let header: { alg?: string; kid?: string };
  let payload: Record<string, unknown>;
  try {
    header = JSON.parse(decodeBase64Url(parts[0]).toString('utf8'));
    payload = JSON.parse(decodeBase64Url(parts[1]).toString('utf8'));
  } catch {
    throw new Error('Invalid JWT encoding.');
  }

  if (header.alg !== 'RS256') {
    throw new Error(`Unsupported JWT algorithm: ${String(header.alg || 'none')}.`);
  }
  if (!header.kid || typeof header.kid !== 'string') {
    throw new Error('JWT missing kid header.');
  }

  let keys = options?.jwks ?? (await fetchFirebaseJwks(false));
  let matched = keys.find((k) => k.kid === header.kid);
  if (!matched && !options?.jwks) {
    keys = await fetchFirebaseJwks(true);
    matched = keys.find((k) => k.kid === header.kid);
  }
  if (!matched) {
    throw new Error('JWT signing key not recognized.');
  }

  const publicKey = crypto.createPublicKey({ key: matched as crypto.JsonWebKey, format: 'jwk' });
  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${parts[0]}.${parts[1]}`);
  verifier.end();
  const sigBuf = decodeBase64Url(parts[2]);
  if (!verifier.verify(publicKey, sigBuf)) {
    throw new Error('JWT signature verification failed.');
  }

  const nowSec = options?.nowSec ?? Math.floor(Date.now() / 1000);
  const exp = Number(payload.exp);
  const iat = Number(payload.iat);
  const aud = String(payload.aud || '');
  const iss = String(payload.iss || '');
  const sub = String(payload.sub || '');

  if (!Number.isFinite(exp) || exp <= nowSec) {
    throw new Error('Firebase ID token has expired.');
  }
  if (!Number.isFinite(iat) || iat > nowSec + 300) {
    throw new Error('Firebase ID token issued-at time is invalid.');
  }
  if (aud !== expectedProjectId) {
    throw new Error('Firebase ID token audience mismatch.');
  }
  if (iss !== `https://securetoken.google.com/${expectedProjectId}`) {
    throw new Error('Firebase ID token issuer mismatch.');
  }
  if (!sub || sub.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(sub)) {
    throw new Error('Firebase ID token subject (UID) is invalid.');
  }

  const emailVerified = payload.email_verified === true;
  if (options?.requireEmailVerified !== false && !emailVerified) {
    throw new Error('Verified email address required for vault credential operations.');
  }

  return {
    uid: sub,
    email: typeof payload.email === 'string' ? payload.email : undefined,
    emailVerified,
    issuer: iss,
    audience: aud,
    issuedAt: iat,
    expiresAt: exp,
  };
}
