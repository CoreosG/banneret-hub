#!/usr/bin/env bash
set -euo pipefail

tag="$(cat scripts/banneret/UPSTREAM_TAG)"
git fetch --no-tags --depth=1 https://github.com/pingdotgg/t3code.git "+refs/tags/$tag:refs/upstream-tags/$tag"
budget_log="$(mktemp)"
trap 'rm -f "$budget_log"' EXIT
if ! node scripts/banneret/hook-budget.mjs --by-file 2>&1 | tee "$budget_log"; then
  if grep -q '^Hook budget ceiling exceeded:' "$budget_log"; then
    echo 'over-budget=true' >> "$GITHUB_OUTPUT"
  fi
  exit 1
fi
