#!/usr/bin/env bash
# attach-release.sh <tag> <file>...: attaches the files to the GitHub release for the tag, making the release first
# if no job has yet (the desktop jobs run side by side, so a second "create" may lose the race; that's fine).
set -euo pipefail
tag="$1"; shift
if ! gh release view "$tag" >/dev/null 2>&1; then
  gh release create "$tag" --title "fnloom ${tag#v}" --notes "fnloom ${tag#v}: the npm package (npm install -g fnloom) and the desktop app." --verify-tag \
    || gh release view "$tag" >/dev/null
fi
gh release upload "$tag" "$@" --clobber
