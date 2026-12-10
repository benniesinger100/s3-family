#!/usr/bin/env node
// End-to-end test of the sign-in screen: a production build of the dashboard in Chromium, with
// Supabase mocked at the network layer. No real project is touched and no email is sent.
//
//   npm run e2e                      (from gum-tracker/)
//   E2E_SHOTS=/some/dir npm run e2e  also saves a 390px screenshot of the "paste the link" step
//
// Needs Playwright and its Chromium, found locally or globally:
//   npm i -g playwright && npx playwright install chromium
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUPA = 'https://e2etestprojectref00.supabase.co';
const PORT = 4174;
const APP = `http://127.0.0.1:${PORT}`;
const EMAIL = 'me@example.com';
const USER_ID = '11111111-2222-4333-8444-555555555555';
const GOOD = '5f1c0a9e8b7d6c5b4a3928170f6e5d4c3b2a19087f6e5d4c3b2a1908';
const USED = 'aaaa0a9e8b7d6c5b4a3928170f6e5d4c3b2a19087f6e5d4c3b2a1908';
const GOOD_CODE = '62129501';
const link = (token) => `${SUPA}/auth/v1/verify?token=${token}&type=magiclink&redirect_to=${APP}`;
const safeLink = (token) =>
  `https://nam12.safelinks.protection.outlook.com/?url=${encodeURIComponent(link(token))}&data=05%7C02%7Cme&reserved=0`;

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  try {
    return req('playwright');
  } catch {
    const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
    return req(path.join(globalRoot, 'playwright'));
  }
}

// --- Fake Supabase -------------------------------------------------------------------------
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function session() {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: EMAIL, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
  const jwt = `${b64url({ alg: 'HS256', typ: 'JWT' })}.${b64url({ sub: USER_ID, email: EMAIL, role: 'authenticated', aud: 'authenticated', exp })}.e2e`;
  return { access_token: jwt, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'e2e-refresh', user };
}

async function openPage(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: APP });
  const calls = { otp: [], verify: [], rateLimited: false };
  const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  await ctx.routeWebSocket(/\/realtime\/v1\//, () => {}); // accept and stay quiet
  await ctx.route(`${SUPA}/**`, async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === '/auth/v1/otp') {
      calls.otp.push(req.postDataJSON());
      if (calls.rateLimited) return json(route, 429, { code: 429, error_code: 'over_email_send_rate_limit', msg: 'email rate limit exceeded' });
      return json(route, 200, {});
    }
    if (pathname === '/auth/v1/verify') {
      const body = req.postDataJSON();
      calls.verify.push(body);
      const ok = body.token_hash === GOOD || (body.token === GOOD_CODE && body.email === EMAIL);
      return ok ? json(route, 200, session()) : json(route, 403, { code: 403, error_code: 'otp_expired', msg: 'Email link is invalid or has expired' });
    }
    if (pathname.startsWith('/rest/v1/')) return req.method() === 'GET' ? json(route, 200, []) : json(route, 201, []);
    return json(route, 404, { message: `not mocked: ${pathname}` });
  });
  const page = await ctx.newPage();
  return { ctx, page, calls };
}

// --- Steps ---------------------------------------------------------------------------------
const linkBox = (page) => page.getByLabel('Sign-in link from the email');
const alertText = async (page) => (await page.getByRole('alert').textContent({ timeout: 5000 })) ?? '';
const signedIn = (page) => page.getByRole('button', { name: /new piece/i }).first().waitFor({ timeout: 10_000 });

async function toLinkStep(page) {
  await page.goto(APP);
  await page.getByLabel('Email', { exact: true }).fill(EMAIL);
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await linkBox(page).waitFor();
}

const tests = [
  ['pasting the emailed link and tapping "Sign in with link" signs in', async ({ page, calls }) => {
    await toLinkStep(page);
    assert.equal(calls.otp.length, 1);
    assert.equal(calls.otp[0].email, EMAIL);
    await linkBox(page).fill(link(GOOD));
    await page.getByRole('button', { name: 'Sign in with link' }).click();
    await signedIn(page);
    assert.equal(calls.verify.length, 1);
    assert.equal(calls.verify[0].token_hash, GOOD);
    assert.equal(calls.verify[0].type, 'magiclink');
    assert.equal(await page.evaluate(() => localStorage.getItem('gum.pendingSignIn')), null, 'pending sign-in cleared');
  }],
  ['pasting a Safe Links-wrapped link into the box signs in straight away', async ({ page, calls }) => {
    await toLinkStep(page);
    await page.evaluate((t) => navigator.clipboard.writeText(t), safeLink(GOOD));
    await linkBox(page).focus();
    await page.keyboard.press('ControlOrMeta+V');
    await signedIn(page);
    assert.equal(calls.verify.length, 1);
    assert.equal(calls.verify[0].token_hash, GOOD);
  }],
  ['the "Paste link" button reads the clipboard and signs in', async ({ page, calls }) => {
    await toLinkStep(page);
    await page.evaluate((t) => navigator.clipboard.writeText(t), `Sign in: ${link(GOOD)}`);
    await page.getByRole('button', { name: 'Paste link' }).click();
    await signedIn(page);
    assert.equal(calls.verify[0].token_hash, GOOD);
  }],
  ['a used or expired link gets a clear message', async ({ page, calls }) => {
    await toLinkStep(page);
    await linkBox(page).fill(link(USED));
    await page.getByRole('button', { name: 'Sign in with link' }).click();
    assert.match(await alertText(page), /already used or has expired/);
    assert.equal(calls.verify.length, 1);
    await linkBox(page).waitFor(); // still on the sign-in screen
  }],
  ['a link that was already opened is refused without calling Supabase', async ({ page, calls }) => {
    await toLinkStep(page);
    await linkBox(page).fill(`${APP}/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid`);
    await page.getByRole('button', { name: 'Sign in with link' }).click();
    assert.match(await alertText(page), /already used or has expired/);
    assert.equal(calls.verify.length, 0);
  }],
  ["a link that isn't the sign-in link is refused without calling Supabase", async ({ page, calls }) => {
    await toLinkStep(page);
    await linkBox(page).fill('https://example.com/hello');
    await page.getByRole('button', { name: 'Sign in with link' }).click();
    assert.match(await alertText(page), /isn't the sign-in link/);
    assert.equal(calls.verify.length, 0);
  }],
  ['when the email limit is used up, "I already have a link or code" still lets you paste a link', async ({ page, calls }) => {
    calls.rateLimited = true;
    await page.goto(APP);
    await page.getByLabel('Email', { exact: true }).fill(EMAIL);
    await page.getByRole('button', { name: 'Email me a link' }).click();
    assert.match(await alertText(page), /only sends 2 sign-in emails an hour/);
    await page.getByRole('button', { name: 'I already have a link or code' }).click();
    await linkBox(page).fill(link(GOOD));
    await page.getByRole('button', { name: 'Sign in with link' }).click();
    await signedIn(page);
    assert.equal(calls.otp.length, 1, 'no second email was requested');
    assert.equal(calls.verify[0].token_hash, GOOD);
  }],
  ['typing the code still works', async ({ page, calls }) => {
    await toLinkStep(page);
    await page.getByLabel('Code from the email').fill(GOOD_CODE);
    await page.getByRole('button', { name: 'Sign in with code' }).click();
    await signedIn(page);
    assert.deepEqual({ email: calls.verify[0].email, token: calls.verify[0].token, type: calls.verify[0].type }, { email: EMAIL, token: GOOD_CODE, type: 'email' });
  }],
  ['a reload (iOS does this while you are in Mail) keeps you on the paste step', async ({ page, calls }) => {
    await toLinkStep(page);
    await page.reload();
    await linkBox(page).waitFor();
    assert.match((await page.locator('.signin-card').textContent()) ?? '', /me@example\.com/);
    assert.equal(calls.otp.length, 1, 'no second email');
    await page.getByRole('button', { name: 'Change email' }).click();
    await page.getByRole('button', { name: 'Email me a link' }).waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Email me a link' }).waitFor(); // forgot the pending sign-in
  }],
];

// --- Run -----------------------------------------------------------------------------------
process.env.VITE_SUPABASE_URL = SUPA;
process.env.VITE_SUPABASE_ANON_KEY = 'sb_publishable_e2e_test_key';
const { build, preview } = await import('vite');
const configFile = path.join(web, 'vite.config.ts');
console.log('Building the dashboard against a mocked Supabase…');
await build({ root: web, configFile, logLevel: 'warn', build: { outDir: 'dist-e2e', emptyOutDir: true } });
const server = await preview({ root: web, configFile, logLevel: 'warn', build: { outDir: 'dist-e2e' }, preview: { host: '127.0.0.1', port: PORT, strictPort: true } });

const { chromium } = loadPlaywright();
const browser = await chromium.launch();
let failed = 0;
try {
  for (const [name, fn] of tests) {
    const t = await openPage(browser);
    try {
      await fn(t);
      console.log(`  PASS  ${name}`);
    } catch (e) {
      failed++;
      console.log(`  FAIL  ${name}\n        ${String(e?.message ?? e).split('\n').join('\n        ')}`);
    } finally {
      await t.ctx.close();
    }
  }
  if (process.env.E2E_SHOTS) {
    const t = await openPage(browser);
    await toLinkStep(t.page);
    await t.page.waitForTimeout(400); // let colour transitions finish
    await t.page.screenshot({ path: path.join(process.env.E2E_SHOTS, 'signin-link-step.png') });
    await t.ctx.close();
    console.log(`  saved screenshots to ${process.env.E2E_SHOTS}`);
  }
} finally {
  await browser.close();
  await new Promise((r) => server.httpServer.close(r));
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
