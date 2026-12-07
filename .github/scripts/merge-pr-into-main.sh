#!/usr/bin/env bash
set -euo pipefail

head="$(git rev-parse HEAD)"
git fetch --no-tags origin '+refs/heads/main:refs/remotes/origin/main'
git switch --detach refs/remotes/origin/main
git -c user.name='CI' -c user.email='ci@example.test' -c commit.gpgSign=false \
  merge --no-ff --no-edit "$head"
