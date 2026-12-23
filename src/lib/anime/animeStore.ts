/**
 * Phase 12 — Isolated Per-Project Local Persistence for Anime Production Studio.
 *
 * Keeps large media paths, Blender projects, and metadata strictly device-local
 * by default. Never creates fake rendered assets or fake audio files.
 */

import type { AnimeProject } from './types.js';

const STORAGE_KEY = 'tricode_anime_projects_v1';
const ACTIVE_KEY = 'tricode_anime_active_project_v1';

export function loadAnimeProjects(): AnimeProject[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as AnimeProject[]) : [];
  } catch {
    return [];
  }
}

export function saveAnimeProjects(projects: AnimeProject[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadActiveAnimeProjectId(): string | undefined {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return undefined;
    return window.localStorage.getItem(ACTIVE_KEY) || undefined;
  } catch {
    return undefined;
  }
}

export function saveActiveAnimeProjectId(id: string | undefined): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (id) window.localStorage.setItem(ACTIVE_KEY, id);
    else window.localStorage.removeItem(ACTIVE_KEY);
  } catch {
    // Ignore
  }
}

export function upsertAnimeProjectInList(list: AnimeProject[], project: AnimeProject): AnimeProject[] {
  const idx = list.findIndex((p) => p.id === project.id);
  if (idx >= 0) {
    return list.map((p, i) => (i === idx ? project : p));
  }
  return [project, ...list];
}

export function deleteAnimeProjectFromList(list: AnimeProject[], projectId: string): AnimeProject[] {
  return list.filter((p) => p.id !== projectId);
}
