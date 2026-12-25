import React, { useId } from 'react';

interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * TriCode Studio — Obsidian Atelier geometric emblem.
 * Three precision converging paths meeting at a central optical node,
 * symbolizing unified planning, execution, and synthesis across providers.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({ size = 24, className = '' }) => {
  const uid = useId().replace(/:/g, '');
  const gradPrimary = `tc-path-a-${uid}`;
  const gradSecondary = `tc-path-b-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <defs>
        <linearGradient id={gradPrimary} x1="4" y1="6" x2="28" y2="26" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--tc-accent)" />
          <stop offset="100%" stopColor="var(--tc-violet)" />
        </linearGradient>
        <linearGradient id={gradSecondary} x1="28" y1="6" x2="4" y2="26" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--tc-violet)" />
          <stop offset="100%" stopColor="var(--tc-accent)" />
        </linearGradient>
      </defs>
      {/* Faceted obsidian diamond chassis */}
      <polygon
        points="16,2 28.5,9.2 28.5,22.8 16,30 3.5,22.8 3.5,9.2"
        fill="var(--tc-surface)"
        stroke="var(--tc-border-strong)"
        strokeWidth="1.25"
      />
      {/* Path 1: Upper-left ingress to core */}
      <path
        d="M8.5 11.2L16 15.8L16 25"
        stroke={`url(#${gradPrimary})`}
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Path 2: Upper-right ingress to core */}
      <path
        d="M23.5 11.2L16 15.8"
        stroke={`url(#${gradSecondary})`}
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Path 3: Apex vertical bridge connecting crown to convergence */}
      <path
        d="M16 6.8V15.8"
        stroke="var(--tc-accent)"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      {/* Central convergence node */}
      <circle
        cx="16"
        cy="15.8"
        r="2.2"
        fill="var(--tc-canvas)"
        stroke={`url(#${gradPrimary})`}
        strokeWidth="1.6"
      />
    </svg>
  );
};
