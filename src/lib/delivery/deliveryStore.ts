/**
 * Phase 17 — Account-Scoped Persistence for Deliverables, Deployments, Releases,
 * Environment Configs (names only), and Delivery Activity Logs.
 *
 * Security guarantee:
 * - Secret values are never saved here.
 * - Device-local file paths are sanitized before export/sync.
 */

import { safeStorageGet, safeStorageSet } from '../security.js';
import { sanitizeEnvConfigForSync } from './deploymentAdapters.js';
import type {
  DeliverableRecord,
  DeliveryActivityEntry,
  DeploymentEnvConfig,
  DeploymentRecord,
  ReleaseRecord,
} from './types.js';

const DELIVERABLES_PREFIX = 'tricode_deliverables_v1:';
const DEPLOYMENTS_PREFIX = 'tricode_deployments_v1:';
const RELEASES_PREFIX = 'tricode_releases_v1:';
const ENVS_PREFIX = 'tricode_delivery_envs_v1:';
const ACTIVITY_PREFIX = 'tricode_delivery_activity_v1:';

function scopedKey(prefix: string, ownerId?: string): string {
  const scope = (ownerId || 'local').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `${prefix}${scope}`;
}

export function loadDeliverables(ownerId?: string): DeliverableRecord[] {
  const raw = safeStorageGet<unknown>(scopedKey(DELIVERABLES_PREFIX, ownerId), []);
  return Array.isArray(raw) ? raw.slice(0, 200) : [];
}

export function saveDeliverables(items: DeliverableRecord[], ownerId?: string): void {
  safeStorageSet(scopedKey(DELIVERABLES_PREFIX, ownerId), items.slice(0, 200));
}

export function loadDeployments(ownerId?: string): DeploymentRecord[] {
  const raw = safeStorageGet<unknown>(scopedKey(DEPLOYMENTS_PREFIX, ownerId), []);
  return Array.isArray(raw) ? raw.slice(0, 120) : [];
}

export function saveDeployments(items: DeploymentRecord[], ownerId?: string): void {
  safeStorageSet(scopedKey(DEPLOYMENTS_PREFIX, ownerId), items.slice(0, 120));
}

export function loadReleases(ownerId?: string): ReleaseRecord[] {
  const raw = safeStorageGet<unknown>(scopedKey(RELEASES_PREFIX, ownerId), []);
  return Array.isArray(raw) ? raw.slice(0, 100) : [];
}

export function saveReleases(items: ReleaseRecord[], ownerId?: string): void {
  safeStorageSet(scopedKey(RELEASES_PREFIX, ownerId), items.slice(0, 100));
}

export function loadDeploymentEnvs(ownerId?: string): DeploymentEnvConfig[] {
  const raw = safeStorageGet<unknown>(scopedKey(ENVS_PREFIX, ownerId), []);
  return Array.isArray(raw) ? raw.slice(0, 60) : [];
}

export function saveDeploymentEnvs(items: DeploymentEnvConfig[], ownerId?: string): void {
  safeStorageSet(
    scopedKey(ENVS_PREFIX, ownerId),
    items.slice(0, 60).map(sanitizeEnvConfigForSync)
  );
}

export function loadDeliveryActivity(ownerId?: string): DeliveryActivityEntry[] {
  const raw = safeStorageGet<unknown>(scopedKey(ACTIVITY_PREFIX, ownerId), []);
  return Array.isArray(raw) ? raw.slice(0, 200) : [];
}

export function saveDeliveryActivity(items: DeliveryActivityEntry[], ownerId?: string): void {
  safeStorageSet(scopedKey(ACTIVITY_PREFIX, ownerId), items.slice(0, 200));
}
