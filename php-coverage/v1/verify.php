<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

use Composer\InstalledVersions;

require $argv[1] ?? throw new InvalidArgumentException('Supply the report vendor/autoload.php path');
$required = json_decode(file_get_contents(__DIR__ . '/composer.json'), true, flags: JSON_THROW_ON_ERROR)['require'];
if (phpversion('pcov') !== $required['ext-pcov'] || !function_exists('pcov\\export')) {
    throw new RuntimeException('Load the MageLens PCOV build pinned by Core');
}
$package = 'phpunit/php-code-coverage';
if (InstalledVersions::getPrettyVersion($package) !== $required[$package]) {
    throw new RuntimeException('Install the php-code-coverage version locked by Core');
}
printf("PCOV %s, %s %s\n", phpversion('pcov'), $package, InstalledVersions::getPrettyVersion($package));
