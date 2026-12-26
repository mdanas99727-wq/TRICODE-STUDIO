import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  History,
  KeyRound,
  Loader2,
  Lock,
  Mail,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  UserMinus,
  UserPlus,
  UserX,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  DEFAULT_USER_PERMISSIONS,
  LORD_EMAIL,
  LORD_USERNAME,
  MIN_ACCOUNT_PASSWORD_LENGTH,
  appendAdminAuditLog,
  formatAccountAuthError,
  getLordLockRecordStrict,
  listAdminAuditLogs,
  listManagedUsers,
  lockLordAdminUid,
  setManagedUserStatus,
  upsertManagedUser,
  validateStrongPassword,
  type AccountAccessState,
  type AdminAuditLogEntry,
  type LordAccountLock,
  type ManagedAccountStatus,
  type ManagedUserRecord,
  type UserPermissions,
} from '../lib/accountControl';
import {
  changePasswordForCurrentUser,
  hasLinkedGoogleProvider,
  hasLinkedPasswordProvider,
  linkPasswordToCurrentUser,
  reauthenticateCurrentWithGoogle,
  reloadCurrentUser,
  sendPasswordResetForAccount,
  sendVerificationToCurrentUser,
} from '../lib/firebase';

const PERMISSION_LABELS: Array<{ key: keyof UserPermissions; label: string }> = [
  { key: 'canUseCloudSync', label: 'Cloud Sync' },
  { key: 'canUseVault', label: 'Key Vault' },
  { key: 'canUseTerminal', label: 'Terminal' },
  { key: 'canUseArena', label: 'Compare Arena' },
  { key: 'canUseProjects', label: 'Projects' },
  { key: 'canUseAnimeStudio', label: 'Anime Studio' },
  { key: 'canUseAutoCli', label: 'Auto CLI' },
];

const LS_PW_LOGIN_TESTED_KEY = 'tricode_lord_pw_login_tested_v1';

export interface AdminAccountPanelProps {
  currentUser: User | null;
  accessState: AccountAccessState | null;
  permissions: UserPermissions;
  onUserUpdated?: (u: User) => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

export const AdminAccountPanel: React.FC<AdminAccountPanelProps> = ({
  currentUser,
  accessState,
  permissions,
  onUserUpdated,
  onToast,
}) => {
  const isLord = accessState === 'lord';
  const [lordLock, setLordLock] = useState<LordAccountLock | null>(null);
  const [lockLoading, setLockLoading] = useState(false);

  // Linking / changing password state (never persisted or logged)
  const [linkPassword, setLinkPassword] = useState('');
  const [linkPasswordConfirm, setLinkPasswordConfirm] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [needsRecentReauth, setNeedsRecentReauth] = useState(false);
  const [passwordLinked, setPasswordLinked] = useState<boolean>(hasLinkedPasswordProvider(currentUser));
  const [googleLinked, setGoogleLinked] = useState<boolean>(hasLinkedGoogleProvider(currentUser));
  const [emailVerified, setEmailVerified] = useState<boolean>(Boolean(currentUser?.emailVerified));
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [refreshAuthBusy, setRefreshAuthBusy] = useState(false);
  const [firestoreDiagError, setFirestoreDiagError] = useState<string | null>(null);
  const [pwLoginTested, setPwLoginTested] = useState<boolean>(() => {
    try {
      return localStorage.getItem(LS_PW_LOGIN_TESTED_KEY) === 'true';
    } catch {
      return false;
    }
  });

  // Change password state (once linked)
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordConfirm, setNewPasswordConfirm] = useState('');
  const [changeBusy, setChangeBusy] = useState(false);
  const [resetBusy, setResetBusy] = useState(false);

  // Managed USER state (LORD only)
  const [managedUsers, setManagedUsers] = useState<ManagedUserRecord[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [formUid, setFormUid] = useState('');
  const [formUsername, setFormUsername] = useState('');
  const [formEmail, setFormEmail] = useState('');
  const [formStatus, setFormStatus] = useState<ManagedAccountStatus>('active');
  const [formNotes, setFormNotes] = useState('');
  const [formPermissions, setFormPermissions] = useState<UserPermissions>({ ...DEFAULT_USER_PERMISSIONS });
  const [saveUserBusy, setSaveUserBusy] = useState(false);
  const [userActionUid, setUserActionUid] = useState<string | null>(null);

  // Audit logs (lazy-loaded on demand to conserve Firestore quota)
  const [auditLogs, setAuditLogs] = useState<AdminAuditLogEntry[]>([]);
  const [auditLoaded, setAuditLoaded] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);

  useEffect(() => {
    setPasswordLinked(hasLinkedPasswordProvider(currentUser));
    setGoogleLinked(hasLinkedGoogleProvider(currentUser));
    setEmailVerified(Boolean(currentUser?.emailVerified));
  }, [currentUser]);

  const loadLordData = useCallback(async () => {
    if (!isLord || !currentUser) return;
    setUsersLoading(true);
    setFirestoreDiagError(null);
    try {
      const [lockResult, usersResult] = await Promise.allSettled([
        getLordLockRecordStrict(),
        listManagedUsers(),
      ]);
      const errors: string[] = [];
      if (lockResult.status === 'fulfilled') {
        setLordLock(lockResult.value);
      } else {
        errors.push(`UID lock read: ${formatAccountAuthError(lockResult.reason)}`);
      }
      if (usersResult.status === 'fulfilled') {
        setManagedUsers(usersResult.value);
      } else {
        errors.push(`USER allowlist read: ${formatAccountAuthError(usersResult.reason)}`);
      }
      if (errors.length > 0) {
        setFirestoreDiagError(errors[0]);
      }
    } catch (err) {
      const formatted = formatAccountAuthError(err);
      setFirestoreDiagError(formatted);
      onToast(formatted, 'error');
    } finally {
      setUsersLoading(false);
    }
  }, [isLord, currentUser, onToast]);

  useEffect(() => {
    if (isLord) {
      void loadLordData();
    }
  }, [isLord, loadLordData]);

  if (!currentUser) return null;

  const handleCopyUid = async () => {
    try {
      await navigator.clipboard.writeText(currentUser.uid);
      onToast('Copied Firebase UID to clipboard.', 'success');
    } catch {
      onToast('Copy failed — select and copy the UID manually.', 'error');
    }
  };

  const handleLockLordUid = async () => {
    if (!isLord) return;
    setLockLoading(true);
    try {
      const rec = await lockLordAdminUid(currentUser);
      setLordLock(rec);
      onToast('LORD administrator privileges are now immutably locked to this UID.', 'success');
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setLockLoading(false);
    }
  };

  const handleReauthGoogle = async () => {
    setLinkBusy(true);
    try {
      const u = await reauthenticateCurrentWithGoogle();
      setNeedsRecentReauth(false);
      onUserUpdated?.(u);
      setPasswordLinked(hasLinkedPasswordProvider(u));
      setGoogleLinked(hasLinkedGoogleProvider(u));
      onToast('Re-authenticated with Google. You can now link your password.', 'success');
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleLinkPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    const policy = validateStrongPassword(linkPassword);
    if (!policy.ok) {
      onToast(policy.error || 'Weak password.', 'error');
      return;
    }
    if (linkPassword !== linkPasswordConfirm) {
      onToast('Passwords do not match.', 'error');
      return;
    }
    setLinkBusy(true);
    setNeedsRecentReauth(false);
    const expectedUid = currentUser.uid;
    try {
      const updatedUser = await linkPasswordToCurrentUser(linkPassword, expectedUid);
      if (updatedUser.uid !== expectedUid) {
        throw new Error('Security abort: Firebase UID changed unexpectedly during linking.');
      }
      setLinkPassword('');
      setLinkPasswordConfirm('');
      setPasswordLinked(true);
      onUserUpdated?.(updatedUser);
      // Lock LORD UID immediately on successful linking if not locked yet
      let lockError: string | null = null;
      if (isLord && !lordLock) {
        try {
          const rec = await lockLordAdminUid(updatedUser);
          setLordLock(rec);
        } catch (err) {
          lockError = formatAccountAuthError(err);
          setFirestoreDiagError(`UID lock write: ${lockError}`);
        }
      }
      if (isLord) {
        await appendAdminAuditLog(updatedUser, {
          action: 'lord_password_linked',
          targetUid: updatedUser.uid,
          targetLabel: LORD_USERNAME,
          summary: 'Linked Email/Password credential to existing LORD Google UID via linkWithCredential.',
        }).catch(() => {});
      }
      if (lockError) {
        onToast(
          `Password linked to your existing UID. UID lock was not saved yet (${lockError}). Do not re-link.`,
          'info'
        );
      } else {
        onToast('Password linked to your existing UID. All 16 data subcollections are preserved.', 'success');
      }
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/requires-recent-login') {
        setNeedsRecentReauth(true);
      } else if (code === 'auth/provider-already-linked') {
        setPasswordLinked(true);
      }
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentPassword) {
      onToast('Enter your current password.', 'error');
      return;
    }
    const policy = validateStrongPassword(newPassword);
    if (!policy.ok) {
      onToast(policy.error || 'Weak password.', 'error');
      return;
    }
    if (newPassword !== newPasswordConfirm) {
      onToast('New passwords do not match.', 'error');
      return;
    }
    setChangeBusy(true);
    try {
      await changePasswordForCurrentUser(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setNewPasswordConfirm('');
      if (isLord) {
        await appendAdminAuditLog(currentUser, {
          action: 'lord_password_updated',
          targetUid: currentUser.uid,
          targetLabel: LORD_USERNAME,
          summary: 'Updated LORD account password.',
        }).catch(() => {});
      }
      onToast('Password updated successfully.', 'success');
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setChangeBusy(false);
    }
  };

  const handleSendSelfReset = async () => {
    const email = currentUser.email || (isLord ? LORD_EMAIL : '');
    if (!email) return;
    setResetBusy(true);
    try {
      await sendPasswordResetForAccount(email);
      if (isLord) {
        await appendAdminAuditLog(currentUser, {
          action: 'lord_reset_sent',
          targetUid: currentUser.uid,
          targetLabel: LORD_USERNAME,
          summary: `Triggered built-in Firebase password-reset email for ${email}.`,
        }).catch(() => {});
      }
      onToast(`Password-reset email requested for ${email}. Check inbox and spam.`, 'success');
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setResetBusy(false);
    }
  };

  const handleSendVerificationEmail = async () => {
    setVerifyBusy(true);
    try {
      await sendVerificationToCurrentUser();
      const emailLabel = currentUser.email || 'your email';
      onToast(`Verification email sent to ${emailLabel}. Open the link, then click "Refresh Auth Status".`, 'success');
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleRefreshAuthStatus = async (alsoLoadFirestore = false) => {
    setRefreshAuthBusy(true);
    try {
      const refreshed = await reloadCurrentUser();
      if (!refreshed) {
        onToast('No signed-in Firebase user found.', 'error');
        return;
      }
      const nextVerified = Boolean(refreshed.emailVerified);
      const nextGoogle = hasLinkedGoogleProvider(refreshed);
      const nextPassword = hasLinkedPasswordProvider(refreshed);
      setEmailVerified(nextVerified);
      setGoogleLinked(nextGoogle);
      setPasswordLinked(nextPassword);
      onUserUpdated?.(refreshed);
      onToast(
        `Auth refreshed — Email: ${nextVerified ? 'Verified' : 'Unverified'}, Google: ${nextGoogle ? 'Linked' : 'Not linked'}, Password: ${nextPassword ? 'Linked' : 'Not linked'}.`,
        nextVerified ? 'success' : 'info'
      );
      if (alsoLoadFirestore && isLord && nextVerified) {
        await loadLordData();
      }
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setRefreshAuthBusy(false);
    }
  };

  const togglePwLoginTested = () => {
    const next = !pwLoginTested;
    setPwLoginTested(next);
    try {
      localStorage.setItem(LS_PW_LOGIN_TESTED_KEY, next ? 'true' : 'false');
    } catch {
      // ignore storage errors
    }
    onToast(
      next
        ? 'Marked password sign-in verified. Google Sign-In stays available as fallback until you choose to disable it.'
        : 'Unmarked password sign-in verification.',
      'info'
    );
  };

  const resetUserForm = () => {
    setEditingUid(null);
    setFormUid('');
    setFormUsername('');
    setFormEmail('');
    setFormStatus('active');
    setFormNotes('');
    setFormPermissions({ ...DEFAULT_USER_PERMISSIONS });
  };

  const handleEditUser = (rec: ManagedUserRecord) => {
    setEditingUid(rec.uid);
    setFormUid(rec.uid);
    setFormUsername(rec.username);
    setFormEmail(rec.email);
    setFormStatus(rec.status);
    setFormNotes(rec.notes || '');
    setFormPermissions({ ...rec.permissions });
  };

  const handleSaveManagedUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isLord) return;
    setSaveUserBusy(true);
    try {
      const saved = await upsertManagedUser(currentUser, {
        uid: formUid,
        username: formUsername,
        email: formEmail,
        status: formStatus,
        permissions: formPermissions,
        notes: formNotes,
      });
      setManagedUsers((prev) => {
        const rest = prev.filter((u) => u.uid !== saved.uid);
        return [...rest, saved].sort((a, b) => a.username.localeCompare(b.username));
      });
      resetUserForm();
      onToast(`Saved USER account "${saved.username}" (${saved.status}).`, 'success');
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setSaveUserBusy(false);
    }
  };

  const handleSetStatus = async (rec: ManagedUserRecord, nextStatus: ManagedAccountStatus) => {
    if (!isLord) return;
    setUserActionUid(rec.uid);
    try {
      const updated = await setManagedUserStatus(currentUser, rec, nextStatus);
      setManagedUsers((prev) => prev.map((u) => (u.uid === updated.uid ? updated : u)));
      onToast(`Updated "${rec.username}" status to ${nextStatus}.`, 'success');
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setUserActionUid(null);
    }
  };

  const handleSendUserReset = async (rec: ManagedUserRecord) => {
    if (!isLord) return;
    setUserActionUid(rec.uid);
    try {
      await sendPasswordResetForAccount(rec.email);
      await appendAdminAuditLog(currentUser, {
        action: 'user_reset_sent',
        targetUid: rec.uid,
        targetLabel: rec.username,
        summary: `Sent built-in Firebase password-reset email to USER "${rec.username}".`,
      }).catch(() => {});
      onToast(`Password-reset email sent to ${rec.email}.`, 'success');
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setUserActionUid(null);
    }
  };

  const handleLoadAuditLogs = async () => {
    if (!isLord) return;
    setAuditLoading(true);
    try {
      const rows = await listAdminAuditLogs(40);
      setAuditLogs(rows);
      setAuditLoaded(true);
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setAuditLoading(false);
    }
  };

  // Regular USER view — strictly isolated, zero admin controls
  if (!isLord) {
    return (
      <section id="account-security-panel" className="space-y-3 rounded-xl border border-tc-border bg-tc-panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-tc-accent-text" />
            <h2 className="text-sm font-semibold text-tc-text">Account Security</h2>
            <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[10px] text-tc-text-2">
              USER
            </span>
          </div>
          <span className="font-mono text-[10.5px] text-tc-muted">{currentUser.email}</span>
        </div>

        <div className="flex flex-wrap gap-1.5 text-[10.5px]">
          <span
            className={`rounded border px-2 py-0.5 font-mono ${
              emailVerified
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
            }`}
          >
            Email: {emailVerified ? 'Verified' : 'Unverified'}
          </span>
          <span
            className={`rounded border px-2 py-0.5 font-mono ${
              googleLinked
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-tc-border text-tc-subtle'
            }`}
          >
            Google: {googleLinked ? 'Linked' : 'Not linked'}
          </span>
          <span
            className={`rounded border px-2 py-0.5 font-mono ${
              passwordLinked
                ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
            }`}
          >
            Password: {passwordLinked ? 'Linked' : 'Not linked'}
          </span>
        </div>

        <div className="flex flex-wrap gap-1.5 text-[10.5px]">
          {PERMISSION_LABELS.map(({ key, label }) => (
            <span
              key={key}
              className={`rounded border px-2 py-0.5 ${
                permissions[key]
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-tc-border bg-tc-surface text-tc-subtle line-through'
              }`}
            >
              {label}
            </span>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          {!emailVerified && (
            <button
              type="button"
              onClick={handleSendVerificationEmail}
              disabled={verifyBusy}
              className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11.5px] font-medium text-amber-700 hover:bg-amber-500/20 disabled:opacity-60 dark:text-amber-300"
            >
              {verifyBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
              <span>Send Verification Email</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleRefreshAuthStatus(false)}
            disabled={refreshAuthBusy}
            className="flex items-center gap-1.5 rounded-lg border border-tc-border bg-tc-surface px-3 py-1.5 text-[11.5px] font-medium text-tc-text hover:bg-tc-elevated disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshAuthBusy ? 'animate-spin' : ''}`} />
            <span>Refresh Auth Status</span>
          </button>
          <button
            type="button"
            onClick={handleSendSelfReset}
            disabled={resetBusy}
            className="flex items-center gap-1.5 rounded-lg border border-tc-border-strong bg-tc-surface px-3 py-1.5 text-[11.5px] font-medium text-tc-text hover:bg-tc-elevated disabled:opacity-60"
          >
            {resetBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
            <span>Send Password Reset Email</span>
          </button>
        </div>

        {!passwordLinked && googleLinked && emailVerified && (
          <form
            id="user-link-password-form"
            onSubmit={handleLinkPassword}
            className="space-y-2 rounded-lg border border-tc-accent/35 bg-tc-surface p-3"
          >
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-tc-text">
              <KeyRound className="h-3.5 w-3.5 text-tc-accent-text" />
              <span>Link Password to Existing UID</span>
            </div>
            <p className="text-[11px] leading-relaxed text-tc-muted">
              Uses Firebase <code className="font-mono">linkWithCredential</code> on UID{' '}
              <code className="font-mono text-tc-text-2">{currentUser.uid}</code> so you can use Private Sign In without creating a duplicate account or unlinking Google.
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <input
                type="password"
                autoComplete="new-password"
                value={linkPassword}
                onChange={(e) => setLinkPassword(e.target.value)}
                placeholder={`New password (min ${MIN_ACCOUNT_PASSWORD_LENGTH} chars)`}
                className="rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
                required
              />
              <input
                type="password"
                autoComplete="new-password"
                value={linkPasswordConfirm}
                onChange={(e) => setLinkPasswordConfirm(e.target.value)}
                placeholder="Confirm new password"
                className="rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
                required
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={linkBusy}
                className="tc-accent-gradient flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-semibold text-white disabled:opacity-60"
              >
                {linkBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
                <span>{linkBusy ? 'Linking…' : 'Link Password'}</span>
              </button>
              {needsRecentReauth && (
                <button
                  type="button"
                  onClick={() => void handleReauthGoogle()}
                  disabled={linkBusy}
                  className="rounded-lg border border-amber-500/45 bg-amber-500/10 px-3 py-1.5 text-[11.5px] font-medium text-amber-800 hover:bg-amber-500/20 disabled:opacity-60 dark:text-amber-200"
                >
                  Re-authenticate with Google
                </button>
              )}
            </div>
          </form>
        )}

        {passwordLinked && (
          <form onSubmit={handleChangePassword} className="grid gap-2 pt-2 sm:grid-cols-3">
            <input
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="Current password"
              autoComplete="current-password"
              className="rounded-lg border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
              required
            />
            <input
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="New password (12+ chars)"
              autoComplete="new-password"
              className="rounded-lg border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
              required
            />
            <div className="flex gap-2">
              <input
                type="password"
                value={newPasswordConfirm}
                onChange={(e) => setNewPasswordConfirm(e.target.value)}
                placeholder="Confirm new"
                autoComplete="new-password"
                className="min-w-0 flex-1 rounded-lg border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
                required
              />
              <button
                type="submit"
                disabled={changeBusy}
                className="rounded-lg bg-tc-accent px-3 py-1.5 text-[11.5px] font-semibold text-white hover:brightness-110 disabled:opacity-60"
              >
                Update
              </button>
            </div>
          </form>
        )}
      </section>
    );
  }

  // LORD Administrator Dashboard
  return (
    <section id="lord-admin-dashboard" className="space-y-5 rounded-xl border border-tc-accent/35 bg-tc-panel p-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-tc-border-subtle pb-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <ShieldCheck className="h-4 w-4 text-tc-accent-text" />
            <h2 className="font-display text-sm font-semibold text-tc-text">
              LORD Administrator &amp; Account Control
            </h2>
            <span className="rounded border border-tc-accent/40 bg-tc-accent/10 px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-tc-accent-text">
              ADMIN
            </span>
          </div>
          <p className="text-[11.5px] text-tc-muted">
            Bound exclusively to verified <span className="font-mono text-tc-text">{LORD_EMAIL}</span> and your existing Firebase UID. All 16 data subcollections remain untouched in place.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleRefreshAuthStatus(true)}
          disabled={usersLoading || refreshAuthBusy}
          className="flex items-center gap-1.5 rounded-lg border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] font-medium text-tc-text hover:bg-tc-elevated disabled:opacity-60"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${usersLoading || refreshAuthBusy ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      {!emailVerified && (
        <div
          id="lord-email-verification-banner"
          className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-[11.5px] text-amber-800 dark:text-amber-200"
        >
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="space-y-0.5">
              <p className="font-semibold">Email verification required for Firestore admin access</p>
              <p className="text-[11px] opacity-90">
                Firestore rules require <code className="font-mono">email_verified == true</code> on <span className="font-mono">{currentUser.email || LORD_EMAIL}</span> plus a refreshed ID token. Send a verification email, click the link, then refresh your status.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleSendVerificationEmail}
              disabled={verifyBusy}
              className="flex items-center gap-1.5 rounded-lg border border-amber-500/50 bg-tc-panel px-2.5 py-1.5 text-[11px] font-medium text-tc-text hover:bg-tc-elevated disabled:opacity-60"
            >
              {verifyBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
              <span>Send Verification Email</span>
            </button>
            <button
              type="button"
              onClick={() => void handleRefreshAuthStatus(true)}
              disabled={refreshAuthBusy}
              className="flex items-center gap-1.5 rounded-lg border border-tc-border-strong bg-tc-panel px-2.5 py-1.5 text-[11px] font-medium text-tc-text hover:bg-tc-elevated disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshAuthBusy ? 'animate-spin' : ''}`} />
              <span>Refresh Auth Status</span>
            </button>
          </div>
        </div>
      )}

      {firestoreDiagError && (
        <div
          id="lord-firestore-diagnostics"
          className="flex items-start gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 text-[11px] text-rose-700 dark:text-rose-200"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-1">
            <p className="font-semibold">Firestore access blocked (no data or keys were modified)</p>
            <p className="leading-relaxed opacity-90">{firestoreDiagError}</p>
            <p className="text-[10.5px] opacity-85">
              Common causes: (1) updated <code className="font-mono">firestore.rules</code> are not deployed yet, (2) <code className="font-mono">email_verified</code> is false or your ID token is stale, or (3) a different account/UID is signed in.
            </p>
          </div>
        </div>
      )}

      {/* 1. Identity, Providers & Immutable UID Lock */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2.5 rounded-lg border border-tc-border bg-tc-surface p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-tc-text">Existing LORD Account &amp; UID</span>
            <span
              className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                lordLock && lordLock.lordUid === currentUser.uid
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              }`}
            >
              {lordLock && lordLock.lordUid === currentUser.uid ? 'UID Locked' : 'Lock Pending'}
            </span>
          </div>

          <div className="flex items-center gap-2 rounded border border-tc-border-subtle bg-tc-panel px-2.5 py-1.5 font-mono text-[11px] text-tc-text-2">
            <span className="min-w-0 flex-1 truncate">{currentUser.uid}</span>
            <button
              type="button"
              onClick={handleCopyUid}
              className="shrink-0 text-tc-muted hover:text-tc-text"
              title="Copy UID for ADMIN_UIDS secret"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5 text-[10.5px]">
            <span
              className={`rounded border px-2 py-0.5 font-mono ${
                emailVerified
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              }`}
            >
              Email: {emailVerified ? 'Verified' : 'Unverified'}
            </span>
            <span
              className={`rounded border px-2 py-0.5 font-mono ${
                googleLinked
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-tc-border text-tc-subtle'
              }`}
            >
              Google: {googleLinked ? 'Linked' : 'Not linked'}
            </span>
            <span
              className={`rounded border px-2 py-0.5 font-mono ${
                passwordLinked
                  ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
              }`}
            >
              Password: {passwordLinked ? 'Linked' : 'Not linked yet'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!emailVerified && (
              <button
                type="button"
                onClick={handleSendVerificationEmail}
                disabled={verifyBusy}
                className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 disabled:opacity-60 dark:text-amber-300"
              >
                {verifyBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
                <span>Send Verification Email</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleRefreshAuthStatus(true)}
              disabled={refreshAuthBusy}
              className="flex items-center gap-1.5 rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 text-[11px] font-medium text-tc-text hover:bg-tc-elevated disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshAuthBusy ? 'animate-spin' : ''}`} />
              <span>Refresh Auth Status</span>
            </button>
            {!(lordLock && lordLock.lordUid === currentUser.uid) && (
              <button
                type="button"
                onClick={handleLockLordUid}
                disabled={lockLoading || !emailVerified}
                title={!emailVerified ? 'Verify your email address first' : undefined}
                className="flex items-center gap-1.5 rounded-lg border border-tc-accent/40 bg-tc-accent/10 px-2.5 py-1.5 text-[11px] font-medium text-tc-accent-text hover:bg-tc-accent/20 disabled:opacity-60"
              >
                {lockLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Lock className="h-3.5 w-3.5" />}
                <span>Lock Admin UID</span>
              </button>
            )}
            <button
              type="button"
              onClick={handleSendSelfReset}
              disabled={resetBusy}
              className="flex items-center gap-1.5 rounded-lg border border-tc-border-strong bg-tc-panel px-2.5 py-1.5 text-[11px] font-medium text-tc-text hover:bg-tc-elevated disabled:opacity-60"
            >
              {resetBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
              <span>Send Recovery Email</span>
            </button>
            <button
              type="button"
              onClick={togglePwLoginTested}
              disabled={!passwordLinked}
              className="flex items-center gap-1.5 rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 text-[11px] text-tc-muted hover:text-tc-text disabled:opacity-50"
            >
              <CheckCircle2 className={`h-3.5 w-3.5 ${pwLoginTested ? 'text-emerald-500' : ''}`} />
              <span>{pwLoginTested ? 'Password Login Tested' : 'Mark Password Tested'}</span>
            </button>
          </div>
          <p className="text-[10.5px] leading-relaxed text-tc-subtle">
            For server-side admin endpoints, set <code className="font-mono">ADMIN_UIDS</code> in AI Studio Secrets to the UID above. Keep Google Sign-In enabled until you sign out and test password login as <code className="font-mono">LORD</code>.
          </p>
        </div>

        {/* 2. Password Linking (linkWithCredential) or Change Password */}
        <div className="space-y-2.5 rounded-lg border border-tc-border bg-tc-surface p-3.5">
          <div className="flex items-center gap-1.5">
            <KeyRound className="h-3.5 w-3.5 text-tc-accent-text" />
            <span className="text-[12px] font-semibold text-tc-text">
              {passwordLinked ? 'Update LORD Password' : 'Link Password to Existing UID'}
            </span>
          </div>

          {!passwordLinked ? (
            <form onSubmit={handleLinkPassword} className="space-y-2">
              <p className="text-[11px] text-tc-muted">
                Uses Firebase <code className="font-mono">linkWithCredential</code> on <span className="font-mono">{LORD_EMAIL}</span> so no duplicate account is created and all existing data/keys stay intact.
              </p>
              <input
                type="password"
                autoComplete="new-password"
                value={linkPassword}
                onChange={(e) => setLinkPassword(e.target.value)}
                placeholder={`New password (min ${MIN_ACCOUNT_PASSWORD_LENGTH} chars, 3+ types)`}
                className="w-full rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
                required
              />
              <input
                type="password"
                autoComplete="new-password"
                value={linkPasswordConfirm}
                onChange={(e) => setLinkPasswordConfirm(e.target.value)}
                placeholder="Confirm new password"
                className="w-full rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
                required
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={linkBusy}
                  className="tc-accent-gradient flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold text-white hover:brightness-110 disabled:opacity-60"
                >
                  {linkBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>Link Password</span>
                </button>
                {needsRecentReauth && (
                  <button
                    type="button"
                    onClick={handleReauthGoogle}
                    disabled={linkBusy}
                    className="flex items-center gap-1.5 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11.5px] font-medium text-amber-700 dark:text-amber-300"
                  >
                    <ShieldAlert className="h-3.5 w-3.5" />
                    <span>Re-authenticate with Google</span>
                  </button>
                )}
              </div>
            </form>
          ) : (
            <form onSubmit={handleChangePassword} className="space-y-2">
              <p className="text-[11px] text-emerald-700 dark:text-emerald-300">
                Email/Password is linked to your existing UID. You can change it below or use the built-in Firebase reset email.
              </p>
              <input
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Current password"
                className="w-full rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
                required
              />
              <input
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder={`New password (min ${MIN_ACCOUNT_PASSWORD_LENGTH} chars, 3+ types)`}
                className="w-full rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
                required
              />
              <input
                type="password"
                autoComplete="new-password"
                value={newPasswordConfirm}
                onChange={(e) => setNewPasswordConfirm(e.target.value)}
                placeholder="Confirm new password"
                className="w-full rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
                required
              />
              <button
                type="submit"
                disabled={changeBusy}
                className="tc-accent-gradient flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12px] font-semibold text-white hover:brightness-110 disabled:opacity-60"
              >
                {changeBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>Update Password</span>
              </button>
            </form>
          )}
        </div>
      </div>

      {/* 3. USER Account Management */}
      <div className="space-y-3 rounded-lg border border-tc-border bg-tc-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <UserPlus className="h-4 w-4 text-tc-accent-text" />
            <h3 className="text-xs font-semibold text-tc-text">USER Account Management</h3>
          </div>
          <span className="font-mono text-[10.5px] text-tc-subtle">
            {managedUsers.length} registered
          </span>
        </div>

        <p className="text-[11px] leading-relaxed text-tc-muted">
          Because public sign-up is disabled in Firebase Console, add each new <code className="font-mono">USER</code> under{' '}
          <strong>Firebase Console → Authentication → Users → Add user</strong>, copy their UID, and approve them below.
          Managed <code className="font-mono">USER</code> accounts sign in with their <strong>assigned email address</strong> and password (display handles are in-app labels only — public username lookup is disabled to protect email-enumeration privacy).
          Suspended or removed users lose Firestore access immediately via <code className="font-mono">firestore.rules</code>.
        </p>

        <form onSubmit={handleSaveManagedUser} className="space-y-2.5 rounded-lg border border-tc-border-subtle bg-tc-panel p-3">
          <div className="grid gap-2 sm:grid-cols-3">
            <input
              type="text"
              value={formUid}
              onChange={(e) => setFormUid(e.target.value)}
              disabled={Boolean(editingUid)}
              placeholder="Firebase UID"
              className="rounded-lg border border-tc-border bg-tc-surface px-2.5 py-1.5 font-mono text-[11.5px] text-tc-text placeholder:text-tc-subtle disabled:opacity-60"
              required
            />
            <input
              type="text"
              value={formUsername}
              onChange={(e) => setFormUsername(e.target.value)}
              placeholder="Display handle (e.g. USER)"
              title="In-app display label only. USER signs in with their assigned email address."
              className="rounded-lg border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
              required
            />
            <input
              type="email"
              value={formEmail}
              onChange={(e) => setFormEmail(e.target.value)}
              placeholder="Sign-in email address"
              className="rounded-lg border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
              required
            />
          </div>

          <div className="grid gap-2 sm:grid-cols-[180px_1fr]">
            <select
              value={formStatus}
              onChange={(e) => setFormStatus(e.target.value as ManagedAccountStatus)}
              className="rounded-lg border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[12px] text-tc-text"
            >
              <option value="active">Active</option>
              <option value="suspended">Suspended</option>
              <option value="removed">Removed</option>
            </select>
            <input
              type="text"
              value={formNotes}
              onChange={(e) => setFormNotes(e.target.value)}
              placeholder="Optional admin notes (no passwords or API keys)"
              maxLength={240}
              className="rounded-lg border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[12px] text-tc-text placeholder:text-tc-subtle"
            />
          </div>

          <div className="flex flex-wrap gap-2">
            {PERMISSION_LABELS.map(({ key, label }) => (
              <label
                key={key}
                className="flex cursor-pointer items-center gap-1.5 rounded-md border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text-2"
              >
                <input
                  type="checkbox"
                  checked={formPermissions[key]}
                  onChange={(e) =>
                    setFormPermissions((prev) => ({ ...prev, [key]: e.target.checked }))
                  }
                  className="accent-cyan-500"
                />
                <span>{label}</span>
              </label>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={saveUserBusy}
              className="tc-accent-gradient flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11.5px] font-semibold text-white hover:brightness-110 disabled:opacity-60"
            >
              {saveUserBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{editingUid ? 'Save USER Changes' : 'Approve / Add USER'}</span>
            </button>
            {editingUid && (
              <button
                type="button"
                onClick={resetUserForm}
                className="rounded-lg border border-tc-border px-3 py-1.5 text-[11.5px] text-tc-muted hover:text-tc-text"
              >
                Cancel Edit
              </button>
            )}
          </div>
        </form>

        {managedUsers.length === 0 ? (
          <p className="py-3 text-center text-[11.5px] text-tc-subtle">
            No USER accounts registered yet. Unapproved Firebase accounts are blocked by default.
          </p>
        ) : (
          <div className="divide-y divide-tc-border-subtle rounded-lg border border-tc-border-subtle bg-tc-panel">
            {managedUsers.map((rec) => {
              const busy = userActionUid === rec.uid;
              return (
                <div key={rec.uid} className="flex flex-wrap items-center justify-between gap-3 p-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[12.5px] font-semibold text-tc-text">{rec.username}</span>
                      <span className="rounded border border-tc-border bg-tc-surface px-1.5 py-0.5 font-mono text-[9.5px] text-tc-muted">
                        USER
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] ${
                          rec.status === 'active'
                            ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                            : rec.status === 'suspended'
                            ? 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                            : 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                        }`}
                      >
                        {rec.status}
                      </span>
                    </div>
                    <div className="truncate font-mono text-[10.5px] text-tc-muted">
                      {rec.email} · {rec.uid}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleEditUser(rec)}
                      disabled={busy}
                      className="rounded-lg border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text hover:bg-tc-elevated disabled:opacity-50"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => handleSendUserReset(rec)}
                      disabled={busy}
                      className="flex items-center gap-1 rounded-lg border border-tc-border bg-tc-surface px-2 py-1 text-[11px] text-tc-text hover:bg-tc-elevated disabled:opacity-50"
                      title="Send built-in Firebase password-reset email"
                    >
                      <Mail className="h-3 w-3" />
                      <span>Reset</span>
                    </button>
                    {rec.status !== 'active' ? (
                      <button
                        type="button"
                        onClick={() => handleSetStatus(rec, 'active')}
                        disabled={busy}
                        className="flex items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 text-[11px] text-emerald-700 dark:text-emerald-300 disabled:opacity-50"
                      >
                        <UserCheck className="h-3 w-3" />
                        <span>Reactivate</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => handleSetStatus(rec, 'suspended')}
                        disabled={busy}
                        className="flex items-center gap-1 rounded-lg border border-amber-500/35 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-700 dark:text-amber-300 disabled:opacity-50"
                      >
                        <UserX className="h-3 w-3" />
                        <span>Suspend</span>
                      </button>
                    )}
                    {rec.status !== 'removed' && (
                      <button
                        type="button"
                        onClick={() => handleSetStatus(rec, 'removed')}
                        disabled={busy}
                        className="flex items-center gap-1 rounded-lg border border-red-500/35 bg-red-500/10 px-2 py-1 text-[11px] text-red-700 dark:text-red-300 disabled:opacity-50"
                      >
                        <UserMinus className="h-3 w-3" />
                        <span>Remove</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 4. Append-Only Security & Admin Audit Trail */}
      <div className="space-y-2.5 rounded-lg border border-tc-border bg-tc-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <History className="h-4 w-4 text-tc-accent-text" />
            <h3 className="text-xs font-semibold text-tc-text">Security &amp; Account Activity Log</h3>
          </div>
          <button
            type="button"
            onClick={handleLoadAuditLogs}
            disabled={auditLoading}
            className="flex items-center gap-1.5 rounded-lg border border-tc-border bg-tc-panel px-2.5 py-1 text-[11px] font-medium text-tc-text hover:bg-tc-elevated disabled:opacity-60"
          >
            {auditLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
            <span>{auditLoaded ? 'Refresh Log' : 'Load Activity Log'}</span>
          </button>
        </div>

        {auditLoaded && auditLogs.length === 0 && (
          <p className="text-[11px] text-tc-subtle">No admin events recorded yet.</p>
        )}
        {auditLoaded && auditLogs.length > 0 && (
          <div className="max-h-56 divide-y divide-tc-border-subtle overflow-y-auto rounded-lg border border-tc-border-subtle bg-tc-panel">
            {auditLogs.map((entry) => (
              <div key={entry.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-[11px]">
                <div className="space-y-0.5">
                  <span className="font-mono text-[10px] text-tc-accent-text">{entry.action}</span>
                  <div className="text-tc-text-2">{entry.summary}</div>
                </div>
                <span className="font-mono text-[10px] text-tc-subtle">
                  {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : ''}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
