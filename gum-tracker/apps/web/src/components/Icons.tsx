import type { SVGProps } from 'react';
import gumMarkUrl from '../assets/gum-mark.svg';

const base = (p: SVGProps<SVGSVGElement>) => ({
  width: 24,
  height: 24,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2.2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  ...p,
});

export const PlusIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="M12 5v14M5 12h14" />
  </svg>
);
export const MinusIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="M5 12h14" />
  </svg>
);
export const ChevronIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="m9 6 6 6-6 6" />
  </svg>
);
export const CopyIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}>
    <rect x="9" y="9" width="11" height="11" rx="2.5" />
    <path d="M5 15V6a2 2 0 0 1 2-2h8" />
  </svg>
);
export const CloudOffIcon = (p: SVGProps<SVGSVGElement>) => (
  <svg {...base(p)}>
    <path d="M3 3l18 18M8.5 8.6A5 5 0 0 0 6 18h11.5M20.5 15.7A4 4 0 0 0 16 10.1a5 5 0 0 0-5.3-3.9" />
  </svg>
);

/**
 * The gum-stick mark used in the header, on sign-in and on the big button: the app icon's blue
 * stick and wrapper without its background (src/assets/gum-mark.svg, drawn by scripts/draw-icon.mjs).
 */
export const GumMark = ({ size = 28, className }: { size?: number; className?: string }) => (
  <img src={gumMarkUrl} width={size} height={size} alt="" aria-hidden="true" draggable={false} className={className} />
);
