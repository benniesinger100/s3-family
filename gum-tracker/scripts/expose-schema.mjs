#!/usr/bin/env node
// Add schema gum to the Data API's exposed schemas on a hosted project, keeping the
// existing list and its order (the first schema stays the default for other apps).
//
//   SUPABASE_ACCESS_TOKEN=sbp_... node scripts/expose-schema.mjs --project-ref <ref> [--dry-run] [--yes]
//
// Locally the same setting is api.schemas in supabase/config.jsonc.
import { parseArgs } from 'node:util';
import { api, confirm, fail, projectRef } from './lib/supa.mjs';

const NAME = 'expose-schema';
const { values: opt } = parseArgs({
  options: {
    'project-ref': { type: 'string' },
    'dry-run': { type: 'boolean', default: false },
    yes: { type: 'boolean', short: 'y', default: false },
  },
});
const ref = projectRef(NAME, opt['project-ref']);

const current = await api(NAME, 'GET', `/v1/projects/${ref}/postgrest`);
if (typeof current?.db_schema !== 'string') fail(NAME, 'unexpected response: no db_schema field. Use the dashboard: Project Settings > Data API.');
const list = current.db_schema.split(',').map((s) => s.trim()).filter(Boolean);
if (list.includes('gum')) {
  console.log(`Schema gum is already exposed (db_schema: "${current.db_schema}").`);
  process.exit(0);
}
const next = [...list, 'gum'].join(',');
console.log(`Exposed schemas on ${ref}:\n  db_schema: "${current.db_schema}" -> "${next}"`);
if (opt['dry-run']) process.exit(0);
if (!(await confirm('Apply?', opt.yes))) fail(NAME, 'cancelled, nothing changed');
const after = await api(NAME, 'PATCH', `/v1/projects/${ref}/postgrest`, { db_schema: next });
console.log(`Done. db_schema is now "${after?.db_schema ?? next}".`);
