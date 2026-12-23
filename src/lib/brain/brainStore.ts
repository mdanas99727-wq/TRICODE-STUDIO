/**
 * Phase 18 — Persistent Brain Configuration Store & Sync Payload Serializer.
 *
 * Uses safe localStorage persistence (Node/SSR safe) for:
 *   - Default Brain config (model + profile + effort + autonomy + advanced settings)
 *   - Project-specific Brain style/context preferences
 *   - Custom validated Brain profiles
 *   - Saved benchmark reports (compact cap)
 *
 * Sync payloads (`exportBrainSyncPayload` / `importBrainSyncPayload`):
 *   - NEVER include API keys, secrets, approval tokens, or machine-local paths
 *   - Re-validate every imported custom profile through `validateBrainProfileManifest`
 *   - Honestly flag remote preferred models when unavailable on the local device
 */

import { createDefaultBrainConfig } from './profiles.js';
import { validateBrainProfileManifest } from './profileRegistry.js';
import type {
  BrainConfig,
  BrainEvalSuiteReport,
  BrainProfileManifest,
  BrainSyncPayload,
} from './types.js';

const STORAGE_KEYS = {
  config: 'tricode_brain_config_v1',
  projectPrefs: 'tricode_brain_project_prefs_v1',
  customProfiles: 'tricode_brain_custom_profiles_v1',
  evalReports: 'tricode_brain_eval_reports_v1',
} as const;

function hasLocalStorage(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
  } catch {
    return false;
  }
}

export function loadBrainConfig(): BrainConfig {
  if (!hasLocalStorage()) return createDefaultBrainConfig();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.config);
    if (!raw) return createDefaultBrainConfig();
    const parsed = JSON.parse(raw) as Partial<BrainConfig>;
    return createDefaultBrainConfig(parsed);
  } catch {
    return createDefaultBrainConfig();
  }
}

export function saveBrainConfig(config: BrainConfig): void {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(STORAGE_KEYS.config, JSON.stringify(config));
  } catch {
    // Ignore storage quota errors cleanly
  }
}

export function loadCustomBrainProfiles(): BrainProfileManifest[] {
  if (!hasLocalStorage()) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.customProfiles);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const validated: BrainProfileManifest[] = [];
    for (const item of parsed) {
      const check = validateBrainProfileManifest(item);
      if (check.valid && check.manifest) {
        validated.push(check.manifest);
      }
    }
    return validated;
  } catch {
    return [];
  }
}

export function saveCustomBrainProfiles(profiles: BrainProfileManifest[]): void {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(STORAGE_KEYS.customProfiles, JSON.stringify(profiles.slice(0, 24)));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadProjectBrainPreferences(): BrainSyncPayload['projectPreferences'] {
  if (!hasLocalStorage()) return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.projectPrefs);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveProjectBrainPreferences(prefs: BrainSyncPayload['projectPreferences']): void {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(STORAGE_KEYS.projectPrefs, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadBrainEvalReports(): BrainEvalSuiteReport[] {
  if (!hasLocalStorage()) return [];
  try {
    const raw = window.localStorage.getItem(STORAGE_KEYS.evalReports);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(0, 10) : [];
  } catch {
    return [];
  }
}

export function saveBrainEvalReports(reports: BrainEvalSuiteReport[]): void {
  if (!hasLocalStorage()) return;
  try {
    window.localStorage.setItem(STORAGE_KEYS.evalReports, JSON.stringify(reports.slice(0, 10)));
  } catch {
    // Ignore storage quota errors
  }
}

/**
 * Exports a strictly secret-free, approval-free sync payload compatible with Phase 9 sync.
 */
export function exportBrainSyncPayload(params: {
  config: BrainConfig;
  projectPreferences?: BrainSyncPayload['projectPreferences'];
  customProfiles: BrainProfileManifest[];
}): BrainSyncPayload {
  const { selectedProvider, selectedModel, ...restConfig } = params.config;
  const safeCustoms = params.customProfiles
    .map((cp) => validateBrainProfileManifest(cp))
    .filter((res) => res.valid && res.manifest)
    .map((res) => res.manifest!);

  return {
    version: 1,
    exportedAt: Date.now(),
    defaultConfig: {
      ...restConfig,
      preferredProvider: selectedProvider,
      preferredModel: selectedModel,
    },
    projectPreferences: params.projectPreferences || {},
    customProfiles: safeCustoms,
    secretsIncluded: false,
    approvalTokensIncluded: false,
  };
}

export function importBrainSyncPayload(
  raw: unknown,
  availableProviders: string[]
): {
  ok: boolean;
  error?: string;
  config?: BrainConfig;
  projectPreferences?: BrainSyncPayload['projectPreferences'];
  customProfiles: BrainProfileManifest[];
  warnings: string[];
} {
  const warnings: string[] = [];
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: 'Sync payload must be an object.', customProfiles: [], warnings };
  }
  const obj = raw as Partial<BrainSyncPayload>;
  if (obj.version !== 1 || !obj.defaultConfig) {
    return { ok: false, error: 'Unsupported Brain sync payload version.', customProfiles: [], warnings };
  }

  const preferredProvider = obj.defaultConfig.preferredProvider || 'freellmapi';
  const preferredModel = obj.defaultConfig.preferredModel || 'auto';
  const providerAvailable = availableProviders.includes(preferredProvider);
  if (!providerAvailable) {
    warnings.push(
      `Remote preferred provider "${preferredProvider}" is not configured on this device; keeping safe local fallback "freellmapi:auto".`
    );
  }

  const customProfiles: BrainProfileManifest[] = [];
  for (const cp of obj.customProfiles || []) {
    const check = validateBrainProfileManifest(cp);
    if (check.valid && check.manifest) {
      customProfiles.push(check.manifest);
    } else {
      warnings.push(
        `Skipped invalid synced custom profile: ${[...check.errors, ...check.securityViolations].join('; ')}`
      );
    }
  }

  const config = createDefaultBrainConfig({
    ...obj.defaultConfig,
    selectedProvider: providerAvailable ? preferredProvider : 'freellmapi',
    selectedModel: providerAvailable ? preferredModel : 'auto',
  });

  return {
    ok: true,
    config,
    projectPreferences: obj.projectPreferences || {},
    customProfiles,
    warnings,
  };
}
