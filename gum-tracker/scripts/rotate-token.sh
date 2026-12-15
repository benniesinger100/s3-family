#!/usr/bin/env bash
# Generate (or rotate) the personal API token used by the iPhone Shortcuts and the
# Scriptable widget, and store it as the Supabase secret GUM_API_TOKEN.
#
#   scripts/rotate-token.sh                      rotate the token on the linked project
#   scripts/rotate-token.sh --owner <uuid> --origin https://<app>.vercel.app
#                                                first-time setup: also sets GUM_OWNER_USER_ID
#                                                and GUM_DASHBOARD_ORIGIN in the same call
#   scripts/rotate-token.sh --project-ref <ref>  target a project that is not linked
#   scripts/rotate-token.sh --copy               also copy the token to the clipboard (macOS
#                                                pbcopy; with Universal Clipboard you can then
#                                                paste it straight into your iPhone)
#   scripts/rotate-token.sh --local              write to supabase/functions/.env (local dev)
#   scripts/rotate-token.sh --print-only         just print a new token, change nothing
#   scripts/rotate-token.sh --yes                skip the confirmation prompt
#
# The token is passed to the Supabase CLI through a private temp file (never on the
# command line, where other processes could see it) and is printed once. The old token
# stops working as soon as the new secret is live; no function redeploy is needed.
set -euo pipefail

cd "$(dirname "$0")/.."

mode=remote
owner=""
origin=""
project_ref=""
copy=false
assume_yes=false

die() { echo "rotate-token: $*" >&2; exit 1; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --print-only) mode=print ;;
    --local) mode=local ;;
    --owner) owner="${2:-}"; shift ;;
    --origin) origin="${2:-}"; shift ;;
    --project-ref) project_ref="${2:-}"; shift ;;
    --copy) copy=true ;;
    --yes | -y) assume_yes=true ;;
    -h | --help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
  shift
done

if [[ -n "$owner" && ! "$owner" =~ ^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$ ]]; then
  die "--owner must be your user ID (a UUID). Copy it from the dashboard: Phone setup & account."
fi
if [[ -n "$origin" ]]; then
  origin="${origin%/}"
  IFS=',' read -ra origins <<<"$origin"
  for o in "${origins[@]}"; do
    [[ "$o" =~ ^https?://[^/]+$ ]] || die "--origin must be scheme + host only, e.g. https://gum-tracker.vercel.app (got: $o)"
  done
fi

# 32 random bytes -> 64 hex chars, prefixed so it is recognisable in a password manager.
random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  elif command -v node >/dev/null 2>&1; then
    node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))"
  else
    od -An -N32 -tx1 /dev/urandom | tr -d ' \n'
  fi
}
token="gum_$(random_hex)"
[[ ${#token} -eq 68 ]] || die "token generation failed"

show_token() {
  echo
  echo "  New API token (shown once; store it in your password manager):"
  echo
  echo "    $token"
  echo
  if $copy; then
    if command -v pbcopy >/dev/null 2>&1; then
      printf '%s' "$token" | pbcopy && echo "  Copied to the clipboard."
    else
      echo "  (--copy needs pbcopy, which is macOS only; copy it by hand.)"
    fi
  fi
}

case "$mode" in
  print)
    show_token
    exit 0
    ;;

  local)
    env_file="supabase/functions/.env"
    umask 077
    touch "$env_file"
    tmp="$(mktemp)"
    grep -v -E '^(GUM_API_TOKEN|GUM_OWNER_USER_ID|GUM_DASHBOARD_ORIGIN)=' "$env_file" >"$tmp" || true
    {
      echo "GUM_API_TOKEN=$token"
      if [[ -n "$owner" ]]; then echo "GUM_OWNER_USER_ID=$owner"; else grep -E '^GUM_OWNER_USER_ID=' "$env_file" || true; fi
      if [[ -n "$origin" ]]; then echo "GUM_DASHBOARD_ORIGIN=$origin"; else grep -E '^GUM_DASHBOARD_ORIGIN=' "$env_file" || true; fi
    } >>"$tmp"
    mv "$tmp" "$env_file"
    chmod 600 "$env_file"
    show_token
    echo "  Wrote $env_file. Restart 'supabase functions serve --env-file $env_file' to pick it up."
    exit 0
    ;;
esac

command -v supabase >/dev/null 2>&1 || die "the Supabase CLI is not installed (https://supabase.com/docs/guides/cli)"

target="the linked project"
ref_args=()
if [[ -n "$project_ref" ]]; then
  target="project $project_ref"
  ref_args=(--project-ref "$project_ref")
elif [[ ! -f supabase/.temp/project-ref ]]; then
  die "no linked project. Run 'supabase link --project-ref <ref>' first, or pass --project-ref <ref>."
fi

if ! $assume_yes; then
  echo "This sets GUM_API_TOKEN${owner:+, GUM_OWNER_USER_ID}${origin:+, GUM_DASHBOARD_ORIGIN} on $target."
  echo "The current token stops working right away: update the Shortcuts and the Scriptable widget afterwards."
  read -r -p "Continue? [y/N] " answer
  [[ "$answer" =~ ^[Yy]$ ]] || die "cancelled, nothing changed"
fi

umask 077
secrets_file="$(mktemp)"
trap 'rm -f "$secrets_file"' EXIT
echo "GUM_API_TOKEN=$token" >"$secrets_file"
if [[ -n "$owner" ]]; then echo "GUM_OWNER_USER_ID=$owner" >>"$secrets_file"; fi
if [[ -n "$origin" ]]; then echo "GUM_DASHBOARD_ORIGIN=$origin" >>"$secrets_file"; fi

# ${arr[@]+...} keeps macOS's bash 3.2 happy with an empty array under set -u.
supabase secrets set --env-file "$secrets_file" ${ref_args[@]+"${ref_args[@]}"}

show_token
cat <<EOF
  Next, on your iPhone:
    1. Scriptable: run the "Gum" script > Change URL or token > paste the token.
    2. Shortcuts: in "Peppermint", "Wintermint" (and "Log gum with note",
       "Undo gum" or an old "Log gum" if you have them), edit the
       Authorization header of Get Contents of URL to: Bearer <the token>
EOF
