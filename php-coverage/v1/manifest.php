<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

namespace MageLens\Core\PhpCoverage\V1;

use FilesystemIterator;
use RecursiveDirectoryIterator;
use RecursiveIteratorIterator;
use RuntimeException;

function applicationFiles(string $directory): array
{
    $files = [];
    if (is_dir($directory)) {
        foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($directory, FilesystemIterator::SKIP_DOTS)) as $file) {
            if ($file->isFile()) $files[] = $file->getRealPath();
        }
    }
    sort($files, SORT_STRING);
    return $files;
}

function inventoryDigest(array $files): string
{
    return hash('sha256', json_encode(pcov_manifest_source_inventory($files), JSON_THROW_ON_ERROR));
}

/** Fingerprint the common runtime inputs and adapter-defined file groups. */
function deploymentIdentity(string $root, array $scope, array $sources, array $inventories, array $attributes = []): array
{
    $inventories['coverage_config'] = [
        ...$inventories['coverage_config'], __FILE__, __DIR__ . '/data.php', __DIR__ . '/collection.php', __DIR__ . '/records.php',
    ];
    $deployment = [
        'application_revision' => hash_file('sha256', "$root/composer.json"),
        'dependency_lock' => hash_file('sha256', "$root/composer.lock"),
        'source_tree' => inventoryDigest($sources),
    ];
    return [
        'scope' => pcov_manifest_source_inventory($scope),
        'identity' => pcov_manifest_environment_identity(
            $deployment + array_map(inventoryDigest(...), $inventories) + $attributes
        ),
    ];
}

function prepareManifest(array $state, string $directory = '/coverage', string $stateDirectory = '/pcov-state'): void
{
    $id = $state['identity']['id'];
    $base = "$stateDirectory/$id";
    $pointer = $base . '.current';
    $manifest = is_file($pointer) ? trim(file_get_contents($pointer)) : $base . '.pcov';
    // Keep invalid generations readable for old records and publish a new path next time.
    if (is_file($manifest . '.invalid')) $manifest = $base . '-' . bin2hex(random_bytes(8)) . '.pcov';
    $state['manifestTarget'] = $manifest;
    $state['manifestPointer'] = $pointer;
    $state['manifest'] = is_file($manifest) ? $manifest : null;
    if ($state['manifest']) verifyManifest($manifest, $id, $state['scope']);
    $json = json_encode($state, JSON_PRETTY_PRINT | JSON_THROW_ON_ERROR);
    if (file_put_contents("$directory/collector.json", $json) !== strlen($json)) {
        throw new RuntimeException('Cannot write PHP collector configuration');
    }
    echo $state['manifest'] ? "Reusing immutable PCOV manifest $manifest\n" : "Full discovery: this run will publish $manifest\n";
}

function publishManifest(array $state, array $result): void
{
    if ($state['manifest'] !== null) return;
    $files = array_keys($result['merged']);
    sort($files, SORT_STRING);
    // Keep unvisited files in the report, but never reuse an incomplete discovery.
    if ($files !== array_keys($state['scope'])) return;
    $manifest = $state['manifestTarget'];
    $id = $state['identity']['id'];
    pcov_manifest_bootstrap($manifest, $id, array_values($result['paths']));
    verifyManifest($manifest, $id, $state['scope']);
    pcov_atomic_publish($state['manifestPointer'], $manifest);
}
