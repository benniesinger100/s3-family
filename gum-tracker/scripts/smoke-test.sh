#!/usr/bin/env bash
# Smoke-test the deployed "gum" Edge Function with curl.
#
#   FUNCTION_URL=https://<ref>.supabase.co/functions/v1/gum \
#   GUM_API_TOKEN=gum_... \
#   bash scripts/smoke-test.sh
#
# It logs one piece and then undoes it, so your data ends up unchanged.
set -euo pipefail

: "${FUNCTION_URL:?Set FUNCTION_URL, e.g. https://<ref>.supabase.co/functions/v1/gum}"
: "${GUM_API_TOKEN:?Set GUM_API_TOKEN}"
URL="${FUNCTION_URL%/}"
pass=0
fail=0

# request METHOD PATH TOKEN [BODY] -> sets $status and $body
request() {
  local method=$1 path=$2 token=$3 data=${4:-}
  local out
  out=$(mktemp)
  local args=(-sS -o "$out" -w '%{http_code}' -X "$method" "$URL$path" -H "Authorization: Bearer $token")
  if [[ -n "$data" ]]; then args+=(-H 'Content-Type: application/json' --data "$data"); fi
  status=$(curl "${args[@]}")
  body=$(cat "$out")
  rm -f "$out"
}

field() { node -e 'const o=JSON.parse(require("fs").readFileSync(0,"utf8")); const v=o[process.argv[1]]; process.stdout.write(v===undefined?"<missing>":String(v))' "$1" <<<"$body"; }

check() {
  local name=$1 expected=$2
  if [[ "$status" == "$expected" ]]; then
    pass=$((pass + 1)); printf '  PASS  %-38s %s  %s\n' "$name" "$status" "$(field message)"
  else
    fail=$((fail + 1)); printf '  FAIL  %-38s got %s, expected %s\n        %s\n' "$name" "$status" "$expected" "$body"
  fi
}

echo "Testing $URL"

request GET /summary "$GUM_API_TOKEN"
check "GET /summary" 200
before=$(field today_count)
current=$(field last_flavor)
for k in today_count daily_limit remaining over_limit last_chewed_at avg_7d avg_prev_7d quick_repeat_minutes short_gaps_today shortest_gap_today_ms short_gaps_14d quick_repeat_until flavors last_flavor today_by_flavor flavors_14d; do
  [[ "$(field $k)" == "<missing>" ]] && { fail=$((fail + 1)); echo "  FAIL  summary is missing $k"; }
done

request GET /widget "$GUM_API_TOKEN"
check "GET /widget" 200
shape=$(node -e 'const o=JSON.parse(require("fs").readFileSync(0,"utf8")); const ok=o.today_count===Number(process.argv[1]) && o.days?.length===14 && o.hours?.length===24 && Array.isArray(o.recent) && o.recent.length<=5 && o.short_gaps_14d?.length===14 && typeof o.short_gaps_today==="number"; process.stdout.write(ok?"ok":`days ${o.days?.length}, hours ${o.hours?.length}, recent ${o.recent?.length}, today ${o.today_count}, short gaps ${o.short_gaps_14d?.length}`)' "$before" <<<"$body")
[[ "$shape" == ok ]] && { pass=$((pass + 1)); echo "  PASS  widget has 14 days, 24 hours, <=5 recent, short gaps"; } || { fail=$((fail + 1)); echo "  FAIL  widget shape: $shape"; }

request POST /log "$GUM_API_TOKEN" '{}'
check "POST /log {}" 201
after=$(field today_count)
is_int() { [[ "$1" =~ ^[0-9]+$ ]]; }
if is_int "$before" && is_int "$after" && [[ "$after" -eq $((before + 1)) ]]; then pass=$((pass + 1)); echo "  PASS  today_count went $before -> $after"; else fail=$((fail + 1)); echo "  FAIL  today_count went $before -> $after"; fi

request POST /undo "$GUM_API_TOKEN"
check "POST /undo" 200
is_int "$before" && [[ "$(field today_count)" == "$before" ]] && { pass=$((pass + 1)); echo "  PASS  undo restored today_count to $before"; } || { fail=$((fail + 1)); echo "  FAIL  undo left today_count at $(field today_count)"; }

# Flavours: the current one in lower case (so last_flavor doesn't change), then undo it.
lower=$(node -e 'process.stdout.write(process.argv[1].toLowerCase())' "$current")
request POST /log "$GUM_API_TOKEN" "{\"flavor\":\"$lower\"}"
check "POST /log {\"flavor\":\"$lower\"}" 201
[[ "$(field message)" == "Logged $current."* ]] && { pass=$((pass + 1)); echo "  PASS  message names the flavour ($current)"; } || { fail=$((fail + 1)); echo "  FAIL  message: $(field message)"; }
request POST /undo "$GUM_API_TOKEN"
check "POST /undo (flavour piece)" 200

request POST /log "$GUM_API_TOKEN" '{"flavor":"not-a-flavour"}'
check "unknown flavor -> 400" 400

request GET /summary "not-the-right-token"
check "bad token -> 401" 401

request GET /widget "not-the-right-token"
check "bad token on /widget -> 401" 401

request GET /summary ""
check "no token -> 401" 401

future=$(node -e 'process.stdout.write(new Date(Date.now()+5*60e3).toISOString())')
request POST /log "$GUM_API_TOKEN" "{\"chewed_at\":\"$future\"}"
check "future chewed_at -> 400" 400

request POST /log "$GUM_API_TOKEN" '{"count":11}'
check "count 11 -> 400" 400

request GET /log "$GUM_API_TOKEN"
check "wrong method -> 405" 405

request POST /widget "$GUM_API_TOKEN"
check "POST /widget -> 405" 405

echo
echo "$pass passed, $fail failed"
[[ $fail -eq 0 ]]
