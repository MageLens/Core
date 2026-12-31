<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

namespace MageLens\Core\PhpCoverage\V1;

/** Test contract assertions must run even when zend.assertions is disabled. */
function assertContract(bool $condition, string $message): void
{
    if (!$condition) throw new \RuntimeException($message);
}
