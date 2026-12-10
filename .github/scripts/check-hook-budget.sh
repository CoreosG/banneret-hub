#!/usr/bin/env bash
set -euo pipefail

if tag="$(cat scripts/banneret/UPSTREAM_TAG)" && [[ -n "$tag" ]]; then
  git fetch --no-tags --depth=1 https://github.com/pingdotgg/t3code.git "+refs/tags/$tag:refs/upstream-tags/$tag" ||
    echo 'Could not fetch the upstream tag for the patch report.' >&2
fi
node scripts/banneret/hook-budget.mjs --by-file || echo 'Could not run the upstream patch report.' >&2
