#!/usr/bin/env bash
# Prove the public anon key can't read or write anything in schema gum.
#
#   SUPABASE_URL=https://<ref>.supabase.co \
#   SUPABASE_ANON_KEY=<anon or publishable key> \
#   FUNCTION_URL=https://<ref>.supabase.co/functions/v1/gum \
#   GUM_API_TOKEN=gum_... \
#   bash scripts/rls-check.sh
#
# Logs one piece first (so there IS a row to leak), runs the checks, then undoes it.
# Every request selects schema gum with PostgREST's Accept-Profile / Content-Profile
# headers. anon has no USAGE on the schema, so each one must be refused (401/403);
# a 406 means gum is not in the API's exposed schemas, which is a setup problem.
set -euo pipefail
: "${SUPABASE_URL:?}" "${SUPABASE_ANON_KEY:?}" "${FUNCTION_URL:?}" "${GUM_API_TOKEN:?}"
REST="${SUPABASE_URL%/}/rest/v1"
F="${FUNCTION_URL%/}"
fail=0

curl -sS -o /dev/null -X POST "$F/log" -H "Authorization: Bearer $GUM_API_TOKEN" -H 'Content-Type: application/json' -d '{"note":"rls-check"}'
trap 'curl -sS -o /dev/null -X POST "$F/undo" -H "Authorization: Bearer $GUM_API_TOKEN"' EXIT

expect_denied() {
  local name=$1 profile=$2; shift 2
  local out code
  out=$(mktemp)
  code=$(curl -sS -o "$out" -w '%{http_code}' "$@" -H "apikey: $SUPABASE_ANON_KEY" -H "$profile: gum" -H 'Content-Type: application/json')
  if [[ "$code" == 401 || "$code" == 403 ]]; then
    printf '  PASS  %-30s %s %s\n' "$name" "$code" "$(head -c 80 "$out")"
  elif [[ "$code" == 406 ]]; then
    fail=1; printf '  FAIL  %-30s %s schema gum is not exposed: %s\n' "$name" "$code" "$(head -c 120 "$out")"
  else
    fail=1; printf '  FAIL  %-30s %s %s\n' "$name" "$code" "$(head -c 200 "$out")"
  fi
  rm -f "$out"
}

echo "Anon key vs $REST (schema gum)"
expect_denied "select gum.pieces" Accept-Profile "$REST/pieces?select=*"
expect_denied "select gum.settings" Accept-Profile "$REST/settings?select=*"
expect_denied "select gum.rate_limits" Accept-Profile "$REST/rate_limits?select=*"
expect_denied "insert gum.pieces" Content-Profile -X POST "$REST/pieces" -d '{"note":"anon"}'
expect_denied "update gum.settings" Content-Profile -X PATCH "$REST/settings?daily_limit=gte.1" -d '{"daily_limit":40}'
expect_denied "delete gum.pieces" Content-Profile -X DELETE "$REST/pieces?note=eq.rls-check"
expect_denied "rpc gum.rate_limit_hit" Content-Profile -X POST "$REST/rpc/rate_limit_hit" -d '{"p_bucket":"x","p_limit":1,"p_window_seconds":60}'

if [[ $fail -eq 0 ]]; then echo "RLS OK: anon can't see or change anything in schema gum."; else echo "RLS check FAILED"; exit 1; fi
