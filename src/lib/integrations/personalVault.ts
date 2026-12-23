/**
 * Phase 20 Correction — Per-Account Encrypted Integration Key Vault Helper.
 *
 * Stores each user's optional personal BYOK key for an individual integration
 * strictly under their own owner-bound Phase 9 Key Vault path:
 *   users/{uid}/secrets/integration_{providerId}
 *
 * Security invariants:
 *   - NEVER writes raw API keys to localStorage, sessionStorage, or logs.
 *   - NEVER overwrites another integration's saved credential when applying one.
 *   - Encrypts server-side with AES-256-GCM envelope bound to (uid, secretId)
 *     via authenticated Bearer Firebase ID token on `/api/vault/encrypt`.
 *   - When signed out, keys can only be held ephemerally in React memory for
 *     the current browser tab session (cleared on reload/close).
 */

import { deleteDoc, doc, getDoc, getDocs, collection, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebase';
import { getOrCreateDeviceIdentity } from '../sync/deviceIdentity';

export const INTEGRATION_SECRET_PREFIX = 'integration_';

export function buildIntegrationSecretId(providerId: string): string {
  const safe = providerId.toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 64);
  if (!safe) throw new Error('Invalid integration provider ID.');
  return `${INTEGRATION_SECRET_PREFIX}${safe}`;
}

export interface PersonalIntegrationKeyMeta {
  providerId: string;
  secretId: string;
  maskedPreview: string;
  updatedAt: string;
}

/**
 * Pure helper proving single-integration update semantics:
 * merging one integration key NEVER removes or overwrites other providers.
 */
export function mergeSingleIntegrationCredential(
  existing: Record<string, string>,
  providerId: string,
  newKey: string | null
): Record<string, string> {
  const next: Record<string, string> = { ...existing };
  const trimmed = (newKey ?? '').trim();
  if (trimmed) {
    next[providerId] = trimmed;
  } else {
    delete next[providerId];
  }
  return next;
}

export function buildMaskedKeyHint(rawKey: string): string {
  const t = rawKey.trim();
  if (t.length <= 6) return '••••••';
  return `${t.slice(0, 3)}••••${t.slice(-3)}`;
}

/**
 * Lists metadata ONLY (never plaintext values) of personal integration secrets
 * saved in the signed-in user's own encrypted Firestore Vault.
 */
export async function listPersonalIntegrationSecretMeta(
  uid: string
): Promise<Record<string, PersonalIntegrationKeyMeta>> {
  const out: Record<string, PersonalIntegrationKeyMeta> = {};
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) return out;
  const colRef = collection(db, 'users', uid, 'secrets');
  const snap = await getDocs(colRef);
  snap.forEach((docSnap) => {
    const id = docSnap.id;
    if (!id.startsWith(INTEGRATION_SECRET_PREFIX)) return;
    const data = docSnap.data() as { ownerId?: string; maskedPreview?: string; updatedAt?: string };
    if (data.ownerId !== uid) return;
    const providerId = id.slice(INTEGRATION_SECRET_PREFIX.length);
    out[providerId] = {
      providerId,
      secretId: id,
      maskedPreview: String(data.maskedPreview || 'Encrypted'),
      updatedAt: String(data.updatedAt || ''),
    };
  });
  return out;
}

/**
 * Encrypts and saves ONE personal integration credential into the signed-in
 * user's own Phase 9 Key Vault without touching any other integration record.
 */
export async function savePersonalIntegrationSecret(
  uid: string,
  providerId: string,
  apiKey: string
): Promise<{ ok: boolean; meta?: PersonalIntegrationKeyMeta; error?: string }> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter an API key or token before applying.' };
  }
  if (!auth.currentUser || auth.currentUser.uid !== uid) {
    return { ok: false, error: 'Sign in with a verified account to store encrypted personal keys.' };
  }

  const secretId = buildIntegrationSecretId(providerId);
  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch('/api/vault/encrypt', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      secretId,
      payload: JSON.stringify({ providerId, key: trimmed }),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    ciphertext?: string;
    iv?: string;
    wrappedDek?: string;
    dekIv?: string;
    keyVersion?: number;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.ciphertext || !data.iv || !data.wrappedDek || !data.dekIv) {
    return { ok: false, error: data.error || `Vault encryption failed (HTTP ${res.status}).` };
  }

  const device = getOrCreateDeviceIdentity();
  const nowIso = new Date().toISOString();
  const maskedPreview = buildMaskedKeyHint(trimmed);
  const docRef = doc(db, 'users', uid, 'secrets', secretId);
  const existingSnap = await getDoc(docRef);
  const nextVersion = existingSnap.exists()
    ? Number((existingSnap.data() as { version?: number }).version || 1) + 1
    : 1;

  await setDoc(docRef, {
    ownerId: uid,
    ciphertext: data.ciphertext,
    iv: data.iv,
    wrappedDek: data.wrappedDek,
    dekIv: data.dekIv,
    keyVersion: data.keyVersion ?? 1,
    version: nextVersion,
    encryptionMode: 'server-envelope-v1',
    sourceDeviceId: device.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128),
    maskedPreview,
    updatedAt: nowIso,
  });

  return {
    ok: true,
    meta: { providerId, secretId, maskedPreview, updatedAt: nowIso },
  };
}

/**
 * Decrypts ONE personal integration key strictly for the verified owner UID.
 */
export async function loadPersonalIntegrationSecret(
  uid: string,
  providerId: string
): Promise<{ ok: boolean; key?: string; error?: string }> {
  if (!auth.currentUser || auth.currentUser.uid !== uid) {
    return { ok: false, error: 'Authentication required to decrypt personal keys.' };
  }
  const secretId = buildIntegrationSecretId(providerId);
  const docRef = doc(db, 'users', uid, 'secrets', secretId);
  const snap = await getDoc(docRef);
  if (!snap.exists()) {
    return { ok: false, error: 'No personal key saved for this integration.' };
  }
  const record = snap.data() as {
    ownerId?: string;
    ciphertext?: string;
    iv?: string;
    wrappedDek?: string;
    dekIv?: string;
    encryptionMode?: string;
  };
  if (record.ownerId !== uid) {
    return { ok: false, error: 'Access denied: credential belongs to a different account.' };
  }

  const idToken = await auth.currentUser.getIdToken();
  const res = await fetch('/api/vault/decrypt', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ secretId, record }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    plaintext?: string;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.plaintext) {
    return { ok: false, error: data.error || `Vault decryption failed (HTTP ${res.status}).` };
  }
  try {
    const parsed = JSON.parse(data.plaintext) as { key?: string };
    return parsed.key ? { ok: true, key: parsed.key } : { ok: false, error: 'Vault record is empty.' };
  } catch {
    return { ok: false, error: 'Malformed vault credential payload.' };
  }
}

/**
 * Deletes ONLY the selected integration's personal key from the signed-in user's Vault.
 */
export async function deletePersonalIntegrationSecret(
  uid: string,
  providerId: string
): Promise<void> {
  if (!uid || !auth.currentUser || auth.currentUser.uid !== uid) {
    throw new Error('Authentication required to remove personal keys.');
  }
  const secretId = buildIntegrationSecretId(providerId);
  await deleteDoc(doc(db, 'users', uid, 'secrets', secretId));
}
