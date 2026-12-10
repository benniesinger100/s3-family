// Draws the app icon's master SVG: a vibrant blue stick of gum sliding out of a matching blue
// wrapper, on a diagonal over a light-blue field, with a frost glint. Original artwork: no
// numerals, patterns, lettering or branded packaging.
//   node apps/web/scripts/draw-icon.mjs   → apps/web/icons-src/gum-stick.svg (the icon master)
//                                          and apps/web/src/assets/gum-mark.svg (the in-app mark)
// Then run gen-icons.mjs (or `npm run icons -w @gum/web`, which runs both) to rasterise it.
//
// The master is full bleed on a 1024 canvas. The background lives in <g id="bg"> and the artwork
// in <g id="art">, so gen-icons.mjs can shrink the art alone into the maskable safe zone.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(web, 'icons-src', 'gum-stick.svg');
const markOut = join(web, 'src', 'assets', 'gum-mark.svg');
const f = (n) => Math.round(n * 10) / 10;

// Four-point sparkle centred on (cx, cy): R = arm length, w = waist.
const star = (cx, cy, R, w = R * 0.14) =>
  `M${f(cx)} ${f(cy - R)} Q${f(cx + w)} ${f(cy - w)} ${f(cx + R)} ${f(cy)} Q${f(cx + w)} ${f(cy + w)} ${f(cx)} ${f(cy + R)} ` +
  `Q${f(cx - w)} ${f(cy + w)} ${f(cx - R)} ${f(cy)} Q${f(cx - w)} ${f(cy - w)} ${f(cx)} ${f(cy - R)}Z`;

/**
 * A flat stick seen in 3D, partly inside a wrapper torn open at x = wrapTo.
 * Local coords: x along the length (0..L), y across the width (0..W).
 * Screen = o + x*u + y*v: u is the length direction (angle theta), v the foreshortened width
 * direction. The thin edges are extruded straight down by T.
 */
function stick({ cx, cy, L, W, T, theta, fore, skew = 0.12, wrapTo, pad = 24, glintAt, glintR, shadow = true }) {
  const th = (theta * Math.PI) / 180;
  const u = [Math.cos(th), Math.sin(th)];
  const n = [-Math.sin(th), Math.cos(th)];
  const v = [n[0] * fore + u[0] * skew, n[1] * fore + u[1] * skew];
  const at = (x, y, o) => [o[0] + x * u[0] + y * v[0], o[1] + x * u[1] + y * v[1]];
  // Centre the footprint (wrapper and edge included) on (cx, cy).
  const box = [at(-pad, -pad, [0, 0]), at(L, -pad, [0, 0]), at(L, W + pad, [0, 0]), at(-pad, W + pad, [0, 0])];
  const xs = box.map((p) => p[0]);
  const ys = box.map((p) => p[1]);
  const o = [cx - (Math.min(...xs) + Math.max(...xs)) / 2, cy - (Math.min(...ys) + Math.max(...ys) + T) / 2];
  const r3 = (k) => Math.round(k * 1000) / 1000;
  const m = `matrix(${r3(u[0])} ${r3(u[1])} ${r3(v[0])} ${r3(v[1])} ${f(o[0])} ${f(o[1])})`;
  const pts = (arr) => arr.map((p) => `${f(p[0])},${f(p[1])}`).join(' ');
  // The two visible thin sides of a slab, extruded down by t.
  const sides = (x0, y0, x1, y1, t, fill) => {
    const A = at(x0, y0, o), C = at(x1, y1, o), D = at(x0, y1, o);
    const down = (p) => [p[0], p[1] + t];
    return `
    <polygon points="${pts([D, C, down(C), down(D)])}" fill="${fill}"/>
    <polygon points="${pts([A, D, down(D), down(A)])}" fill="${fill}"/>`;
  };
  // The wrapper's torn mouth, pushed out by dx (the silver inner foil sits a little beyond the paper).
  const torn = (dx) => {
    const steps = 4;
    const H = W + 2 * pad;
    let p = `M${-pad} ${-pad} L${wrapTo + dx} ${-pad}`;
    for (let i = 1; i <= steps; i++) {
      const y = -pad + (H * i) / steps;
      p += ` L${f(wrapTo + dx + (i % 2 ? 50 : -6))} ${f(y - H / steps / 2)} L${wrapTo + dx} ${f(y)}`;
    }
    return `${p} L${-pad} ${W + pad} Z`;
  };
  const shade = box.map((p) => [p[0] + o[0] + 26, p[1] + o[1] + 46]);
  const g = at(L * glintAt, W * 0.42, o);
  // Bounding box of the drawn stick and wrapper (sides included), for cropping the in-app mark.
  const drawn = box.map((p) => [p[0] + o[0], p[1] + o[1]]);
  const bounds = {
    x0: Math.min(...drawn.map((p) => p[0])),
    x1: Math.max(...drawn.map((p) => p[0])),
    y0: Math.min(...drawn.map((p) => p[1])),
    y1: Math.max(...drawn.map((p) => p[1])) + T + 8,
  };
  const svg = `${shadow ? `
    <!-- soft cool-grey shadow -->
    <polygon points="${pts(shade)}" fill="#A7B0BC" opacity="0.65" filter="url(#soft)"/>` : ''}
    <!-- the stick: thin deep-blue sides, satin face, light-blue edge highlight -->${sides(0, 0, L, W, T, '#0B1F3A')}
    <g transform="${m}">
      <rect width="${L}" height="${W}" rx="10" fill="url(#gum)"/>
      <rect x="${f(L * 0.08)}" y="${f(W * 0.16)}" width="${f(L * 0.84)}" height="${f(W * 0.5)}" rx="${f(W * 0.25)}" fill="url(#sheen)"/>
      <rect x="14" y="7" width="${L - 28}" height="12" rx="6" fill="#BFE6FF" opacity="0.95"/>
    </g>
    <!-- the wrapper: same vibrant blue, torn open, silver inner foil along the tear, two crinkles -->${sides(-pad, -pad, wrapTo + 40, W + pad, T + 8, '#0E2A57')}
    <g transform="${m}">
      <path d="${torn(26)}" fill="#D5DAE1" stroke="#A7B0BC" stroke-width="4" stroke-linejoin="round"/>
      <path d="${torn(0)}" fill="url(#wrap)" stroke="#13305C" stroke-width="4" stroke-linejoin="round"/>
      <path d="M${f(wrapTo * 0.16)} ${-pad} L${f(wrapTo * 0.3)} ${W + pad} L${f(wrapTo * 0.4)} ${W + pad} L${f(wrapTo * 0.25)} ${-pad} Z" fill="#BFE6FF" opacity="0.32"/>
      <path d="M${f(wrapTo * 0.6)} ${-pad} L${f(wrapTo * 0.52)} ${W + pad} L${f(wrapTo * 0.58)} ${W + pad} L${f(wrapTo * 0.68)} ${-pad} Z" fill="#0B1F3A" opacity="0.22"/>
      <rect x="${-pad + 10}" y="${-pad + 6}" width="${wrapTo - 14}" height="10" rx="5" fill="#BFE6FF" opacity="0.9"/>
      <path d="M${-pad} ${-pad + 10} Q${-pad + 22} ${W / 2} ${-pad} ${W + pad - 10}" fill="none" stroke="#0B1F3A" stroke-opacity="0.35" stroke-width="10" stroke-linecap="round"/>
    </g>
    <!-- minty glint on the gum -->
    <path d="${star(g[0], g[1], glintR)}" fill="url(#glint)"/>`;
  return { svg, bounds };
}

const PARAMS = { cx: 520, cy: 530, L: 740, W: 430, T: 26, theta: -42, fore: 0.55, wrapTo: 340, glintAt: 0.8, glintR: 76 };
const paint = `
    <linearGradient id="gum" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#2F6BD2"/><stop offset="0.45" stop-color="#2052AC"/><stop offset="1" stop-color="#163C80"/>
    </linearGradient>
    <linearGradient id="wrap" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#3A78E0"/><stop offset="0.4" stop-color="#2A62C6"/><stop offset="1" stop-color="#1A4590"/>
    </linearGradient>
    <linearGradient id="sheen" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#BFE6FF" stop-opacity="0"/><stop offset="0.5" stop-color="#BFE6FF" stop-opacity="0.28"/><stop offset="1" stop-color="#BFE6FF" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="glint" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#BFE6FF"/>
    </linearGradient>`;

const icon = stick(PARAMS);
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
  <!-- Generated by apps/web/scripts/draw-icon.mjs. Edit that script, not this file. -->
  <defs>
    <linearGradient id="field" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#EAF7FF"/><stop offset="1" stop-color="#C4E7FF"/>
    </linearGradient>${paint}
    <filter id="soft" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="20"/></filter>
  </defs>
  <g id="bg"><rect width="1024" height="1024" fill="url(#field)"/></g>
  <g id="art">${icon.svg}
    <!-- frost glint and ice flecks -->
    <path d="${star(258, 262, 48)}" fill="#8FD3FF" stroke="#FFFFFF" stroke-width="6" stroke-linejoin="round"/>
    <circle cx="352" cy="176" r="9" fill="#FFFFFF"/>
    <circle cx="176" cy="372" r="7" fill="#FFFFFF"/>
  </g>
</svg>
`;

// The in-app mark: the same stick and wrapper with no background, shadow or loose sparkles,
// cropped to a square around the artwork so it can sit on any surface at any size.
const mark = stick({ ...PARAMS, shadow: false });
const b = mark.bounds;
const side = Math.max(b.x1 - b.x0, b.y1 - b.y0) + 24;
const vx = f((b.x0 + b.x1) / 2 - side / 2);
const vy = f((b.y0 + b.y1) / 2 - side / 2);
const markSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${f(side)} ${f(side)}">
  <!-- Generated by apps/web/scripts/draw-icon.mjs. Edit that script, not this file. -->
  <defs>${paint}
  </defs>${mark.svg}
</svg>
`;

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, svg);
console.log('wrote icons-src/gum-stick.svg');
mkdirSync(dirname(markOut), { recursive: true });
writeFileSync(markOut, markSvg);
console.log('wrote src/assets/gum-mark.svg');
