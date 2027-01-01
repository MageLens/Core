#!/bin/sh
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
set -eu

# For images using the official PHP layout. Distribution packages manage
# their own per-SAPI extension directories and ini files instead.
out=${1:?Supply the PCOV build directory}
ln -s "$out/tools" /opt/pcov-tools
printf 'extension=%s/pcov.so\n' "$out" > "$PHP_INI_DIR/conf.d/pcov.ini"
php -r 'if (!function_exists("pcov\\export") || extension_loaded("xdebug")) exit(1);'
