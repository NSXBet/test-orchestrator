#!/bin/sh
# Usage: scripts/act.sh [act arguments...]
# Checks act and Docker, then runs act. With no arguments, it only checks.
set -eu

# act is pinned here and not in mise.toml [tools], so CI does not download it.
act_version=0.2.99

version=$(mise x "act@$act_version" -- act --version) || {
  echo "Unable to run act $act_version through mise"
  exit 1
}
host=$(docker context inspect "$(docker context show)" --format '{{ .Endpoints.docker.Host }}' 2>/dev/null) || host=
[ -n "$host" ] || { echo "Unable to resolve the active Docker context endpoint"; exit 1; }
DOCKER_HOST="$host" docker info >/dev/null 2>&1 || { echo "Docker is not running or its active context is unavailable"; exit 1; }
echo "act is installed: $version (Docker: $host)"

[ $# -gt 0 ] || exit 0
DOCKER_HOST="$host" exec mise x "act@$act_version" -- act "$@" \
  --container-architecture linux/amd64 -P ubuntu-24.04=catthehacker/ubuntu:act-24.04
