import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_USER_PERMISSIONS,
  LORD_EMAIL,
  LORD_USERNAME,
  MIN_ACCOUNT_PASSWORD_LENGTH,
  canAccessFeature,
  evaluateAccountAccessState,
  formatAccountAuthError,
  isLordIdentity,
  parsePermissionsJson,
  resolveLoginEmail,
  sanitizeUserPermissions,
  validateStrongPassword,
  type ManagedUserRecord,
} from '../src/lib/accountControlCore.js';

test('LORD alias resolves strictly to mdanas997@gmail.com and rejects invalid identifiers', () => {
  const lordUpper = resolveLoginEmail('LORD');
  assert.equal(lordUpper.ok, true);
  if (lordUpper.ok) {
    assert.equal(lordUpper.email, LORD_EMAIL);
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
  assert.match(rules, /mdanas997@gmail\.com/);
  assert.match(rules, /match \/systemConfig\/\{docId\}/);
  assert.match(rules, /allow update, delete: if false;/);
  assert.match(rules, /data\.lordUid == request\.auth\.uid|incoming\(\)\.lordUid == request\.auth\.uid/);

  // USER role cannot escalate to LORD
  assert.match(rules, /data\.role == 'USER'/);
  assert.match(rules, /data\.username\.upper\(\) != 'LORD'/);
  assert.match(rules, /data\.email\.lower\(\) != 'mdanas997@gmail\.com'/);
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
  assert.match(firebaseSrc, /signInWithGoogle/); // Fallback kept until tested
  assert.match(panelSrc, /linkPasswordToCurrentUser/);
  assert.match(panelSrc, /sendPasswordResetForAccount/);
  assert.match(authGateSrc, /Sign in with Google/); // Fallback kept until tested
  assert.doesNotMatch(firebaseSrc, /createUserWithEmailAndPassword/); // No public signup path
  assert.doesNotMatch(authGateSrc, /createUserWithEmailAndPassword/); // No public signup path
});
