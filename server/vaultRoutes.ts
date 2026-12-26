import crypto from 'node:crypto';
import express, { Request, Response } from 'express';
import {
  decryptVaultEnvelope,
  encryptVaultEnvelope,
  getVaultMasterKeyStatus,
  isValidVaultId,
  maskSecretValue,
  VaultConfigurationError,
  verifyFirebaseIdToken,
  VerifiedFirebaseToken,
} from './vaultCrypto.js';
import { loadFirebaseProjectId } from './security/adminAuth.js';

/**
 * SEC-009 Device Session Binding & Revocation
 *
 * Starter Tier Limitation:
 * On Google-hosted Starter Tier Firebase projects, Admin SDK IAM operations
 * (`revokeRefreshTokens` and server-side Firestore reads/writes) are unavailable.
 * Therefore, server-side revocation state below is maintained in process memory
 * (single-instance; cleared on restart unless backed by a persistent store or
 * upgraded IAM tier). Firestore rules independently block self-reactivation and
 * deletion of revoked device records, and fail-closed on `/secrets` writes.
 */
const EPHEMERAL_DEVICE_SIGNING_KEY = crypto.randomBytes(32);
const DEVICE_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const revokedDevicesByUid = new Map<string, Set<string>>();

function getDeviceSigningKey(env: NodeJS.ProcessEnv = process.env): Buffer {
  const configured = String(env.VAULT_DEVICE_SIGNING_KEY || env.VAULT_MASTER_KEY || '').trim();
  if (configured) {
    return crypto.createHash('sha256').update(`tricode-device-session-v1:${configured}`).digest();
  }
  return EPHEMERAL_DEVICE_SIGNING_KEY;
}

export function resetDeviceRevocationStateForTests(): void {
  revokedDevicesByUid.clear();
}

export function revokeDeviceForUser(uid: string, deviceId: string): void {
  const cleanUid = String(uid || '').trim();
  const cleanDev = String(deviceId || '').trim();
  if (!cleanUid || !cleanDev) return;
  let set = revokedDevicesByUid.get(cleanUid);
  if (!set) {
    set = new Set<string>();
    revokedDevicesByUid.set(cleanUid, set);
  }
  set.add(cleanDev);
}

export function isDeviceRevokedForUser(uid: string, deviceId: string): boolean {
  const set = revokedDevicesByUid.get(String(uid || '').trim());
  if (!set) return false;
  return set.has(String(deviceId || '').trim());
}

export interface DeviceSessionPayload {
  v: 1;
  uid: string;
  deviceId: string;
  iat: number;
  exp: number;
}

export function issueDeviceSessionToken(
  params: { uid: string; deviceId: string; nowMs?: number; ttlMs?: number },
  env: NodeJS.ProcessEnv = process.env
): { token: string; deviceId: string; expiresAt: number } {
  const uid = String(params.uid || '').trim();
  const deviceId = String(params.deviceId || '').trim();
  if (!uid || !isValidVaultId(deviceId)) {
    throw new Error('Valid uid and deviceId are required.');
  }
  const now = params.nowMs ?? Date.now();
  const expiresAt = now + (params.ttlMs ?? DEVICE_TOKEN_TTL_MS);
  const payload: DeviceSessionPayload = { v: 1, uid, deviceId, iat: now, exp: expiresAt };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getDeviceSigningKey(env)).update(payloadB64).digest('base64url');
  return { token: `${payloadB64}.${sig}`, deviceId, expiresAt };
}

export function verifyDeviceSessionToken(
  params: { token: string; expectedUid: string; nowMs?: number },
  env: NodeJS.ProcessEnv = process.env
): { ok: true; payload: DeviceSessionPayload } | { ok: false; code: string; error: string } {
  const raw = String(params.token || '').trim();
  const dot = raw.indexOf('.');
  if (!raw || dot <= 0 || dot !== raw.lastIndexOf('.')) {
    return { ok: false, code: 'DEVICE_SESSION_INVALID', error: 'Malformed X-Device-Session token.' };
  }
  const payloadB64 = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  const expectedSig = crypto.createHmac('sha256', getDeviceSigningKey(env)).update(payloadB64).digest('base64url');
  const a = Buffer.from(sig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.byteLength !== b.byteLength || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, code: 'DEVICE_SESSION_INVALID', error: 'Invalid X-Device-Session signature.' };
  }
  let payload: Partial<DeviceSessionPayload>;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as Partial<DeviceSessionPayload>;
  } catch {
    return { ok: false, code: 'DEVICE_SESSION_INVALID', error: 'Invalid X-Device-Session payload.' };
  }
  if (
    payload.v !== 1 ||
    typeof payload.uid !== 'string' ||
    typeof payload.deviceId !== 'string' ||
    typeof payload.exp !== 'number'
  ) {
    return { ok: false, code: 'DEVICE_SESSION_INVALID', error: 'Invalid X-Device-Session claims.' };
  }
  if ((params.nowMs ?? Date.now()) >= payload.exp) {
    return { ok: false, code: 'DEVICE_SESSION_EXPIRED', error: 'Device session token has expired.' };
  }
  if (payload.uid !== params.expectedUid) {
    return { ok: false, code: 'DEVICE_SESSION_ACCOUNT_MISMATCH', error: 'Device session token does not match the signed-in account.' };
  }
  if (isDeviceRevokedForUser(payload.uid, payload.deviceId)) {
    return { ok: false, code: 'DEVICE_REVOKED', error: 'This device has been revoked and cannot access the server Vault.' };
  }
  return { ok: true, payload: payload as DeviceSessionPayload };
}

function enforceVaultDeviceAccess(
  req: Request,
  res: Response,
  uid: string,
  bodyDeviceId?: string
): boolean {
  const cleanBodyDev = String(bodyDeviceId || '').trim();
  if (cleanBodyDev && isDeviceRevokedForUser(uid, cleanBodyDev)) {
    res.status(403).json({
      error: 'This device has been revoked and cannot access the server Vault.',
      code: 'DEVICE_REVOKED',
    });
    return false;
  }

  const rawHeader = req.headers['x-device-session'];
  const headerToken = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) || '';
  if (headerToken.trim()) {
    const verified = verifyDeviceSessionToken({ token: headerToken, expectedUid: uid });
    if (!verified.ok) {
      res.status(403).json({ error: verified.error, code: verified.code });
      return false;
    }
    if (cleanBodyDev && verified.payload.deviceId !== cleanBodyDev) {
      res.status(403).json({
        error: 'Device session token does not match the requested sourceDeviceId.',
        code: 'DEVICE_SESSION_MISMATCH',
      });
      return false;
    }
    return true;
  }

  if (String(process.env.VAULT_REQUIRE_DEVICE_TOKEN || '').trim().toLowerCase() === 'true') {
    res.status(403).json({
      error: 'A valid X-Device-Session token is required for Vault operations.',
      code: 'DEVICE_SESSION_REQUIRED',
    });
    return false;
  }
  return true;
}

function extractBearerToken(req: Request): string {
  const header = String(req.headers.authorization || '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return '';
  return header.slice(7).trim();
}

async function requireVerifiedUser(req: Request, res: Response): Promise<VerifiedFirebaseToken | null> {
  const projectId = loadFirebaseProjectId();
  if (!projectId) {
    res.status(503).json({ error: 'Firebase project ID is not configured on the server.' });
    return null;
  }
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Sign in to access the Key Vault.' });
    return null;
  }
  try {
    return await verifyFirebaseIdToken(token, projectId, { requireEmailVerified: true });
  } catch (err) {
    res.status(401).json({
      error: err instanceof Error ? err.message : 'Invalid or expired authentication token.',
    });
    return null;
  }
}

export function createVaultRouter(): express.Router {
  const router = express.Router();

  // Always prevent caching of vault responses
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, private');
    next();
  });

  // Public non-secret vault capability & persistence status
  router.get('/status', (_req: Request, res: Response) => {
    const status = getVaultMasterKeyStatus();
    res.json({
      ok: true,
      projectConfigured: Boolean(loadFirebaseProjectId()),
      ...status,
    });
  });

  // Register an active device and issue an HMAC-signed device session token bound to this UID
  router.post('/device/register', async (req: Request, res: Response) => {
    const user = await requireVerifiedUser(req, res);
    if (!user) return;
    const deviceId = String((req.body as { deviceId?: unknown })?.deviceId || '').trim();
    if (!isValidVaultId(deviceId)) {
      res.status(400).json({ error: 'Invalid deviceId.' });
      return;
    }
    if (isDeviceRevokedForUser(user.uid, deviceId)) {
      res.status(403).json({
        error: 'This device has been revoked and cannot be re-registered.',
        code: 'DEVICE_REVOKED',
      });
      return;
    }
    const issued = issueDeviceSessionToken({ uid: user.uid, deviceId });
    res.json({
      ok: true,
      deviceId: issued.deviceId,
      deviceSessionToken: issued.token,
      expiresAt: issued.expiresAt,
      persistenceNote: 'Single-instance process-memory revocation registry (Starter Tier IAM unavailable).',
    });
  });

  // Authoritatively revoke a device for this UID within the active server process
  router.post('/device/revoke', async (req: Request, res: Response) => {
    const user = await requireVerifiedUser(req, res);
    if (!user) return;
    const deviceId = String((req.body as { deviceId?: unknown })?.deviceId || '').trim();
    if (!isValidVaultId(deviceId)) {
      res.status(400).json({ error: 'Invalid deviceId.' });
      return;
    }
    revokeDeviceForUser(user.uid, deviceId);
    res.json({
      ok: true,
      deviceId,
      status: 'revoked',
      persistenceNote: 'Enforced in process memory (single-instance). Firestore rules also block self-reactivation and tombstone deletion.',
    });
  });

  // Envelope-encrypt a credential bundle bound to the verified caller's UID
  router.post('/encrypt', async (req: Request, res: Response) => {
    const user = await requireVerifiedUser(req, res);
    if (!user) return;

    const body = (req.body || {}) as {
      secretId?: string;
      payload?: unknown;
      sourceDeviceId?: string;
      deviceId?: string;
    };
    if (!enforceVaultDeviceAccess(req, res, user.uid, body.sourceDeviceId || body.deviceId)) {
      return;
    }
    const secretId = String(body.secretId || 'byok').trim();
    if (!isValidVaultId(secretId)) {
      res.status(400).json({ error: 'Invalid secretId.' });
      return;
    }

    let plaintext = '';
    if (typeof body.payload === 'string') {
      plaintext = body.payload;
    } else if (body.payload && typeof body.payload === 'object') {
      plaintext = JSON.stringify(body.payload);
    }
    if (!plaintext) {
      res.status(400).json({ error: 'payload is required.' });
      return;
    }

    try {
      const envelope = encryptVaultEnvelope({
        uid: user.uid,
        secretId,
        plaintext,
      });
      res.json({ ok: true, ...envelope });
    } catch (err) {
      if (err instanceof VaultConfigurationError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Failed to encrypt vault payload.',
      });
    }
  });

  // Decrypt an envelope strictly when ownerId matches the verified caller's UID
  router.post('/decrypt', async (req: Request, res: Response) => {
    const user = await requireVerifiedUser(req, res);
    if (!user) return;

    const body = (req.body || {}) as {
      secretId?: string;
      sourceDeviceId?: string;
      deviceId?: string;
      record?: {
        ownerId?: string;
        ciphertext?: string;
        iv?: string;
        wrappedDek?: string;
        dekIv?: string;
        encryptionMode?: string;
        sourceDeviceId?: string;
      };
    };
    if (!enforceVaultDeviceAccess(req, res, user.uid, body.sourceDeviceId || body.deviceId)) {
      return;
    }
    const secretId = String(body.secretId || 'byok').trim();
    if (!isValidVaultId(secretId)) {
      res.status(400).json({ error: 'Invalid secretId.' });
      return;
    }
    if (!body.record || typeof body.record !== 'object') {
      res.status(400).json({ error: 'Encrypted record is required.' });
      return;
    }
    if (body.record.ownerId !== user.uid) {
      res.status(403).json({ error: 'Access denied: credential belongs to a different account.' });
      return;
    }
    if (body.record.encryptionMode && body.record.encryptionMode !== 'server-envelope-v1') {
      res.status(400).json({
        error: 'Unsupported encryption mode for server Vault decryption. Use your Vault Passphrase to unlock client-encrypted records.',
      });
      return;
    }

    try {
      const plaintext = decryptVaultEnvelope({
        uid: user.uid,
        secretId,
        record: {
          ownerId: String(body.record.ownerId || ''),
          ciphertext: String(body.record.ciphertext || ''),
          iv: String(body.record.iv || ''),
          wrappedDek: String(body.record.wrappedDek || ''),
          dekIv: String(body.record.dekIv || ''),
          encryptionMode: body.record.encryptionMode,
        },
      });
      res.json({ ok: true, plaintext });
    } catch (err) {
      if (err instanceof VaultConfigurationError) {
        res.status(err.status).json({ error: err.message, code: err.code });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Failed to decrypt vault payload.';
      const status = msg.toLowerCase().includes('denied') ? 403 : 422;
      res.status(status).json({
        error:
          status === 422
            ? 'Unable to decrypt this vault record with the current server master key. Re-encrypt from a trusted device or use your Vault Passphrase.'
            : msg,
      });
    }
  });

  // Safe authenticated preview masking helper
  router.post('/mask', async (req: Request, res: Response) => {
    const user = await requireVerifiedUser(req, res);
    if (!user) return;
    const rawKeys = (req.body as { keys?: unknown })?.keys;
    if (rawKeys !== undefined && (!rawKeys || typeof rawKeys !== 'object' || Array.isArray(rawKeys))) {
      res.status(400).json({ error: 'keys must be a plain object.' });
      return;
    }
    const keys = (rawKeys || {}) as Record<string, unknown>;
    const masked: Record<string, string> = {};
    for (const [k, v] of Object.entries(keys).slice(0, 50)) {
      if (typeof v === 'string') masked[k] = maskSecretValue(v);
    }
    res.json({ ok: true, masked });
  });

  return router;
}
