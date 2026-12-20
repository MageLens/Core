#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

set -euo pipefail
# A host check may supply a private installation directory instead of the system path.
destination=${1:-/opt/google/chrome}
[[ "$CHROME_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ ! -e "$destination" ]] || { echo "Chrome destination already exists: $destination" >&2; exit 1; }
case "$(dpkg --print-architecture)" in
    amd64) platform=linux64; checksum=$CHROME_LINUX_X64_SHA256 ;;
    arm64) platform=linux-arm64; checksum=$CHROME_LINUX_ARM64_SHA256 ;;
    *) echo 'Chrome for Testing requires an amd64 or arm64 Linux image.' >&2; exit 1 ;;
esac
[[ "$checksum" =~ ^[0-9a-f]{64}$ ]]
mkdir -p "$(dirname "$destination")"
work=$(mktemp -d "$destination.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
archive="$work/chrome.zip"
curl --fail --location --max-time 300 \
    "https://storage.googleapis.com/chrome-for-testing-public/$CHROME_VERSION/$platform/chrome-$platform.zip" \
    -o "$archive"
printf '%s  %s\n' "$checksum" "$archive" | sha256sum --check
unzip -q "$archive" -d "$work"
chmod -R a+rX "$work/chrome-$platform"
actual_version=$("$work/chrome-$platform/chrome" --version)
[[ "$actual_version" =~ ^Google\ Chrome\ for\ Testing\ ([0-9]+\.[0-9]+\.[0-9]+\.[0-9]+)[[:space:]]*$ ]]
[[ "${BASH_REMATCH[1]}" == "$CHROME_VERSION" ]]
mv "$work/chrome-$platform" "$destination"
if [[ $# == 0 ]]; then ln -s "$destination/chrome" /usr/local/bin/chrome; fi
