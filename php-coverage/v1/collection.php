<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

namespace MageLens\Core\PhpCoverage\V1;

use RuntimeException;

function validId(mixed $id): bool
{
    return is_string($id) && preg_match('/^[a-f0-9]{32}$/D', $id) === 1;
}

final class Collection
{
    public function __construct(
        private readonly string $directory = '/coverage',
        private readonly string $stateDirectory = '/pcov-state',
    ) {}

    /** @return resource */
    private function lock(int $mode)
    {
        // Close on exec so background commands cannot hold a request open.
        $lock = fopen($this->stateDirectory . '/collection.lock', 'c+e');
        if (!$lock) throw new RuntimeException('Cannot open the coverage collection lock');
        $deadline = hrtime(true) + 60_000_000_000;
        do {
            if (flock($lock, $mode | LOCK_NB)) return $lock;
            usleep(50000);
        } while (hrtime(true) < $deadline);
        fclose($lock);
        throw new RuntimeException('Timed out waiting for active coverage requests to finish');
    }

    public function start(): void
    {
        $lock = $this->lock(LOCK_EX);
        try {
            $run = json_decode(file_get_contents($this->directory . '/run.json'), true, flags: JSON_THROW_ON_ERROR);
            if (!validId($run['id'] ?? null) || !is_file($this->directory . '/collector.json')) {
                throw new RuntimeException('Prepare the run and PHP collector before starting collection');
            }
            if (file_put_contents($this->directory . '/.active-run', $run['id']) !== 32) {
                throw new RuntimeException('Cannot start coverage collection');
            }
        } finally {
            fclose($lock);
        }
    }

    /** @return resource|null Keep the lock until the request has finished exporting. */
    public function acquire(mixed $token)
    {
        if (!validId($token)) return null;
        $lock = $this->lock(LOCK_SH);
        $active = @file_get_contents($this->directory . '/.active-run');
        if ($active !== false && hash_equals($active, $token)) return $lock;
        fclose($lock);
        return null;
    }

    public function stop(): void
    {
        $lock = $this->lock(LOCK_EX);
        try {
            $active = $this->directory . '/.active-run';
            clearstatcache(true, $active);
            if (is_file($active) && !unlink($active)) {
                throw new RuntimeException('Cannot stop coverage collection');
            }
        } finally {
            fclose($lock);
        }
    }
}
