// One-off: rasterise the SVG icon to the PNGs the PWA and iOS need.
//   node apps/web/scripts/gen-icons.mjs   (needs Playwright + Chromium installed)
// The generated PNGs are committed, so builds don't need this.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = join(dirname(fileURLToPath(import.meta.url)), '..');
const rounded = readFileSync(join(web, 'public/favicon.svg'), 'utf8');
const fullBleed = readFileSync(join(web, 'icons-src/icon-fullbleed.svg'), 'utf8');

const outputs = [
  { file: 'public/icons/icon-192.png', svg: rounded, size: 192 }, // "any": keeps its own rounded corners
  { file: 'public/icons/icon-512.png', svg: rounded, size: 512 },
  { file: 'public/icons/maskable-512.png', svg: fullBleed, size: 512 }, // OS applies its own mask
  { file: 'public/apple-touch-icon.png', svg: fullBleed, size: 180 }, // iOS rounds the corners itself
  { file: 'public/icons/favicon-32.png', svg: rounded, size: 32 },
];

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const o of outputs) {
  await page.setViewportSize({ width: o.size, height: o.size });
  const url = 'data:image/svg+xml;base64,' + Buffer.from(o.svg).toString('base64');
  await page.setContent(`<html><body style="margin:0;background:transparent"><img src="${url}" width="${o.size}" height="${o.size}" style="display:block"></body></html>`);
  await page.waitForFunction(() => document.querySelector('img').complete);
  await page.screenshot({ path: join(web, o.file), omitBackground: true });
  console.log('wrote', o.file);
}
await browser.close();
