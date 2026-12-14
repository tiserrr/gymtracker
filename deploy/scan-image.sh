#!/usr/bin/env bash
# Vulnerability scan of a built image: fails on HIGH or CRITICAL findings that have a fix.
# Used by CI's `docker` job and the weekly scan, and locally the same way:
#
#   bash deploy/scan-image.sh ghcr.io/tiserrr/gymtracker-api:local
#
# Trivy runs from its official image (pinned by digest) against the local Docker daemon, so the
# image must be built or pulled first. Reviewed exceptions: .trivyignore.yaml (each expires).
set -euo pipefail

image="${1:?usage: scan-image.sh <image>}"
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
trivy=aquasec/trivy:0.77.0@sha256:6c905f47039ccead7e05e9c452b9a880e02d5a410d7eb6b70fa71fd9f7f54a36

docker run --rm \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  -v "$root/.trivyignore.yaml:/work/.trivyignore.yaml:ro" \
  -v trivy-cache:/root/.cache/trivy \
  "$trivy" image --quiet --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 \
  --ignorefile /work/.trivyignore.yaml "$image"
