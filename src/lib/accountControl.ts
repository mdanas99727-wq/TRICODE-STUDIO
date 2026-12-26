/**
 * Firestore persistence layer for Private LORD / USER Account Control.
 * Re-exports all pure helpers from `accountControlCore.ts`.
 */

import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import { db } from './firebase';
import {
  ADMIN_AUDIT_COLLECTION,
  APP_USERS_COLLECTION,
  LORD_EMAIL,
  LORD_LOCK_COLLECTION,
  LORD_LOCK_DOC_ID,
  LORD_USERNAME,
  isValidEmail,
  isValidFirebaseUid,
  isValidUsername,
  normalizeEmail,
  normalizeUsername,
  parsePermissionsJson,
  sanitizeUserPermissions,
  type AdminAuditAction,
  type AdminAuditLogEntry,
  type LordAccountLock,
  type ManagedAccountStatus,
  type ManagedUserRecord,
  type UserPermissions,
} from './accountControlCore';

export * from './accountControlCore';

export async function getLordLockRecordStrict(): Promise<LordAccountLock | null> {
  const snap = await getDoc(doc(db, LORD_LOCK_COLLECTION, LORD_LOCK_DOC_ID));
  if (!snap.exists()) return null;
  const data = snap.data() as Partial<LordAccountLock>;
  if (!isValidFirebaseUid(data.lordUid) || typeof data.email !== 'string') return null;
  return {
    id: 'lordAccount',
    lordUid: data.lordUid,
    email: normalizeEmail(data.email),
    lockedAt: String(data.lockedAt || ''),
    updatedAt: String(data.updatedAt || ''),
  };
}

export async function getLordLockRecord(): Promise<LordAccountLock | null> {
  try {
    return await getLordLockRecordStrict();
  } catch {
    return null;
  }
}

/**
 * One-time immutable lock binding LORD strictly to the verified `mdanas99727@gmail.com` UID.
 */
export async function lockLordAdminUid(user: User): Promise<LordAccountLock> {
  const emailNorm = normalizeEmail(user.email || '');
  if (!user.emailVerified || emailNorm !== LORD_EMAIL) {
    throw new Error(`Only verified ${LORD_EMAIL} can lock the LORD administrator UID.`);
  }
  const existing = await getLordLockRecord();
  if (existing) {
    if (existing.lordUid !== user.uid) {
      throw new Error('LORD administrator privileges are already locked to a different UID.');
    }
    return existing;
  }
  const now = new Date().toISOString();
  const record: LordAccountLock = {
    id: 'lordAccount',
    lordUid: user.uid,
    email: LORD_EMAIL,
    lockedAt: now,
    updatedAt: now,
  };
  await setDoc(doc(db, LORD_LOCK_COLLECTION, LORD_LOCK_DOC_ID), record);
  await appendAdminAuditLog(user, {
    action: 'lord_uid_locked',
    targetUid: user.uid,
    targetLabel: LORD_USERNAME,
    summary: 'Locked LORD administrator privileges immutably to existing Firebase UID.',
  }).catch(() => {});
  return record;
}

export async function getAppUserRecord(uid: string): Promise<ManagedUserRecord | null> {
  if (!isValidFirebaseUid(uid)) return null;
  const snap = await getDoc(doc(db, APP_USERS_COLLECTION, uid));
  if (!snap.exists()) return null;
  const d = snap.data() as Record<string, unknown>;
  const permissions = parsePermissionsJson(d.permissionsJson);
  const status: ManagedAccountStatus =
    d.status === 'suspended' || d.status === 'removed' ? d.status : 'active';
  return {
    uid: String(d.uid || uid),
    username: String(d.username || ''),
    email: normalizeEmail(String(d.email || '')),
    role: 'USER',
    status,
    permissions,
    permissionsJson: JSON.stringify(permissions),
    notes: typeof d.notes === 'string' ? d.notes : '',
    createdByUid: String(d.createdByUid || ''),
    createdAt: String(d.createdAt || ''),
    updatedAt: String(d.updatedAt || ''),
  };
}

/**
 * Live single-document listener for the signed-in USER's allowlist record so
 * status suspensions, removals, or permission toggles made by LORD apply immediately.
 */
export function subscribeAppUserRecord(
  uid: string,
  onRecord: (record: ManagedUserRecord | null) => void,
  onError?: (err: unknown) => void
): () => void {
  if (!isValidFirebaseUid(uid)) return () => {};
  return onSnapshot(
    doc(db, APP_USERS_COLLECTION, uid),
    (snap) => {
      if (!snap.exists()) {
        onRecord(null);
        return;
      }
      const d = snap.data() as Record<string, unknown>;
      const permissions = parsePermissionsJson(d.permissionsJson);
      const status: ManagedAccountStatus =
        d.status === 'suspended' || d.status === 'removed' ? d.status : 'active';
      onRecord({
        uid: String(d.uid || uid),
        username: String(d.username || ''),
        email: normalizeEmail(String(d.email || '')),
        role: 'USER',
        status,
        permissions,
        permissionsJson: JSON.stringify(permissions),
        notes: typeof d.notes === 'string' ? d.notes : '',
        createdByUid: String(d.createdByUid || ''),
        createdAt: String(d.createdAt || ''),
        updatedAt: String(d.updatedAt || ''),
      });
    },
    (err) => {
      onError?.(err);
    }
  );
}

export async function listManagedUsers(): Promise<ManagedUserRecord[]> {
  const q = query(collection(db, APP_USERS_COLLECTION), limit(100));
  const snap = await getDocs(q);
  const out: ManagedUserRecord[] = [];
  snap.forEach((docSnap) => {
    const d = docSnap.data() as Record<string, unknown>;
    const permissions = parsePermissionsJson(d.permissionsJson);
    const status: ManagedAccountStatus =
      d.status === 'suspended' || d.status === 'removed' ? d.status : 'active';
    out.push({
      uid: String(d.uid || docSnap.id),
      username: String(d.username || ''),
      email: normalizeEmail(String(d.email || '')),
      role: 'USER',
      status,
      permissions,
      permissionsJson: JSON.stringify(permissions),
      notes: typeof d.notes === 'string' ? d.notes : '',
      createdByUid: String(d.createdByUid || ''),
      createdAt: String(d.createdAt || ''),
      updatedAt: String(d.updatedAt || ''),
    });
  });
  return out.sort((a, b) => a.username.localeCompare(b.username));
}

export async function upsertManagedUser(
  lordUser: User,
  input: {
    uid: string;
    username: string;
    email: string;
    status: ManagedAccountStatus;
    permissions: UserPermissions;
    notes?: string;
  }
): Promise<ManagedUserRecord> {
  const uid = input.uid.trim();
  const username = normalizeUsername(input.username);
  const email = normalizeEmail(input.email);

  if (!isValidFirebaseUid(uid)) {
    throw new Error('Enter a valid Firebase UID (letters, numbers, "_" or "-").');
  }
  if (uid === lordUser.uid || email === LORD_EMAIL) {
    throw new Error('LORD cannot be registered as a managed USER account.');
  }
  if (!isValidUsername(username) || username.toUpperCase() === LORD_USERNAME) {
    throw new Error('Enter a valid username (2–40 chars, letters/numbers/_.-, cannot be LORD).');
  }
  if (!isValidEmail(email)) {
    throw new Error('Enter a valid email address matching the Firebase Auth user.');
  }

  const now = new Date().toISOString();
  const existingSnap = await getDoc(doc(db, APP_USERS_COLLECTION, uid));
  const permissions = sanitizeUserPermissions(input.permissions);
  const createdAt = existingSnap.exists()
    ? String((existingSnap.data() as { createdAt?: string }).createdAt || now)
    : now;
  const createdByUid = existingSnap.exists()
    ? String((existingSnap.data() as { createdByUid?: string }).createdByUid || lordUser.uid)
    : lordUser.uid;
  const cleanNotes = String(input.notes || '').trim().slice(0, 240);

  const payload = {
    uid,
    username,
    email,
    role: 'USER' as const,
    status: input.status,
    permissionsJson: JSON.stringify(permissions),
    notes: cleanNotes,
    createdByUid,
    createdAt,
    updatedAt: now,
  };

  await setDoc(doc(db, APP_USERS_COLLECTION, uid), payload);
  await appendAdminAuditLog(lordUser, {
    action: existingSnap.exists() ? 'user_permissions_updated' : 'user_registered',
    targetUid: uid,
    targetLabel: username,
    summary: existingSnap.exists()
      ? `Updated USER "${username}" (${input.status}) permissions.`
      : `Registered USER "${username}" (${email}) with status ${input.status}.`,
  }).catch(() => {});

  return {
    ...payload,
    permissions,
  };
}

export async function setManagedUserStatus(
  lordUser: User,
  record: ManagedUserRecord,
  status: ManagedAccountStatus
): Promise<ManagedUserRecord> {
  if (record.uid === lordUser.uid || normalizeEmail(record.email) === LORD_EMAIL) {
    throw new Error('Cannot suspend or remove the LORD administrator account.');
  }
  const now = new Date().toISOString();
  const payload = {
    uid: record.uid,
    username: record.username,
    email: record.email,
    role: 'USER' as const,
    status,
    permissionsJson: JSON.stringify(sanitizeUserPermissions(record.permissions)),
    notes: String(record.notes || '').slice(0, 240),
    createdByUid: record.createdByUid || lordUser.uid,
    createdAt: record.createdAt || now,
    updatedAt: now,
  };
  await setDoc(doc(db, APP_USERS_COLLECTION, record.uid), payload);

  const action: AdminAuditAction =
    status === 'suspended'
      ? 'user_suspended'
      : status === 'removed'
      ? 'user_removed'
      : 'user_reactivated';
  await appendAdminAuditLog(lordUser, {
    action,
    targetUid: record.uid,
    targetLabel: record.username,
    summary: `Set USER "${record.username}" status to ${status}.`,
  }).catch(() => {});

  return {
    ...payload,
    permissions: record.permissions,
  };
}

export async function appendAdminAuditLog(
  actor: User,
  entry: {
    action: AdminAuditAction;
    targetUid?: string;
    targetLabel?: string;
    summary: string;
  }
): Promise<void> {
  const id = `log_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const payload: AdminAuditLogEntry = {
    id,
    actorUid: actor.uid,
    action: entry.action,
    targetUid: entry.targetUid && isValidFirebaseUid(entry.targetUid) ? entry.targetUid : '',
    targetLabel: String(entry.targetLabel || '').slice(0, 80),
    summary: String(entry.summary || '').slice(0, 320),
    createdAt: new Date().toISOString(),
  };
  await setDoc(doc(db, ADMIN_AUDIT_COLLECTION, id), payload);
}

export async function listAdminAuditLogs(maxCount = 40): Promise<AdminAuditLogEntry[]> {
  const q = query(
    collection(db, ADMIN_AUDIT_COLLECTION),
    orderBy('createdAt', 'desc'),
    limit(Math.min(Math.max(1, maxCount), 100))
  );
  const snap = await getDocs(q);
  const out: AdminAuditLogEntry[] = [];
  snap.forEach((docSnap) => {
    const d = docSnap.data() as Record<string, unknown>;
    out.push({
      id: String(d.id || docSnap.id),
      actorUid: String(d.actorUid || ''),
      action: String(d.action || 'user_permissions_updated') as AdminAuditAction,
      targetUid: typeof d.targetUid === 'string' ? d.targetUid : '',
      targetLabel: typeof d.targetLabel === 'string' ? d.targetLabel : '',
      summary: String(d.summary || ''),
      createdAt: String(d.createdAt || ''),
    });
  });
  return out;
}
