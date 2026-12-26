import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  LogOut,
  Mail,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import { BrandMark } from './ui/BrandMark';
import {
  LORD_EMAIL,
  MIN_ACCOUNT_PASSWORD_LENGTH,
  assertUidUnchanged,
  evaluateAccountAccessState,
  evaluateProviderMigrationEligibility,
  formatAccountAuthError,
  getAppUserRecord,
  getLordLockRecord,
  normalizeEmail,
  validateStrongPassword,
  type AccountAccessState,
} from '../lib/accountControl';
import {
  hasLinkedGoogleProvider,
  hasLinkedPasswordProvider,
  linkPasswordToCurrentUser,
  reauthenticateCurrentWithGoogle,
  reloadCurrentUser,
  sendVerificationToCurrentUser,
  signInWithGoogle,
  signOutUser,
} from '../lib/firebase';

export interface LinkAccountMigrationViewProps {
  currentUser: User | null;
  onUserUpdated: (user: User | null) => void;
  onExitToLogin: (signOutFirst: boolean) => Promise<void>;
  onContinueToStudio: () => void;
  onToast: (msg: string, kind?: 'info' | 'success' | 'error') => void;
}

export const LinkAccountMigrationView: React.FC<LinkAccountMigrationViewProps> = ({
  currentUser,
  onUserUpdated,
  onExitToLogin,
  onContinueToStudio,
  onToast,
}) => {
  const [authBusy, setAuthBusy] = useState(false);
  const [checkingAccess, setCheckingAccess] = useState(false);
  const [accessState, setAccessState] = useState<AccountAccessState | null>(null);
  const [accessError, setAccessError] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [linkBusy, setLinkBusy] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [needsRecentReauth, setNeedsRecentReauth] = useState(false);
  const [linkedResultUid, setLinkedResultUid] = useState<string | null>(null);

  const [verifyBusy, setVerifyBusy] = useState(false);
  const [refreshBusy, setRefreshBusy] = useState(false);

  const evaluateUserAccess = useCallback(async (u: User | null) => {
    if (!u) {
      setAccessState(null);
      setAccessError(null);
      return;
    }
    setCheckingAccess(true);
    setAccessError(null);
    try {
      const isLordEmail = normalizeEmail(u.email || '') === LORD_EMAIL;
      let lockedLordUid: string | null = null;
      let managedRecord = null;
      if (isLordEmail) {
        const lockRec = await getLordLockRecord();
        lockedLordUid = lockRec?.lordUid || null;
      } else {
        managedRecord = await getAppUserRecord(u.uid).catch(() => null);
      }
      const evaluated = evaluateAccountAccessState({
        uid: u.uid,
        email: u.email,
        emailVerified: u.emailVerified,
        lockedLordUid,
        managedRecord,
      });
      setAccessState(evaluated.state);
    } catch (err) {
      // Fail closed — never grant access or linking if allowlist lookup fails
      setAccessState('pending_approval');
      setAccessError(formatAccountAuthError(err));
    } finally {
      setCheckingAccess(false);
    }
  }, []);

  useEffect(() => {
    void evaluateUserAccess(currentUser);
  }, [currentUser, evaluateUserAccess]);

  const googleLinked = hasLinkedGoogleProvider(currentUser);
  const passwordLinked = hasLinkedPasswordProvider(currentUser);
  const emailVerified = Boolean(currentUser?.emailVerified);

  const eligibility = currentUser
    ? evaluateProviderMigrationEligibility({
        uid: currentUser.uid,
        email: currentUser.email,
        emailVerified,
        hasGoogleProvider: googleLinked,
        hasPasswordProvider: passwordLinked,
        accessState,
      })
    : null;

  const handleVerifyWithGoogle = async () => {
    setAuthBusy(true);
    setLinkError(null);
    setLinkedResultUid(null);
    setNeedsRecentReauth(false);
    try {
      const u = await signInWithGoogle();
      onUserUpdated(u);
      await evaluateUserAccess(u);
    } catch (err) {
      const msg = formatAccountAuthError(err);
      setLinkError(msg);
      onToast(msg, 'error');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleReauthGoogle = async () => {
    if (!currentUser) return;
    const expectedUid = currentUser.uid;
    setLinkBusy(true);
    setLinkError(null);
    try {
      const u = await reauthenticateCurrentWithGoogle();
      assertUidUnchanged(expectedUid, u.uid);
      setNeedsRecentReauth(false);
      onUserUpdated(u);
      await evaluateUserAccess(u);
      onToast('Re-authenticated with Google. You can now link your password.', 'success');
    } catch (err) {
      const msg = formatAccountAuthError(err);
      setLinkError(msg);
      onToast(msg, 'error');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleSendVerification = async () => {
    setVerifyBusy(true);
    try {
      await sendVerificationToCurrentUser();
      onToast('Verification email sent. Open the link in your inbox, then click Refresh Status.', 'success');
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setVerifyBusy(false);
    }
  };

  const handleRefreshStatus = async () => {
    setRefreshBusy(true);
    setLinkError(null);
    try {
      const refreshed = await reloadCurrentUser();
      if (!refreshed) {
        onUserUpdated(null);
        setAccessState(null);
        return;
      }
      onUserUpdated(refreshed);
      await evaluateUserAccess(refreshed);
      onToast(
        `Status refreshed — Email: ${refreshed.emailVerified ? 'Verified' : 'Unverified'}, Google: ${hasLinkedGoogleProvider(refreshed) ? 'Linked' : 'Not linked'}, Password: ${hasLinkedPasswordProvider(refreshed) ? 'Linked' : 'Not linked'}.`,
        refreshed.emailVerified ? 'success' : 'info'
      );
    } catch (err) {
      onToast(formatAccountAuthError(err), 'error');
    } finally {
      setRefreshBusy(false);
    }
  };

  const handleCopyUid = async () => {
    if (!currentUser) return;
    try {
      await navigator.clipboard.writeText(currentUser.uid);
      onToast('Copied existing Firebase UID.', 'success');
    } catch {
      onToast('Copy failed — select and copy the UID manually.', 'error');
    }
  };

  const handleLinkPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || !eligibility?.eligible) return;

    setLinkError(null);
    setNeedsRecentReauth(false);
    const policy = validateStrongPassword(password);
    if (!policy.ok) {
      setLinkError(policy.error || 'Password does not meet security requirements.');
      return;
    }
    if (password !== passwordConfirm) {
      setLinkError('Passwords do not match.');
      return;
    }

    const expectedUid = currentUser.uid;
    setLinkBusy(true);
    try {
      const updatedUser = await linkPasswordToCurrentUser(password, expectedUid);
      assertUidUnchanged(expectedUid, updatedUser.uid);
      setPassword('');
      setPasswordConfirm('');
      setLinkedResultUid(updatedUser.uid);
      onUserUpdated(updatedUser);
      onToast('Password linked successfully. Existing Firebase UID is verified unchanged.', 'success');
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/requires-recent-login') {
        setNeedsRecentReauth(true);
      }
      const msg = formatAccountAuthError(err);
      setLinkError(msg);
      onToast(msg, 'error');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleSignOutOnly = async () => {
    await signOutUser();
    onUserUpdated(null);
    setAccessState(null);
    setLinkedResultUid(null);
    setLinkError(null);
    setPassword('');
    setPasswordConfirm('');
  };

  return (
    <div className="tc-hero-ambient flex min-h-screen items-center justify-center bg-tc-canvas p-5 text-tc-text">
      <div
        id="link-account-migration-screen"
        className="w-full max-w-lg space-y-5 rounded-2xl border border-tc-border-strong bg-tc-panel p-6 sm:p-7 tc-shadow-lg"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-tc-border-subtle pb-4">
          <div className="flex items-start gap-3">
            <BrandMark size={28} />
            <div className="space-y-1">
              <h1 className="font-display text-base sm:text-lg font-semibold text-tc-text">
                Link Password to Existing Google Account
              </h1>
              <p className="text-[12px] leading-relaxed text-tc-muted">
                Dedicated migration screen for existing approved Google-only accounts. Links Email/Password via{' '}
                <code className="font-mono text-tc-text-2">linkWithCredential</code> without creating a duplicate account, unlinking Google, or modifying Firestore data.
              </p>
            </div>
          </div>
        </div>

        {/* Step 1: Not yet verified with Google */}
        {!currentUser && (
          <div className="space-y-4">
            <div className="rounded-xl border border-tc-border bg-tc-surface p-4 space-y-2 text-[12px] text-tc-muted">
              <div className="flex items-center gap-2 font-semibold text-tc-text">
                <ShieldCheck className="h-4 w-4 text-tc-accent-text" />
                <span>Existing Approved Accounts Only</span>
              </div>
              <p className="leading-relaxed">
                Verify ownership using your existing Google provider first. Unapproved, suspended, or removed accounts remain blocked and cannot link a password or enter TriCode Studio.
              </p>
            </div>

            {linkError && (
              <div className="rounded-lg border border-red-500/35 bg-red-500/10 px-3.5 py-2.5 text-[12px] text-red-700 dark:text-red-300">
                {linkError}
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleVerifyWithGoogle()}
              disabled={authBusy}
              className="tc-accent-gradient flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[13px] font-semibold text-white transition-all hover:brightness-110 disabled:opacity-60"
            >
              {authBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ShieldCheck className="h-4 w-4" />}
              <span>{authBusy ? 'Verifying with Google…' : 'Verify Existing Google Account'}</span>
            </button>

            <button
              type="button"
              onClick={() => void onExitToLogin(false)}
              disabled={authBusy}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-tc-border-strong bg-tc-surface px-4 py-2 text-[12.5px] font-medium text-tc-text hover:bg-tc-elevated disabled:opacity-60"
            >
              <ArrowLeft className="h-3.5 w-3.5 text-tc-muted" />
              <span>Back to Private Sign In</span>
            </button>
          </div>
        )}

        {/* Step 2: Signed in — show UID, provider badges, and fail-closed access check */}
        {currentUser && (
          <div className="space-y-4">
            <div className="space-y-2.5 rounded-xl border border-tc-border bg-tc-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[11.5px] font-semibold text-tc-text">Authenticated Account</span>
                <span className="font-mono text-[11px] text-tc-muted">{currentUser.email || 'No email'}</span>
              </div>

              <div className="flex items-center gap-2 rounded-lg border border-tc-border-subtle bg-tc-panel px-2.5 py-1.5 font-mono text-[11px] text-tc-text-2">
                <span className="text-tc-subtle">UID:</span>
                <span className="min-w-0 flex-1 truncate">{currentUser.uid}</span>
                <button
                  type="button"
                  onClick={() => void handleCopyUid()}
                  className="shrink-0 text-tc-muted hover:text-tc-text"
                  title="Copy existing UID"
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
                      : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  Google: {googleLinked ? 'Linked' : 'Not linked'}
                </span>
                <span
                  className={`rounded border px-2 py-0.5 font-mono ${
                    passwordLinked || linkedResultUid
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-amber-500/35 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  Password: {passwordLinked || linkedResultUid ? 'Linked' : 'Not linked yet'}
                </span>
              </div>
            </div>

            {checkingAccess && (
              <div className="flex items-center justify-center gap-2 rounded-xl border border-tc-border bg-tc-surface p-4 text-[12px] text-tc-muted">
                <Loader2 className="h-4 w-4 animate-spin text-tc-accent-text" />
                <span>Checking allowlist approval status…</span>
              </div>
            )}

            {/* Post-link success confirmation */}
            {!checkingAccess && linkedResultUid && (
              <div
                id="link-account-success"
                className="space-y-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4 text-[12px] text-emerald-800 dark:text-emerald-200"
              >
                <div className="flex items-center gap-2 font-semibold">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>Password linked — existing UID preserved</span>
                </div>
                <p className="leading-relaxed">
                  Verified unchanged UID: <code className="font-mono font-semibold">{linkedResultUid}</code>. Your Google provider stays linked and no Firestore documents or keys were modified.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => void onExitToLogin(true)}
                    className="tc-accent-gradient flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[12px] font-semibold text-white"
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    <span>Sign Out &amp; Go to Private Sign In</span>
                  </button>
                  <button
                    type="button"
                    onClick={onContinueToStudio}
                    className="rounded-lg border border-tc-border-strong bg-tc-panel px-3.5 py-2 text-[12px] font-medium text-tc-text hover:bg-tc-elevated"
                  >
                    Open Studio
                  </button>
                </div>
              </div>
            )}

            {/* Blocked state (unapproved, suspended, removed, unverified, missing google, lord_uid_mismatch) */}
            {!checkingAccess && !linkedResultUid && eligibility && !eligibility.eligible && (
              <div className="space-y-3">
                <div
                  id="link-account-status-banner"
                  className={`flex items-start gap-2.5 rounded-xl border p-4 text-[12px] ${
                    eligibility.reason === 'already_linked'
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                      : 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                  }`}
                >
                  {eligibility.reason === 'already_linked' ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                  ) : (
                    <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  )}
                  <div className="space-y-1">
                    <p className="font-semibold">
                      {eligibility.reason === 'already_linked'
                        ? 'Already Migrated'
                        : 'Password Linking Blocked'}
                    </p>
                    <p className="leading-relaxed opacity-90">{eligibility.message}</p>
                    {accessError && (
                      <p className="pt-1 text-[11px] opacity-85">{accessError}</p>
                    )}
                  </div>
                </div>

                {eligibility.reason === 'unverified_email' && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void handleSendVerification()}
                      disabled={verifyBusy}
                      className="flex items-center gap-1.5 rounded-lg border border-amber-500/45 bg-amber-500/10 px-3 py-1.5 text-[11.5px] font-medium text-amber-800 hover:bg-amber-500/20 disabled:opacity-60 dark:text-amber-200"
                    >
                      {verifyBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Mail className="h-3.5 w-3.5" />}
                      <span>Send Verification Email</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRefreshStatus()}
                      disabled={refreshBusy}
                      className="flex items-center gap-1.5 rounded-lg border border-tc-border-strong bg-tc-surface px-3 py-1.5 text-[11.5px] font-medium text-tc-text hover:bg-tc-elevated disabled:opacity-60"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${refreshBusy ? 'animate-spin' : ''}`} />
                      <span>Refresh Status</span>
                    </button>
                  </div>
                )}

                {eligibility.reason === 'already_linked' && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void onExitToLogin(true)}
                      className="tc-accent-gradient flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[12px] font-semibold text-white"
                    >
                      <KeyRound className="h-3.5 w-3.5" />
                      <span>Go to Private Sign In</span>
                    </button>
                    <button
                      type="button"
                      onClick={onContinueToStudio}
                      className="rounded-lg border border-tc-border-strong bg-tc-surface px-3.5 py-2 text-[12px] font-medium text-tc-text hover:bg-tc-elevated"
                    >
                      Open Studio
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Eligible — show linkWithCredential form */}
            {!checkingAccess && !linkedResultUid && eligibility?.eligible && (
              <form onSubmit={handleLinkPassword} className="space-y-3 rounded-xl border border-tc-accent/35 bg-tc-surface p-4">
                <div className="flex items-center gap-2 text-[12.5px] font-semibold text-tc-text">
                  <KeyRound className="h-4 w-4 text-tc-accent-text" />
                  <span>Choose Your New Password</span>
                </div>
                <p className="text-[11.5px] leading-relaxed text-tc-muted">
                  This attaches a password directly to UID <code className="font-mono text-tc-text-2">{currentUser.uid}</code> using <code className="font-mono">linkWithCredential</code>. After linking, sign in with <span className="font-mono text-tc-text-2">{currentUser.email}</span> on the Private Sign In screen.
                </p>

                <input
                  type="password"
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={`New password (min ${MIN_ACCOUNT_PASSWORD_LENGTH} chars, 3+ types)`}
                  className="w-full rounded-lg border border-tc-border bg-tc-panel px-3 py-2 text-[12.5px] text-tc-text placeholder:text-tc-subtle focus:border-tc-accent focus:outline-none"
                  required
                />
                <input
                  type="password"
                  autoComplete="new-password"
                  value={passwordConfirm}
                  onChange={(e) => setPasswordConfirm(e.target.value)}
                  placeholder="Confirm new password"
                  className="w-full rounded-lg border border-tc-border bg-tc-panel px-3 py-2 text-[12.5px] text-tc-text placeholder:text-tc-subtle focus:border-tc-accent focus:outline-none"
                  required
                />

                {linkError && (
                  <div className="rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-[11.5px] text-red-700 dark:text-red-300">
                    {linkError}
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <button
                    type="submit"
                    disabled={linkBusy}
                    className="tc-accent-gradient flex flex-1 items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-[12.5px] font-semibold text-white transition-all hover:brightness-110 disabled:opacity-60"
                  >
                    {linkBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
                    <span>{linkBusy ? 'Linking Password…' : 'Link Password to This UID'}</span>
                  </button>
                  {needsRecentReauth && (
                    <button
                      type="button"
                      onClick={() => void handleReauthGoogle()}
                      disabled={linkBusy}
                      className="rounded-xl border border-amber-500/45 bg-amber-500/10 px-3.5 py-2 text-[12px] font-medium text-amber-800 hover:bg-amber-500/20 disabled:opacity-60 dark:text-amber-200"
                    >
                      Re-authenticate with Google
                    </button>
                  )}
                </div>
              </form>
            )}

            {/* Footer actions */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-tc-border-subtle pt-3">
              <button
                type="button"
                onClick={() => void onExitToLogin(false)}
                className="flex items-center gap-1.5 text-[11.5px] text-tc-muted hover:text-tc-text"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                <span>Back to Private Sign In</span>
              </button>
              <button
                type="button"
                onClick={() => void handleSignOutOnly()}
                className="flex items-center gap-1.5 rounded-lg border border-tc-border bg-tc-surface px-3 py-1.5 text-[11.5px] font-medium text-tc-text hover:bg-tc-elevated"
              >
                <LogOut className="h-3.5 w-3.5 text-tc-muted" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
