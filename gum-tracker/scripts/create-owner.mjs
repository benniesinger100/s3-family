#!/usr/bin/env node
// Create your Gum Tracker account directly (confirmed, no email sent) and print its user ID,
// for GUM_OWNER_USER_ID. If the account already exists, prints its ID and changes nothing.
//
//   SUPABASE_ACCESS_TOKEN=sbp_... node scripts/create-owner.mjs --project-ref <ref> --email you@example.com
//   SUPABASE_SECRET_KEY=sb_secret_... node scripts/create-owner.mjs --supabase-url http://127.0.0.1:54321 --email ...
//
// Hosted: the project's secret key is read through the Management API and kept in memory
// only (never printed or written). Works even with sign-ups disabled.
import { parseArgs } from 'node:util';
import { api, fail, projectRef } from './lib/supa.mjs';

const NAME = 'create-owner';
const { values: opt } = parseArgs({
  options: {
    'project-ref': { type: 'string' },
    'supabase-url': { type: 'string' },
    email: { type: 'string' },
  },
});
const email = (opt.email || '').trim().toLowerCase();
if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) fail(NAME, 'pass --email you@example.com');

let base;
let key = process.env.SUPABASE_SECRET_KEY;
if (opt['supabase-url'] && key) {
  base = opt['supabase-url'].replace(/\/+$/, '');
} else {
  const ref = projectRef(NAME, opt['project-ref']);
  base = `https://${ref}.supabase.co`;
  const keys = await api(NAME, 'GET', `/v1/projects/${ref}/api-keys?reveal=true`);
  const pick = (keys || []).find((k) => k.type === 'secret' && k.api_key) || (keys || []).find((k) => k.name === 'service_role' && k.api_key);
  if (!pick) fail(NAME, 'no secret or service_role key returned by the Management API');
  key = pick.api_key;
}

const headers = { apikey: key, 'Content-Type': 'application/json' };
if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;

async function findExisting() {
  for (let page = 1; page <= 50; page++) {
    const res = await fetch(`${base}/auth/v1/admin/users?page=${page}&per_page=200`, { headers });
    if (!res.ok) fail(NAME, `listing users failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
    const { users = [] } = await res.json();
    const hit = users.find((u) => (u.email || '').toLowerCase() === email);
    if (hit) return hit;
    if (users.length < 200) return null;
  }
  return null;
}

const existing = await findExisting();
if (existing) {
  console.log(`Account already exists (not changed).\nGUM_OWNER_USER_ID=${existing.id}`);
  process.exit(0);
}
const res = await fetch(`${base}/auth/v1/admin/users`, {
  method: 'POST',
  headers,
  body: JSON.stringify({ email, email_confirm: true }),
});
const body = await res.json().catch(() => ({}));
if (!res.ok || !body.id) fail(NAME, `creating the user failed (${res.status}): ${JSON.stringify(body).slice(0, 200)}`);
console.log(`Created a confirmed account for ${email} (no email sent).\nGUM_OWNER_USER_ID=${body.id}`);
