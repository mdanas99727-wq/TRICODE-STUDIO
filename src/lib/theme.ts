import { useCallback, useEffect, useState } from 'react';

export type ThemeMode = 'dark' | 'light';

export const THEME_STORAGE_KEY = 'tricode_theme_v1';

export function getStoredTheme(): ThemeMode {
  try {
    if (typeof window === 'undefined') return 'dark';
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return raw === 'light' || raw === 'dark' ? raw : 'dark';
  } catch {
    return 'dark';
  }
}

export function applyTheme(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.remove('dark', 'light');
  root.classList.add(theme);
  root.style.colorScheme = theme;
  root.setAttribute('data-theme', theme);
}

const themeListeners = new Set<(next: ThemeMode) => void>();

function commitTheme(next: ThemeMode): void {
  applyTheme(next);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  themeListeners.forEach((listener) => listener(next));
}

export function useTheme(): {
  theme: ThemeMode;
  setTheme: (next: ThemeMode) => void;
  toggleTheme: () => void;
} {
  const [theme, setThemeState] = useState<ThemeMode>(() => getStoredTheme());

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    const syncListener = (next: ThemeMode) => {
      setThemeState(next);
    };
    themeListeners.add(syncListener);

    const onStorage = (e: StorageEvent) => {
      if (e.key === THEME_STORAGE_KEY && (e.newValue === 'light' || e.newValue === 'dark')) {
        applyTheme(e.newValue);
        themeListeners.forEach((listener) => listener(e.newValue as ThemeMode));
      }
    };
    window.addEventListener('storage', onStorage);

    // Reconcile on mount in case another component toggled theme before subscription attached
    const current = getStoredTheme();
    if (current !== theme) {
      setThemeState(current);
      applyTheme(current);
    }

    return () => {
      themeListeners.delete(syncListener);
      window.removeEventListener('storage', onStorage);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setTheme = useCallback((next: ThemeMode) => {
    commitTheme(next);
  }, []);

  const toggleTheme = useCallback(() => {
    const next: ThemeMode = getStoredTheme() === 'dark' ? 'light' : 'dark';
    commitTheme(next);
  }, []);

  return { theme, setTheme, toggleTheme };
}
