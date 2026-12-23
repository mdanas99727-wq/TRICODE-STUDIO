/**
 * Phase 14 — Account-scoped localStorage persistence for Operator Plans & Autonomy Profile.
 * Zero fake demo plans pre-seeded.
 */

import type { OperatorAutonomyProfile, OperatorPlan } from './types.js';

const KEY_PLANS_PREFIX = 'tricode_operator_plans_v1';
const KEY_PROFILE_PREFIX = 'tricode_operator_profile_v1';
const MAX_PERSISTED_PLANS = 25;

function safeKey(base: string, ownerId?: string): string {
  const scope = ownerId ? ownerId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) : 'local';
  return `${base}:${scope}`;
}

function hasStorage(): boolean {
  return typeof window !== 'undefined' && typeof window.localStorage !== 'undefined';
}

export function loadOperatorPlans(ownerId?: string): OperatorPlan[] {
  if (!hasStorage()) return [];
  try {
    const raw = window.localStorage.getItem(safeKey(KEY_PLANS_PREFIX, ownerId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OperatorPlan[]).slice(0, MAX_PERSISTED_PLANS) : [];
  } catch {
    return [];
  }
}

export function saveOperatorPlans(plans: OperatorPlan[], ownerId?: string): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(
      safeKey(KEY_PLANS_PREFIX, ownerId),
      JSON.stringify(plans.slice(0, MAX_PERSISTED_PLANS))
    );
  } catch {
    // Graceful no-op on quota errors
  }
}

export function loadOperatorAutonomyProfile(ownerId?: string): OperatorAutonomyProfile {
  if (!hasStorage()) return 'confirm_actions';
  try {
    const raw = window.localStorage.getItem(safeKey(KEY_PROFILE_PREFIX, ownerId));
    if (raw === 'planning_only' || raw === 'confirm_actions' || raw === 'trusted_workspace') {
      return raw;
    }
    return 'confirm_actions';
  } catch {
    return 'confirm_actions';
  }
}

export function saveOperatorAutonomyProfile(profile: OperatorAutonomyProfile, ownerId?: string): void {
  if (!hasStorage()) return;
  try {
    window.localStorage.setItem(safeKey(KEY_PROFILE_PREFIX, ownerId), profile);
  } catch {
    // Graceful no-op
  }
}
