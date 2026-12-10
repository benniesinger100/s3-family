import type { SVGProps } from 'react';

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

/** The gum-stick mark used in the header and on the big button. */
export const GumMark = ({ size = 28, ...p }: SVGProps<SVGSVGElement> & { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 512 512" aria-hidden="true" {...p}>
    <g transform="rotate(-35 256 256)">
      <rect x="196" y="74" width="120" height="364" rx="24" fill="#e0457f" />
      <rect x="214" y="96" width="20" height="132" rx="10" fill="#ff9cc0" opacity="0.85" />
      <path
        d="M182 262 l19 -16 l19 16 l19 -16 l19 16 l19 -16 l19 16 l19 -16 l19 16 V 426 a26 26 0 0 1 -26 26 H 208 a26 26 0 0 1 -26 -26 Z"
        fill="#ffffff"
      />
      <rect x="182" y="330" width="152" height="44" fill="#bfeee0" />
      <circle cx="258" cy="352" r="12" fill="#0f8a71" />
    </g>
  </svg>
);
