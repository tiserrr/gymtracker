#!/usr/bin/env bash
# Smoke check of a running stack: the local production-like run, CI's `docker` job, or the
# public site after a deploy.
#
#   bash deploy/smoke.sh [--headers] [--agents on|off] <base_url>   e.g. http://localhost:8080
#
# Always: health answers, `/` serves the app with a CSP, `/api/v1/auth/me` is a 401 JSON error,
# and `/media/` is answered by the media file server (a 404, never the app or a listing).
# Always too, the door for people's agents. The site says itself whether it is open. Open: both
# documents name this very site, and `/mcp` asks for a token and says where to get one. Shut:
# what agents call, and the Agents page's own address, are 404s of the API. With --agents the site must also be as you say.
# With --headers it also compares the security headers and cache rules with the expected values
# in backend/tests/security/test_headers.py, the one place they are written down, and checks
# that the service worker and manifest are served.
set -euo pipefail

usage() {
  echo "usage: smoke.sh [--headers] [--agents on|off] <base_url>" >&2
  exit 2
}

check_headers=0
expected_agents=""
while [[ "${1:-}" == --* ]]; do
  case "$1" in
    --headers) check_headers=1 ;;
    --agents)
      expected_agents="${2:-}"
      [[ "$expected_agents" == on || "$expected_agents" == off ]] || usage
      shift
      ;;
    *) usage ;;
  esac
  shift
done
[ $# = 1 ] || usage
base="${1%/}"

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
expected_file="$here/../backend/tests/security/test_headers.py"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fail() {
  echo "FAIL $*" >&2
  exit 1
}
ok() { echo "ok   $*"; }

# fetch <name> <path> [curl options]: saves headers to $work/<name>.h and the body to
# $work/<name>.b, and prints the status code.
fetch() {
  curl -sS --max-time 15 -o "$work/$1.b" -D "$work/$1.h" -w '%{http_code}' "${@:3}" "$base$2"
}

# post <name> <path>: the same for an empty JSON object, sent without any sign-in.
post() {
  fetch "$1" "$2" -X POST -H 'Content-Type: application/json' --data '{}'
}

# header <name> <header>: the value of a response header ("" if absent), case-insensitive.
header() {
  awk -v want="$(tr '[:upper:]' '[:lower:]' <<<"$2")" '
    { sub(/\r$/, "") }
    index($0, ":") {
      name = tolower(substr($0, 1, index($0, ":") - 1))
      if (name == want) { value = substr($0, index($0, ":") + 1); sub(/^[ \t]+/, "", value); print value; exit }
    }' "$work/$1.h"
}

# field <name> <key>: a value from a JSON answer: text as it is, the rest as JSON ("" if absent).
field() {
  python3 - "$work/$1.b" "$2" <<'PY'
import json
import sys

try:
    value = json.load(open(sys.argv[1])).get(sys.argv[2], "")
except (ValueError, AttributeError):
    value = ""
print(value if isinstance(value, str) else json.dumps(value))
PY
}

# expect_field <name> <key> <value>
expect_field() {
  local actual
  actual="$(field "$1" "$2")"
  [ "$actual" = "$3" ] || fail "$2 is [$actual], expected [$3]"
}

# The expected values, read from the Python test module without importing it (it imports the
# test client). Prints "<Header>\t<value>" lines; the API's Cache-Control is "API-Cache-Control".
expected_headers() {
  python3 - "$expected_file" <<'PY'
import ast
import sys

wanted = ("CONTENT_SECURITY_POLICY", "SECURITY_HEADERS", "API_CACHE_CONTROL")
values = {}


class Resolve(ast.NodeTransformer):
    """Replaces names already read (CONTENT_SECURITY_POLICY inside SECURITY_HEADERS)."""

    def visit_Name(self, node):
        return ast.Constant(values[node.id])


for node in ast.parse(open(sys.argv[1]).read()).body:
    if isinstance(node, ast.Assign) and len(node.targets) == 1:
        name = getattr(node.targets[0], "id", None)
        if name in wanted:
            values[name] = ast.literal_eval(Resolve().visit(node.value))
missing = [name for name in wanted if name not in values]
if missing:
    sys.exit(f"{sys.argv[1]} lacks {missing}")
for header, value in values["SECURITY_HEADERS"].items():
    print(f"{header}\t{value}")
print(f"API-Cache-Control\t{values['API_CACHE_CONTROL']}")
PY
}

# --- Always ---------------------------------------------------------------------------------

code="$(fetch health /api/v1/health)"
[ "$code" = 200 ] || fail "/api/v1/health returned $code"
grep -q '"status": *"ok"' "$work/health.b" || fail "/api/v1/health body: $(cat "$work/health.b")"
ok "/api/v1/health is 200 ok"

code="$(fetch root /)"
[ "$code" = 200 ] || fail "/ returned $code"
grep -q '<div id="root">' "$work/root.b" || fail "/ does not serve the app"
[ -n "$(header root Content-Security-Policy)" ] || fail "/ has no Content-Security-Policy"
ok "/ serves the app with a Content-Security-Policy"

code="$(fetch me /api/v1/auth/me)"
[ "$code" = 401 ] || fail "/api/v1/auth/me returned $code, expected 401"
[[ "$(header me Content-Type)" == application/json* ]] || fail "/api/v1/auth/me is not JSON"
ok "/api/v1/auth/me is a 401 JSON error"

code="$(fetch media /media/)"
[ "$code" = 404 ] || fail "/media/ returned $code, expected 404 from the media file server"
if grep -q '<div id="root">' "$work/media.b"; then fail "/media/ fell through to the app"; fi
ok "/media/ is served by the media file server (no listing)"

# --- Agents ---------------------------------------------------------------------------------

server_document=/.well-known/oauth-authorization-server
resource_document=/.well-known/oauth-protected-resource/mcp

agents_are_on() {
  code="$(fetch server "$server_document")"
  [ "$code" = 200 ] || fail "$server_document returned $code"
  # Agents compare these as text, so a slash or another host at the front shuts them out.
  expect_field server issuer "$base"
  expect_field server authorization_endpoint "$base/api/v1/oauth/authorize"
  expect_field server token_endpoint "$base/api/v1/oauth/token"
  expect_field server registration_endpoint "$base/api/v1/oauth/register"
  expect_field server revocation_endpoint "$base/api/v1/oauth/revoke"
  expect_field server code_challenge_methods_supported '["S256"]'

  code="$(fetch resource "$resource_document")"
  [ "$code" = 200 ] || fail "$resource_document returned $code"
  expect_field resource resource "$base/mcp"
  expect_field resource authorization_servers "[\"$base\"]"
  ok "both documents for agents name this site"

  code="$(post mcp /mcp)"
  [ "$code" = 401 ] || fail "/mcp returned $code, expected 401"
  challenge="$(header mcp WWW-Authenticate)"
  [[ "$challenge" == "Bearer "*"resource_metadata=\"$base$resource_document\""* ]] ||
    fail "/mcp WWW-Authenticate: [$challenge]"
  ok "/mcp without a token is a 401 that says where to sign in"
}

# absent <get or post> <path>: the 404 must be the API's. The web server would give the app's page
# if it did not pass the address on, and then switching agents on would not work.
absent() {
  if [ "$1" = post ]; then code="$(post absent "$2")"; else code="$(fetch absent "$2")"; fi
  [ "$code" = 404 ] || fail "$2 returned $code, expected 404 while agents are switched off"
  [[ "$(header absent Content-Type)" == application/json* ]] || fail "$2 is not answered by the API"
}

agents_are_off() {
  absent get "$server_document"
  absent get "$resource_document"
  absent post /mcp
  absent get /api/v1/oauth/authorize
  absent post /api/v1/oauth/register
  absent post /api/v1/oauth/token
  absent post /api/v1/oauth/revoke
  absent get /api/v1/agents/connections
  ok "nothing for agents is there"
}

code="$(fetch providers /api/v1/auth/providers)"
[ "$code" = 200 ] || fail "/api/v1/auth/providers returned $code"
case "$(field providers agents)" in
  true) agents=on ;;
  false) agents=off ;;
  *) fail "/api/v1/auth/providers does not say whether agents are on: $(cat "$work/providers.b")" ;;
esac
[ -z "$expected_agents" ] || [ "$agents" = "$expected_agents" ] ||
  fail "agents are switched $agents, expected agents $expected_agents"
ok "agents are switched $agents"
"agents_are_$agents"

[ "$check_headers" = 1 ] || exit 0

# --- Headers --------------------------------------------------------------------------------

expected="$(expected_headers)" || fail "could not read $expected_file"
api_cache="$(awk -F'\t' '$1 == "API-Cache-Control" { print $2 }' <<<"$expected")"

# Every answer carries the security headers: the app, the API, an API error and a 404.
for page in root health me media; do
  while IFS=$'\t' read -r name value; do
    [ "$name" != API-Cache-Control ] || continue
    actual="$(header "$page" "$name")"
    [ "$actual" = "$value" ] || fail "$name on $page: got [$actual], expected [$value]"
  done <<<"$expected"
done
ok "security headers match test_headers.py on the app, the API and a 404"

for page in health me; do
  [ "$(header "$page" Cache-Control)" = "$api_cache" ] || fail "API Cache-Control on $page"
done
ok "API answers are Cache-Control: $api_cache"

[ "$(header root Cache-Control)" = no-cache ] || fail "/ is not no-cache"
ok "/ is no-cache"

code="$(fetch sw /sw.js)"
[ "$code" = 200 ] || fail "/sw.js returned $code"
[[ "$(header sw Content-Type)" == text/javascript* || "$(header sw Content-Type)" == application/javascript* ]] ||
  fail "/sw.js Content-Type: $(header sw Content-Type)"
[ "$(header sw Cache-Control)" = no-cache ] || fail "/sw.js is not no-cache"
ok "/sw.js is served as JavaScript, no-cache"

code="$(fetch manifest /manifest.webmanifest)"
[ "$code" = 200 ] || fail "/manifest.webmanifest returned $code"
grep -q '"start_url"' "$work/manifest.b" || fail "/manifest.webmanifest is not the manifest"
ok "/manifest.webmanifest is served"

asset="$(grep -oE 'src="/assets/[^"]+\.js"' "$work/root.b" | head -n1 | sed -E 's/^src="//; s/"$//')"
[ -n "$asset" ] || fail "/ references no /assets/*.js"
code="$(fetch asset "$asset")"
[ "$code" = 200 ] || fail "$asset returned $code"
[[ "$(header asset Cache-Control)" == *immutable* ]] || fail "$asset is not immutable"
ok "$asset is immutable"

code="$(fetch missing_asset /assets/does-not-exist.js)"
[ "$code" = 404 ] || fail "a missing asset returned $code, expected 404"
if [[ "$(header missing_asset Cache-Control)" == *immutable* ]]; then
  fail "a missing asset's 404 is marked immutable"
fi
ok "a missing /assets file is a 404, not immutable"

code="$(fetch spa /plan)"
[ "$code" = 200 ] || fail "/plan returned $code"
grep -q '<div id="root">' "$work/spa.b" || fail "/plan does not fall back to the app"
ok "client-side routes fall back to the app"
