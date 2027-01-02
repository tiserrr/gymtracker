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
# `if`, `&&` and `||`, so a test cannot simply write `main ... || fail`. Newer versions of bash
# ignore it in a `$(...)` there too: take the status on a line of its own, then compare it.
exit_status() {
  (set -e; "$@") >/dev/null 2>&1
  echo $?
}

# A fake server: /opt/gymtracker and /opt/edge under the test's temporary directory, and a
# `docker` that logs every call to $calls. EDGE_IP is what `docker inspect` reports for the
# edge Caddy; VALIDATE_FAIL=1 makes `caddy validate` fail, PULL_FAIL=1 the pull, UP_FAIL=1 the
# start of the new release and BACK_FAIL=1 the start of the one that is brought back.
setup_fake_server() {
  tmp="$(mktemp -d)"
  calls="$tmp/docker-calls.log"
  : >"$calls"
  mkdir -p "$tmp/opt/gymtracker" "$tmp/opt/edge/sites"
  printf 'GT_SECRET_KEY=x\n' >"$tmp/opt/gymtracker/.env"
  printf 'new stack\n' >"$tmp/opt/gymtracker/docker-compose.yml" # the deploy job copied it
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
EDGE_ID=edge-container-id
LOGIN_FAIL=0
VALIDATE_FAIL=0
PULL_FAIL=0
UP_FAIL=0
BACK_FAIL=0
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
      *" ps -q caddy") echo "$EDGE_ID" ;;
      "inspect "*) echo "$EDGE_IP" ;;
      *"caddy validate"*) [ "$VALIDATE_FAIL" = 0 ] ;;
      "login "*) cat >/dev/null; [ "$LOGIN_FAIL" = 0 ] ;;
      "image ls "*) printf '%s\n' "$IMAGES" ;;
      *" up "*)
        # What the stack sees when it starts: the edge address must already be written.
        echo "up saw edge.env: $(cat "$app_dir/edge.env" 2>/dev/null || echo missing)" >>"$calls"
        echo "up saw stack: $(cat "$app_dir/docker-compose.yml")" >>"$calls"
        case "$*" in
          *"--env-file image.env.new "*) [ "$UP_FAIL" = 0 ] ;;
          *) [ "$BACK_FAIL" = 0 ] ;;
        esac
        ;;
      *" pull "*) [ "$PULL_FAIL" = 0 ] ;;
      *" logs "*) echo "why it did not start" ;;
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

  status="$(exit_status update_edge_site)"
  [ "$status" != 0 ] || fail "update_edge_site succeeded although validate failed"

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

  status="$(exit_status update_edge_site)"
  [ "$status" != 0 ] || fail "update_edge_site succeeded although validate failed"

  [ ! -e "$edge_dir/sites/gymtracker.caddy" ] || fail "a site file that never validated was kept"
}

test_keeps_new_site_file_when_validate_passes() {
  setup_fake_server
  load_script

  status="$(exit_status update_edge_site)"
  [ "$status" = 0 ] || fail "update_edge_site failed"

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

  status="$(exit_status main "$sha" <<<"token")"
  [ "$status" = 0 ] || fail "main failed: $(cat "$calls")"

  [ "$(cat "$app_dir/edge.env")" = "EDGE_PROXY_IP=172.18.0.7" ] || fail "edge.env: $(cat "$app_dir/edge.env")"
  grep -q "^up saw edge.env: EDGE_PROXY_IP=172.18.0.7$" "$calls" || fail "up ran before edge.env was written"
  grep -q -- "--env-file edge.env" "$calls" || fail "compose does not read edge.env"
  [ "$(cat "$app_dir/image.env")" = "IMAGE_TAG=$sha" ] || fail "image.env not written"
}

previous="$(printf 'c%.0s' {1..40})"
newer="$(printf 'd%.0s' {1..40})"

# A server on which release $previous started healthy.
with_a_good_release() {
  setup_fake_server
  load_script
  printf 'IMAGE_TAG=%s\n' "$previous" >"$app_dir/image.env"
  printf 'old stack\n' >"$app_dir/docker-compose.good.yml"
}

# The `up` calls, in order: which image.env each was started from.
ups() { grep ' up -d' "$calls" | grep -o 'image\.env[.new]*' | tr '\n' ' '; }

test_failed_up_brings_the_last_good_release_back() {
  UP_FAIL=1
  with_a_good_release

  status="$(exit_status main "$newer" <<<"token")"
  [ "$status" != 0 ] || fail "main succeeded although up failed"

  [ "$(ups)" = "image.env.new image.env " ] || fail "started: $(ups)"
  [ "$(cat "$app_dir/image.env")" = "IMAGE_TAG=$previous" ] || fail "image.env: $(cat "$app_dir/image.env")"
  [ ! -e "$app_dir/image.env.new" ] || fail "image.env.new left behind"
  # With the stack file it ran with, and without migrating.
  [ "$(grep '^up saw stack' "$calls" | tail -1)" = "up saw stack: old stack" ] || fail "$(cat "$calls")"
  [ "$(cat "$app_dir/docker-compose.yml")" = "old stack" ] || fail "the failed release's stack file was kept"
  grep ' up -d' "$calls" | tail -1 | grep -q -- "-f docker-compose.back.yml" || fail "it would migrate again"
  # Why the new one failed can still be read, on the server only.
  [ "$(cat "$app_dir/failed-release.log")" = "why it did not start" ] || fail "no log kept"
  [ "$(find "$app_dir/failed-release.log" -perm 600)" ] || fail "the log can be read by others"
  ! grep -q "image rm\|image prune\|caddy reload\|downgrade\| down" "$calls" || fail "$(cat "$calls")"
}

test_says_when_the_last_good_release_does_not_start_either() {
  UP_FAIL=1
  BACK_FAIL=1
  with_a_good_release

  out="$( (set -e; main "$newer" <<<"token") 2>&1)" && fail "main succeeded"

  grep -q "$previous did not start healthy either" <<<"$out" || fail "said: $out"
  [ "$(cat "$app_dir/image.env")" = "IMAGE_TAG=$previous" ] || fail "image.env changed"
}

test_failed_pull_leaves_the_running_release_alone() {
  PULL_FAIL=1
  with_a_good_release

  status="$(exit_status main "$newer" <<<"token")"
  [ "$status" != 0 ] || fail "main succeeded although the pull failed"

  [ -z "$(ups)" ] || fail "containers were touched: $(ups)"
  [ "$(cat "$app_dir/docker-compose.yml")" = "old stack" ] || fail "the new stack file was kept"
  [ ! -e "$app_dir/image.env.new" ] || fail "image.env.new left behind"
}

# Each stop before the pull: the new stack file must not stay beside the release that runs.
stops_early_and_tidy() {
  status="$(exit_status main "$newer" <<<"token")"
  [ "$status" != 0 ] || fail "main succeeded: $1"
  [ -z "$(ups)" ] || fail "$1: containers were touched: $(ups)"
  [ "$(cat "$app_dir/docker-compose.yml")" = "old stack" ] || fail "$1: the new stack file was kept"
  [ ! -e "$app_dir/image.env.new" ] || fail "$1: image.env.new left behind"
  printf 'new stack\n' >"$app_dir/docker-compose.yml" # for the next one
}

test_every_early_stop_puts_the_stack_file_back() {
  with_a_good_release
  EDGE_ID="" stops_early_and_tidy "the edge is not running"
  LOGIN_FAIL=1 stops_early_and_tidy "the login failed"
  EDGE_IP="" stops_early_and_tidy "no edge address"
  rm "$edge_dir/sites/gymtracker.caddy.new"
  stops_early_and_tidy "no site file"
}

test_first_release_that_fails_has_nothing_to_go_back_to() {
  UP_FAIL=1
  setup_fake_server
  load_script

  out="$( (set -e; main "$newer" <<<"token") 2>&1)" && fail "main succeeded"

  [ "$(ups)" = "image.env.new " ] || fail "started: $(ups)"
  grep -q "no earlier release" <<<"$out" || fail "said: $out"
}

test_a_good_release_is_remembered_with_its_stack_file() {
  with_a_good_release
  touch "$app_dir/docker-compose.back.yml" "$app_dir/failed-release.log" # from a failed one

  status="$(exit_status main "$newer" <<<"token")"
  [ "$status" = 0 ] || fail "main failed: $(cat "$calls")"

  [ "$(cat "$app_dir/image.env")" = "IMAGE_TAG=$newer" ] || fail "image.env: $(cat "$app_dir/image.env")"
  [ "$(cat "$app_dir/docker-compose.good.yml")" = "new stack" ] || fail "its stack file was not kept"
  [ ! -e "$app_dir/docker-compose.back.yml" ] || fail "docker-compose.back.yml left behind"
  [ ! -e "$app_dir/failed-release.log" ] || fail "failed-release.log left behind"
}

# The real entrypoint, as the release that is brought back runs it: the database may be at a
# migration this release does not know, where `alembic upgrade head` fails.
test_a_release_brought_back_starts_without_migrating() {
  setup_fake_server
  load_script
  mkdir "$tmp/bin"
  printf '#!/bin/sh\necho migrated; exit 1\n' >"$tmp/bin/alembic"
  # shellcheck disable=SC2016 # `$1` is for the stub
  printf '#!/bin/sh\necho "serving $1"\n' >"$tmp/bin/uvicorn"
  chmod +x "$tmp/bin/alembic" "$tmp/bin/uvicorn"
  command="${start_without_migrating/\/usr\/local\/bin\/api-entrypoint/$here/../api-entrypoint.sh}"

  out="$(PATH="$tmp/bin:$PATH" GT_TRUSTED_PROXY_CIDR=x sh -c "$command" 2>&1)" || fail "did not start: $out"

  [ "$out" = "serving gymtracker.main:create_app" ] || fail "ran: $out"
}

test_prunes_only_our_dangling_images() {
  setup_fake_server
  load_script
  sha="$(printf 'e%.0s' {1..40})"

  status="$(exit_status main "$sha" <<<"token")"
  [ "$status" = 0 ] || fail "main failed: $(cat "$calls")"

  prune="$(grep "image prune" "$calls")"
  [ "$prune" = "docker image prune -f --filter label=org.opencontainers.image.source=https://github.com/tiserrr/gymtracker" ] ||
    fail "unscoped prune: $prune"
}

test_refuses_to_deploy_when_edge_address_is_not_an_ip() {
  EDGE_IP=""
  setup_fake_server
  load_script
  sha="$(printf 'b%.0s' {1..40})"

  status="$(exit_status main "$sha" <<<"token")"
  [ "$status" != 0 ] || fail "main succeeded without an edge address"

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
