/**
 * Pure (side-effect-free) logic for Private LORD / USER Account Control.
 * Safe to import directly in Node unit tests without initializing Firebase SDK.
 */

export const LORD_USERNAME = 'LORD';
export const LORD_EMAIL = 'mdanas99727@gmail.com';
export const MIN_ACCOUNT_PASSWORD_LENGTH = 12;

export const LORD_LOCK_COLLECTION = 'systemConfig';
export const LORD_LOCK_DOC_ID = 'lordAccount';
export const APP_USERS_COLLECTION = 'appUsers';
export const ADMIN_AUDIT_COLLECTION = 'adminAuditLogs';

export type ManagedAccountStatus = 'active' | 'suspended' | 'removed';
export type AccountAccessState =
  | 'lord'
  | 'user'
  | 'pending_approval'
  | 'suspended'
  | 'removed'
  | 'unverified_email'
  | 'lord_uid_mismatch';

export interface UserPermissions {
  canUseCloudSync: boolean;
  canUseVault: boolean;
  canUseTerminal: boolean;
  canUseArena: boolean;
  canUseProjects: boolean;
  canUseAnimeStudio: boolean;
  canUseAutoCli: boolean;
}

export const DEFAULT_USER_PERMISSIONS: UserPermissions = {
  canUseCloudSync: true,
  canUseVault: true,
  canUseTerminal: true,
  canUseArena: true,
  canUseProjects: true,
  canUseAnimeStudio: true,
  canUseAutoCli: true,
};

export const LORD_FULL_PERMISSIONS: UserPermissions = {
  canUseCloudSync: true,
  canUseVault: true,
  canUseTerminal: true,
  canUseArena: true,
  canUseProjects: true,
  canUseAnimeStudio: true,
  canUseAutoCli: true,
};

export interface LordAccountLock {
  id: 'lordAccount';
  lordUid: string;
  email: string;
  lockedAt: string;
  updatedAt: string;
}

export interface ManagedUserRecord {
  uid: string;
  username: string;
  email: string;
  role: 'USER';
  status: ManagedAccountStatus;
  permissions: UserPermissions;
  permissionsJson: string;
  notes?: string;
  createdByUid: string;
  createdAt: string;
  updatedAt: string;
}

export type AdminAuditAction =
  | 'lord_uid_locked'
  | 'lord_password_linked'
  | 'lord_password_updated'
  | 'lord_reset_sent'
  | 'user_registered'
  | 'user_permissions_updated'
  | 'user_suspended'
  | 'user_reactivated'
  | 'user_removed'
  | 'user_reset_sent';

export interface AdminAuditLogEntry {
  id: string;
  actorUid: string;
  action: AdminAuditAction;
  targetUid?: string;
  targetLabel?: string;
  summary: string;
  createdAt: string;
}

const FIREBASE_UID_RE = /^[a-zA-Z0-9_-]{1,128}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const USERNAME_RE = /^[a-zA-Z0-9_.-]{2,40}$/;

export function isValidFirebaseUid(uid: unknown): uid is string {
  return typeof uid === 'string' && FIREBASE_UID_RE.test(uid.trim());
}

export function normalizeEmail(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  const e = normalizeEmail(raw);
  return e.length >= 5 && e.length <= 320 && EMAIL_RE.test(e);
}

export function normalizeUsername(raw: string): string {
  return String(raw || '').trim();
}

export function isValidUsername(raw: string): boolean {
  const u = normalizeUsername(raw);
  return USERNAME_RE.test(u);
}

/**
 * Resolves a login identifier typed in the private login form.
 * Maps the `LORD` username alias directly to the verified admin email (`mdanas99727@gmail.com`).
 * Managed `USER` accounts must enter their assigned email address because public
 * username-to-email lookup is intentionally disabled to preserve email-enumeration privacy.
 */
export function resolveLoginEmail(identifier: string): {
  ok: true;
  email: string;
  isLordAlias: boolean;
} | {
  ok: false;
  error: string;
} {
  const trimmed = String(identifier || '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Enter your assigned email address (or username "LORD").' };
  }
  if (trimmed.toUpperCase() === LORD_USERNAME) {
    return { ok: true, email: LORD_EMAIL, isLordAlias: true };
  }
  const normalized = normalizeEmail(trimmed);
  if (isValidEmail(normalized)) {
    return {
      ok: true,
      email: normalized,
      isLordAlias: normalized === LORD_EMAIL,
    };
  }
  return {
    ok: false,
    error:
      'Only "LORD" resolves automatically as a username. Managed USER accounts must sign in with their assigned email address (public username lookup is disabled for privacy).',
  };
}

/**
 * Enforces the 12+ character strong password policy matching Firebase Console settings.
 */
export function validateStrongPassword(password: string): {
  ok: boolean;
  error?: string;
} {
  if (typeof password !== 'string' || password.length < MIN_ACCOUNT_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at least ${MIN_ACCOUNT_PASSWORD_LENGTH} characters long.`,
    };
  }
  if (!password.trim() || password.trim().length < MIN_ACCOUNT_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password cannot rely on leading or trailing spaces (minimum ${MIN_ACCOUNT_PASSWORD_LENGTH} characters).`,
    };
  }
  const hasLower = /[a-z]/.test(password);
  const hasUpper = /[A-Z]/.test(password);
  const hasDigit = /\d/.test(password);
  const hasSymbol = /[^a-zA-Z0-9\s]/.test(password);
  const variety = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;
  if (variety < 3) {
    return {
      ok: false,
      error: 'Include at least 3 of: uppercase letters, lowercase letters, numbers, and symbols.',
    };
  }
  return { ok: true };
}

export function sanitizeUserPermissions(raw: unknown): UserPermissions {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const boolOr = (key: keyof UserPermissions, fallback: boolean) =>
    typeof src[key] === 'boolean' ? (src[key] as boolean) : fallback;
  return {
    canUseCloudSync: boolOr('canUseCloudSync', true),
    canUseVault: boolOr('canUseVault', true),
    canUseTerminal: boolOr('canUseTerminal', true),
    canUseArena: boolOr('canUseArena', true),
    canUseProjects: boolOr('canUseProjects', true),
    canUseAnimeStudio: boolOr('canUseAnimeStudio', true),
    canUseAutoCli: boolOr('canUseAutoCli', true),
  };
}

export function parsePermissionsJson(raw: unknown): UserPermissions {
  if (typeof raw !== 'string' || !raw.trim()) return { ...DEFAULT_USER_PERMISSIONS };
  try {
    return sanitizeUserPermissions(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_USER_PERMISSIONS };
  }
}

export function isLordIdentity(params: {
  uid?: string | null;
  email?: string | null;
  emailVerified?: boolean | null;
  lockedLordUid?: string | null;
}): boolean {
  if (!params.uid || !isValidFirebaseUid(params.uid)) return false;
  if (!params.emailVerified) return false;
  if (normalizeEmail(params.email || '') !== LORD_EMAIL) return false;
  if (params.lockedLordUid && params.lockedLordUid !== params.uid) return false;
  return true;
}

export function evaluateAccountAccessState(params: {
  uid: string;
  email: string | null;
  emailVerified: boolean;
  lockedLordUid: string | null;
  managedRecord: ManagedUserRecord | null;
}): {
  state: AccountAccessState;
  permissions: UserPermissions;
  isLord: boolean;
} {
  const emailNorm = normalizeEmail(params.email || '');
  if (emailNorm === LORD_EMAIL) {
    if (!params.emailVerified) {
      return { state: 'unverified_email', permissions: { ...DEFAULT_USER_PERMISSIONS }, isLord: false };
    }
    if (params.lockedLordUid && params.lockedLordUid !== params.uid) {
      return { state: 'lord_uid_mismatch', permissions: { ...DEFAULT_USER_PERMISSIONS }, isLord: false };
    }
    return { state: 'lord', permissions: { ...LORD_FULL_PERMISSIONS }, isLord: true };
  }

  if (!params.emailVerified) {
    return { state: 'unverified_email', permissions: { ...DEFAULT_USER_PERMISSIONS }, isLord: false };
  }
  if (!params.managedRecord) {
    return { state: 'pending_approval', permissions: { ...DEFAULT_USER_PERMISSIONS }, isLord: false };
  }
  if (params.managedRecord.status === 'suspended') {
    return { state: 'suspended', permissions: { ...DEFAULT_USER_PERMISSIONS }, isLord: false };
  }
  if (params.managedRecord.status === 'removed') {
    return { state: 'removed', permissions: { ...DEFAULT_USER_PERMISSIONS }, isLord: false };
  }
  return {
    state: 'user',
    permissions: sanitizeUserPermissions(params.managedRecord.permissions),
    isLord: false,
  };
}

export const LINK_ACCOUNT_PATH = '/link-account';

export function isLinkAccountRoute(loc: {
  pathname?: string;
  search?: string;
  hash?: string;
}): boolean {
  const pathname = (loc.pathname || '').replace(/\/+$/, '');
  if (pathname === LINK_ACCOUNT_PATH) return true;
  const search = new URLSearchParams(loc.search || '');
  if (search.get('view') === 'link-account' || search.get('mode') === 'link-account') return true;
  const hash = (loc.hash || '').replace(/\/+$/, '');
  return hash === '#/link-account' || hash === '#link-account';
}

export function assertUidUnchanged(beforeUid: string, afterUid: string): void {
  if (!beforeUid || !isValidFirebaseUid(beforeUid) || !afterUid || !isValidFirebaseUid(afterUid)) {
    throw new Error('Firebase UID validation failed during account linking.');
  }
  if (beforeUid !== afterUid) {
    throw new Error(
      `Security abort: Firebase UID changed unexpectedly during linking (expected ${beforeUid}, got ${afterUid}).`
    );
  }
}

export type ProviderMigrationReason =
  | 'ready'
  | 'invalid_uid'
  | 'missing_email'
  | 'unverified_email'
  | 'lord_uid_mismatch'
  | 'not_approved'
  | 'suspended'
  | 'removed'
  | 'missing_google'
  | 'already_linked';

export function evaluateProviderMigrationEligibility(params: {
  uid: string | null | undefined;
  email: string | null | undefined;
  emailVerified: boolean;
  hasGoogleProvider: boolean;
  hasPasswordProvider: boolean;
  accessState: AccountAccessState | null;
}): {
  eligible: boolean;
  reason: ProviderMigrationReason;
  message: string;
} {
  if (!params.uid || !isValidFirebaseUid(params.uid)) {
    return {
      eligible: false,
      reason: 'invalid_uid',
      message: 'A valid existing Firebase UID is required before linking a password.',
    };
  }
  if (!params.email || !isValidEmail(normalizeEmail(params.email))) {
    return {
      eligible: false,
      reason: 'missing_email',
      message: 'This account does not have a valid email address attached.',
    };
  }
  if (!params.emailVerified || params.accessState === 'unverified_email') {
    return {
      eligible: false,
      reason: 'unverified_email',
      message: 'Verify your email address and refresh your auth status before linking a password.',
    };
  }
  if (params.accessState === 'lord_uid_mismatch') {
    return {
      eligible: false,
      reason: 'lord_uid_mismatch',
      message: 'LORD administrator privileges are locked to a different UID. Linking is blocked.',
    };
  }
  if (params.accessState === 'suspended') {
    return {
      eligible: false,
      reason: 'suspended',
      message: 'This account is suspended. Password linking is blocked until reactivated by LORD.',
    };
  }
  if (params.accessState === 'removed') {
    return {
      eligible: false,
      reason: 'removed',
      message: 'This account has been disabled. Password linking is blocked.',
    };
  }
  if (params.accessState !== 'lord' && params.accessState !== 'user') {
    return {
      eligible: false,
      reason: 'not_approved',
      message: 'Unapproved accounts cannot link a password or access TriCode Studio. Ask LORD to approve your UID first.',
    };
  }
  if (!params.hasGoogleProvider) {
    return {
      eligible: false,
      reason: 'missing_google',
      message: 'This migration screen is only for existing Google-authenticated accounts.',
    };
  }
  if (params.hasPasswordProvider) {
    return {
      eligible: false,
      reason: 'already_linked',
      message: 'Password sign-in is already linked to this UID. No re-linking is needed.',
    };
  }
  return {
    eligible: true,
    reason: 'ready',
    message: 'Eligible to link Email/Password directly to this existing Google UID.',
  };
}

export const MODE_PERMISSION_MAP: Partial<Record<string, keyof UserPermissions>> = {
  terminal: 'canUseTerminal',
  'auto-cli': 'canUseAutoCli',
  'anime-studio': 'canUseAnimeStudio',
  projects: 'canUseProjects',
  arena: 'canUseArena',
};

export const STUDIO_MODE_ORDER = [
  'projects',
  'terminal',
  'auto-cli',
  'anime-studio',
  'chat',
  'arena',
  'library',
  'settings',
] as const;

export function canAccessFeature(
  accessState: AccountAccessState | null,
  permissions: UserPermissions,
  feature: keyof UserPermissions
): boolean {
  if (accessState === 'lord') return true;
  if (accessState !== 'user') return false;
  return Boolean(permissions[feature]);
}

/**
 * Checks whether a workspace view mode may be opened under the current account state.
 * Signed-out local mode (`accessState === null`) retains access to local studio views.
 * `LORD` retains full access. Active `USER` accounts are checked against `MODE_PERMISSION_MAP`.
 * All blocked account states are denied fail-closed.
 */
export function isModeAllowed(
  mode: string,
  accessState: AccountAccessState | null,
  permissions: UserPermissions
): boolean {
  if (accessState === null) return true;
  if (accessState === 'lord') return true;
  if (accessState !== 'user') return false;
  const requiredPerm = MODE_PERMISSION_MAP[mode];
  if (!requiredPerm) return true;
  return Boolean(permissions[requiredPerm]);
}

export function getFirstAllowedMode(
  accessState: AccountAccessState | null,
  permissions: UserPermissions
): string {
  for (const candidate of STUDIO_MODE_ORDER) {
    if (isModeAllowed(candidate, accessState, permissions)) {
      return candidate;
    }
  }
  return 'chat';
}

/**
 * Translates Firebase Auth errors into safe, actionable user messages while respecting
 * Firebase email enumeration protection.
 */
export function formatAccountAuthError(err: unknown): string {
  const rawCode = (err as { code?: string })?.code || '';
  const msg =
    err instanceof Error
      ? err.message
      : typeof (err as { message?: unknown })?.message === 'string'
        ? String((err as { message: string }).message)
        : String(err || '');

  switch (rawCode) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email address or password.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a while before trying again.';
    case 'auth/requires-recent-login':
      return 'For security, please re-authenticate with Google Sign-In first, then try linking or changing your password again.';
    case 'auth/provider-already-linked':
      return 'A password credential is already linked to this account.';
    case 'auth/credential-already-in-use':
    case 'auth/email-already-in-use':
      return 'This email credential is already associated with another account. No changes were made.';
    case 'auth/weak-password':
      return `Password does not meet the strong password policy (minimum ${MIN_ACCOUNT_PASSWORD_LENGTH} characters).`;
    case 'auth/operation-not-allowed':
      return 'This sign-in method is disabled in Firebase Console. Contact the administrator.';
    case 'auth/user-disabled':
      return 'This account has been disabled.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/network-request-failed':
      return 'Network error while reaching Firebase Authentication. Check your connection and try again.';
    case 'permission-denied':
      return `Access denied by Firestore security rules. Check that updated firestore.rules are deployed, you are signed in as ${LORD_EMAIL}, and your email is verified (click Refresh Auth Status to update your token).`;
    default:
      if (msg.includes('permission-denied') || msg.includes('Missing or insufficient permissions')) {
        return `Access denied by Firestore security rules. Check that updated firestore.rules are deployed, you are signed in as ${LORD_EMAIL}, and your email is verified (click Refresh Auth Status to update your token).`;
      }
      return msg || 'Authentication request failed.';
  }
}
