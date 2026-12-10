#!/usr/bin/env node
// Read-only fingerprint of the S³ objects that share the project with Gum Tracker, so a
// before/after comparison proves Gum Tracker changed none of them.
//
//   node scripts/s3-isolation-check.mjs --project-ref <ref> --save before.json
//   ... deploy Gum Tracker ...
//   node scripts/s3-isolation-check.mjs --project-ref <ref> --compare before.json
//
// It reads only catalog metadata, never table rows:
//   - public.items: columns, constraints, indexes, triggers, RLS flags, policies, grants,
//     and whether it is in the supabase_realtime publication
//   - Edge Function notify-moms: version, status, verify_jwt, bundle hash (hosted only)
// Optional --anon-key <key>: also checks S³'s API still serves public.items (limit=0, so
// no rows are returned).
// Local stack: --db-url postgresql://... (the function check is skipped).
import crypto from 'node:crypto';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { api, fail, projectRef, sqlRunner } from './lib/supa.mjs';

const NAME = 's3-isolation-check';
const { values: opt } = parseArgs({
  options: {
    'project-ref': { type: 'string' },
    'db-url': { type: 'string' },
    'anon-key': { type: 'string' },
    'supabase-url': { type: 'string' },
    save: { type: 'string' },
    compare: { type: 'string' },
    table: { type: 'string', default: 'items' },
    function: { type: 'string', default: 'notify-moms' },
  },
});
const dbUrl = opt['db-url'];
const ref = dbUrl ? null : projectRef(NAME, opt['project-ref']);
const sql = sqlRunner(NAME, { ref, dbUrl });
const T = opt.table.replace(/[^a-z0-9_]/gi, '');

const q = {
  table: `select c.relname, c.relrowsecurity as rls, c.relforcerowsecurity as rls_forced, obj_description(c.oid) as comment
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relname = '${T}'`,
  columns: `select attnum, attname, format_type(atttypid, atttypmod) as type, attnotnull, pg_get_expr(d.adbin, d.adrelid) as default
            from pg_attribute a left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
            where a.attrelid = 'public.${T}'::regclass and a.attnum > 0 and not a.attisdropped order by attnum`,
  constraints: `select conname, pg_get_constraintdef(oid) as def from pg_constraint
                where conrelid = 'public.${T}'::regclass order by conname`,
  indexes: `select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = '${T}' order by indexname`,
  triggers: `select tgname, pg_get_triggerdef(oid) as def, tgenabled from pg_trigger
             where tgrelid = 'public.${T}'::regclass and not tgisinternal order by tgname`,
  policies: `select policyname, permissive, roles::text, cmd, qual, with_check from pg_policies
             where schemaname = 'public' and tablename = '${T}' order by policyname`,
  grants: `select grantee, privilege_type from information_schema.role_table_grants
           where table_schema = 'public' and table_name = '${T}' order by grantee, privilege_type`,
  realtime: `select count(*)::int as in_publication from pg_publication_tables
             where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = '${T}'`,
};

const snap = { table: `public.${T}` };
for (const [k, s] of Object.entries(q)) snap[k] = await sql(s, { rows: true });
if (!snap.table.length) fail(NAME, `public.${T} not found`);

if (!dbUrl) {
  const fns = await api(NAME, 'GET', `/v1/projects/${ref}/functions`);
  const f = (fns || []).find((x) => x.slug === opt.function);
  snap.function = f
    ? { slug: f.slug, version: f.version, status: f.status, verify_jwt: f.verify_jwt, ezbr_sha256: f.ezbr_sha256 ?? null, updated_at: f.updated_at }
    : null;
}

const digest = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex').slice(0, 16);
const parts = Object.fromEntries(Object.entries(snap).map(([k, v]) => [k, digest(v)]));
console.log(`S³ fingerprint (${dbUrl ? 'local' : ref}): ${digest(snap)}`);
for (const [k, v] of Object.entries(parts)) console.log(`  ${k.padEnd(12)} ${v}`);
console.log(`  policies:   ${snap.policies.map((p) => `"${p.policyname}" (${p.cmd})`).join(', ') || 'none'}; RLS ${snap.table[0].rls ? 'on' : 'off'}; realtime ${snap.realtime[0].in_publication ? 'yes' : 'no'}`);
if (snap.function !== undefined) console.log(`  function:   ${snap.function ? `${snap.function.slug} v${snap.function.version} ${snap.function.status}` : `${opt.function} NOT FOUND`}`);

let failed = false;
if (opt['anon-key']) {
  const base = (opt['supabase-url'] || `https://${ref}.supabase.co`).replace(/\/+$/, '');
  const res = await fetch(`${base}/rest/v1/${T}?select=*&limit=0`, { headers: { apikey: opt['anon-key'] } });
  console.log(`  api:        GET /rest/v1/${T}?limit=0 -> ${res.status}`);
  snap.api_status = res.status;
  if (res.status !== 200) failed = true;
}

if (opt.save) {
  fs.writeFileSync(opt.save, JSON.stringify(snap, null, 2));
  console.log(`Saved to ${opt.save}`);
}
if (opt.compare) {
  const before = JSON.parse(fs.readFileSync(opt.compare, 'utf8'));
  delete before.api_status;
  const now = { ...snap };
  delete now.api_status;
  const changed = Object.keys({ ...before, ...now }).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(now[k]));
  if (changed.length) {
    failed = true;
    console.log(`CHANGED since ${opt.compare}: ${changed.join(', ')}`);
  } else console.log(`UNCHANGED: identical to ${opt.compare}`);
}
process.exit(failed ? 1 : 0);
