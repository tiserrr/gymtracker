#!/usr/bin/env bash
# Runs on the production server as `deploy`, started by the CI deploy job:
#   printf '%s\n' "$GITHUB_TOKEN" | ssh deploy@<server> bash /opt/gymtracker/remote-deploy.sh <sha>
# The GHCR token arrives on stdin only, never on a command line. GymTracker's edge site file
# arrives as /opt/edge/sites/gymtracker.caddy.new.
#
# This script writes only to /opt/gymtracker and /opt/edge/sites/gymtracker.caddy(.bak). It never
# touches another app's directory, site file or images, nor the edge's own compose file or Caddyfile.
#
# /opt/gymtracker/image.env names the last release that started healthy. A new release runs from
# image.env.new and replaces image.env only once `up --wait` succeeded, so a failed deploy leaves
# the last good release recorded (for `up -d`, backups and the image cleanup). That release is
# then started again, from its own images and docker-compose.good.yml, the stack file it ran with.
# The deploy has failed all the same: this script ends with an error.
#
# Tests (deploy/tests/test_remote_deploy.sh) source it with REMOTE_DEPLOY_SOURCE_ONLY=1, which
# defines the functions and returns before doing anything.
set -euo pipefail

app_dir=/opt/gymtracker
edge_dir=/opt/edge
site=gymtracker.caddy

# Our images only: other apps' images and base images are never removed. Both our images carry
# this label (deploy/*.Dockerfile), which scopes the dangling-image prune.
image_repos=(ghcr.io/tiserrr/gymtracker-api ghcr.io/tiserrr/gymtracker-web)
image_label=org.opencontainers.image.source=https://github.com/tiserrr/gymtracker

die() {
  echo "$*" >&2
  exit 1
}

# --- Edge Caddy ----------------------------------------------------------------------------

edge_compose() { docker compose -f "$edge_dir/docker-compose.yml" "$@"; }
edge_container() { edge_compose ps -q caddy 2>/dev/null; }
edge_exec() { edge_compose exec -T caddy "$@"; }

# The edge Caddy's address on the shared `edge` network. Our web container trusts forwarded
# client addresses from this address only (Caddyfile `trusted_proxies`).
edge_proxy_ip() {
  local id
  id="$(edge_container)"
  [ -n "$id" ] || return 1
  docker inspect -f '{{with index .NetworkSettings.Networks "edge"}}{{.IPAddress}}{{end}}' "$id"
}

# Writes /opt/gymtracker/edge.env (read by compose with --env-file) before the stack starts.
write_edge_env() {
  local ip
  ip="$(edge_proxy_ip)" || ip=""
  [[ "$ip" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] ||
    die "could not read the edge Caddy's address on network edge (got '$ip')"
  printf 'EDGE_PROXY_IP=%s\n' "$ip" >"$app_dir/edge.env.new"
  mv "$app_dir/edge.env.new" "$app_dir/edge.env"
}

# Swaps in the new gymtracker.caddy, validates and reloads the running edge. On any failure it
# restores the previous file (or removes a first one that never validated), reloads, and
# returns non-zero, so the next reload by another app does not trip over our file.
update_edge_site() {
  local sites="$edge_dir/sites" cfg=/etc/caddy/Caddyfile had_old=0
  [ -f "$sites/$site.new" ] || { echo "missing $sites/$site.new" >&2; return 1; }
  if [ -f "$sites/$site" ]; then
    cp -p "$sites/$site" "$sites/$site.bak"
    had_old=1
  fi
  mv "$sites/$site.new" "$sites/$site"
  if edge_exec caddy validate --config "$cfg" && edge_exec caddy reload --config "$cfg"; then
    rm -f "$sites/$site.bak"
    return 0
  fi
  echo "edge validate/reload failed; restoring the previous $site" >&2
  if [ "$had_old" = 1 ]; then
    mv "$sites/$site.bak" "$sites/$site"
  else
    rm -f "$sites/$site"
  fi
  edge_exec caddy reload --config "$cfg" || true
  return 1
}

# --- Images --------------------------------------------------------------------------------

list_images() { docker image ls --format '{{.Repository}}:{{.Tag}}'; }

# Removes our api/web images except the current and the previous release (kept for rollback).
cleanup_old_images() {
  local keep_current="$1" keep_previous="$2" ref repo tag ours known
  while IFS= read -r ref; do
    [ -n "$ref" ] || continue
    repo="${ref%:*}"
    tag="${ref##*:}"
    ours=0
    for known in "${image_repos[@]}"; do
      [ "$repo" = "$known" ] && ours=1
    done
    [ "$ours" = 1 ] || continue
    if [ "$tag" != "$keep_current" ] && [ "$tag" != "$keep_previous" ]; then
      docker image rm "$ref" >/dev/null || true
    fi
  done < <(list_images)
}

# --- The last good release -----------------------------------------------------------------

# The API's own start, but without `alembic upgrade head`. The failed release may have migrated the
# database, and an older release stops at a migration it does not know. Nothing is ever migrated
# backwards: the older release runs on the newer schema (deploy/README.md, Migrations).
start_without_migrating='alembic() { :; }; . /usr/local/bin/api-entrypoint'

# Whole or not at all: a full disk must not cut a stack file short.
copy_whole() { cp "$1" "$2.new" && mv "$2.new" "$2"; }

restore_good_stack_file() {
  # Missing only until the first release that this version of the script deployed.
  [ ! -f docker-compose.good.yml ] || copy_whole docker-compose.good.yml docker-compose.yml
}

# However the script ends: the stack file on the server is that of the release that runs, so that a
# later `up -d` by hand starts the two together. After a good deploy that is the new one.
leave_tidy() {
  rm -f image.env.new
  restore_good_stack_file
  docker logout ghcr.io >/dev/null 2>&1 || true
}

# Starts the release that image.env names again. Returns non-zero if it is not healthy either.
bring_back_good_release() {
  # Its containers go now, and their logs with them. Only for the server's own users: the output of
  # this script is public (GitHub Actions).
  (umask 077 && rm -f failed-release.log && docker compose --env-file .env --env-file image.env.new \
    --env-file edge.env -f docker-compose.yml logs --no-color --tail 200 api >failed-release.log 2>&1) || true
  restore_good_stack_file
  printf 'services:\n  api:\n    entrypoint: ["sh", "-c", "%s"]\n' "$start_without_migrating" \
    >docker-compose.back.yml
  docker compose --env-file .env --env-file image.env --env-file edge.env \
    -f docker-compose.yml -f docker-compose.back.yml up -d --no-build --remove-orphans --wait
}

# --- Deploy --------------------------------------------------------------------------------

main() {
  local sha="${1:-}" previous_sha=""
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || die "refusing: not a full commit SHA: '$sha'"
  [ -f "$app_dir/.env" ] || die "missing $app_dir/.env (see deploy/README.md, first setup)"
  cd "$app_dir"
  trap leave_tidy EXIT
  [ -n "$(edge_container)" ] || die "the edge Caddy is not running in $edge_dir"
  [ -f "$edge_dir/sites/$site.new" ] || die "missing $edge_dir/sites/$site.new"

  docker login ghcr.io -u github --password-stdin >/dev/null
  if [ -f image.env ]; then
    previous_sha="$(sed -n 's/^IMAGE_TAG=//p' image.env | head -n1)"
  fi
  printf 'IMAGE_TAG=%s\n' "$sha" >image.env.new
  write_edge_env

  local compose=(docker compose --env-file .env --env-file image.env.new --env-file edge.env
    -f docker-compose.yml)
  "${compose[@]}" pull --quiet ||
    die "release $sha could not be pulled; ${previous_sha:-no release} is left as it was"
  if ! "${compose[@]}" up -d --no-build --remove-orphans --wait; then
    [ -n "$previous_sha" ] ||
      die "release $sha did not start healthy, and there is no earlier release to bring back"
    echo "release $sha did not start healthy; bringing $previous_sha back" >&2
    local back=0
    bring_back_good_release || back=1
    [ "$back" = 0 ] ||
      die "THE APP IS DOWN: $previous_sha did not start healthy either (deploy/README.md, Rollback)"
    die "release $sha failed; $previous_sha is running again (why: $app_dir/failed-release.log)"
  fi
  mv image.env.new image.env
  copy_whole docker-compose.yml docker-compose.good.yml
  rm -f docker-compose.back.yml failed-release.log

  update_edge_site

  # Our dangling images, then every older GymTracker release except the one just replaced.
  docker image prune -f --filter "label=$image_label" >/dev/null
  cleanup_old_images "$sha" "${previous_sha:-$sha}"
}

[ -z "${REMOTE_DEPLOY_SOURCE_ONLY:-}" ] || return 0
main "$@"
