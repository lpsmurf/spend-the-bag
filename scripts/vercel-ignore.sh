#!/usr/bin/env bash
# Vercel ignoreCommand: exit 0 skips the build, exit 1 builds.
# Runs from the app's root directory; rebuilds when the app or shared core changed.
[ -n "$VERCEL_GIT_PREVIOUS_SHA" ] && git cat-file -e "$VERCEL_GIT_PREVIOUS_SHA^{commit}" || exit 1
git diff --quiet "$VERCEL_GIT_PREVIOUS_SHA" HEAD -- . ../../packages/core ../../tsconfig.base.json \
  ../../pnpm-workspace.yaml ../../pnpm-lock.yaml ../../package.json || exit 1
