<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

namespace MageLens\Core\PhpCoverage\V1;

use RuntimeException;

require_once __DIR__ . '/index.php';

/** Test only. Use disposable directories. Return the final closed run ID. */
function assertCollectionLifecycle(string $directory, string $stateDirectory): string
{
    $check = static function (bool $ok, string $message): void {
        if (!$ok) throw new RuntimeException($message);
    };
    $collection = new Collection($directory, $stateDirectory);
    $run = str_repeat('a', 32);
    $next = str_repeat('b', 32);
    file_put_contents("$directory/run.json", json_encode(['id' => $run]));
    file_put_contents("$directory/collector.json", '{}');
    $collection->start();
    $check(file_get_contents("$directory/.active-run") === $run, 'Collection did not start');
    foreach ([null, [], '', "$run\n", $next] as $token) {
        $check($collection->acquire($token) === null, 'Accepted missing, malformed or stale token');
    }

    $held = $collection->acquire($run);
    $check(is_resource($held), 'Active request refused');
    $other = $collection->acquire($run);
    $check(is_resource($other), 'Concurrent requests must share a lock');
    fclose($other);
    $probe = fopen("$stateDirectory/collection.lock", 'c+');
    $check(!flock($probe, LOCK_EX | LOCK_NB), 'Reporting could race an export');

    // The lock must survive a request but not leak into a background command.
    $exec = proc_open([PHP_BINARY, '-r', 'echo "ready\n"; flush(); fgets(STDIN);'], [
        0 => ['pipe', 'r'], 1 => ['pipe', 'w'],
    ], $pipes);
    $check(fgets($pipes[1]) === "ready\n", 'Background process did not exec');
    fclose($held);
    $check(flock($probe, LOCK_EX | LOCK_NB), 'Background process inherited the collection lock');
    fclose($probe);
    foreach ($pipes as $pipe) fclose($pipe);
    $check(proc_close($exec) === 0, 'Background process failed');

    $marker = "$directory/export-finished";
    $check(!file_exists($marker), 'Use a fresh export directory for collection tests');
    $child = proc_open([PHP_BINARY, '-r', <<<'CODE'
require $argv[1];
$lock = (new MageLens\Core\PhpCoverage\V1\Collection($argv[2], $argv[3]))->acquire($argv[4]);
if (!is_resource($lock)) exit(1);
echo "locked\n";
flush();
usleep(300000);
file_put_contents($argv[5], 'yes');
fclose($lock);
CODE, __DIR__ . '/index.php', $directory, $stateDirectory, $run, $marker], [1 => ['pipe', 'w']], $pipes);
    $check(fgets($pipes[1]) === "locked\n", 'Request did not acquire collection lock');
    $collection->stop();
    $check(is_file($marker), 'Reporting raced ahead of an active request');
    $check(!is_file("$directory/.active-run"), 'Collection remained active');
    fclose($pipes[1]);
    $check(proc_close($child) === 0, 'Request export failed');
    $collection->stop();
    $check($collection->acquire($run) === null, 'Accepted request after stop');

    file_put_contents("$directory/run.json", json_encode(['id' => $next]));
    $collection->start();
    $check(file_get_contents("$directory/.active-run") === $next, 'Next run retained the old token');
    $check($collection->acquire($run) === null, 'Accepted a request from the previous run');
    $collection->stop();
    echo "PASS: reporting waits for active requests; closing is idempotent; new runs use fresh tokens.\n";
    return $next;
}
