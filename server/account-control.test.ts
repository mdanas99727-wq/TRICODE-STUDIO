import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_USER_PERMISSIONS,
  LINK_ACCOUNT_PATH,
  LORD_EMAIL,
  LORD_USERNAME,
  MIN_ACCOUNT_PASSWORD_LENGTH,
  assertUidUnchanged,
  canAccessFeature,
  evaluateAccountAccessState,
  evaluateProviderMigrationEligibility,
  formatAccountAuthError,
  getFirstAllowedMode,
  isLinkAccountRoute,
  isLordIdentity,
  isModeAllowed,
  parsePermissionsJson,
  resolveLoginEmail,
  sanitizeUserPermissions,
  validateStrongPassword,
  type ManagedUserRecord,
} from '../src/lib/accountControlCore.js';

test('LORD alias resolves strictly to mdanas99727@gmail.com and rejects invalid identifiers', () => {
  const lordUpper = resolveLoginEmail('LORD');
  assert.equal(lordUpper.ok, true);
  if (lordUpper.ok) {
    assert.equal(lordUpper.email, LORD_EMAIL);
    assert.equal(lordUpper.email, 'mdanas99727@gmail.com');
    assert.equal(lordUpper.isLordAlias, true);
  }

  const lordLower = resolveLoginEmail('lord');
  assert.equal(lordLower.ok, true);
  if (lordLower.ok) {
    assert.equal(lordLower.email, LORD_EMAIL);
    assert.equal(lordLower.isLordAlias, true);
  }

  const regularEmail = resolveLoginEmail('User@Example.COM');
  assert.equal(regularEmail.ok, true);
  if (regularEmail.ok) {
    assert.equal(regularEmail.email, 'user@example.com');
    assert.equal(regularEmail.isLordAlias, false);
  }

  assert.equal(resolveLoginEmail('').ok, false);
  const bareUser = resolveLoginEmail('USER');
  assert.equal(bareUser.ok, false);
  if (!bareUser.ok) {
    assert.match(bareUser.error, /assigned email/i);
    assert.match(bareUser.error, /public username lookup is disabled/i);
  }
  assert.equal(resolveLoginEmail('random_username').ok, false);
  assert.equal(LORD_USERNAME, 'LORD');
});

test('Strong password policy enforces 12+ chars and character variety', () => {
  assert.equal(MIN_ACCOUNT_PASSWORD_LENGTH, 12);
  assert.equal(validateStrongPassword('Short1!').ok, false);
  assert.equal(validateStrongPassword('alllowercaseletters').ok, false);
  assert.equal(validateStrongPassword('            ').ok, false);
  assert.equal(validateStrongPassword('   ValidPass1!   '.slice(0, 12)).ok, false);
  assert.equal(validateStrongPassword('StrongPass!2026').ok, true);
});

test('isLordIdentity and evaluateAccountAccessState lock admin privileges exclusively to verified LORD UID', () => {
  assert.equal(
    isLordIdentity({ uid: 'uid_lord_1', email: LORD_EMAIL, emailVerified: true, lockedLordUid: 'uid_lord_1' }),
    true
  );
  // Unverified email rejected
  assert.equal(
    isLordIdentity({ uid: 'uid_lord_1', email: LORD_EMAIL, emailVerified: false, lockedLordUid: null }),
    false
  );
  // Different email rejected even if UID matches
  assert.equal(
    isLordIdentity({ uid: 'uid_lord_1', email: 'other@example.com', emailVerified: true, lockedLordUid: 'uid_lord_1' }),
    false
  );
  // Old mistyped email without "27" must never be granted LORD privileges
  assert.equal(
    isLordIdentity({ uid: 'uid_lord_1', email: 'mdanas997@gmail.com', emailVerified: true, lockedLordUid: 'uid_lord_1' }),
    false
  );
  const oldEmailResolved = resolveLoginEmail('mdanas997@gmail.com');
  assert.equal(oldEmailResolved.ok, true);
  if (oldEmailResolved.ok) {
    assert.equal(oldEmailResolved.isLordAlias, false);
  }
  // Mismatched UID against immutable lock rejected
  assert.equal(
    isLordIdentity({ uid: 'uid_imposter', email: LORD_EMAIL, emailVerified: true, lockedLordUid: 'uid_lord_1' }),
    false
  );

  const mismatch = evaluateAccountAccessState({
    uid: 'uid_imposter',
    email: LORD_EMAIL,
    emailVerified: true,
    lockedLordUid: 'uid_lord_1',
    managedRecord: null,
  });
  assert.equal(mismatch.state, 'lord_uid_mismatch');
  assert.equal(mismatch.isLord, false);

  const unapproved = evaluateAccountAccessState({
    uid: 'uid_stranger',
    email: 'stranger@example.com',
    emailVerified: true,
    lockedLordUid: 'uid_lord_1',
    managedRecord: null,
  });
  assert.equal(unapproved.state, 'pending_approval');
  assert.equal(unapproved.isLord, false);

  const baseRecord: ManagedUserRecord = {
    uid: 'uid_user_1',
    username: 'USER',
    email: 'user@example.com',
    role: 'USER',
    status: 'active',
    permissions: { ...DEFAULT_USER_PERMISSIONS, canUseAutoCli: false },
    permissionsJson: JSON.stringify({ ...DEFAULT_USER_PERMISSIONS, canUseAutoCli: false }),
    createdByUid: 'uid_lord_1',
    createdAt: '2026-12-26T00:00:00.000Z',
    updatedAt: '2026-12-26T00:00:00.000Z',
  };

  const activeUser = evaluateAccountAccessState({
    uid: 'uid_user_1',
    email: 'user@example.com',
    emailVerified: true,
    lockedLordUid: 'uid_lord_1',
    managedRecord: baseRecord,
  });
  assert.equal(activeUser.state, 'user');
  assert.equal(activeUser.isLord, false);
  assert.equal(canAccessFeature(activeUser.state, activeUser.permissions, 'canUseTerminal'), true);
  assert.equal(canAccessFeature(activeUser.state, activeUser.permissions, 'canUseAutoCli'), false);

  const suspendedUser = evaluateAccountAccessState({
    uid: 'uid_user_1',
    email: 'user@example.com',
    emailVerified: true,
    lockedLordUid: 'uid_lord_1',
    managedRecord: { ...baseRecord, status: 'suspended' },
  });
  assert.equal(suspendedUser.state, 'suspended');
  assert.equal(canAccessFeature(suspendedUser.state, suspendedUser.permissions, 'canUseTerminal'), false);

  const removedUser = evaluateAccountAccessState({
    uid: 'uid_user_1',
    email: 'user@example.com',
    emailVerified: true,
    lockedLordUid: 'uid_lord_1',
    managedRecord: { ...baseRecord, status: 'removed' },
  });
  assert.equal(removedUser.state, 'removed');
  assert.equal(canAccessFeature(removedUser.state, removedUser.permissions, 'canUseVault'), false);
});

test('sanitizeUserPermissions and formatAccountAuthError preserve safety and enumeration protection', () => {
  const perms = sanitizeUserPermissions({ canUseVault: false, canUseAutoCli: 'invalid' });
  assert.equal(perms.canUseVault, false);
  assert.equal(perms.canUseAutoCli, true);
  assert.deepEqual(parsePermissionsJson('{bad json'), DEFAULT_USER_PERMISSIONS);

  const msgNotFound = formatAccountAuthError({ code: 'auth/user-not-found' });
  const msgWrongPw = formatAccountAuthError({ code: 'auth/wrong-password' });
  const msgInvalid = formatAccountAuthError({ code: 'auth/invalid-credential' });
  assert.equal(msgNotFound, msgWrongPw);
  assert.equal(msgWrongPw, msgInvalid);
  assert.match(formatAccountAuthError({ code: 'auth/requires-recent-login' }), /re-authenticate with Google/i);
});

test('firestore.rules enforces immutable LORD lock, USER role cap, append-only audit logs, and all 16 subcollections', () => {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rules = fs.readFileSync(rulesPath, 'utf8');

  // LORD binding and immutable singleton lock
  assert.match(rules, /mdanas99727@gmail\.com/);
  assert.doesNotMatch(rules, /mdanas997@gmail\.com/);
  assert.match(rules, /match \/systemConfig\/\{docId\}/);
  assert.match(rules, /allow update, delete: if false;/);
  assert.match(rules, /data\.lordUid == request\.auth\.uid|incoming\(\)\.lordUid == request\.auth\.uid/);

  // USER role cannot escalate to LORD
  assert.match(rules, /data\.role == 'USER'/);
  assert.match(rules, /data\.username\.upper\(\) != 'LORD'/);
  assert.match(rules, /data\.email\.lower\(\) != 'mdanas99727@gmail\.com'/);
  assert.match(rules, /incoming\(\)\.role == existing\(\)\.role/);

  // Append-only audit logs
  assert.match(rules, /match \/adminAuditLogs\/\{logId\}[\s\S]*?allow update, delete: if false;/);

  // All 16 user data subcollections remain present and gated by isActiveAllowedUser(userId)
  const expectedSubcollections = [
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
    'projects',
    'domainPacks',
  ];
  for (const col of expectedSubcollections) {
    assert.match(rules, new RegExp(`match \\/${col}\\/\\{[^}]+\\}`), `Missing subcollection rule for ${col}`);
  }
  const guardMatches = rules.match(/isActiveAllowedUser\(userId\)/g) || [];
  assert.ok(guardMatches.length >= 85, `Expected >= 85 isActiveAllowedUser(userId) guards, found ${guardMatches.length}`);
});

test('Auth implementation uses linkWithCredential and contains no hardcoded passwords', () => {
  const firebaseSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/firebase.ts'), 'utf8');
  const panelSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminAccountPanel.tsx'), 'utf8');
  const authGateSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AuthGate.tsx'), 'utf8');

  assert.match(firebaseSrc, /linkWithCredential/);
  assert.match(firebaseSrc, /sendPasswordResetEmail/);
  assert.match(firebaseSrc, /signInWithGoogle/); // Provider retained in Firebase Auth layer (not unlinked)
  assert.match(panelSrc, /linkPasswordToCurrentUser/);
  assert.match(panelSrc, /sendPasswordResetForAccount/);
  assert.match(authGateSrc, /Private Sign in/);
  assert.match(authGateSrc, /onPasswordSignIn/);
  assert.doesNotMatch(authGateSrc, /Sign in with Google/);
  assert.doesNotMatch(authGateSrc, /Open Studio Locally/);
  assert.doesNotMatch(authGateSrc, /Continue Locally/);
  assert.doesNotMatch(authGateSrc, /onGoogleSignIn/);
  assert.doesNotMatch(authGateSrc, /onContinueLocal/);
  assert.doesNotMatch(firebaseSrc, /createUserWithEmailAndPassword/); // No public signup path
  assert.doesNotMatch(authGateSrc, /createUserWithEmailAndPassword/); // No public signup path
});

test('isModeAllowed and getFirstAllowedMode enforce every studio mode permission cleanly', () => {
  const allOff = {
    canUseCloudSync: false,
    canUseVault: false,
    canUseTerminal: false,
    canUseArena: false,
    canUseProjects: false,
    canUseAnimeStudio: false,
    canUseAutoCli: false,
  };

  // Unauthenticated local studio mode keeps local access intact
  assert.equal(isModeAllowed('terminal', null, allOff), true);
  assert.equal(isModeAllowed('projects', null, allOff), true);

  // LORD always retains full access
  assert.equal(isModeAllowed('terminal', 'lord', allOff), true);
  assert.equal(isModeAllowed('auto-cli', 'lord', allOff), true);
  assert.equal(isModeAllowed('anime-studio', 'lord', allOff), true);
  assert.equal(isModeAllowed('projects', 'lord', allOff), true);
  assert.equal(isModeAllowed('arena', 'lord', allOff), true);

  // Blocked states fail closed
  for (const blocked of ['pending_approval', 'suspended', 'removed', 'unverified_email', 'lord_uid_mismatch'] as const) {
    assert.equal(isModeAllowed('chat', blocked, DEFAULT_USER_PERMISSIONS), false);
    assert.equal(isModeAllowed('settings', blocked, DEFAULT_USER_PERMISSIONS), false);
  }

  // Active USER with all 5 mode permissions disabled falls back to chat; chat/library/settings remain open
  assert.equal(isModeAllowed('projects', 'user', allOff), false);
  assert.equal(isModeAllowed('terminal', 'user', allOff), false);
  assert.equal(isModeAllowed('auto-cli', 'user', allOff), false);
  assert.equal(isModeAllowed('anime-studio', 'user', allOff), false);
  assert.equal(isModeAllowed('arena', 'user', allOff), false);
  assert.equal(isModeAllowed('chat', 'user', allOff), true);
  assert.equal(isModeAllowed('library', 'user', allOff), true);
  assert.equal(isModeAllowed('settings', 'user', allOff), true);
  assert.equal(getFirstAllowedMode('user', allOff), 'chat');

  // Re-enabling projects makes it the first allowed mode
  assert.equal(getFirstAllowedMode('user', { ...allOff, canUseProjects: true }), 'projects');
  assert.equal(isModeAllowed('auto-cli', 'user', { ...allOff, canUseAutoCli: true }), true);
  assert.equal(isModeAllowed('terminal', 'user', { ...allOff, canUseAutoCli: true }), false);
});

test('App-wide permission enforcement and USER email-login wording are wired across UI', () => {
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const sidebarSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/shell/StudioSidebar.tsx'), 'utf8');
  const paletteSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CommandPalette.tsx'), 'utf8');
  const syncPanelSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/CloudSyncPanel.tsx'), 'utf8');
  const settingsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/SettingsView.tsx'), 'utf8');
  const authGateSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AuthGate.tsx'), 'utf8');
  const adminPanelSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminAccountPanel.tsx'), 'utf8');

  // All 7 permissions are enforced (cloud sync, vault, and 5 studio modes via isModeAllowed / MODE_PERMISSION_MAP)
  assert.match(appSrc, /subscribeAppUserRecord/);
  assert.match(appSrc, /canUseCloudSync/);
  assert.match(appSrc, /canUseVault/);
  assert.match(appSrc, /isModeAllowed\(/);
  assert.match(appSrc, /navigateToMode/);
  assert.match(appSrc, /allowedModes\.terminal/);
  assert.match(appSrc, /allowedModes\['auto-cli'\]/);
  assert.match(appSrc, /allowedModes\['anime-studio'\]/);
  assert.match(appSrc, /allowedModes\.projects/);
  assert.match(appSrc, /allowedModes\.arena/);
  assert.match(appSrc, /cloudSyncDisabled/);
  assert.match(appSrc, /vaultDisabled/);

  assert.match(sidebarSrc, /allowedModes/);
  assert.match(sidebarSrc, /cloudSyncDisabled/);
  assert.match(paletteSrc, /allowedModes/);
  assert.match(syncPanelSrc, /cloudSyncDisabled/);
  assert.match(syncPanelSrc, /vaultDisabled/);
  assert.match(settingsSrc, /cloudSyncProps\?\.cloudSyncDisabled \|\| cloudSyncProps\?\.vaultDisabled/);

  // No misleading USER username-login claim
  assert.match(authGateSrc, /Email address \(or \{LORD_USERNAME\}\)/);
  assert.match(authGateSrc, /assigned email address/i);
  assert.doesNotMatch(authGateSrc, />Username or Email</);
  assert.match(adminPanelSrc, /Display handle \(e\.g\. USER\)/);
  assert.match(adminPanelSrc, /assigned email address/i);
});

test('Email verification UI, forced token refresh, and permission diagnostics are wired without unlink or auto-retry linking', () => {
  const firebaseSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/firebase.ts'), 'utf8');
  const adminPanelSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminAccountPanel.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');

  // No provider unlinking anywhere in auth layer or panel
  assert.doesNotMatch(firebaseSrc, /\bunlink\b/);
  assert.doesNotMatch(adminPanelSrc, /\bunlink\b/);

  // reloadCurrentUser must reload user AND force-refresh ID token for email_verified claim
  assert.match(firebaseSrc, /export async function reloadCurrentUser[\s\S]*?current\.reload\(\)[\s\S]*?current\.getIdToken\(true\)/);

  // AdminAccountPanel includes email verification badge, send button, refresh button, and diagnostics
  assert.match(adminPanelSrc, /sendVerificationToCurrentUser/);
  assert.match(adminPanelSrc, /reloadCurrentUser/);
  assert.match(adminPanelSrc, /getLordLockRecordStrict/);
  assert.match(adminPanelSrc, /Email:\s*\{emailVerified \? 'Verified' : 'Unverified'\}/);
  assert.match(adminPanelSrc, /Send Verification Email/);
  assert.match(adminPanelSrc, /Refresh Auth Status/);
  assert.match(adminPanelSrc, /lord-email-verification-banner/);
  assert.match(adminPanelSrc, /lord-firestore-diagnostics/);
  assert.match(adminPanelSrc, /Do not re-link/);

  // linkPasswordToCurrentUser is only invoked inside the explicit form submit handler (never retried inside useEffect)
  const linkCalls = adminPanelSrc.match(/linkPasswordToCurrentUser\(/g) || [];
  assert.equal(linkCalls.length, 1);

  // App unverified_email gate shows read-only Email/Google/Password status badges
  assert.match(appSrc, /Email:\s*\{user\.emailVerified \? 'Verified' : 'Unverified'\}/);
  assert.match(appSrc, /providerId === 'google\.com'/);
  assert.match(appSrc, /providerId === 'password'/);

  // Permission-denied error message guides user on rules, exact LORD email, and token refresh
  const permFromPlain = formatAccountAuthError({ message: 'Missing or insufficient permissions' });
  const permFromError = formatAccountAuthError(new Error('Missing or insufficient permissions'));
  const permFromCode = formatAccountAuthError({ code: 'permission-denied' });
  for (const permMsg of [permFromPlain, permFromError, permFromCode]) {
    assert.match(permMsg, /mdanas99727@gmail\.com/);
    assert.match(permMsg, /firestore\.rules/);
    assert.match(permMsg, /Refresh Auth Status/);
    assert.doesNotMatch(permMsg, /mdanas997@gmail\.com/);
  }
});

test('Dedicated Google-to-password migration enforces UID preservation, allowlist gating, and failure handling', () => {
  // Route detection
  assert.equal(LINK_ACCOUNT_PATH, '/link-account');
  assert.equal(isLinkAccountRoute({ pathname: '/link-account' }), true);
  assert.equal(isLinkAccountRoute({ pathname: '/link-account/' }), true);
  assert.equal(isLinkAccountRoute({ pathname: '/', search: '?view=link-account' }), true);
  assert.equal(isLinkAccountRoute({ pathname: '/', search: '?mode=link-account' }), true);
  assert.equal(isLinkAccountRoute({ pathname: '/', hash: '#/link-account' }), true);
  assert.equal(isLinkAccountRoute({ pathname: '/', search: '', hash: '' }), false);
  assert.equal(isLinkAccountRoute({ pathname: '/settings', search: '', hash: '' }), false);

  // UID preservation guard
  assert.doesNotThrow(() => assertUidUnchanged('uid_existing_123', 'uid_existing_123'));
  assert.throws(() => assertUidUnchanged('uid_existing_123', 'uid_duplicate_456'), /changed unexpectedly/i);
  assert.throws(() => assertUidUnchanged('', 'uid_existing_123'), /validation failed/i);
  assert.throws(() => assertUidUnchanged('uid_existing_123', ''), /validation failed/i);

  // Eligibility gate: ONLY verified, approved Google-only USER/LORD accounts pass
  const eligibleUser = evaluateProviderMigrationEligibility({
    uid: 'uid_user_1',
    email: 'user@example.com',
    emailVerified: true,
    hasGoogleProvider: true,
    hasPasswordProvider: false,
    accessState: 'user',
  });
  assert.equal(eligibleUser.eligible, true);
  assert.equal(eligibleUser.reason, 'ready');

  const eligibleLord = evaluateProviderMigrationEligibility({
    uid: 'uid_lord_1',
    email: LORD_EMAIL,
    emailVerified: true,
    hasGoogleProvider: true,
    hasPasswordProvider: false,
    accessState: 'lord',
  });
  assert.equal(eligibleLord.eligible, true);
  assert.equal(eligibleLord.reason, 'ready');

  // Blocked states
  const blockedCases: Array<[Parameters<typeof evaluateProviderMigrationEligibility>[0], string]> = [
    [{ uid: 'uid_u', email: 'u@example.com', emailVerified: true, hasGoogleProvider: true, hasPasswordProvider: false, accessState: 'pending_approval' }, 'not_approved'],
    [{ uid: 'uid_u', email: 'u@example.com', emailVerified: true, hasGoogleProvider: true, hasPasswordProvider: false, accessState: 'suspended' }, 'suspended'],
    [{ uid: 'uid_u', email: 'u@example.com', emailVerified: true, hasGoogleProvider: true, hasPasswordProvider: false, accessState: 'removed' }, 'removed'],
    [{ uid: 'uid_u', email: 'u@example.com', emailVerified: true, hasGoogleProvider: true, hasPasswordProvider: false, accessState: 'lord_uid_mismatch' }, 'lord_uid_mismatch'],
    [{ uid: 'uid_u', email: 'u@example.com', emailVerified: true, hasGoogleProvider: true, hasPasswordProvider: false, accessState: null }, 'not_approved'],
    [{ uid: 'uid_u', email: 'u@example.com', emailVerified: false, hasGoogleProvider: true, hasPasswordProvider: false, accessState: 'user' }, 'unverified_email'],
    [{ uid: 'uid_u', email: 'u@example.com', emailVerified: true, hasGoogleProvider: false, hasPasswordProvider: false, accessState: 'user' }, 'missing_google'],
    [{ uid: 'uid_u', email: 'u@example.com', emailVerified: true, hasGoogleProvider: true, hasPasswordProvider: true, accessState: 'user' }, 'already_linked'],
    [{ uid: '', email: 'u@example.com', emailVerified: true, hasGoogleProvider: true, hasPasswordProvider: false, accessState: 'user' }, 'invalid_uid'],
    [{ uid: 'uid_u', email: '', emailVerified: true, hasGoogleProvider: true, hasPasswordProvider: false, accessState: 'user' }, 'missing_email'],
  ];
  for (const [input, expectedReason] of blockedCases) {
    const res = evaluateProviderMigrationEligibility(input);
    assert.equal(res.eligible, false, `Expected ineligible for ${expectedReason}`);
    assert.equal(res.reason, expectedReason);
  }

  // Provider-linking failure messages remain safe and actionable
  assert.match(formatAccountAuthError({ code: 'auth/requires-recent-login' }), /re-authenticate with Google/i);
  assert.match(formatAccountAuthError({ code: 'auth/credential-already-in-use' }), /already associated with another account/i);
  assert.match(formatAccountAuthError({ code: 'auth/provider-already-linked' }), /already linked/i);
  assert.match(formatAccountAuthError({ code: 'auth/weak-password' }), /strong password policy/i);

  // Source-contract guarantees across migration flow & login isolation
  const firebaseSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/firebase.ts'), 'utf8');
  const migrationSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/LinkAccountMigrationView.tsx'), 'utf8');
  const adminPanelSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AdminAccountPanel.tsx'), 'utf8');
  const authGateSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AuthGate.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');

  // Never create duplicate accounts or unlink providers
  assert.doesNotMatch(firebaseSrc, /createUserWithEmailAndPassword/);
  assert.doesNotMatch(migrationSrc, /createUserWithEmailAndPassword/);
  assert.doesNotMatch(migrationSrc, /\bunlink\b/);
  assert.doesNotMatch(migrationSrc, /\b(setDoc|updateDoc|deleteDoc|addDoc)\b/);

  // Before/after UID preservation enforced inside linkPasswordToCurrentUser
  assert.match(firebaseSrc, /assertUidUnchanged\(expectedUid,\s*uidBefore\)/);
  assert.match(firebaseSrc, /assertUidUnchanged\(uidBefore,\s*result\.user\.uid\)/);
  assert.match(firebaseSrc, /assertUidUnchanged\(uidBefore,\s*refreshed\.uid\)/);

  // Dedicated screen checks eligibility before rendering password linking form
  assert.match(migrationSrc, /evaluateAccountAccessState/);
  assert.match(migrationSrc, /evaluateProviderMigrationEligibility/);
  assert.match(migrationSrc, /linkPasswordToCurrentUser\(password,\s*expectedUid\)/);
  assert.match(migrationSrc, /assertUidUnchanged\(expectedUid,\s*updatedUser\.uid\)/);
  assert.match(migrationSrc, /eligibility\?\.eligible/);

  // Approved Google-only USER accounts can also link inside Account Security panel
  assert.match(adminPanelSrc, /user-link-password-form/);
  assert.match(adminPanelSrc, /linkPasswordToCurrentUser\(linkPassword,\s*expectedUid\)/);

  // App wires dedicated route before AuthGate, keeping AuthGate strictly Private Sign In only
  assert.match(appSrc, /if\s*\(isLinkRoute\)/);
  assert.match(appSrc, /<LinkAccountMigrationView/);
  assert.doesNotMatch(authGateSrc, /Sign in with Google/);
  assert.doesNotMatch(authGateSrc, /Open Studio Locally/);
  assert.doesNotMatch(authGateSrc, /link-account/);
});


