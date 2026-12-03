#!/usr/bin/env bash
# Tag the exact verified manifest/index; never rebuild or drop attestations.
set -euo pipefail
: "${IMAGE:?Missing image repository}" "${DIGEST:?Missing verified digest}"
: "${VERSION:?Missing release version}" "${COMMIT:?Missing source commit}" "${STABLE:?Missing stable flag}"
[[ "$DIGEST" =~ ^sha256:[0-9a-f]{64}$ ]] || { echo 'Invalid verified image digest' >&2; exit 1; }
[[ "$STABLE" == 'true' || "$STABLE" == 'false' ]] || { echo 'Invalid stable flag' >&2; exit 1; }
tags=(--tag "$IMAGE:$VERSION" --tag "$IMAGE:sha-$COMMIT")
if [[ "$STABLE" == 'true' ]]; then
  tags+=(--tag "$IMAGE:latest")
fi
docker buildx imagetools create --prefer-index=false "${tags[@]}" "$IMAGE@$DIGEST"
