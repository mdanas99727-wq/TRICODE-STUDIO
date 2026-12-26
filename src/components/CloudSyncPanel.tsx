import React, { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cloud,
  CloudOff,
  KeyRound,
  Laptop,
  Loader2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  CloudBackupRecord,
  CloudDeviceRecord,
  CloudKeyPoolMetaRecord,
  CloudSyncState,
  MigrationSummary,
  SyncCategoryKey,
  SyncCategoryToggles,
  SyncConflictRecord,
  VaultStatusInfo,
} from '../lib/sync';
import { ConfirmModal } from './ConfirmModal';
import {
  CredentialPersistenceMode,
  describeCredentialPersistenceMode,
  MIN_VAULT_PASSPHRASE_LENGTH,
} from '../lib/crypto';

export interface CloudSyncPanelProps {
  userEmail: string | null;
  userUid: string | null;
  emailVerified: boolean;
  syncState: CloudSyncState;
  syncError: string | null;
  lastSyncedAt: number | null;
  autoSyncEnabled: boolean;
  onToggleAutoSync: (enabled: boolean) => void;
  categories: SyncCategoryToggles;
  onToggleCategory: (key: SyncCategoryKey, enabled: boolean) => void;
  vaultStatus: VaultStatusInfo | null;
  vaultPassphraseSet: boolean;
  credentialPersistenceMode?: CredentialPersistenceMode;
  legacyLocalVaultDetected?: boolean;
  legacyMigrationPendingConfirm?: boolean;
  onLoadLegacyLocalVault?: () => Promise<void>;
  onConfirmLegacyMigration?: () => void;
  localPassphraseNeedsUnlock?: boolean;
  localVaultError?: string | null;
  onUnlockLocalPassphrase?: (passphrase: string) => Promise<void>;
  onSaveVaultPassphrase: (passphrase: string) => void;
  onClearVaultPassphrase: () => void;
  needsPassphraseUnlock: boolean;
  onUnlockCloudVault: (passphrase: string) => Promise<void>;
  devices: CloudDeviceRecord[];
  currentDeviceId: string;
  onRevokeDevice: (deviceId: string) => Promise<void>;
  keyPoolMeta: CloudKeyPoolMetaRecord[];
  conflicts: SyncConflictRecord[];
  backups: CloudBackupRecord[];
  onCreateBackup: (label: string) => Promise<void>;
  onRestoreBackup: (backup: CloudBackupRecord) => Promise<void>;
  migrationSummary: MigrationSummary | null;
  onConfirmMigrateAll: (includeSecrets: boolean, passphrase?: string) => Promise<void>;
  onDismissMigration: () => void;
  onSyncNow: () => Promise<void>;
  onSignIn: () => void;
  onDeleteCloudData: () => Promise<void>;
  totalSyncedRecords: number;
  offlineQueueCount: number;
  cloudSyncDisabled?: boolean;
  vaultDisabled?: boolean;
}

const CATEGORY_LABELS: Array<{ key: SyncCategoryKey; label: string; desc: string; sensitive?: boolean }> = [
  { key: 'keys', label: 'Encrypted API Keys', desc: 'Multi-provider keys via Vault', sensitive: true },
  { key: 'providers', label: 'Providers & Routing', desc: 'Models, priorities, profiles' },
  { key: 'memories', label: 'Unified Memory', desc: 'Phase 8 user/project notes' },
  { key: 'extensions', label: 'Extensions', desc: 'Skills, agents, commands, MCP' },
  { key: 'prompts', label: 'Prompt Library', desc: 'Saved templates & versions' },
  { key: 'chats', label: 'Multi-AI Chats', desc: 'Conversation threads' },
  { key: 'workspaces', label: 'Workspaces', desc: 'Metadata only (no OS paths)' },
  { key: 'history', label: 'Task History', desc: 'Automatic CLI run logs' },
];

function stateMeta(state: CloudSyncState) {
  switch (state) {
    case 'synced':
      return { label: 'Synced', cls: 'text-emerald-700 dark:text-emerald-300 border-emerald-500/40 bg-emerald-500/12', Icon: CheckCircle2 };
    case 'syncing':
      return { label: 'Syncing…', cls: 'text-sky-700 dark:text-sky-300 border-sky-500/40 bg-sky-500/12', Icon: Loader2 };
    case 'offline':
      return { label: 'Offline (queued)', cls: 'text-amber-700 dark:text-amber-300 border-amber-500/40 bg-amber-500/12', Icon: CloudOff };
    case 'pending':
      return { label: 'Pending changes', cls: 'text-amber-800 dark:text-amber-200 border-amber-500/35 bg-amber-500/10', Icon: Cloud };
    case 'conflict':
      return { label: 'Conflicts merged', cls: 'text-amber-800 dark:text-amber-200 border-amber-500/45 bg-amber-500/12', Icon: AlertTriangle };
    case 'revoked':
      return { label: 'Device revoked', cls: 'text-red-700 dark:text-red-300 border-red-500/45 bg-red-500/15', Icon: ShieldAlert };
    case 'error':
      return { label: 'Sync error', cls: 'text-red-700 dark:text-red-300 border-red-500/45 bg-red-500/15', Icon: AlertTriangle };
    default:
      return { label: 'Local only', cls: 'text-tc-muted border-tc-border bg-tc-elevated/70', Icon: CloudOff };
  }
}

export const CloudSyncPanel: React.FC<CloudSyncPanelProps> = ({
  userEmail,
  userUid,
  emailVerified,
  syncState,
  syncError,
  lastSyncedAt,
  autoSyncEnabled,
  onToggleAutoSync,
  categories,
  onToggleCategory,
  vaultStatus,
  vaultPassphraseSet,
  credentialPersistenceMode = 'session_only',
  legacyLocalVaultDetected = false,
  legacyMigrationPendingConfirm = false,
  onLoadLegacyLocalVault,
  onConfirmLegacyMigration,
  localPassphraseNeedsUnlock = false,
  localVaultError = null,
  onUnlockLocalPassphrase,
  onSaveVaultPassphrase,
  onClearVaultPassphrase,
  needsPassphraseUnlock,
  onUnlockCloudVault,
  devices,
  currentDeviceId,
  onRevokeDevice,
  keyPoolMeta,
  conflicts,
  backups,
  onCreateBackup,
  onRestoreBackup,
  migrationSummary,
  onConfirmMigrateAll,
  onDismissMigration,
  onSyncNow,
  onSignIn,
  onDeleteCloudData,
  totalSyncedRecords,
  offlineQueueCount,
  cloudSyncDisabled = false,
  vaultDisabled = false,
}) => {
  const [passInput, setPassInput] = useState('');
  const [unlockInput, setUnlockInput] = useState('');
  const [backupLabel, setBackupLabel] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [migrateIncludeSecrets, setMigrateIncludeSecrets] = useState(false);
  const [migratePass, setMigratePass] = useState('');
  const [localUnlockInput, setLocalUnlockInput] = useState('');

  const meta = stateMeta(syncState);
  const StatusIcon = meta.Icon;
  const persistenceMeta = describeCredentialPersistenceMode(credentialPersistenceMode);

  const runAction = async (id: string, fn: () => Promise<void>) => {
    setBusyAction(id);
    try {
      await fn();
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <section
      id="cloud-sync-dashboard"
      className="rounded-lg border border-emerald-500/20 bg-tc-panel p-5 space-y-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-tc-border pb-3.5">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Cloud className="h-4 w-4 text-emerald-700 dark:text-emerald-400 shrink-0" />
            <h2 className="text-sm font-semibold text-tc-text">Cloud Account Sync &amp; Key Vault</h2>
            <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${meta.cls}`}>
              <StatusIcon className={`h-3 w-3 ${syncState === 'syncing' ? 'animate-spin' : ''}`} />
              {meta.label}
            </span>
          </div>
          <p className="text-[11px] text-tc-muted">
            One account, one cloud-backed source of truth across devices. Device tokens and local OS paths stay strictly local.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {userUid ? (
            <>
              <label
                className={`flex items-center gap-1.5 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5 text-[11px] text-tc-text-2 ${
                  cloudSyncDisabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                }`}
              >
                <input
                  type="checkbox"
                  checked={cloudSyncDisabled ? false : autoSyncEnabled}
                  disabled={cloudSyncDisabled}
                  onChange={(e) => onToggleAutoSync(e.target.checked)}
                  className="accent-emerald-500"
                />
                <span>Auto-sync</span>
              </label>
              <button
                type="button"
                disabled={cloudSyncDisabled || busyAction !== null || syncState === 'syncing' || syncState === 'revoked'}
                onClick={() => runAction('sync', onSyncNow)}
                className="inline-flex items-center gap-1.5 rounded border border-emerald-500/45 bg-emerald-500/12 px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${busyAction === 'sync' ? 'animate-spin' : ''}`} />
                <span>Sync Now</span>
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onSignIn}
              className="rounded border border-emerald-500/45 bg-emerald-500/15 px-3 py-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/25"
            >
              Sign in with Google to Sync
            </button>
          )}
        </div>
      </div>

      {(cloudSyncDisabled || vaultDisabled) && (
        <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-300" />
          <span>
            {cloudSyncDisabled && vaultDisabled
              ? 'Cloud Sync and Cloud Key Vault are disabled for this account by the LORD administrator. Your API keys can still be kept session-only or encrypted locally with a personal Vault Passphrase.'
              : cloudSyncDisabled
              ? 'Cloud Sync is disabled for this account by the LORD administrator. Changes remain local to this browser session.'
              : 'Cloud Key Vault is disabled for this account by the LORD administrator. Cloud key upload/unlock is blocked; use session-only memory or a local Vault Passphrase instead.'}
          </span>
        </div>
      )}

      {/* Credential Persistence Status & Local Passphrase / Legacy Migration */}
      <div className="rounded-md border border-tc-border bg-tc-surface/60 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] text-tc-text-2">
          <KeyRound className="h-3.5 w-3.5 text-tc-accent-text shrink-0" />
          <span>
            Key Storage: <strong className="text-tc-text">{persistenceMeta.label}</strong>
            {' — '}
            {persistenceMeta.description}
          </span>
        </div>
      </div>

      {legacyLocalVaultDetected && (
        <div className="flex flex-col gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-800 dark:text-amber-200">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-700 dark:text-amber-300" />
            <span>
              Older browser-local key ciphertext was detected and preserved intact (not auto-decrypted or deleted). Load it explicitly into session memory, then set a <strong>{MIN_VAULT_PASSPHRASE_LENGTH}+ character Vault Passphrase</strong> (or authenticated Server Vault) to re-encrypt securely. Note: browser-side encryption protects at rest, not against same-origin XSS.
            </span>
          </div>
          {onLoadLegacyLocalVault && (
            <div>
              <button
                type="button"
                disabled={busyAction === 'load_legacy'}
                onClick={() => runAction('load_legacy', onLoadLegacyLocalVault)}
                className="rounded border border-amber-500/50 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-900 dark:text-amber-100 hover:bg-amber-500/30 disabled:opacity-50"
              >
                {busyAction === 'load_legacy' ? 'Loading…' : 'Load Legacy Keys into Session (weak format)'}
              </button>
            </div>
          )}
        </div>
      )}

      {legacyMigrationPendingConfirm && onConfirmLegacyMigration && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-800 dark:text-emerald-200">
          <span>
            A backup copy of your legacy key ciphertext is still preserved locally. Confirm migration only after verifying your re-encrypted keys work.
          </span>
          <button
            type="button"
            onClick={onConfirmLegacyMigration}
            className="rounded border border-emerald-500/50 bg-emerald-500/20 px-2.5 py-1 text-[11px] font-medium text-emerald-900 dark:text-emerald-100 hover:bg-emerald-500/30"
          >
            Confirm Migration &amp; Remove Old Backup
          </button>
        </div>
      )}

      {localPassphraseNeedsUnlock && onUnlockLocalPassphrase && (
        <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
          <div className="flex items-center gap-2 text-xs font-medium text-amber-800 dark:text-amber-100">
            <KeyRound className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" />
            <span>Unlock your local passphrase-protected API keys</span>
          </div>
          {localVaultError && (
            <p className="text-[11px] text-red-700 dark:text-red-300">{localVaultError}</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              value={localUnlockInput}
              onChange={(e) => setLocalUnlockInput(e.target.value)}
              placeholder="Enter your local Vault Passphrase"
              className="min-w-[200px] flex-1 rounded border border-amber-500/35 bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text outline-none"
            />
            <button
              type="button"
              disabled={!localUnlockInput.trim() || busyAction === 'unlock_local'}
              onClick={() =>
                runAction('unlock_local', async () => {
                  await onUnlockLocalPassphrase(localUnlockInput.trim());
                  setLocalUnlockInput('');
                })
              }
              className="rounded border border-amber-400/50 bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-100 hover:bg-amber-500/30 disabled:opacity-50"
            >
              {busyAction === 'unlock_local' ? 'Unlocking…' : 'Unlock Local Keys'}
            </button>
          </div>
        </div>
      )}

      {/* Signed-out view */}
      {!userUid ? (
        <div className="space-y-3">
          <div className="rounded-md border border-tc-border bg-tc-panel p-3.5 text-xs text-tc-muted">
            Working locally. Newly entered API keys stay <strong>session-only</strong> in memory unless you set a personal Vault Passphrase below for encrypted local persistence, or sign in with Google to use authenticated Server Vault sync.
          </div>
          <div className="rounded-md border border-tc-border bg-tc-panel p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-tc-text-2">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                <span>Local Vault Passphrase (optional, for durable local storage)</span>
              </div>
              {vaultPassphraseSet && (
                <button
                  type="button"
                  onClick={onClearVaultPassphrase}
                  className="text-[10.5px] text-amber-700 dark:text-amber-300 hover:underline"
                >
                  Forget from session
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                value={passInput}
                onChange={(e) => setPassInput(e.target.value)}
                placeholder={vaultPassphraseSet ? 'Passphrase active in session (enter to replace)' : `Set passphrase (min ${MIN_VAULT_PASSPHRASE_LENGTH} chars) — never uploaded`}
                className="min-w-[220px] flex-1 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11px] text-tc-text outline-none"
              />
              <button
                type="button"
                disabled={passInput.trim().length < MIN_VAULT_PASSPHRASE_LENGTH}
                onClick={() => {
                  onSaveVaultPassphrase(passInput.trim());
                  setPassInput('');
                }}
                className="rounded border border-emerald-500/40 bg-emerald-500/12 px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
              >
                Use Passphrase
              </button>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* Account Summary Row */}
          <div className="grid gap-2.5 sm:grid-cols-4">
            <div className="rounded-md border border-tc-border bg-tc-panel p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-tc-subtle">Account</div>
              <div className="mt-1 truncate font-mono text-[11px] text-tc-text">{userEmail || userUid}</div>
              <div className={`mt-0.5 text-[10px] ${emailVerified ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'}`}>
                {emailVerified ? 'Verified owner' : 'Email unverified (read-only)'}
              </div>
            </div>
            <div className="rounded-md border border-tc-border bg-tc-panel p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-tc-subtle">Last Synced</div>
              <div className="mt-1 font-mono text-[11px] tabular-nums text-tc-text">
                {lastSyncedAt ? new Date(lastSyncedAt).toLocaleTimeString() : 'Never yet'}
              </div>
              <div className="mt-0.5 text-[10px] text-tc-subtle">
                {offlineQueueCount > 0 ? `${offlineQueueCount} queued offline` : 'Queue clean'}
              </div>
            </div>
            <div className="rounded-md border border-tc-border bg-tc-panel p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-tc-subtle">Cloud Records</div>
              <div className="mt-1 font-mono text-[11px] tabular-nums text-tc-text">{totalSyncedRecords}</div>
              <div className="mt-0.5 text-[10px] text-tc-subtle">{keyPoolMeta.length} key pool metadata</div>
            </div>
            <div className="rounded-md border border-tc-border bg-tc-panel p-2.5">
              <div className="text-[10px] uppercase tracking-wider text-tc-subtle">Vault Mode</div>
              <div className="mt-1 truncate font-mono text-[11px] text-tc-text">
                {vaultPassphraseSet
                  ? 'Passphrase E2E'
                  : vaultStatus?.persistentMasterKey
                  ? 'Server Envelope'
                  : 'Passphrase Only'}
              </div>
              <div className={`mt-0.5 text-[10px] ${vaultPassphraseSet || vaultStatus?.persistentMasterKey ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-300'}`}>
                {vaultPassphraseSet || vaultStatus?.persistentMasterKey ? 'Restart-persistent' : 'Set passphrase below'}
              </div>
            </div>
          </div>

          {syncError && (
            <div className="flex items-start gap-2 rounded-md border border-red-500/35 bg-red-500/10 px-3 py-2 text-[11px] text-red-800 dark:text-red-200">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-700 dark:text-red-400" />
              <span>{syncError}</span>
            </div>
          )}

          {/* Unlock cloud passphrase prompt (Device B) */}
          {needsPassphraseUnlock && !vaultDisabled && !cloudSyncDisabled && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 space-y-2">
              <div className="flex items-center gap-2 text-xs font-medium text-amber-800 dark:text-amber-100">
                <KeyRound className="h-3.5 w-3.5 text-amber-700 dark:text-amber-300" />
                <span>Unlock your synced API key vault on this device</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="password"
                  value={unlockInput}
                  onChange={(e) => setUnlockInput(e.target.value)}
                  placeholder="Enter your Vault Passphrase"
                  className="min-w-[200px] flex-1 rounded border border-amber-500/35 bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text outline-none"
                />
                <button
                  type="button"
                  disabled={!unlockInput.trim() || busyAction === 'unlock'}
                  onClick={() =>
                    runAction('unlock', async () => {
                      await onUnlockCloudVault(unlockInput.trim());
                      setUnlockInput('');
                    })
                  }
                  className="rounded border border-amber-400/50 bg-amber-500/20 px-3 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-100 hover:bg-amber-500/30 disabled:opacity-50"
                >
                  {busyAction === 'unlock' ? 'Unlocking…' : 'Unlock Vault'}
                </button>
              </div>
            </div>
          )}

          {/* First-login Migration Reconciliation Box */}
          {!cloudSyncDisabled && migrationSummary && migrationSummary.hasLocalData && (
            <div className="rounded-md border border-sky-500/35 bg-sky-500/[0.07] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-sky-800 dark:text-sky-100">
                  <Upload className="h-3.5 w-3.5 text-sky-700 dark:text-sky-300" />
                  <span>Local browser data detected — ready to sync to your account</span>
                </div>
                <button
                  type="button"
                  onClick={onDismissMigration}
                  className="text-[11px] text-tc-muted hover:text-tc-text-2"
                >
                  Dismiss
                </button>
              </div>
              <p className="text-[11px] text-tc-text-2">
                Found <strong>{migrationSummary.localSecretKeyCount}</strong> API key(s),{' '}
                <strong>{migrationSummary.localMemoryCount}</strong> memories,{' '}
                <strong>{migrationSummary.localExtensionCount}</strong> extensions,{' '}
                <strong>{migrationSummary.localPromptCount}</strong> prompts, and{' '}
                <strong>{migrationSummary.localChatCount}</strong> chat thread(s). Original local values stay intact until cloud write confirmation succeeds.
              </p>
              {!vaultDisabled && migrationSummary.requiresSecretConfirmation && (
                <div className="space-y-2 rounded border border-tc-border bg-tc-panel p-2.5">
                  <label className="flex items-start gap-2 text-[11px] text-tc-text-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={migrateIncludeSecrets}
                      onChange={(e) => setMigrateIncludeSecrets(e.target.checked)}
                      className="mt-0.5 accent-emerald-500"
                    />
                    <span>
                      I explicitly confirm encrypting and uploading my local API keys to my private cloud vault.
                    </span>
                  </label>
                  {migrateIncludeSecrets && !vaultPassphraseSet && !vaultStatus?.persistentMasterKey && (
                    <input
                      type="password"
                      value={migratePass}
                      onChange={(e) => setMigratePass(e.target.value)}
                      placeholder={`Set a Vault Passphrase (min ${MIN_VAULT_PASSPHRASE_LENGTH} chars) for multi-device unlock`}
                      className="w-full rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-xs text-tc-text outline-none"
                    />
                  )}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={cloudSyncDisabled || busyAction === 'migrate'}
                  onClick={() =>
                    runAction('migrate', async () => {
                      await onConfirmMigrateAll(!vaultDisabled && migrateIncludeSecrets, migratePass.trim() || undefined);
                      setMigratePass('');
                    })
                  }
                  className="rounded border border-sky-400/50 bg-sky-500/20 px-3 py-1.5 text-[11px] font-medium text-sky-800 dark:text-sky-100 hover:bg-sky-500/30 disabled:opacity-50"
                >
                  {busyAction === 'migrate'
                    ? 'Migrating…'
                    : !vaultDisabled && migrateIncludeSecrets
                    ? 'Migrate & Sync (incl. Encrypted Keys)'
                    : 'Sync Non-Secret Data Only'}
                </button>
              </div>
            </div>
          )}

          {/* Vault Passphrase Setup */}
          <div className="rounded-md border border-tc-border bg-tc-panel p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-tc-text-2">
                <ShieldCheck className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                <span>Zero-Knowledge Vault Passphrase (optional, recommended)</span>
              </div>
              {vaultPassphraseSet && (
                <button
                  type="button"
                  onClick={onClearVaultPassphrase}
                  className="text-[10.5px] text-amber-700 dark:text-amber-300 hover:underline"
                >
                  Forget from session
                </button>
              )}
            </div>
            {!vaultStatus?.persistentMasterKey && (
              <p className="text-[10.5px] text-amber-700 dark:text-amber-300/90">
                Note: Server <code>VAULT_MASTER_KEY</code> (64-character hex / 32 bytes) is not configured or invalid in server Secrets, so server-side envelope encryption is disabled. Use a personal Vault Passphrase for zero-knowledge multi-device sync, or configure <code>VAULT_MASTER_KEY</code> in server Secrets.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="password"
                value={passInput}
                onChange={(e) => setPassInput(e.target.value)}
                placeholder={vaultPassphraseSet ? 'Passphrase active in session (enter to replace)' : `Set passphrase (min ${MIN_VAULT_PASSPHRASE_LENGTH} chars) — never uploaded`}
                className="min-w-[220px] flex-1 rounded border border-tc-border bg-tc-canvas px-2.5 py-1.5 text-[11px] text-tc-text outline-none"
              />
              <button
                type="button"
                disabled={passInput.trim().length < MIN_VAULT_PASSPHRASE_LENGTH}
                onClick={() => {
                  onSaveVaultPassphrase(passInput.trim());
                  setPassInput('');
                }}
                className="rounded border border-emerald-500/40 bg-emerald-500/12 px-2.5 py-1.5 text-[11px] font-medium text-emerald-800 dark:text-emerald-200 hover:bg-emerald-500/20 disabled:opacity-40"
              >
                Use Passphrase
              </button>
            </div>
          </div>

          {/* Sync Categories */}
          <div className="space-y-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-wider text-tc-muted">Synced Data Categories</h3>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {CATEGORY_LABELS.map((cat) => {
                const lockedByAdmin = cloudSyncDisabled || (cat.key === 'keys' && vaultDisabled);
                return (
                  <label
                    key={cat.key}
                    className={`flex items-start gap-2 rounded-md border p-2.5 transition-colors ${
                      lockedByAdmin ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                    } ${
                      !lockedByAdmin && categories[cat.key]
                        ? 'border-emerald-500/30 bg-emerald-500/[0.05]'
                        : 'border-tc-border bg-tc-panel'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={lockedByAdmin ? false : categories[cat.key]}
                      disabled={lockedByAdmin}
                      onChange={(e) => onToggleCategory(cat.key, e.target.checked)}
                      className="mt-0.5 accent-emerald-500"
                    />
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-tc-text truncate">
                        {cat.label}
                        {cat.sensitive && <span className="ml-1 text-[9px] text-amber-700 dark:text-amber-300">Vault</span>}
                      </div>
                      <div className="text-[10px] text-tc-subtle truncate">
                        {lockedByAdmin ? 'Disabled by administrator' : cat.desc}
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          {/* Connected Devices + Stored Credential Summary */}
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-md border border-tc-border bg-tc-panel p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-tc-text-2">
                  <Laptop className="h-3.5 w-3.5 text-sky-700 dark:text-sky-400" />
                  Connected Devices ({devices.length})
                </span>
              </div>
              {devices.length === 0 ? (
                <p className="text-[11px] text-tc-subtle">No devices registered yet.</p>
              ) : (
                <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                  {devices.map((d) => {
                    const isThis = d.id === currentDeviceId;
                    const revoked = d.status === 'revoked';
                    return (
                      <div
                        key={d.id}
                        className="flex items-center justify-between gap-2 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5"
                      >
                        <div className="min-w-0">
                          <div className="truncate text-[11px] font-medium text-tc-text">
                            {d.name}{' '}
                            {isThis && <span className="font-mono text-[9px] text-emerald-700 dark:text-emerald-400">(this)</span>}
                          </div>
                          <div className="font-mono text-[9.5px] text-tc-subtle">
                            {revoked ? 'Revoked' : `Active · ${new Date(d.lastActiveAt || d.updatedAt).toLocaleString()}`}
                          </div>
                        </div>
                        {!revoked && (
                          <button
                            type="button"
                            disabled={cloudSyncDisabled || busyAction === `rev_${d.id}`}
                            onClick={() => runAction(`rev_${d.id}`, () => onRevokeDevice(d.id))}
                            className="shrink-0 rounded border border-red-500/35 bg-red-500/10 px-2 py-0.5 text-[10px] text-red-800 dark:text-red-200 hover:bg-red-500/20 disabled:opacity-50"
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="rounded-md border border-tc-border bg-tc-panel p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-tc-text-2">
                  <KeyRound className="h-3.5 w-3.5 text-emerald-700 dark:text-emerald-400" />
                  Synced Credential Metadata ({keyPoolMeta.length})
                </span>
                <span className="text-[10px] text-tc-subtle">Masked only</span>
              </div>
              {keyPoolMeta.length === 0 ? (
                <p className="text-[11px] text-tc-subtle">No cloud key pool metadata synced yet.</p>
              ) : (
                <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                  {keyPoolMeta.map((k) => (
                    <div
                      key={k.id}
                      className="flex items-center justify-between gap-2 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[11px] text-tc-text">
                          {k.label} <span className="text-[10px] text-tc-subtle">· {k.provider}</span>
                        </div>
                        <div className="font-mono text-[9.5px] text-tc-muted">
                          {k.maskedKey || 'No key preview'} · {k.validationStatus || 'untested'}
                        </div>
                      </div>
                      <span className={`font-mono text-[9.5px] ${k.active ? 'text-emerald-700 dark:text-emerald-400' : 'text-tc-subtle'}`}>
                        {k.active ? 'ON' : 'OFF'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Backups & Conflicts */}
          <div className="rounded-md border border-tc-border bg-tc-panel p-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-tc-text-2">
                <Archive className="h-3.5 w-3.5 text-violet-700 dark:text-violet-400" />
                Cloud Snapshots &amp; Recovery ({backups.length})
              </span>
              <div className="flex items-center gap-1.5">
                <input
                  value={backupLabel}
                  onChange={(e) => setBackupLabel(e.target.value)}
                  placeholder="Snapshot label…"
                  className="w-40 rounded border border-tc-border bg-tc-canvas px-2 py-1 text-[10.5px] text-tc-text outline-none"
                />
                <button
                  type="button"
                  disabled={cloudSyncDisabled || busyAction === 'backup'}
                  onClick={() =>
                    runAction('backup', async () => {
                      await onCreateBackup(backupLabel.trim() || `Snapshot ${new Date().toLocaleDateString()}`);
                      setBackupLabel('');
                    })
                  }
                  className="rounded border border-violet-500/40 bg-violet-500/12 px-2.5 py-1 text-[10.5px] font-medium text-violet-800 dark:text-violet-200 hover:bg-violet-500/20 disabled:opacity-50"
                >
                  Create Snapshot
                </button>
              </div>
            </div>
            {backups.length === 0 ? (
              <p className="text-[10.5px] text-tc-subtle">
                No cloud backup snapshots yet. Snapshots store non-secret providers, memories, prompts, and eligible extensions.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                {backups.map((b) => (
                  <div
                    key={b.id}
                    className="flex items-center justify-between gap-2 rounded border border-tc-border bg-tc-surface px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[11px] text-tc-text">{b.label}</div>
                      <div className="font-mono text-[9.5px] text-tc-subtle">
                        {b.recordCount ?? 0} records · {new Date(b.updatedAt).toLocaleString()}
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={cloudSyncDisabled || busyAction === `rst_${b.id}`}
                      onClick={() => runAction(`rst_${b.id}`, () => onRestoreBackup(b))}
                      className="shrink-0 rounded border border-tc-border-strong bg-tc-elevated px-2 py-0.5 text-[10px] text-tc-text-2 hover:border-emerald-500/40 disabled:opacity-50"
                    >
                      Restore
                    </button>
                  </div>
                ))}
              </div>
            )}

            {conflicts.length > 0 && (
              <div className="border-t border-tc-border pt-2">
                <div className="text-[10.5px] font-medium text-amber-800 dark:text-amber-200 mb-1">
                  Recent Reconciliations ({conflicts.length})
                </div>
                <div className="space-y-1 max-h-24 overflow-y-auto text-[10px] text-tc-muted">
                  {conflicts.slice(0, 8).map((c) => (
                    <div key={c.id} className="truncate">
                      <span className="font-mono text-amber-700 dark:text-amber-300">{c.category}</span> · {c.label}: {c.reason}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Account deletion vs Sign out notice */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[10.5px] text-tc-subtle">
            <span>Signing out keeps all cloud data intact for your next device.</span>
            <button
              type="button"
              disabled={cloudSyncDisabled}
              onClick={() => setConfirmDeleteOpen(true)}
              className="inline-flex items-center gap-1 rounded border border-red-500/30 bg-red-500/[0.07] px-2 py-1 text-[10.5px] text-red-700 dark:text-red-300 hover:bg-red-500/15 disabled:opacity-50"
            >
              <Trash2 className="h-3 w-3" />
              Delete All Cloud Data
            </button>
          </div>
        </>
      )}

      <ConfirmModal
        open={confirmDeleteOpen}
        title="Delete all cloud-synced data?"
        description="This permanently removes your synced settings, key vault, memories, prompts, chats, devices, and snapshots from the cloud. Local browser data on this device will not be erased."
        confirmLabel="Delete Cloud Data"
        destructive
        onCancel={() => setConfirmDeleteOpen(false)}
        onConfirm={() => {
          setConfirmDeleteOpen(false);
          void runAction('deleteCloud', onDeleteCloudData);
        }}
      />
    </section>
  );
};
