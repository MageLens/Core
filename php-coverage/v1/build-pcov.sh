#!/bin/sh
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
set -eu

# Build against the target PHP ABI. The adapter chooses where to load the module.
out=${1:?Supply an output directory}
mkdir -p "$out"
out=$(cd "$out" && pwd)
manifest=$(dirname "$0")/composer.json
php=${PHP_BIN:-php}
version=$("$php" -r 'echo json_decode(file_get_contents($argv[1]), true, flags: JSON_THROW_ON_ERROR)["require"]["ext-pcov"];' "$manifest")
digest=$("$php" -r 'echo json_decode(file_get_contents($argv[1]), true, flags: JSON_THROW_ON_ERROR)["extra"]["pcov-source-sha256"];' "$manifest")

work=$(mktemp -d)
trap 'rm -r "$work"' EXIT
cd "$work"
curl -fsSL --retry 4 --connect-timeout 20 --max-time 120 \
    "https://codeload.github.com/MageLens/PCOV/tar.gz/refs/tags/v$version" -o pcov.tgz
echo "$digest  pcov.tgz" | sha256sum -c -
tar xzf pcov.tgz --strip-components=1
"${PHPIZE:-phpize}"
./configure --enable-pcov --with-php-config="${PHP_CONFIG:-php-config}"
make -j2
"$php" -n -d "extension=$work/modules/pcov.so" -r '
    if (phpversion("pcov") !== $argv[1] || !function_exists("pcov\\export")) {
        throw new RuntimeException("Unexpected PCOV build");
    }' "$version"
cp modules/pcov.so LICENSE "$out/"
cp -R tools "$out/"
