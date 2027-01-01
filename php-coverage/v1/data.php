<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

namespace MageLens\Core\PhpCoverage\V1;

/** Decode a complete evidence file. Its schema and run identity belong to the caller. */
function readJson(string $file, string $missing = 'Cannot read JSON evidence'): mixed
{
    $json = @file_get_contents($file);
    if ($json === false) throw new \RuntimeException($missing);
    return json_decode($json, true, flags: JSON_THROW_ON_ERROR);
}
