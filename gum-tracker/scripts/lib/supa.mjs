// Shared helpers for the deploy scripts. No dependencies.
//
// Two ways to reach the database:
//   - hosted project: the Supabase Management API (SUPABASE_ACCESS_TOKEN + project ref),
//     POST /v1/projects/{ref}/database/query. Nothing needs a direct Postgres connection.
//   - local stack: --db-url postgresql://... through psql.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export function fail(name, msg) {
  console.error(`${name}: ${msg}`);
  process.exit(1);
}

export function apiBase() {
  return (process.env.SUPABASE_API_URL || 'https://api.supabase.com').replace(/\/+$/, '');
}

export function accessToken(name) {
  const t = process.env.SUPABASE_ACCESS_TOKEN;
  if (!t) fail(name, 'set SUPABASE_ACCESS_TOKEN (https://supabase.com/dashboard/account/tokens)');
  return t;
}

/** Project ref from --project-ref or `supabase link` (supabase/.temp/project-ref). */
export function projectRef(name, given) {
  let ref = given;
  if (!ref) {
    const linked = path.join(root, 'supabase/.temp/project-ref');
    if (fs.existsSync(linked)) ref = fs.readFileSync(linked, 'utf8').trim();
  }
  if (!ref || !/^[a-z0-9]{20}$/.test(ref)) fail(name, 'pass --project-ref <ref> or run `supabase link` first');
  return ref;
}

export async function api(name, method, pathname, body) {
  const res = await fetch(`${apiBase()}${pathname}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken(name)}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) fail(name, `${method} ${pathname} failed (${res.status}): ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
}

/**
 * Returns a function that runs SQL and resolves to the rows of the last statement.
 * For a SELECT, pass `{ rows: true }` so psql mode can return JSON rows too.
 */
export function sqlRunner(name, { ref, dbUrl }) {
  if (dbUrl) {
    return async (sql, { rows = false } = {}) => {
      const q = rows ? `select coalesce(json_agg(t), '[]'::json) from (${sql.replace(/;\s*$/, '')}) t` : sql;
      try {
        const out = execFileSync('psql', [dbUrl, '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', q], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        return rows ? JSON.parse(out.trim() || '[]') : [];
      } catch (e) {
        fail(name, `SQL failed: ${String(e.stderr || e.message).trim().slice(0, 600)}`);
      }
    };
  }
  return async (sql) => {
    const out = await api(name, 'POST', `/v1/projects/${ref}/database/query`, { query: sql });
    return Array.isArray(out) ? out : [];
  };
}

export async function confirm(question, assumeYes) {
  if (assumeYes) return true;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`${question} [y/N] `);
  rl.close();
  return /^y(es)?$/i.test(answer.trim());
}
