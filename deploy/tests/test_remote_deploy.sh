#!/usr/bin/env bash
# Tests for deploy/remote-deploy.sh, in the style of bats but with no dependency: each
# `test_*` function runs in its own subshell and temporary directory, with `docker` replaced by
# a stub that records its calls. The script is sourced with REMOTE_DEPLOY_SOURCE_ONLY=1, which
# defines its functions and returns before doing anything.
#
#   bash deploy/tests/test_remote_deploy.sh
set -uo pipefail
# shellcheck source-path=SCRIPTDIR

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/../remote-deploy.sh"

fail() {
  echo "    $*" >&2
  exit 1
}

# The exit status of "$@" run with errexit on, as on the server. Bash ignores errexit inside
# `if`, `&&` and `||`, so a test cannot simply write `main ... || fail`.
exit_status() {
  (set -e; "$@") >/dev/null 2>&1
  echo $?
}

# A fake server: /opt/gymtracker and /opt/edge under the test's temporary directory, and a
# `docker` that logs every call to $calls. EDGE_IP is what `docker inspect` reports for the
# edge Caddy; VALIDATE_FAIL=1 makes `caddy validate` fail.
setup_fake_server() {
  tmp="$(mktemp -d)"
  calls="$tmp/docker-calls.log"
  : >"$calls"
  mkdir -p "$tmp/opt/gymtracker" "$tmp/opt/edge/sites"
  printf 'GT_SECRET_KEY=x\n' >"$tmp/opt/gymtracker/.env"
  printf 'old gymtracker site\n' >"$tmp/opt/edge/sites/gymtracker.caddy"
  printf 'new gymtracker site\n' >"$tmp/opt/edge/sites/gymtracker.caddy.new"
  printf 'other app site\n' >"$tmp/opt/edge/sites/otherapp.caddy"
  trap remove_fake_server EXIT
}

# Keeps the test's exit status (bash 3.2 would otherwise report the trap's own status).
remove_fake_server() {
  local status=$?
  rm -rf "$tmp"
  exit "$status"
}

# Defaults for the stub; a test changes them before calling setup_fake_server.
EDGE_IP=172.18.0.2
VALIDATE_FAIL=0
UP_FAIL=0
IMAGES=""

load_script() {
  [ -f "$script" ] || fail "missing $script"
  # shellcheck source=SCRIPTDIR/../remote-deploy.sh
  REMOTE_DEPLOY_SOURCE_ONLY=1 source "$script" || fail "sourcing $script failed"
  app_dir="$tmp/opt/gymtracker"
  edge_dir="$tmp/opt/edge"
  # shellcheck disable=SC2329 # called by the sourced script's functions
  docker() {
    echo "docker $*" >>"$calls"
    case "$*" in
      *" ps -q caddy") echo "edge-container-id" ;;
      "inspect "*) echo "$EDGE_IP" ;;
      *"caddy validate"*) [ "$VALIDATE_FAIL" = 0 ] ;;
      "login "*) cat >/dev/null ;;
      "image ls "*) printf '%s\n' "$IMAGES" ;;
      *" up "*)
        # What the stack sees when it starts: the edge address must already be written.
        echo "up saw edge.env: $(cat "$app_dir/edge.env" 2>/dev/null || echo missing)" >>"$calls"
        [ "$UP_FAIL" = 0 ]
        ;;
    esac
  }
}

test_refuses_non_full_sha() {
  setup_fake_server
  mkdir -p "$tmp/bin"
  printf '#!/bin/sh\necho "docker $*" >>"%s"\n' "$calls" >"$tmp/bin/docker"
  chmod +x "$tmp/bin/docker"

  out="$(PATH="$tmp/bin:$PATH" bash "$script" abc1234 <<<"token" 2>&1)" && fail "exit 0 for a short SHA"
  grep -q "not a full commit SHA" <<<"$out" || fail "unexpected message: $out"
  [ ! -s "$calls" ] || fail "docker was called: $(cat "$calls")"

  upper="$(printf 'A%.0s' {1..40})"
  PATH="$tmp/bin:$PATH" bash "$script" "$upper" <<<"token" >/dev/null 2>&1 && fail "exit 0 for an upper-case SHA"
  [ ! -s "$calls" ] || fail "docker was called: $(cat "$calls")"
}

test_restores_previous_site_file_when_validate_fails() {
  VALIDATE_FAIL=1
  setup_fake_server
  load_script

  [ "$(exit_status update_edge_site)" != 0 ] || fail "update_edge_site succeeded although validate failed"

  [ "$(cat "$edge_dir/sites/gymtracker.caddy")" = "old gymtracker site" ] || fail "site file not restored"
  [ ! -e "$edge_dir/sites/gymtracker.caddy.bak" ] || fail "backup file left behind"
  [ "$(cat "$edge_dir/sites/otherapp.caddy")" = "other app site" ] || fail "another app's site file changed"
  grep -q "caddy reload" "$calls" || fail "edge not reloaded with the restored file"
}

test_removes_new_site_file_when_validate_fails_on_first_deploy() {
  VALIDATE_FAIL=1
  setup_fake_server
  rm "$tmp/opt/edge/sites/gymtracker.caddy"
  load_script

  [ "$(exit_status update_edge_site)" != 0 ] || fail "update_edge_site succeeded although validate failed"

  [ ! -e "$edge_dir/sites/gymtracker.caddy" ] || fail "a site file that never validated was kept"
}

test_keeps_new_site_file_when_validate_passes() {
  setup_fake_server
  load_script

  [ "$(exit_status update_edge_site)" = 0 ] || fail "update_edge_site failed"

  [ "$(cat "$edge_dir/sites/gymtracker.caddy")" = "new gymtracker site" ] || fail "new site file not in place"
  [ ! -e "$edge_dir/sites/gymtracker.caddy.bak" ] || fail "backup file left behind"
}

test_never_removes_images_of_other_repos() {
  IMAGES="$(
    cat <<'LIST'
ghcr.io/tiserrr/gymtracker-api:current
ghcr.io/tiserrr/gymtracker-api:previous
ghcr.io/tiserrr/gymtracker-api:older
ghcr.io/tiserrr/gymtracker-web:current
ghcr.io/tiserrr/gymtracker-web:older
ghcr.io/tiserrr/mealplan-api:older
ghcr.io/tiserrr/mealplan-web:older
caddy:2
pgvector/pgvector:pg17
ghcr.io/someone/gymtracker-api-fork:older
LIST
  )"
  setup_fake_server
  load_script

  cleanup_old_images current previous

  removed="$(sed -n 's/^docker image rm //p' "$calls" | sort | tr '\n' ' ')"
  expected="ghcr.io/tiserrr/gymtracker-api:older ghcr.io/tiserrr/gymtracker-web:older "
  [ "$removed" = "$expected" ] || fail "removed [$removed], expected [$expected]"
}

test_writes_edge_proxy_ip_before_up() {
  EDGE_IP=172.18.0.7
  setup_fake_server
  load_script
  sha="$(printf 'a%.0s' {1..40})"

  [ "$(exit_status main "$sha" <<<"token")" = 0 ] || fail "main failed: $(cat "$calls")"

  [ "$(cat "$app_dir/edge.env")" = "EDGE_PROXY_IP=172.18.0.7" ] || fail "edge.env: $(cat "$app_dir/edge.env")"
  grep -q "^up saw edge.env: EDGE_PROXY_IP=172.18.0.7$" "$calls" || fail "up ran before edge.env was written"
  grep -q -- "--env-file edge.env" "$calls" || fail "compose does not read edge.env"
  [ "$(cat "$app_dir/image.env")" = "IMAGE_TAG=$sha" ] || fail "image.env not written"
}

test_failed_up_keeps_the_previous_release() {
  UP_FAIL=1
  setup_fake_server
  load_script
  previous="$(printf 'c%.0s' {1..40})"
  printf 'IMAGE_TAG=%s\n' "$previous" >"$app_dir/image.env"
  sha="$(printf 'd%.0s' {1..40})"

  [ "$(exit_status main "$sha" <<<"token")" != 0 ] || fail "main succeeded although up failed"

  [ "$(cat "$app_dir/image.env")" = "IMAGE_TAG=$previous" ] || fail "image.env: $(cat "$app_dir/image.env")"
  [ ! -e "$app_dir/image.env.new" ] || fail "image.env.new left behind"
  grep -q -- "--env-file image.env.new" "$calls" || fail "the new release was not started from image.env.new"
  ! grep -q "image rm\|image prune\|caddy reload" "$calls" || fail "cleanup or edge reload after a failed up"
}

test_prunes_only_our_dangling_images() {
  setup_fake_server
  load_script
  sha="$(printf 'e%.0s' {1..40})"

  [ "$(exit_status main "$sha" <<<"token")" = 0 ] || fail "main failed: $(cat "$calls")"

  prune="$(grep "image prune" "$calls")"
  [ "$prune" = "docker image prune -f --filter label=org.opencontainers.image.source=https://github.com/tiserrr/gymtracker" ] ||
    fail "unscoped prune: $prune"
}

test_refuses_to_deploy_when_edge_address_is_not_an_ip() {
  EDGE_IP=""
  setup_fake_server
  load_script
  sha="$(printf 'b%.0s' {1..40})"

  [ "$(exit_status main "$sha" <<<"token")" != 0 ] || fail "main succeeded without an edge address"

  ! grep -q " up " "$calls" || fail "the stack was started without an edge address"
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
