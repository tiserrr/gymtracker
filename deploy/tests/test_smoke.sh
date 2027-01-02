#!/usr/bin/env bash
# Tests for deploy/smoke.sh, in the style of test_remote_deploy.sh: each `test_*` function runs
# in its own subshell, against an invented site. The script runs as it is; only `curl` is
# replaced, by a stub that answers from files: $site/<path with "/" as "_">, each holding a status
# code, the header lines, an empty line and the body. What has no file is the 404 of the API.
#
#   bash deploy/tests/test_smoke.sh
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/../smoke.sh"
base=https://gym.example.com
server_path=/.well-known/oauth-authorization-server
resource_path=/.well-known/oauth-protected-resource/mcp

fail() {
  echo "    $*" >&2
  [ ! -f "${tmp:-}/output" ] || sed 's/^/    | /' "$tmp/output" >&2
  exit 1
}

# answer <path> <status> <header line, or ""> <body>: what the invented site says there.
answer() {
  { echo "$2"; [ -z "$3" ] || echo "$3"; echo; echo "$4"; } >"$site/${1//\//_}"
}

# The page of the app: what the web server gives for every path that it does not pass on.
app_shell='<!doctype html><div id="root"></div>'

setup_site() {
  tmp="$(mktemp -d)"
  site="$tmp/site"
  mkdir -p "$site" "$tmp/bin"
  trap remove_site EXIT
  cat >"$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
while [ $# -gt 0 ]; do
  case "$1" in
    -o) body="$2"; shift ;;
    -D) headers="$2"; shift ;;
    -X | --data | -H | -w | --max-time) [ "$1" != -X ] || method="$2"; shift ;;
    https://*) url="$1" ;;
  esac
  shift
done
path="/${url#https://*/}"
echo "${method:-GET} $path" >>"$SITE/../requests"
file="$SITE/${path//\//_}"
if [ ! -f "$file" ]; then
  file="$SITE/missing"
  printf '404\nContent-Type: application/json\n\n{"error": {"code": "not_found"}}\n' >"$file"
fi
sed -n '1,/^$/p' "$file" | sed 1d >"$headers"
sed '1,/^$/d' "$file" >"$body"
printf '%s' "$(head -n1 "$file")"
STUB
  chmod +x "$tmp/bin/curl"
  answer /api/v1/health 200 "" '{"status": "ok"}'
  answer / 200 "Content-Security-Policy: default-src 'self'" "$app_shell"
  answer /api/v1/auth/me 401 "Content-Type: application/json" '{}'
  answer /media/ 404 "" ""
}

# Keeps the test's exit status (bash 3.2 would otherwise report the trap's own status).
remove_site() {
  local status=$?
  rm -rf "$tmp"
  exit "$status"
}

switched_off() {
  answer /api/v1/auth/providers 200 "Content-Type: application/json" \
    '{"google":true,"demo":true,"agents":false}'
}

switched_on() {
  answer /api/v1/auth/providers 200 "Content-Type: application/json" \
    '{"google":true,"demo":true,"agents":true}'
  server_document "$base"
  resource_document "$base/mcp" "$base"
  challenge "Bearer resource_metadata=\"$base$resource_path\", scope=\"history:read\""
}

# server_document <issuer> [PKCE method]
server_document() {
  answer "$server_path" 200 "Content-Type: application/json" "{\"issuer\": \"$1\",
    \"authorization_endpoint\": \"$1/api/v1/oauth/authorize\",
    \"token_endpoint\": \"$1/api/v1/oauth/token\",
    \"registration_endpoint\": \"$1/api/v1/oauth/register\",
    \"revocation_endpoint\": \"$1/api/v1/oauth/revoke\",
    \"code_challenge_methods_supported\": [\"${2:-S256}\"]}"
}

resource_document() {
  answer "$resource_path" 200 "Content-Type: application/json" \
    "{\"resource\": \"$1\", \"authorization_servers\": [\"$2\"]}"
}

challenge() {
  answer /mcp 401 "WWW-Authenticate: $1" ""
}

smoke() {
  PATH="$tmp/bin:$PATH" SITE="$site" bash "$script" "$@" >"$tmp/output" 2>&1
}

passes() { smoke "$@" || fail "the smoke test failed: $*"; }

# fails_with <text> <arguments>: it must fail, and for this reason.
fails_with() {
  local reason="$1"
  shift
  ! smoke "$@" || fail "the smoke test passed: $*"
  grep -qF -- "$reason" "$tmp/output" || fail "it did not say: $reason"
}

test_agents_switched_off() {
  setup_site
  switched_off

  passes "$base"

  grep -q "agents are switched off" "$tmp/output" || fail "it does not say that they are off"
  for request in "GET $server_path" "GET $resource_path" "POST /mcp" \
    "GET /api/v1/oauth/authorize" "POST /api/v1/oauth/register" "POST /api/v1/oauth/token" \
    "POST /api/v1/oauth/revoke" "GET /api/v1/agents/connections"; do
    grep -qxF "$request" "$tmp/requests" || fail "it never asked: $request"
  done
}

test_switched_off_but_something_still_answers() {
  for path in "$server_path" "$resource_path" /mcp /api/v1/oauth/authorize \
    /api/v1/oauth/register /api/v1/oauth/token /api/v1/oauth/revoke /api/v1/agents/connections; do
    (
      setup_site
      switched_off
      answer "$path" 401 "" ""
      fails_with "$path returned 401" "$base"
    ) || exit 1
  done
}

test_switched_off_and_the_app_answers_for_the_api() {
  setup_site
  switched_off
  answer "$server_path" 404 "Content-Type: text/html" "$app_shell"

  fails_with "$server_path is not answered by the API" "$base"
}

test_agents_switched_on() {
  setup_site
  switched_on

  passes "$base"
  passes "$base/"

  grep -q "agents are switched on" "$tmp/output" || fail "it does not say that they are on"
}

test_switched_on_and_a_document_is_missing() {
  for path in "$server_path" "$resource_path"; do
    (
      setup_site
      switched_on
      rm "$site/${path//\//_}"
      fails_with "$path returned 404" "$base"
    ) || exit 1
  done
}

test_the_documents_must_name_this_site() {
  setup_site
  switched_on
  server_document https://other.example.com
  fails_with "issuer" "$base"

  server_document "$base"
  resource_document https://other.example.com/mcp "$base"
  fails_with "resource" "$base"

  resource_document "$base/mcp" https://other.example.com
  fails_with "authorization_servers" "$base"
}

test_a_document_without_pkce() {
  setup_site
  switched_on
  server_document "$base" plain

  fails_with "code_challenge_methods_supported" "$base"
}

test_mcp_must_ask_for_a_token() {
  setup_site
  switched_on
  answer /mcp 200 "" "{}"
  fails_with "/mcp returned 200, expected 401" "$base"

  challenge "Bearer"
  fails_with "WWW-Authenticate" "$base"

  challenge "Bearer resource_metadata=\"https://other.example.com$resource_path\""
  fails_with "WWW-Authenticate" "$base"
}

test_what_the_switch_should_be_can_be_said() {
  setup_site
  switched_off
  passes --agents off "$base"
  fails_with "expected agents on" --agents on "$base"

  switched_on
  passes --agents on "$base"
  fails_with "expected agents off" --agents off "$base"
}

test_an_answer_that_does_not_say_whether_agents_are_on() {
  setup_site
  answer /api/v1/auth/providers 200 "" '{"google": true}'

  fails_with "/api/v1/auth/providers" "$base"
}

test_wrong_arguments() {
  setup_site
  fails_with "usage" --agents maybe "$base"
  fails_with "usage" --agents
  fails_with "usage" --unknown "$base"
  fails_with "usage"
}

failures=0
for t in $(declare -F | awk '{print $3}' | grep '^test_'); do
  (set -e; "$t")
  status=$?
  if [ "$status" = 0 ]; then
    echo "ok     $t"
  else
    echo "not ok $t"
    failures=$((failures + 1))
  fi
done
[ "$failures" = 0 ] || { echo "$failures failed" >&2; exit 1; }
echo "all passed"
