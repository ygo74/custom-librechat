#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$root"

action="${1:-build}"
tag="${2:-$(git rev-parse --short=12 HEAD)}"
registry="${ACR_NAME:-aksbootstrap}"
repository="${ACR_REPOSITORY:-searchbot/librechat}"
image="${registry}.azurecr.io/${repository}:${tag}"

if [[ ! "$tag" =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]]; then
  echo "Invalid Docker tag: $tag" >&2
  exit 1
fi

case "$action" in
  build|publish)
    command -v docker >/dev/null || { echo 'Docker with Buildx is required.' >&2; exit 1; }
    output=(--load)
    if [[ "$action" == publish ]]; then
      command -v az >/dev/null || { echo 'Azure CLI is required; sign in with az login.' >&2; exit 1; }
      az acr login --name "$registry"
      output=(--push)
    fi
    docker buildx build --file Dockerfile.multi --target searchbot \
      --platform "${PLATFORM:-linux/amd64}" \
      --build-arg "BUILD_COMMIT=$(git rev-parse HEAD)" \
      --build-arg "BUILD_BRANCH=$(git branch --show-current)" \
      --build-arg "BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
      --tag "$image" "${output[@]}" .
    ;;
  remote)
    command -v az >/dev/null || { echo 'Azure CLI is required; sign in with az login.' >&2; exit 1; }
    # ACR Tasks builds and publishes without a local Docker daemon.
    az acr build --registry "$registry" --image "${repository}:${tag}" \
      --file Dockerfile.multi --target searchbot --platform "${PLATFORM:-linux/amd64}" \
      --build-arg "BUILD_COMMIT=$(git rev-parse HEAD)" \
      --build-arg "BUILD_BRANCH=$(git branch --show-current)" \
      --build-arg "BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)" .
    ;;
  *)
    echo 'Usage: bash utils/docker/acr.sh [build|publish|remote] [tag]' >&2
    exit 1
    ;;
esac
echo "Image: $image"
