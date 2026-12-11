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
# the last good release recorded (for `up -d`, backups and the image cleanup).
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

# --- Deploy --------------------------------------------------------------------------------

main() {
  local sha="${1:-}" previous_sha=""
  [[ "$sha" =~ ^[0-9a-f]{40}$ ]] || die "refusing: not a full commit SHA: '$sha'"
  [ -f "$app_dir/.env" ] || die "missing $app_dir/.env (see deploy/README.md, first setup)"
  [ -n "$(edge_container)" ] || die "the edge Caddy is not running in $edge_dir"
  [ -f "$edge_dir/sites/$site.new" ] || die "missing $edge_dir/sites/$site.new"

  docker login ghcr.io -u github --password-stdin >/dev/null
  trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT

  cd "$app_dir"
  if [ -f image.env ]; then
    previous_sha="$(sed -n 's/^IMAGE_TAG=//p' image.env | head -n1)"
  fi
  printf 'IMAGE_TAG=%s\n' "$sha" >image.env.new
  write_edge_env

  local compose=(docker compose --env-file .env --env-file image.env.new --env-file edge.env
    -f docker-compose.yml)
  if ! "${compose[@]}" pull --quiet || ! "${compose[@]}" up -d --no-build --remove-orphans --wait; then
    rm -f image.env.new
    die "release $sha did not start healthy; image.env still names ${previous_sha:-no release}"
  fi
  mv image.env.new image.env

  update_edge_site

  # Our dangling images, then every older GymTracker release except the one just replaced.
  docker image prune -f --filter "label=$image_label" >/dev/null
  cleanup_old_images "$sha" "${previous_sha:-$sha}"
}

[ -z "${REMOTE_DEPLOY_SOURCE_ONLY:-}" ] || return 0
main "$@"
