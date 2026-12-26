#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
set -euo pipefail

cd "$(dirname "$0")/.."
image=$(mktemp)
trap 'rm "$image"' EXIT
test_php() {
    docker build --iidfile "$image" "$@" -f tests/Dockerfile .
    docker run --rm --network none -v "$PWD/tests:/php-coverage/tests:ro" \
        -v "$PWD/../shared-coverage/assets:/shared-coverage/assets:ro" "$(cat "$image")"
    docker run --rm --network none -v "$PWD/tests:/php-coverage/tests:ro" "$(cat "$image")" \
        php -d memory_limit=128M -d pcov.directory=/tmp -d pcov.exclude= /php-coverage/tests/attribution.php
}

test_php
test_php --build-arg PHP_IMAGE=php:8.6-cli-bookworm@sha256:2f60422782f43c2c09507de56c8e9085aebcde8c8316b32332520383802115c4
