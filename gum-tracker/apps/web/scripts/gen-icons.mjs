// Rasterise the icon master (icons-src/gum-stick.svg, drawn by draw-icon.mjs) to every icon the
// PWA, iOS and browsers need.
//   npm run icons -w @gum/web   (draws the master, then runs this; needs Playwright + Chromium)
// The generated files are committed, so builds don't need this.
//
// File names carry a version (V). iOS caches Home Screen icons by URL, so when the artwork changes,
// bump V, rerun, update index.html and vite.config.ts, and delete the old files.
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const V = 'v2';
const SIZE = 1024;
const SAFE_RADIUS = 0.4 * SIZE; // maskable safe zone: a centred circle, 40% of the width in radius
const ALPHA_FLOOR = 24; // ignore the faintest edge of the soft shadow when measuring the art

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const master = readFileSync(join(web, 'icons-src/gum-stick.svg'), 'utf8');
if (!master.includes('<g id="bg">') || !master.includes('<g id="art">')) {
  throw new Error('icons-src/gum-stick.svg needs <g id="bg"> and <g id="art"> groups');
}

// "any" icons keep their own rounded corners (browsers and Android show them as they are).
const rounded = master
  .replace('<defs>', `<defs>\n    <clipPath id="corners"><rect width="${SIZE}" height="${SIZE}" rx="224"/></clipPath>`)
  .replace('<g id="bg">', '<g clip-path="url(#corners)">\n  <g id="bg">')
  .replace(/<\/svg>\s*$/, '  </g>\n</svg>\n');
const artOnly = (svg) => svg.replace('<g id="bg">', '<g id="bg" display="none">');
const dataUrl = (svg) => 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
await page.setContent('<html><body></body></html>');

// Farthest opaque pixel of the artwork from the centre, in master units.
const artRadius = (svg) =>
  page.evaluate(
    async ({ url, size, floor }) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, size, size);
      const px = ctx.getImageData(0, 0, size, size).data;
      let max = 0;
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (px[(y * size + x) * 4 + 3] <= floor) continue;
          const dx = x + 0.5 - size / 2;
          const dy = y + 0.5 - size / 2;
          max = Math.max(max, dx * dx + dy * dy);
        }
      }
      return Math.sqrt(max);
    },
    { url: dataUrl(artOnly(svg)), size: SIZE, floor: ALPHA_FLOOR },
  );

// Maskable: same background, artwork shrunk about the centre until it sits inside the safe zone.
const full = await artRadius(master);
const scale = Math.min(1, (SAFE_RADIUS - 6) / full);
const c = SIZE / 2;
const maskable = master.replace(
  '<g id="art">',
  `<g id="art" transform="translate(${c} ${c}) scale(${scale.toFixed(4)}) translate(${-c} ${-c})">`,
);
const fitted = await artRadius(maskable);
if (fitted > SAFE_RADIUS) throw new Error(`maskable art reaches ${fitted.toFixed(1)}px, past the ${SAFE_RADIUS}px safe zone`);
console.log(`maskable: art scaled ${scale.toFixed(3)}x, reaches ${fitted.toFixed(0)} of ${SAFE_RADIUS.toFixed(0)}px safe radius`);

mkdirSync(join(web, 'public/icons'), { recursive: true });
writeFileSync(join(web, `public/favicon-${V}.svg`), rounded);
console.log(`wrote public/favicon-${V}.svg`);

const outputs = [
  { file: `public/icons/apple-touch-icon-${V}.png`, svg: master, size: 180 }, // iOS rounds the corners itself
  { file: `public/icons/icon-${V}-192.png`, svg: rounded, size: 192 }, // purpose "any"
  { file: `public/icons/icon-${V}-512.png`, svg: rounded, size: 512 },
  { file: `public/icons/maskable-${V}-512.png`, svg: maskable, size: 512 }, // the OS applies its own mask
  { file: `public/icons/favicon-${V}-32.png`, svg: rounded, size: 32 },
];
for (const o of outputs) {
  await page.setViewportSize({ width: o.size, height: o.size });
  await page.setContent(
    `<html><body style="margin:0;background:transparent"><img src="${dataUrl(o.svg)}" width="${o.size}" height="${o.size}" style="display:block"></body></html>`,
  );
  await page.waitForFunction(() => document.querySelector('img').complete);
  await page.screenshot({ path: join(web, o.file), omitBackground: true });
  console.log('wrote', o.file);
}
await browser.close();
