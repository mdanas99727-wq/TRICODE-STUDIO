/**
 * Phase 9 — Centralized Cloud Sync Engine backed by Firebase Firestore + Authenticated Key Vault.
 *
 * Guarantees:
 * - Single account-scoped source of truth across devices using live `onSnapshot` listeners.
 * - Explicit sync state machine: never reports 'synced' before server confirmation.
 * - Safe offline write queue (ZERO plaintext API keys ever queued or logged).
 * - Device registry & revocation check.
 * - Envelope-encrypted Key Vault via `/api/vault/*` (Bearer Firebase ID token) with
 *   zero-knowledge `client-passphrase-v1` fallback for restart-independent durability.
 */

import {
  auth,
  collection,
  db,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  handleFirestoreError,
  limit,
  onSnapshot,
  OperationType,
  query,
  setDoc,
  where,
} from '../firebase.js';
import type {
  AiRouterConfig,
  AutoCliRunLog,
  ChatThread,
  ComparisonRun,
  GeminiKeyPoolConfig,
  MemoryEntry,
  PromptTemplate,
  ProviderConfig,
  WorkspaceProject,
} from '../../shared/types.js';
import type { ExtensionPersistedState } from '../extensions/extensionStore.js';
import type { DomainPackDefinition, UniversalProject } from '../projects/types.js';
import { sanitizeProjectForCloudSync } from '../projects/projectEngine.js';
import {
  decryptWithPassphrase,
  encryptWithPassphrase,
  maskApiKeyPreview,
  CLIENT_PASSPHRASE_MODE,
} from '../crypto.js';
import {
  getOrCreateDeviceIdentity,
  LocalDeviceIdentity,
  sanitizeExtensionsForCloudSync,
  sanitizeProvidersForCloudSync,
  sanitizeRouterSettingsForCloudSync,
  sanitizeWorkspaceForCloudSync,
} from './deviceIdentity.js';
import type { SyncConflictRecord } from './conflictResolver.js';
import type { BrainSyncPayload } from '../brain/types.js';
import { validateBrainProfileManifest } from '../brain/profileRegistry.js';

export type CloudSyncState =
  | 'signed_out'
  | 'syncing'
  | 'synced'
  | 'offline'
  | 'error'
  | 'conflict'
  | 'pending'
  | 'revoked';

export type SyncCategoryKey =
  | 'keys'
  | 'providers'
  | 'memories'
  | 'extensions'
  | 'prompts'
  | 'chats'
  | 'workspaces'
  | 'projects'
  | 'domainPacks'
  | 'history';

export type SyncCategoryToggles = Record<SyncCategoryKey, boolean>;

export const DEFAULT_SYNC_CATEGORIES: SyncCategoryToggles = {
  keys: false, // Explicit confirmation required before transferring local secrets to cloud!
  providers: true,
  memories: true,
  extensions: true,
  prompts: true,
  chats: true,
  workspaces: true,
  projects: true,
  domainPacks: true,
  history: true,
};

export interface CloudDeviceRecord {
  id: string;
  ownerId: string;
  name: string;
  platform?: string;
  browser?: string;
  status: 'active' | 'revoked';
  lastActiveAt?: string;
  createdAt?: string;
  revokedAt?: string;
  updatedAt: string;
}

export interface CloudBackupRecord {
  id: string;
  ownerId: string;
  label: string;
  category?: string;
  summaryJson: string;
  recordCount?: number;
  sourceDeviceId?: string;
  createdAt?: string;
  updatedAt: string;
}

export interface CloudKeyPoolMetaRecord {
  id: string;
  ownerId: string;
  provider: string;
  label: string;
  maskedKey: string;
  active?: boolean;
  priorityOrder?: number;
  validationStatus?: string;
  endpoint?: string;
  modelsJson?: string;
  statsJson?: string;
  secretRefId?: string;
  version: number;
  sourceDeviceId?: string;
  deletedAt?: string;
  updatedAt: string;
}

export interface VaultStatusInfo {
  ok: boolean;
  persistentMasterKey: boolean;
  encryptionMode: string;
  keyVersion: number;
  warning?: string;
}

export interface OfflineQueueItem {
  id: string;
  category: SyncCategoryKey;
  docPath: string; // relative under users/{uid}/...
  payload: Record<string, unknown>; // NEVER contains plaintext secrets
  queuedAt: number;
}

const OFFLINE_QUEUE_KEY = 'tricode_sync_offline_queue_v1';
const MAX_OFFLINE_QUEUE = 80;

export function loadOfflineQueue(): OfflineQueueItem[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(OFFLINE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, MAX_OFFLINE_QUEUE) : [];
  } catch {
    return [];
  }
}

export function saveOfflineQueue(items: OfflineQueueItem[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(items.slice(-MAX_OFFLINE_QUEUE)));
  } catch {
    // Ignore storage quota issues
  }
}

export function enqueueOfflineWrite(item: Omit<OfflineQueueItem, 'id' | 'queuedAt'>): OfflineQueueItem[] {
  const existing = loadOfflineQueue().filter((x) => x.docPath !== item.docPath);
  const next: OfflineQueueItem[] = [
    ...existing,
    {
      ...item,
      id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      queuedAt: Date.now(),
    },
  ].slice(-MAX_OFFLINE_QUEUE);
  saveOfflineQueue(next);
  return next;
}

export function clearOfflineQueue(): void {
  saveOfflineQueue([]);
}

function isOfflineError(err: unknown): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return msg.includes('offline') || msg.includes('network') || msg.includes('unavailable');
}

function safeDocId(raw: string): string {
  const cleaned = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `id_${Date.now()}`;
}

export function getCurrentDeviceIdentity(): LocalDeviceIdentity {
  return getOrCreateDeviceIdentity();
}

export async function fetchVaultStatus(): Promise<VaultStatusInfo> {
  try {
    const res = await fetch('/api/vault/status', { signal: AbortSignal.timeout(5000) });
    if (!res.ok) {
      return {
        ok: false,
        persistentMasterKey: false,
        encryptionMode: 'client-passphrase-v1',
        keyVersion: 1,
        warning: 'Vault backend status unavailable; personal Vault Passphrase encryption remains available.',
      };
    }
    return (await res.json()) as VaultStatusInfo;
  } catch {
    return {
      ok: false,
      persistentMasterKey: false,
      encryptionMode: 'client-passphrase-v1',
      keyVersion: 1,
      warning: 'Could not reach Key Vault backend.',
    };
  }
}

export async function registerOrTouchDevice(uid: string): Promise<{
  device: LocalDeviceIdentity;
  revoked: boolean;
}> {
  const device = getOrCreateDeviceIdentity();
  const ref = doc(db, 'users', uid, 'devices', safeDocId(device.id));
  const nowIso = new Date().toISOString();

  const existing = await getDoc(ref);
  if (existing.exists()) {
    const data = existing.data() as CloudDeviceRecord;
    if (data.status === 'revoked') {
      return { device, revoked: true };
    }
    await setDoc(
      ref,
      {
        id: safeDocId(device.id),
        ownerId: uid,
        name: device.name,
        platform: device.platform,
        browser: device.browser,
        status: 'active',
        lastActiveAt: nowIso,
        updatedAt: nowIso,
      },
      { merge: true }
    );
    return { device, revoked: false };
  }

  await setDoc(ref, {
    id: safeDocId(device.id),
    ownerId: uid,
    name: device.name,
    platform: device.platform,
    browser: device.browser,
    status: 'active',
    lastActiveAt: nowIso,
    createdAt: nowIso,
    updatedAt: nowIso,
  });
  return { device, revoked: false };
}

export async function listUserDevices(uid: string): Promise<CloudDeviceRecord[]> {
  const snap = await getDocs(
    query(collection(db, 'users', uid, 'devices'), where('ownerId', '==', uid), limit(50))
  );
  return snap.docs
    .map((d) => d.data() as CloudDeviceRecord)
    .sort((a, b) => (Date.parse(b.lastActiveAt || b.updatedAt) || 0) - (Date.parse(a.lastActiveAt || a.updatedAt) || 0));
}

export async function revokeDeviceRecord(uid: string, deviceId: string): Promise<void> {
  const nowIso = new Date().toISOString();
  const ref = doc(db, 'users', uid, 'devices', safeDocId(deviceId));
  await setDoc(
    ref,
    {
      status: 'revoked',
      revokedAt: nowIso,
      updatedAt: nowIso,
    },
    { merge: true }
  );
}

/**
 * Encrypts & persists BYOK secrets to Firestore `/users/{uid}/secrets/byok`
 * using EITHER:
 *  - `client-passphrase-v1` (zero-knowledge user passphrase, survives server restarts)
 *  - `server-envelope-v1` (backend AES-256-GCM DEK wrapped by VAULT_MASTER_KEY)
 */
export async function encryptAndSyncVaultSecrets(params: {
  uid: string;
  payload: Record<string, unknown>;
  passphrase?: string;
  version?: number;
}): Promise<{
  ok: boolean;
  encryptionMode: string;
  updatedAt: string;
  maskedPreview: string;
  error?: string;
}> {
  const { uid, payload, passphrase, version = 1 } = params;
  const device = getOrCreateDeviceIdentity();
  const plaintext = JSON.stringify(payload);
  const nowIso = new Date().toISOString();
  const secretRef = doc(db, 'users', uid, 'secrets', 'byok');

  if (passphrase && passphrase.trim().length >= 6) {
    const enc = await encryptWithPassphrase({
      plaintext,
      passphrase: passphrase.trim(),
      uid,
      secretId: 'byok',
    });
    const maskedPreview = `Passphrase-protected (${Object.keys(payload).length} section${Object.keys(payload).length === 1 ? '' : 's'})`;
    await setDoc(secretRef, {
      ownerId: uid,
      ciphertext: enc.ciphertext,
      iv: enc.iv,
      wrappedDek: enc.wrappedDek,
      dekIv: enc.dekIv,
      keyVersion: enc.keyVersion,
      version,
      encryptionMode: CLIENT_PASSPHRASE_MODE,
      sourceDeviceId: safeDocId(device.id),
      maskedPreview,
      updatedAt: nowIso,
    });
    return {
      ok: true,
      encryptionMode: CLIENT_PASSPHRASE_MODE,
      updatedAt: nowIso,
      maskedPreview,
    };
  }

  // Server envelope encryption via authenticated Bearer Firebase ID token
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    return {
      ok: false,
      encryptionMode: 'none',
      updatedAt: nowIso,
      maskedPreview: '',
      error: 'Sign in with a verified account to encrypt credentials.',
    };
  }

  const res = await fetch('/api/vault/encrypt', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ secretId: 'byok', payload: plaintext }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    ciphertext?: string;
    iv?: string;
    wrappedDek?: string;
    dekIv?: string;
    keyVersion?: number;
    encryptionMode?: string;
    maskedPreview?: string;
    updatedAt?: string;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.ciphertext || !data.iv || !data.wrappedDek || !data.dekIv) {
    return {
      ok: false,
      encryptionMode: 'server-envelope-v1',
      updatedAt: nowIso,
      maskedPreview: '',
      error: data.error || `Vault encryption failed (HTTP ${res.status}).`,
    };
  }

  await setDoc(secretRef, {
    ownerId: uid,
    ciphertext: data.ciphertext,
    iv: data.iv,
    wrappedDek: data.wrappedDek,
    dekIv: data.dekIv,
    keyVersion: data.keyVersion ?? 1,
    version,
    encryptionMode: 'server-envelope-v1',
    sourceDeviceId: safeDocId(device.id),
    maskedPreview: data.maskedPreview || 'Encrypted vault',
    updatedAt: data.updatedAt || nowIso,
  });

  return {
    ok: true,
    encryptionMode: 'server-envelope-v1',
    updatedAt: data.updatedAt || nowIso,
    maskedPreview: data.maskedPreview || 'Encrypted vault',
  };
}

export async function fetchAndDecryptVaultSecrets(params: {
  uid: string;
  passphrase?: string;
}): Promise<{
  exists: boolean;
  decrypted: Record<string, unknown> | null;
  encryptionMode?: string;
  maskedPreview?: string;
  updatedAt?: string;
  needsPassphrase?: boolean;
  error?: string;
}> {
  const { uid, passphrase } = params;
  const secretRef = doc(db, 'users', uid, 'secrets', 'byok');
  const snap = await getDoc(secretRef);
  if (!snap.exists()) {
    return { exists: false, decrypted: null };
  }
  const rec = snap.data() as {
    ownerId: string;
    ciphertext: string;
    iv: string;
    wrappedDek?: string;
    dekIv?: string;
    encryptionMode?: string;
    maskedPreview?: string;
    updatedAt?: string;
  };
  if (rec.ownerId !== uid) {
    return { exists: true, decrypted: null, error: 'Cross-account secret record rejected.' };
  }

  if (rec.encryptionMode === CLIENT_PASSPHRASE_MODE) {
    if (!passphrase || !rec.wrappedDek) {
      return {
        exists: true,
        decrypted: null,
        encryptionMode: rec.encryptionMode,
        maskedPreview: rec.maskedPreview,
        updatedAt: rec.updatedAt,
        needsPassphrase: true,
      };
    }
    const plain = await decryptWithPassphrase({
      ciphertext: rec.ciphertext,
      iv: rec.iv,
      wrappedDek: rec.wrappedDek,
      passphrase: passphrase.trim(),
      uid,
      secretId: 'byok',
    });
    if (!plain) {
      return {
        exists: true,
        decrypted: null,
        encryptionMode: rec.encryptionMode,
        maskedPreview: rec.maskedPreview,
        updatedAt: rec.updatedAt,
        needsPassphrase: true,
        error: 'Incorrect Vault Passphrase.',
      };
    }
    return {
      exists: true,
      decrypted: JSON.parse(plain) as Record<string, unknown>,
      encryptionMode: rec.encryptionMode,
      maskedPreview: rec.maskedPreview,
      updatedAt: rec.updatedAt,
    };
  }

  if (rec.encryptionMode === 'server-envelope-v1' && rec.wrappedDek && rec.dekIv) {
    const idToken = await auth.currentUser?.getIdToken();
    if (!idToken) {
      return {
        exists: true,
        decrypted: null,
        encryptionMode: rec.encryptionMode,
        error: 'Sign in required to decrypt cloud credentials.',
      };
    }
    const res = await fetch('/api/vault/decrypt', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ secretId: 'byok', record: rec }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      plaintext?: string;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.plaintext) {
      return {
        exists: true,
        decrypted: null,
        encryptionMode: rec.encryptionMode,
        maskedPreview: rec.maskedPreview,
        updatedAt: rec.updatedAt,
        error: data.error || 'Could not decrypt cloud vault record.',
      };
    }
    return {
      exists: true,
      decrypted: JSON.parse(data.plaintext) as Record<string, unknown>,
      encryptionMode: rec.encryptionMode,
      maskedPreview: rec.maskedPreview,
      updatedAt: rec.updatedAt,
    };
  }

  return {
    exists: true,
    decrypted: null,
    encryptionMode: rec.encryptionMode || 'client-legacy-v1',
    maskedPreview: rec.maskedPreview,
    updatedAt: rec.updatedAt,
    error: 'Legacy key blob found. Re-save with Vault Passphrase or server envelope encryption to enable multi-device sync.',
  };
}

/**
 * Push non-secret key pool metadata (masked keys only — NEVER raw keys!).
 */
export async function pushKeyPoolMetadata(
  uid: string,
  router: AiRouterConfig,
  geminiPool: GeminiKeyPoolConfig,
  version = 1
): Promise<number> {
  const device = getOrCreateDeviceIdentity();
  const nowIso = new Date().toISOString();
  let count = 0;

  const entriesToWrite: CloudKeyPoolMetaRecord[] = [];
  for (const e of (router.entries || []).slice(0, 60)) {
    const id = safeDocId(`rt_${e.id}`);
    entriesToWrite.push({
      id,
      ownerId: uid,
      provider: String(e.providerId || 'custom').slice(0, 64),
      label: String(e.label || e.providerId || 'Key').slice(0, 120),
      maskedKey: maskApiKeyPreview(e.apiKey || ''),
      active: Boolean(e.enabled),
      priorityOrder: Math.max(0, Math.min(10000, Math.round(e.priorityOrder ?? 0))),
      validationStatus: String(e.status || 'untested').slice(0, 64),
      endpoint: e.baseUrl ? String(e.baseUrl).slice(0, 300) : '',
      modelsJson: JSON.stringify(e.defaultModel ? [e.defaultModel] : []).slice(0, 16000),
      statsJson: JSON.stringify({
        requestsToday: e.requestsToday ?? 0,
        failCount: e.failCount ?? 0,
        lastUsedAt: e.lastUsedAt ?? null,
      }).slice(0, 8000),
      secretRefId: 'byok',
      version,
      sourceDeviceId: safeDocId(device.id),
      updatedAt: nowIso,
    });
  }

  for (const k of (geminiPool.keys || []).slice(0, 30)) {
    const id = safeDocId(`gm_${k.id}`);
    if (entriesToWrite.some((x) => x.id === id)) continue;
    entriesToWrite.push({
      id,
      ownerId: uid,
      provider: 'gemini',
      label: String(k.label || 'Gemini Key').slice(0, 120),
      maskedKey: maskApiKeyPreview(k.apiKey || ''),
      active: Boolean(k.enabled),
      priorityOrder: Math.max(0, Math.min(10000, Math.round(k.priorityOrder ?? 0))),
      validationStatus: String(k.lastStatus || 'untested').slice(0, 64),
      secretRefId: 'byok',
      version,
      sourceDeviceId: safeDocId(device.id),
      updatedAt: nowIso,
    });
  }

  for (const rec of entriesToWrite) {
    await setDoc(doc(db, 'users', uid, 'keyPools', rec.id), rec, { merge: true });
    count += 1;
  }
  return count;
}

export async function pushProviderSettings(
  uid: string,
  providers: ProviderConfig[],
  router: AiRouterConfig,
  version = 1,
  brainPreferences?: BrainSyncPayload
): Promise<void> {
  const device = getOrCreateDeviceIdentity();
  const safeBrainPrefs = brainPreferences
    ? {
        ...brainPreferences,
        customProfiles: (brainPreferences.customProfiles || [])
          .map((cp) => validateBrainProfileManifest(cp))
          .filter((res) => res.valid && res.manifest)
          .map((res) => res.manifest!),
        secretsIncluded: false as const,
        approvalTokensIncluded: false as const,
      }
    : undefined;
  const payload = {
    providers: sanitizeProvidersForCloudSync(providers),
    router: sanitizeRouterSettingsForCloudSync(router),
    ...(safeBrainPrefs ? { brainPreferences: safeBrainPrefs } : {}),
  };
  await setDoc(doc(db, 'users', uid, 'providerSettings', 'default'), {
    id: 'default',
    ownerId: uid,
    payloadJson: JSON.stringify(payload).slice(0, 195000),
    version,
    sourceDeviceId: safeDocId(device.id),
    updatedAt: new Date().toISOString(),
  });
}

export async function pushMemoriesToCloud(uid: string, entries: MemoryEntry[]): Promise<number> {
  const device = getOrCreateDeviceIdentity();
  const nowIso = new Date().toISOString();
  let count = 0;
  for (const m of entries.slice(0, 120)) {
    const id = safeDocId(m.id);
    const ref = doc(db, 'users', uid, 'memories', id);
    await setDoc(ref, {
      id,
      ownerId: uid,
      scope: m.scope,
      workspaceId: m.workspaceId ? safeDocId(m.workspaceId) : '',
      category: String(m.category || 'general').slice(0, 64),
      title: String(m.title || 'Untitled').slice(0, 240),
      payloadJson: JSON.stringify(m).slice(0, 118000),
      pinned: Boolean(m.pinned),
      version: Math.max(1, Math.round(m.version || 1)),
      sourceDeviceId: safeDocId(device.id),
      ...(m.deletedAt ? { deletedAt: new Date(m.deletedAt).toISOString() } : {}),
      updatedAt: m.updatedAt ? new Date(m.updatedAt).toISOString() : nowIso,
    });
    count += 1;
  }
  return count;
}

export async function pushExtensionsToCloud(
  uid: string,
  state: ExtensionPersistedState,
  version = 1
): Promise<void> {
  const device = getOrCreateDeviceIdentity();
  const sanitized = sanitizeExtensionsForCloudSync(state);
  const payloadJson = JSON.stringify(sanitized).slice(0, 445000);
  await setDoc(doc(db, 'users', uid, 'extensions', 'default'), {
    id: 'default',
    ownerId: uid,
    kind: 'bundle',
    payloadJson,
    version,
    sourceDeviceId: safeDocId(device.id),
    updatedAt: new Date().toISOString(),
  });
}

export async function pushPromptsToCloud(uid: string, prompts: PromptTemplate[]): Promise<number> {
  let count = 0;
  for (const p of prompts.slice(0, 60)) {
    const id = safeDocId(p.id);
    await setDoc(doc(db, 'users', uid, 'prompts', id), {
      id,
      ownerId: uid,
      title: p.title.slice(0, 160),
      category: (p.category || 'General').slice(0, 80),
      body: p.body.slice(0, 24000),
      version: Math.max(1, Math.round(p.version || 1)),
      updatedAt: new Date(p.updatedAt || Date.now()).toISOString(),
    });
    count += 1;
  }
  return count;
}

export async function pushWorkspacesToCloud(uid: string, workspaces: WorkspaceProject[]): Promise<number> {
  let count = 0;
  for (const ws of workspaces.slice(0, 30)) {
    const docData = sanitizeWorkspaceForCloudSync(ws, uid, 1);
    docData.id = safeDocId(ws.id);
    await setDoc(doc(db, 'users', uid, 'workspaces', docData.id), docData);
    count += 1;
  }
  return count;
}

export async function pushUniversalProjectsToCloud(uid: string, projects: UniversalProject[]): Promise<number> {
  const device = getOrCreateDeviceIdentity();
  let count = 0;
  for (const proj of projects.slice(0, 50)) {
    const docData = sanitizeProjectForCloudSync(proj, uid, safeDocId(device.id));
    const id = safeDocId(String(docData.id));
    await setDoc(doc(db, 'users', uid, 'projects', id), docData);
    count += 1;
  }
  return count;
}

export async function pushCustomDomainPacksToCloud(uid: string, packs: DomainPackDefinition[]): Promise<number> {
  const device = getOrCreateDeviceIdentity();
  let count = 0;
  for (const pack of packs.slice(0, 30)) {
    const id = safeDocId(pack.id);
    await setDoc(doc(db, 'users', uid, 'domainPacks', id), {
      id,
      ownerId: uid,
      name: pack.name.slice(0, 120),
      payloadJson: JSON.stringify(pack).slice(0, 62000),
      version: 1,
      sourceDeviceId: safeDocId(device.id),
      updatedAt: new Date(pack.updatedAt || Date.now()).toISOString(),
    });
    count += 1;
  }
  return count;
}

export async function pushTaskHistoryToCloud(uid: string, runs: AutoCliRunLog[]): Promise<number> {
  let count = 0;
  for (const r of runs.slice(0, 25)) {
    const id = safeDocId(r.id);
    await setDoc(doc(db, 'users', uid, 'taskHistory', id), {
      id,
      ownerId: uid,
      workspaceId: r.workspaceId ? safeDocId(r.workspaceId) : '',
      goal: String(r.goal || 'Automatic CLI Task').slice(0, 2000),
      status: String(r.status || 'idle').slice(0, 64),
      payloadJson: JSON.stringify({
        id: r.id,
        workspaceId: r.workspaceId,
        goal: r.goal,
        status: r.status,
        cycleCount: Array.isArray(r.cycles) ? r.cycles.length : 0,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }).slice(0, 195000),
      updatedAt: new Date(r.updatedAt || r.createdAt || Date.now()).toISOString(),
    });
    count += 1;
  }
  return count;
}

export async function recordSyncCategoryState(
  uid: string,
  category: SyncCategoryKey,
  revision: number,
  recordCount: number
): Promise<void> {
  const device = getOrCreateDeviceIdentity();
  const nowIso = new Date().toISOString();
  await setDoc(doc(db, 'users', uid, 'syncState', category), {
    id: category,
    ownerId: uid,
    revision,
    recordCount,
    lastDeviceId: safeDocId(device.id),
    lastSyncedAt: nowIso,
    updatedAt: nowIso,
  });
}

export async function createCloudBackup(params: {
  uid: string;
  label: string;
  providers: ProviderConfig[];
  router: AiRouterConfig;
  memories: MemoryEntry[];
  prompts: PromptTemplate[];
  extensions: ExtensionPersistedState;
}): Promise<CloudBackupRecord> {
  const device = getOrCreateDeviceIdentity();
  const id = `bkp_${Date.now()}`;
  const nowIso = new Date().toISOString();
  const snapshot = {
    version: 1,
    createdAt: nowIso,
    providers: sanitizeProvidersForCloudSync(params.providers),
    router: sanitizeRouterSettingsForCloudSync(params.router),
    memories: params.memories.filter((m) => !m.deletedAt).slice(0, 80),
    prompts: params.prompts.slice(0, 60),
    extensions: sanitizeExtensionsForCloudSync(params.extensions),
  };
  const recordCount =
    snapshot.memories.length + snapshot.prompts.length + snapshot.providers.length;
  const record: CloudBackupRecord = {
    id,
    ownerId: params.uid,
    label: params.label.slice(0, 160),
    category: 'full_non_secret',
    summaryJson: JSON.stringify(snapshot).slice(0, 445000),
    recordCount,
    sourceDeviceId: safeDocId(device.id),
    createdAt: nowIso,
    updatedAt: nowIso,
  };
  await setDoc(doc(db, 'users', params.uid, 'backups', id), record);
  return record;
}

export async function listCloudBackups(uid: string): Promise<CloudBackupRecord[]> {
  const snap = await getDocs(
    query(collection(db, 'users', uid, 'backups'), where('ownerId', '==', uid), limit(20))
  );
  return snap.docs
    .map((d) => d.data() as CloudBackupRecord)
    .sort((a, b) => (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
}

export async function deleteAllUserCloudData(uid: string): Promise<void> {
  const collectionsToClear = [
    'workspaces',
    'chats',
    'comparisons',
    'prompts',
    'sessions',
    'secrets',
    'devices',
    'providerSettings',
    'keyPools',
    'memories',
    'extensions',
    'taskHistory',
    'syncState',
    'backups',
  ];
  for (const col of collectionsToClear) {
    const snap = await getDocs(
      query(collection(db, 'users', uid, col), where('ownerId', '==', uid), limit(200))
    );
    for (const d of snap.docs) {
      await deleteDoc(doc(db, 'users', uid, col, d.id));
    }
  }
  await deleteDoc(doc(db, 'users', uid));
}

export async function safeWriteWithOfflineFallback(params: {
  uid: string;
  category: SyncCategoryKey;
  docPath: string;
  payload: Record<string, unknown>;
  op: () => Promise<void>;
}): Promise<'synced' | 'offline'> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    enqueueOfflineWrite({
      category: params.category,
      docPath: params.docPath,
      payload: params.payload,
    });
    return 'offline';
  }
  try {
    await params.op();
    return 'synced';
  } catch (err) {
    if (isOfflineError(err)) {
      enqueueOfflineWrite({
        category: params.category,
        docPath: params.docPath,
        payload: params.payload,
      });
      return 'offline';
    }
    handleFirestoreError(err, OperationType.WRITE, `users/${params.uid}/${params.docPath}`);
  }
}

export async function flushOfflineQueue(uid: string): Promise<{ flushed: number; remaining: number }> {
  const queue = loadOfflineQueue();
  if (queue.length === 0) return { flushed: 0, remaining: 0 };
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { flushed: 0, remaining: queue.length };
  }
  const remaining: OfflineQueueItem[] = [];
  let flushed = 0;
  for (const item of queue) {
    try {
      const segments = item.docPath.split('/').filter(Boolean);
      if (segments.length !== 2) continue;
      await setDoc(doc(db, 'users', uid, segments[0], segments[1]), {
        ...item.payload,
        ownerId: uid,
        updatedAt: new Date().toISOString(),
      });
      flushed += 1;
    } catch {
      remaining.push(item);
    }
  }
  saveOfflineQueue(remaining);
  return { flushed, remaining: remaining.length };
}

export interface LiveSyncCallbacks {
  onDeviceRevoked?: () => void;
  onDevices?: (devices: CloudDeviceRecord[]) => void;
  onKeyPoolMeta?: (records: CloudKeyPoolMetaRecord[]) => void;
  onProviderSettings?: (data: {
    providers?: Array<Record<string, unknown>>;
    router?: Record<string, unknown>;
    brainPreferences?: BrainSyncPayload;
    sourceDeviceId?: string;
    updatedAt?: string;
  }) => void;
  onMemories?: (entries: MemoryEntry[]) => void;
  onExtensions?: (state: Partial<ExtensionPersistedState>, sourceDeviceId?: string) => void;
  onPrompts?: (prompts: PromptTemplate[]) => void;
  onChats?: (chats: ChatThread[]) => void;
  onComparisons?: (runs: ComparisonRun[]) => void;
  onUniversalProjects?: (projects: UniversalProject[]) => void;
  onCustomDomainPacks?: (packs: DomainPackDefinition[]) => void;
  onSecretUpdated?: (meta: { updatedAt?: string; sourceDeviceId?: string; encryptionMode?: string }) => void;
  onSyncError?: (message: string) => void;
}

/**
 * Starts real-time Firestore `onSnapshot` listeners for the authenticated account.
 * Returns a single unsubscribe function to cleanly tear down all listeners on sign-out.
 */
export function startAccountLiveSync(uid: string, cb: LiveSyncCallbacks): () => void {
  const localDev = getOrCreateDeviceIdentity();
  const unsubs: Array<() => void> = [];
  const handleErr = (label: string) => (err: Error) => {
    cb.onSyncError?.(`${label}: ${err.message}`);
  };

  // Devices listener (also detects instant device revocation!)
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'devices'), where('ownerId', '==', uid), limit(50)),
      (snap) => {
        const list = snap.docs
          .map((d) => d.data() as CloudDeviceRecord)
          .sort((a, b) => (Date.parse(b.lastActiveAt || b.updatedAt) || 0) - (Date.parse(a.lastActiveAt || a.updatedAt) || 0));
        cb.onDevices?.(list);
        const me = list.find((d) => d.id === safeDocId(localDev.id));
        if (me && me.status === 'revoked') {
          cb.onDeviceRevoked?.();
        }
      },
      handleErr('devices')
    )
  );

  // Key pools non-secret metadata
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'keyPools'), where('ownerId', '==', uid), limit(100)),
      (snap) => {
        cb.onKeyPoolMeta?.(snap.docs.map((d) => d.data() as CloudKeyPoolMetaRecord));
      },
      handleErr('keyPools')
    )
  );

  // Provider settings & router preferences
  unsubs.push(
    onSnapshot(
      doc(db, 'users', uid, 'providerSettings', 'default'),
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data();
        if (d.sourceDeviceId === safeDocId(localDev.id)) return;
        try {
          const parsed = JSON.parse(String(d.payloadJson || '{}'));
          cb.onProviderSettings?.({
            ...parsed,
            sourceDeviceId: d.sourceDeviceId,
            updatedAt: d.updatedAt,
          });
        } catch {
          // ignore malformed remote json
        }
      },
      handleErr('providerSettings')
    )
  );

  // Secret update notification (metadata only; decryption is explicit & authenticated)
  unsubs.push(
    onSnapshot(
      doc(db, 'users', uid, 'secrets', 'byok'),
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data();
        if (d.sourceDeviceId === safeDocId(localDev.id)) return;
        cb.onSecretUpdated?.({
          updatedAt: d.updatedAt,
          sourceDeviceId: d.sourceDeviceId,
          encryptionMode: d.encryptionMode,
        });
      },
      handleErr('secrets')
    )
  );

  // Phase 8 Memories
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'memories'), where('ownerId', '==', uid), limit(150)),
      (snap) => {
        const entries: MemoryEntry[] = [];
        for (const d of snap.docs) {
          try {
            const parsed = JSON.parse(String(d.data().payloadJson || '{}')) as MemoryEntry;
            if (parsed && parsed.id && parsed.title) entries.push(parsed);
          } catch {
            // skip malformed record
          }
        }
        if (entries.length > 0) cb.onMemories?.(entries);
      },
      handleErr('memories')
    )
  );

  // Phase 13 Universal Projects (metadata only; local binary paths remain on device)
  if (cb.onUniversalProjects) {
    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'projects'), where('ownerId', '==', uid), limit(80)),
        (snap) => {
          const list: UniversalProject[] = [];
          for (const d of snap.docs) {
            try {
              const raw = JSON.parse(String(d.data().payloadJson || '{}')) as UniversalProject;
              if (raw && raw.id && raw.name) list.push(raw);
            } catch {
              // skip malformed record
            }
          }
          if (list.length > 0) cb.onUniversalProjects?.(list);
        },
        handleErr('projects')
      )
    );
  }

  // Phase 13 Custom Domain Packs
  if (cb.onCustomDomainPacks) {
    unsubs.push(
      onSnapshot(
        query(collection(db, 'users', uid, 'domainPacks'), where('ownerId', '==', uid), limit(40)),
        (snap) => {
          const packs: DomainPackDefinition[] = [];
          for (const d of snap.docs) {
            try {
              const raw = JSON.parse(String(d.data().payloadJson || '{}')) as DomainPackDefinition;
              if (raw && raw.id && raw.name) packs.push(raw);
            } catch {
              // skip malformed record
            }
          }
          if (packs.length > 0) cb.onCustomDomainPacks?.(packs);
        },
        handleErr('domainPacks')
      )
    );
  }

  // Synced extensions bundle
  unsubs.push(
    onSnapshot(
      doc(db, 'users', uid, 'extensions', 'default'),
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data();
        if (d.sourceDeviceId === safeDocId(localDev.id)) return;
        try {
          const parsed = JSON.parse(String(d.payloadJson || '{}')) as Partial<ExtensionPersistedState>;
          cb.onExtensions?.(parsed, d.sourceDeviceId);
        } catch {
          // ignore malformed remote json
        }
      },
      handleErr('extensions')
    )
  );

  // Prompts
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'prompts'), where('ownerId', '==', uid), limit(60)),
      (snap) => {
        if (snap.empty) return;
        const prompts = snap.docs.map((d) => {
          const x = d.data();
          return {
            id: String(x.id),
            title: String(x.title),
            category: String(x.category || 'General'),
            body: String(x.body),
            version: Number(x.version || 1),
            updatedAt: Date.parse(String(x.updatedAt)) || Date.now(),
          } as PromptTemplate;
        });
        cb.onPrompts?.(prompts);
      },
      handleErr('prompts')
    )
  );

  // Chats
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'chats'), where('ownerId', '==', uid), limit(30)),
      (snap) => {
        if (snap.empty) return;
        const chats = snap.docs.map((d) => {
          const x = d.data();
          let messages = [];
          try {
            messages = JSON.parse(String(x.messagesJson || '[]'));
          } catch {
            messages = [];
          }
          return {
            id: String(x.id),
            title: String(x.title),
            provider: x.provider || 'gemini',
            model: String(x.model || 'gemini-helium'),
            systemPrompt: String(x.systemPrompt || ''),
            messages: Array.isArray(messages) ? messages : [],
            updatedAt: Date.parse(String(x.updatedAt)) || Date.now(),
          } as ChatThread;
        });
        cb.onChats?.(chats);
      },
      handleErr('chats')
    )
  );

  // Compare Arena runs
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'comparisons'), where('ownerId', '==', uid), limit(30)),
      (snap) => {
        if (snap.empty) return;
        const runs = snap.docs.map((d) => {
          const x = d.data();
          let columns = [];
          try {
            columns = JSON.parse(String(x.columnsJson || '[]'));
          } catch {
            columns = [];
          }
          return {
            id: String(x.id),
            prompt: String(x.prompt),
            winnerModel: x.winnerModel || undefined,
            winnerProvider: x.winnerProvider || undefined,
            columns: Array.isArray(columns) ? columns : [],
            synthesis: x.synthesis || undefined,
            createdAt: Date.parse(String(x.updatedAt)) || Date.now(),
          } as unknown as ComparisonRun;
        });
        cb.onComparisons?.(runs);
      },
      handleErr('comparisons')
    )
  );

  return () => {
    for (const u of unsubs) {
      try {
        u();
      } catch {
        // ignore cleanup error
      }
    }
  };
}

export async function fetchCloudRecordCounts(uid: string) {
  const [memoriesSnap, promptsSnap, chatsSnap, wsSnap, extSnap, poolsSnap, secretSnap] =
    await Promise.all([
      getDocs(query(collection(db, 'users', uid, 'memories'), where('ownerId', '==', uid), limit(200))),
      getDocs(query(collection(db, 'users', uid, 'prompts'), where('ownerId', '==', uid), limit(100))),
      getDocs(query(collection(db, 'users', uid, 'chats'), where('ownerId', '==', uid), limit(50))),
      getDocs(query(collection(db, 'users', uid, 'workspaces'), where('ownerId', '==', uid), limit(50))),
      getDoc(doc(db, 'users', uid, 'extensions', 'default')),
      getDocs(query(collection(db, 'users', uid, 'keyPools'), where('ownerId', '==', uid), limit(100))),
      getDoc(doc(db, 'users', uid, 'secrets', 'byok')),
    ]);
  return {
    cloudSecretExists: secretSnap.exists(),
    counts: {
      memories: memoriesSnap.size,
      prompts: promptsSnap.size,
      chats: chatsSnap.size,
      workspaces: wsSnap.size,
      extensions: extSnap.exists() ? 1 : 0,
      keyPools: poolsSnap.size,
    },
  };
}

export type { SyncConflictRecord };
