import express, { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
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

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadFirebaseProjectId(): string {
  const fromEnv = String(process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || '').trim();
  if (fromEnv) return fromEnv;
  try {
    const cfgPath = path.resolve(__dirname, '../firebase-applet-config.json');
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { projectId?: string };
    return String(parsed.projectId || '').trim();
  } catch {
    return '';
  }
}

const PROJECT_ID = loadFirebaseProjectId();

function extractBearerToken(req: Request): string {
  const header = String(req.headers.authorization || '').trim();
  if (!header.toLowerCase().startsWith('bearer ')) return '';
  return header.slice(7).trim();
}

async function requireVerifiedUser(req: Request, res: Response): Promise<VerifiedFirebaseToken | null> {
  if (!PROJECT_ID) {
    res.status(503).json({ error: 'Firebase project ID is not configured on the server.' });
    return null;
  }
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authentication required. Sign in to access the Key Vault.' });
    return null;
  }
  try {
    return await verifyFirebaseIdToken(token, PROJECT_ID, { requireEmailVerified: true });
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
      projectConfigured: Boolean(PROJECT_ID),
      ...status,
    });
  });

  // Envelope-encrypt a credential bundle bound to the verified caller's UID
  router.post('/encrypt', async (req: Request, res: Response) => {
    const user = await requireVerifiedUser(req, res);
    if (!user) return;

    const body = (req.body || {}) as {
      secretId?: string;
      payload?: unknown;
    };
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
      record?: {
        ownerId?: string;
        ciphertext?: string;
        iv?: string;
        wrappedDek?: string;
        dekIv?: string;
        encryptionMode?: string;
      };
    };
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
    const keys = (req.body as { keys?: Record<string, string> })?.keys || {};
    const masked: Record<string, string> = {};
    for (const [k, v] of Object.entries(keys).slice(0, 50)) {
      if (typeof v === 'string') masked[k] = maskSecretValue(v);
    }
    res.json({ ok: true, masked });
  });

  return router;
}
