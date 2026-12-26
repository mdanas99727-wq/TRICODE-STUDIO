import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  EmailAuthProvider,
  signInWithPopup,
  signInWithEmailAndPassword,
  linkWithCredential,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  updatePassword,
  sendPasswordResetEmail,
  sendEmailVerification,
  signOut,
  onAuthStateChanged,
  User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  collection,
  getDocs,
  setDoc,
  deleteDoc,
  onSnapshot,
  query,
  where,
  limit,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { registerAuthTokenGetter } from './authHeaderProvider';
import { assertUidUnchanged } from './accountControlCore';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
registerAuthTokenGetter(async () => {
  if (!auth.currentUser) return null;
  return auth.currentUser.getIdToken();
});
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration (client is offline).');
      return false;
    }
    // Permission denied on default-deny test/connection confirms live reachability
    return true;
  }
}

export async function signInWithGoogle(): Promise<User> {
  const cred = await signInWithPopup(auth, googleProvider);
  return cred.user;
}

export async function reauthenticateCurrentWithGoogle(): Promise<User> {
  const current = auth.currentUser;
  if (!current) throw new Error('No signed-in account found.');
  const cred = await reauthenticateWithPopup(current, googleProvider);
  return cred.user;
}

export async function signInWithPassword(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(auth, email.trim().toLowerCase(), password);
  return cred.user;
}

export function hasLinkedPasswordProvider(user: User | null | undefined): boolean {
  if (!user) return false;
  return user.providerData.some((p) => p.providerId === 'password');
}

export function hasLinkedGoogleProvider(user: User | null | undefined): boolean {
  if (!user) return false;
  return user.providerData.some((p) => p.providerId === 'google.com');
}

/**
 * Links an Email/Password credential to the currently signed-in Google account
 * using Firebase `linkWithCredential`, preserving the exact existing UID and all
 * Firestore collections without creating a duplicate account.
 */
export async function linkPasswordToCurrentUser(
  password: string,
  expectedUid?: string
): Promise<User> {
  const current = auth.currentUser;
  if (!current) throw new Error('Sign in with your existing account first.');
  const uidBefore = current.uid;
  if (expectedUid) {
    assertUidUnchanged(expectedUid, uidBefore);
  }
  if (!current.email) throw new Error('Current account does not have a verified email address.');
  if (hasLinkedPasswordProvider(current)) {
    throw Object.assign(new Error('Password sign-in is already linked to this account.'), {
      code: 'auth/provider-already-linked',
    });
  }
  const credential = EmailAuthProvider.credential(current.email.trim().toLowerCase(), password);
  const result = await linkWithCredential(current, credential);
  assertUidUnchanged(uidBefore, result.user.uid);
  await result.user.reload();
  await result.user.getIdToken(true);
  const refreshed = auth.currentUser ?? result.user;
  assertUidUnchanged(uidBefore, refreshed.uid);
  return refreshed;
}

export async function changePasswordForCurrentUser(
  currentPassword: string,
  newPassword: string
): Promise<void> {
  const current = auth.currentUser;
  if (!current || !current.email) throw new Error('Sign in with your account first.');
  const credential = EmailAuthProvider.credential(current.email.trim().toLowerCase(), currentPassword);
  await reauthenticateWithCredential(current, credential);
  await updatePassword(current, newPassword);
}

export async function sendPasswordResetForAccount(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim().toLowerCase());
}

export async function sendVerificationToCurrentUser(): Promise<void> {
  const current = auth.currentUser;
  if (!current) throw new Error('Sign in first.');
  await sendEmailVerification(current);
}

export async function reloadCurrentUser(): Promise<User | null> {
  const current = auth.currentUser;
  if (!current) return null;
  await current.reload();
  await current.getIdToken(true);
  return auth.currentUser;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export { onAuthStateChanged, doc, getDoc, collection, getDocs, setDoc, deleteDoc, onSnapshot, query, where, limit };
export type { User };
