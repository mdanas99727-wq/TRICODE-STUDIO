import React from 'react';
import { Moon, Sun } from 'lucide-react';
import type { ThemeMode } from '../../lib/theme';

interface ThemeToggleProps {
  theme: ThemeMode;
  onToggle: () => void;
  onSelect?: (next: ThemeMode) => void;
  variant?: 'icon' | 'segmented';
  className?: string;
}

export const ThemeToggle: React.FC<ThemeToggleProps> = ({
  theme,
  onToggle,
  onSelect,
  variant = 'icon',
  className = '',
}) => {
  if (variant === 'segmented') {
    const pick = (mode: ThemeMode) => {
      if (onSelect) onSelect(mode);
      else if (mode !== theme) onToggle();
    };
    return (
      <div
        role="group"
        aria-label="Color theme"
        className={`inline-flex items-center gap-1 rounded-lg border border-tc-border bg-tc-inset p-1 ${className}`}
      >
        <button
          type="button"
          onClick={() => pick('dark')}
          aria-pressed={theme === 'dark'}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all whitespace-nowrap ${
            theme === 'dark'
              ? 'bg-tc-surface text-tc-text tc-shadow-sm'
              : 'text-tc-muted hover:text-tc-text'
          }`}
        >
          <Moon className="h-3.5 w-3.5" />
          <span>Dark</span>
        </button>
        <button
          type="button"
          onClick={() => pick('light')}
          aria-pressed={theme === 'light'}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-all whitespace-nowrap ${
            theme === 'light'
              ? 'bg-tc-surface text-tc-text tc-shadow-sm'
              : 'text-tc-muted hover:text-tc-text'
          }`}
        >
          <Sun className="h-3.5 w-3.5" />
          <span>Light</span>
        </button>
      </div>
    );
  }

  const isDark = theme === 'dark';
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={isDark ? 'Switch to Light theme' : 'Switch to Dark theme'}
      className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-tc-border bg-tc-surface text-tc-muted transition-all hover:border-tc-border-strong hover:bg-tc-elevated hover:text-tc-accent-text ${className}`}
    >
      {isDark ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
    </button>
  );
};
