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

/** Fail this run while allowing the application request to continue. */
final class CollectionUnavailable extends RuntimeException {}

function requireNativeExport(): void
{
    if (!function_exists('pcov\\export')) {
        throw new CollectionUnavailable('VitaliyBoyko PCOV native export is unavailable');
    }
}

function requestToken(): mixed
{
    return $_SERVER['HTTP_X_APPLICATION_COVERAGE'] ?? $_COOKIE['application_coverage'] ?? null;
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

    public function command(string $action): void
    {
        match ($action) {
            'start' => $this->start(),
            'stop' => $this->stop(),
            default => throw new RuntimeException('Usage: collection.php start|stop'),
        };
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

    /**
     * Start adapter instrumentation only after acquiring the active run. Its
     * shutdown callback returns metadata and may write additional sidecars.
     */
    public function collect(mixed $token, callable $start, ?string $commandId = null): void
    {
        if ($commandId !== null && !validId($commandId)) throw new RuntimeException('Invalid CLI record identifier');
        $lock = $this->acquire($token);
        if ($lock === null) return;
        $id = $commandId ?? bin2hex(random_bytes(16));
        $record = "$this->directory/raw/php/$token/$id";
        try {
            requireNativeExport();
            $state = json_decode(file_get_contents("$this->directory/collector.json"), true, flags: JSON_THROW_ON_ERROR);
            $finish = $start($token, $id);
            $initialPid = getmypid();
            \pcov\start();
        } catch (\Throwable $error) {
            file_put_contents($record . '.error', $error->getMessage());
            fclose($lock);
            if (!$error instanceof CollectionUnavailable) throw $error;
            return;
        }
        // Keep the shared lock until the worker has finished every write.
        register_shutdown_function(static function () use ($lock, $token, $commandId, $initialPid, $record, $state, $finish): void {
            if ($commandId !== null && getmypid() !== $initialPid) $record .= '.' . getmypid();
            try {
                \pcov\stop();
                $metadata = $finish($record);
                $origin = $commandId === null ? [
                    'uri' => $_SERVER['REQUEST_URI'],
                    'method' => $_SERVER['REQUEST_METHOD'],
                    'status' => http_response_code(),
                ] : ['commandId' => $commandId];
                exportRecord($record, $token, $state, $origin + $metadata);
            } catch (\Throwable $error) {
                file_put_contents($record . '.error', $error->getMessage());
                error_log('Application coverage: ' . $error->getMessage());
            } finally {
                fclose($lock);
            }
        });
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
