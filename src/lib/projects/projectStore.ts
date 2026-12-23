/**
 * Phase 13 — Account-Scoped Persistent Storage, Recovery Backups & Phase 12 Migration.
 *
 * Isolates project metadata per signed-in account UID (or "local" when signed out).
 * Keeps device-local binary paths on device; integrates non-destructively with
 * Phase 9 cloud sync and Phase 12 Anime Studio projects.
 */

import type { AnimeProject } from '../anime/types.js';
import { createUniversalProject } from './projectEngine.js';
import type { DomainPackDefinition, UniversalProject } from './types.js';

function scopeSuffix(ownerId?: string): string {
  return (ownerId || 'local').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

const projectsKey = (ownerId?: string) => `tricode_universal_projects_v1:${scopeSuffix(ownerId)}`;
const activeKey = (ownerId?: string) => `tricode_universal_active_project_v1:${scopeSuffix(ownerId)}`;
const packsKey = (ownerId?: string) => `tricode_custom_domain_packs_v1:${scopeSuffix(ownerId)}`;
const backupKey = (ownerId?: string) => `tricode_universal_projects_backup_v1:${scopeSuffix(ownerId)}`;

export function loadUniversalProjects(ownerId?: string): UniversalProject[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(projectsKey(ownerId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as UniversalProject[]) : [];
  } catch {
    return [];
  }
}

export function saveUniversalProjects(projects: UniversalProject[], ownerId?: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const prev = window.localStorage.getItem(projectsKey(ownerId));
    if (prev) {
      window.localStorage.setItem(backupKey(ownerId), prev);
    }
    window.localStorage.setItem(projectsKey(ownerId), JSON.stringify(projects));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export function recoverUniversalProjectsBackup(ownerId?: string): UniversalProject[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(backupKey(ownerId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as UniversalProject[]) : [];
  } catch {
    return [];
  }
}

export function loadActiveUniversalProjectId(ownerId?: string): string | undefined {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return undefined;
    return window.localStorage.getItem(activeKey(ownerId)) || undefined;
  } catch {
    return undefined;
  }
}

export function saveActiveUniversalProjectId(id: string | undefined, ownerId?: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (id) window.localStorage.setItem(activeKey(ownerId), id);
    else window.localStorage.removeItem(activeKey(ownerId));
  } catch {
    // Ignore
  }
}

export function loadCustomDomainPacks(ownerId?: string): DomainPackDefinition[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(packsKey(ownerId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as DomainPackDefinition[]) : [];
  } catch {
    return [];
  }
}

export function saveCustomDomainPacks(packs: DomainPackDefinition[], ownerId?: string): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(packsKey(ownerId), JSON.stringify(packs));
  } catch {
    // Ignore
  }
}

export function upsertUniversalProject(list: UniversalProject[], project: UniversalProject): UniversalProject[] {
  const idx = list.findIndex((p) => p.id === project.id);
  if (idx >= 0) {
    return list.map((p, i) => (i === idx ? project : p));
  }
  return [project, ...list];
}

export function removeUniversalProjectHard(list: UniversalProject[], projectId: string): UniversalProject[] {
  return list.filter((p) => p.id !== projectId);
}

/**
 * Non-destructively creates Universal Project wrapper entries linked to existing
 * Phase 12 Anime Studio projects without modifying or duplicating anime data.
 */
export function migrateAnimeProjectsToUniversalLinks(
  universalProjects: UniversalProject[],
  animeProjects: AnimeProject[],
  ownerId?: string
): { projects: UniversalProject[]; linkedCount: number } {
  const existingLinks = new Set(
    universalProjects
      .map((p) => p.domainData.linkedAnimeProjectId)
      .filter((id): id is string => Boolean(id))
  );
  const additions: UniversalProject[] = [];
  for (const ap of animeProjects) {
    if (existingLinks.has(ap.id)) continue;
    additions.push(
      createUniversalProject({
        name: ap.name,
        code: ap.code,
        description: ap.description || 'Linked to Phase 12 Anime Production Studio.',
        domainId: 'anime-production',
        ownerId,
        localWorkspacePath: ap.localRootPath,
        linkedAnimeProjectId: ap.id,
      })
    );
  }
  return {
    projects: additions.length > 0 ? [...additions, ...universalProjects] : universalProjects,
    linkedCount: additions.length,
  };
}
