#!/bin/sh
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
set -eu

out=${1:?Supply a report directory}
shift
tools=$(dirname "$0")
php=${PHP_BIN:-php}
build=0
if [ "${1:-}" = --build-stage ]; then
    build=1
    shift
fi
if [ "$#" -eq 0 ]; then set -- composer; fi

# Some images provide their own extension packages. Exercise the loaded
# module and record reader together before installing the reporting tools.
if [ -n "${PCOV_TOOLS:-}" ]; then
    probe=$(mktemp -d)
    trap 'rm -r "$probe"' EXIT
    printf '<?php return 1;\n' > "$probe/source.php"
    "$php" -d pcov.enabled=1 -d "pcov.directory=$probe" -r '
        require $argv[2] . "/pcov_record_loader.php";
        $source = "$argv[1]/source.php";
        $record = "$argv[1]/probe.pcov";
        pcov\start();
        require $source;
        pcov\stop();
        if (pcov\export($record, null, str_repeat("0", 64)) === false
            || (pcov_record_load($record)["records"][$source][1] ?? 0) !== 1) {
            throw new RuntimeException("PCOV could not round-trip an executed line on PHP " . PHP_VERSION);
        }' "$probe" "$PCOV_TOOLS"
fi

mkdir -p "$out"
cp "$tools/composer.json" "$tools/composer.lock" "$out/"
export COMPOSER_ALLOW_SUPERUSER=1
set -- "$@" --working-dir="$out" --no-plugins --no-scripts --no-interaction
"$@" validate --strict --no-check-publish --no-check-all
set -- "$@" install --no-dev --prefer-dist --no-progress
if [ "$build" = 1 ]; then
    # The target image must run verify.php with its own extension loaded.
    "$@" --ignore-platform-req=ext-pcov
else
    "$@"
    "$php" "$tools/verify.php" "$out/vendor/autoload.php"
fi
