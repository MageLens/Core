#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
set -euo pipefail

# PHP 8.4 with native PCOV 2.1.4, its manifest tools and php-code-coverage 14.
docker run --rm --network none --entrypoint php \
    -v "$(cd "$(dirname "$0")/.." && pwd):/php-coverage:ro" \
    ghcr.io/magelens/php@sha256:317ff05cffb62d95d5ad81c8aa0e274372cd074c3c73ccbe3a838e3099c03291 \
    -d auto_prepend_file= -d pcov.directory=/tmp -d pcov.exclude= /php-coverage/tests/coverage.php
