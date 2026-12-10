#!/usr/bin/env node
// Configure Supabase Auth on the hosted project for Gum Tracker, through the Supabase
// Management API. Sets the site URL and redirect URLs, installs the sign-in-code email
// templates from supabase/templates, and turns public sign-ups off or on.
//
//   SUPABASE_ACCESS_TOKEN=sbp_... node scripts/configure-auth.mjs --site-url https://<app>.vercel.app
//   SUPABASE_ACCESS_TOKEN=sbp_... node scripts/configure-auth.mjs --disable-signup
//
// Options:
//   --project-ref <ref>   defaults to the project linked with `supabase link`
//   --site-url <url>      the dashboard's URL (also added to the redirect allow-list)
//   --disable-signup      stop anyone else from creating an account (run after you signed in once)
//   --enable-signup       allow sign-ups again (e.g. to recreate your account)
//   --skip-templates      leave the email templates alone
//   --dry-run             show the changes without applying them
//   --yes                 apply without asking
//
// Create an access token at https://supabase.com/dashboard/account/tokens. It is only read
// from the environment and is never written anywhere. Prefer `read -rs SUPABASE_ACCESS_TOKEN;
// export SUPABASE_ACCESS_TOKEN` so it stays out of your shell history.
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUBJECT = 'Your Gum Tracker sign-in code';

function fail(msg) {
  console.error(`configure-auth: ${msg}`);
  process.exit(1);
}

const { values: opt } = parseArgs({
  options: {
    'project-ref': { type: 'string' },
    'site-url': { type: 'string' },
    'disable-signup': { type: 'boolean', default: false },
    'enable-signup': { type: 'boolean', default: false },
    'skip-templates': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    yes: { type: 'boolean', short: 'y', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

if (opt.help) {
  const src = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
  console.log(src.slice(1, 21).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}
if (opt['disable-signup'] && opt['enable-signup']) fail('pick one of --disable-signup / --enable-signup');

const token = process.env.SUPABASE_ACCESS_TOKEN;
if (!token) fail('set SUPABASE_ACCESS_TOKEN (create one at https://supabase.com/dashboard/account/tokens)');

let ref = opt['project-ref'];
if (!ref) {
  const linked = path.join(root, 'supabase/.temp/project-ref');
  if (fs.existsSync(linked)) ref = fs.readFileSync(linked, 'utf8').trim();
}
if (!ref || !/^[a-z0-9]{20}$/.test(ref)) fail('pass --project-ref <ref> (20 lowercase letters/digits) or run `supabase link` first');

let siteUrl = opt['site-url'];
if (siteUrl) {
  siteUrl = siteUrl.replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+$/.test(siteUrl)) fail('--site-url must be https://host with no path, e.g. https://gum-tracker.vercel.app');
}

const base = (process.env.SUPABASE_API_URL || 'https://api.supabase.com').replace(/\/+$/, '');
const api = `${base}/v1/projects/${ref}/config/auth`;
const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

const res = await fetch(api, { headers });
if (!res.ok) fail(`GET auth config failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
const current = await res.json();

const desired = {};
if (siteUrl) {
  desired.site_url = siteUrl;
  const list = String(current.uri_allow_list || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const u of [siteUrl, `${siteUrl}/**`]) if (!list.includes(u)) list.push(u);
  desired.uri_allow_list = list.join(',');
}
if (!opt['skip-templates']) {
  const read = (f) => fs.readFileSync(path.join(root, 'supabase/templates', f), 'utf8');
  desired.mailer_subjects_magic_link = SUBJECT;
  desired.mailer_templates_magic_link_content = read('magic_link.html');
  desired.mailer_subjects_confirmation = SUBJECT;
  desired.mailer_templates_confirmation_content = read('confirmation.html');
}
if (opt['disable-signup']) desired.disable_signup = true;
if (opt['enable-signup']) desired.disable_signup = false;

// Refuse to guess: if the API no longer has a field under this name, stop and say so.
const missing = Object.keys(desired).filter((k) => !(k in current));
if (missing.length) {
  fail(`the auth config has no field(s) ${missing.join(', ')}. The Management API may have changed; use the dashboard steps in the README instead.`);
}

const changes = Object.entries(desired).filter(([k, v]) => current[k] !== v);
if (!changes.length) {
  console.log(`Auth on ${ref} is already configured. Nothing to change.`);
  process.exit(0);
}
console.log(`Auth changes for project ${ref}:`);
for (const [k, v] of changes) {
  const show = (x) => (k.includes('templates') ? `(template, ${String(x ?? '').length} chars)` : JSON.stringify(x));
  console.log(`  ${k}: ${show(current[k])} -> ${show(v)}`);
}
if (opt['dry-run']) process.exit(0);

if (!opt.yes) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question('Apply these changes? [y/N] ');
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) fail('cancelled, nothing changed');
}

const patch = await fetch(api, { method: 'PATCH', headers, body: JSON.stringify(Object.fromEntries(changes)) });
if (!patch.ok) {
  const text = await patch.text();
  if (/entitlement_required/.test(text) && changes.some(([k]) => k.startsWith('mailer_'))) {
    fail(
      "Supabase won't change email templates on the Free plan while the project uses its built-in email sender. Nothing was changed.\n" +
        '  Rerun with --skip-templates. Sign-in emails then carry a link instead of a code: paste it into the app.\n' +
        '  Or add custom SMTP (Authentication > Emails > SMTP Settings) and run this again to install the code template.',
    );
  }
  fail(`PATCH auth config failed (${patch.status}): ${text.slice(0, 300)}`);
}
console.log('Done.');
