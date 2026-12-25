import React from 'react';

interface BrandMarkProps {
  size?: number;
  className?: string;
}

/**
 * Distinctive geometric inline SVG emblem for TriCode Studio.
 * Three precision blades converging around a command core, using theme cyan & violet accents.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({ size = 22, className = '' }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 28 28"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    className={`shrink-0 ${className}`}
  >
    <defs>
      <linearGradient id="tc-brand-grad" x1="2" y1="2" x2="26" y2="26" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="var(--tc-accent)" />
        <stop offset="100%" stopColor="var(--tc-violet)" />
      </linearGradient>
    </defs>
    <rect
      x="1.5"
      y="1.5"
      width="25"
      height="25"
      rx="7"
      fill="var(--tc-surface)"
      stroke="url(#tc-brand-grad)"
      strokeWidth="1.5"
    />
    <path
      d="M7.5 10L12.5 14L7.5 18"
      stroke="var(--tc-accent)"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M14.5 18H20.5"
      stroke="var(--tc-violet)"
      strokeWidth="2"
      strokeLinecap="round"
    />
    <path
      d="M14.5 10H20.5"
      stroke="url(#tc-brand-grad)"
      strokeWidth="2"
      strokeLinecap="round"
      opacity="0.7"
    />
  </svg>
);
