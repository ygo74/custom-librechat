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
  build|publish|login)
    engine="${CONTAINER_ENGINE:-}"
    if [[ -z "$engine" ]]; then
      if command -v podman >/dev/null; then
        engine=podman
      else
        engine=docker
      fi
    fi
    case "$engine" in
      podman|docker) ;;
      *) echo 'CONTAINER_ENGINE must be podman or docker.' >&2; exit 1 ;;
    esac
    command -v "$engine" >/dev/null || { echo "Container engine not found: $engine" >&2; exit 1; }
    platform="${PLATFORM:-linux/amd64}"
    if [[ "$engine" == podman && "$platform" == *,* ]]; then
      echo 'The Podman script supports one platform at a time.' >&2
      exit 1
    fi
    if [[ "$action" != build ]]; then
      command -v az >/dev/null || { echo 'Azure CLI is required; sign in with az login.' >&2; exit 1; }
      if [[ "$engine" == podman ]]; then
        # Expose an Entra token without invoking Docker or putting the token in argv.
        az acr login --name "$registry" --expose-token --output tsv --query accessToken | \
          podman login "${registry}.azurecr.io" \
            --username 00000000-0000-0000-0000-000000000000 --password-stdin
      else
        az acr login --name "$registry"
      fi
    fi
    if [[ "$action" == login ]]; then
      echo "Signed in to ${registry}.azurecr.io with $engine."
      exit 0
    fi
    args=(--file Dockerfile.multi --target searchbot --platform "$platform"
      --build-arg "BUILD_COMMIT=$(git rev-parse HEAD)"
      --build-arg "BUILD_BRANCH=$(git branch --show-current)"
      --build-arg "BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      --tag "$image")
    if [[ "$engine" == podman ]]; then
      podman build "${args[@]}" .
      if [[ "$action" == publish ]]; then
        podman push "$image"
      fi
    else
      output=(--load)
      if [[ "$action" == publish ]]; then
        output=(--push)
      fi
      docker buildx build "${args[@]}" "${output[@]}" .
    fi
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
    echo 'Usage: bash utils/docker/acr.sh [build|publish|login|remote] [tag]' >&2
    exit 1
    ;;
esac
echo "Image: $image"
