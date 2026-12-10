#!/usr/bin/env node
// Apply supabase/migrations/*.sql to a project that Gum Tracker shares with other apps.
//
//   SUPABASE_ACCESS_TOKEN=sbp_... node scripts/apply-migrations.mjs --project-ref <ref>
//   node scripts/apply-migrations.mjs --db-url postgresql://postgres:postgres@127.0.0.1:54322/postgres
//
// Why not `supabase db push`: in a shared project the CLI's migration history
// (supabase_migrations.schema_migrations) belongs to the other app, and db push needs a
// direct Postgres connection. This script instead:
//   - keeps its own history in gum.schema_migrations (inside schema gum),
//   - applies each pending file in one transaction through the Management API (HTTPS),
//   - refuses any migration that mentions another app's schema (public.) or drops anything
//     outside gum, and
//   - skips migrations marked "-- gum:project-wide" (the Realtime publication) unless you
//     pass --include-project-wide after reviewing them.
//
// Options: --project-ref <ref> | --db-url <url>, --include-project-wide, --dry-run, --yes
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { confirm, fail, projectRef, root, sqlRunner } from './lib/supa.mjs';

const NAME = 'apply-migrations';
const { values: opt } = parseArgs({
  options: {
    'project-ref': { type: 'string' },
    'db-url': { type: 'string' },
    'include-project-wide': { type: 'boolean', default: false },
    'dry-run': { type: 'boolean', default: false },
    yes: { type: 'boolean', short: 'y', default: false },
  },
});

const dbUrl = opt['db-url'];
const ref = dbUrl ? null : projectRef(NAME, opt['project-ref']);
const sql = sqlRunner(NAME, { ref, dbUrl });

const dir = path.join(root, 'supabase/migrations');
const files = fs.readdirSync(dir).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();

// Static guard: every statement in a Gum migration must target schema gum. Function and
// DO bodies ($$ ... $$) are checked for "public." only; DO blocks count as project-wide.
export function check(file, text) {
  const code = text.replace(/--.*$/gm, '');
  if (/\bpublic\s*\./i.test(code)) fail(NAME, `${file} references schema public`);
  const projectWide = /\bdo\s+\$\$/i.test(code) || /\balter\s+publication\b/i.test(code);
  const flat = code.replace(/\$\$[\s\S]*?\$\$/g, () => ' $body ').replace(/'(?:[^']|'')*'/g, "''");
  const bad = [];
  for (const raw of flat.split(';')) {
    const st = raw.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!st || st === 'begin' || st === 'commit') continue;
    const ok =
      /^create schema (if not exists )?gum$/.test(st) ||
      /^(create|alter|drop)( or replace)? (table|function|view|type|sequence)( if (not )?exists)? gum\./.test(st) ||
      (/^(create|drop) (unique )?(index|trigger|policy) /.test(st) && / on gum\./.test(st)) ||
      /^alter default privileges in schema gum /.test(st) ||
      (/^(grant|revoke) /.test(st) && /( on (table |function )?gum\.| in schema gum | on schema gum )/.test(st)) ||
      /^comment on (schema gum |(table|column|function) gum\.)/.test(st) ||
      /^(insert into|update|delete from|truncate( table)?) gum\./.test(st) ||
      /^do \$body$/.test(st);
    if (!ok) bad.push(st.slice(0, 80));
  }
  if (bad.length) fail(NAME, `${file} has statements outside schema gum:\n  ${bad.join('\n  ')}`);
  return { projectWide };
}

// 1. Check every file before touching the database.
const checked = files.map((f) => {
  const text = fs.readFileSync(path.join(dir, f), 'utf8');
  return { f, version: f.split('_')[0], text, ...check(f, text) };
});

// 2. Read the history (without creating anything yet).
const [{ exists }] = await sql("select to_regclass('gum.schema_migrations') is not null as exists", { rows: true });
const applied = new Set(exists ? (await sql('select version from gum.schema_migrations', { rows: true })).map((r) => r.version) : []);

const pending = [];
for (const c of checked) {
  if (applied.has(c.version)) continue;
  if (c.projectWide && !opt['include-project-wide']) {
    console.log(`  skip  ${c.f}  (changes a project-wide object; review it, then rerun with --include-project-wide)`);
    continue;
  }
  pending.push(c);
}

if (!pending.length) {
  console.log('Schema gum is up to date.');
  process.exit(0);
}
console.log(`Pending on ${dbUrl ? 'local database' : `project ${ref}`}:`);
for (const p of pending) console.log(`  apply ${p.f}`);
if (opt['dry-run']) process.exit(0);
if (!(await confirm('Apply these migrations?', opt.yes))) fail(NAME, 'cancelled, nothing changed');

await sql(`
  create schema if not exists gum;
  revoke all on schema gum from public, anon;
  create table if not exists gum.schema_migrations (
    version text primary key,
    name text not null,
    applied_at timestamptz not null default now()
  );
  revoke all on table gum.schema_migrations from public, anon, authenticated;
`);
for (const p of pending) {
  const name = p.f.replace(/^\d+_|\.sql$/g, '');
  await sql(`begin;\n${p.text}\ninsert into gum.schema_migrations (version, name) values ('${p.version}', '${name.replace(/'/g, "''")}');\ncommit;`);
  console.log(`  done  ${p.f}`);
}
