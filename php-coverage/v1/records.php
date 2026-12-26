<?php
/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

declare(strict_types=1);

namespace MageLens\Core\PhpCoverage\V1;

use RuntimeException;

const RECORD_VERSION = 1;

function compressRecord(string $raw): string
{
    $compressed = $raw . '.gz';
    $temporary = $compressed . '.tmp';
    $data = @file_get_contents($raw);
    $data = $data === false ? false : gzencode($data, 6);
    // A plain write reports a full disk; gzclose on a gzopen stream always returns true and would hide it.
    $written = $data !== false && @file_put_contents($temporary, $data) === strlen($data);
    if (!$written || !chmod($temporary, 0644) || !rename($temporary, $compressed) || !unlink($raw)) {
        if (is_file($temporary)) unlink($temporary);
        throw new RuntimeException('Cannot compress the PHP coverage record');
    }
    return $compressed;
}

/** @return array<string, string> record name => path for pcov_record_load */
function recordPaths(string $directory, ?string $storage): array
{
    if (!in_array($storage, [null, 'raw', 'compressed'], true)) {
        throw new RuntimeException('Unknown PHP record storage');
    }
    $compressed = $storage === 'compressed';
    if (glob("$directory/*" . ($compressed ? '.pcov' : '.pcov.gz'))) {
        throw new RuntimeException('PHP records do not match the run storage: ' . ($compressed
            ? 'compressed (a raw record remains; a request may have been interrupted during compression)' : 'raw'));
    }
    $suffix = $compressed ? '.pcov.gz' : '.pcov';
    $records = [];
    foreach (glob("$directory/*$suffix") as $path) {
        // The zlib wrapper passes plain files through unchanged. Require gzip with DEFLATE.
        if ($compressed && @file_get_contents($path, false, null, 0, 3) !== "\x1f\x8b\x08") {
            throw new RuntimeException('Invalid gzip header in PHP coverage record: ' . basename($path));
        }
        $records[basename($path, $suffix)] = ($compressed ? 'compress.zlib://' : '') . $path;
    }
    ksort($records, SORT_STRING);
    return $records;
}

/** Call after pcov\stop(), while still holding the request lock. */
function exportRecord(string $base, string $run, array $state, array $metadata): void
{
    if (!validId($run)) throw new RuntimeException('Invalid PHP coverage run');
    if (!function_exists('pcov\\export')) {
        throw new RuntimeException('VitaliyBoyko PCOV native export is unavailable');
    }
    $path = $base . '.pcov';
    $result = \pcov\export($path, $state['manifest'], $state['identity']['id'], \pcov\inclusive, array_keys($state['scope']));
    if ($result === false) throw new RuntimeException('Native PCOV export failed');
    if (($state['records'] ?? null) === 'compressed') {
        compressRecord($path);
    } elseif (!chmod($path, 0644)) {
        throw new RuntimeException('Cannot make the request record readable by the reporting container');
    }
    $json = json_encode([
        'phpCoverageVersion' => RECORD_VERSION,
        'run' => $run,
        'mode' => $result['mode'],
        'cache' => $result['cache'] ?? 'bypass',
        'reason' => $result['reason'],
        'pcov' => phpversion('pcov'),
    ] + $metadata, JSON_THROW_ON_ERROR);
    if (file_put_contents($base . '.json', $json) !== strlen($json)) {
        throw new RuntimeException('Cannot write PHP request metadata');
    }
}

function readMetadata(string $path, string $run): array
{
    $json = @file_get_contents($path);
    if ($json === false) throw new RuntimeException('Missing PHP request metadata');
    $metadata = json_decode($json, true, flags: JSON_THROW_ON_ERROR);
    // Both adapters wrote the same fields before the version was explicit.
    if (!is_array($metadata) || (array_key_exists('phpCoverageVersion', $metadata)
        && $metadata['phpCoverageVersion'] !== RECORD_VERSION)) {
        throw new RuntimeException('Unsupported PHP request metadata version');
    }
    if (($metadata['run'] ?? null) !== $run || !is_string($metadata['pcov'] ?? null) ||
        $metadata['pcov'] !== phpversion('pcov')) {
        throw new RuntimeException('Stale request or incorrect PCOV distribution');
    }
    if (isset($metadata['attempt']) && !validId($metadata['attempt'])) {
        throw new RuntimeException('Invalid PHP test attempt');
    }
    return $metadata;
}

function mergeManifest(string $manifest, string $deploymentId, array $scope, array $paths): array
{
    $base = pcov_record_load($manifest);
    if ($base['record_type'] !== PCOV_RECORD_MANIFEST || $base['environment_id'] !== $deploymentId ||
        $base['fingerprints'] !== $scope) {
        throw new RuntimeException('PCOV manifest does not match the deployment and source inventory');
    }
    unset($base);
    $result = pcov_manifest_merge($manifest, array_values($paths));
    if (!$result['coverage_complete']) {
        // Keep the immutable generation for old records, but fence it from reuse.
        pcov_atomic_publish($manifest . '.invalid', 'Native full fallback requires fresh discovery');
        throw new RuntimeException('Native full fallback detected. Rerun coverage to rebuild the manifest.');
    }
    return $result['coverage'];
}

/**
 * Read a drained run. The adapter can consume request metadata without retaining
 * platform payloads for the entire suite.
 *
 * @return array{merged: array, byAttempt: array, paths: array}
 */
function mergeRecords(string $directory, string $run, array $state, string $deploymentId,
    ?callable $onRecord = null): array
{
    if (!validId($run)) throw new RuntimeException('Invalid PHP coverage run');
    if (($state['identity']['id'] ?? null) !== $deploymentId) {
        throw new RuntimeException('Deployment changed during the suite');
    }
    $paths = recordPaths($directory, $state['records'] ?? null);
    if (!$paths || glob("$directory/*.error")) {
        throw new RuntimeException('Missing or failed PHP collection');
    }
    $scope = $state['scope'];
    $manifest = $state['manifest'];
    // Platform sidecars use additional suffixes. A request or child process
    // with metadata but no native export must not disappear from the report.
    foreach (glob("$directory/*.json") as $path) {
        $name = basename($path, '.json');
        if (preg_match('/^[^.]+(?:\.[1-9][0-9]*)?$/D', $name) && !isset($paths[$name])) {
            throw new RuntimeException('Missing native PHP request record');
        }
    }
    $merged = $byAttempt = [];
    foreach ($paths as $name => $path) {
        $metadata = readMetadata("$directory/$name.json", $run);
        $record = pcov_record_load($path);
        if ($record['php_version_id'] !== PHP_VERSION_ID || $record['environment_id'] !== $deploymentId) {
            throw new RuntimeException('Record runtime/deployment identity mismatch');
        }
        if ($manifest === null && ($record['record_type'] !== PCOV_RECORD_FULL ||
            $record['manifest_id'] !== str_repeat('0', 64))) {
            throw new RuntimeException('Expected full discovery records');
        }
        $owner = $metadata['attempt'] ?? 'unattributed';
        foreach ($record['records'] as $file => $lines) {
            // The native merger checks hit records against their manifest and
            // reports full fallbacks separately. Discovery can be partial.
            if ($manifest === null && (!isset($scope[$file]) || $record['fingerprint_status'][$file] !== 0 ||
                $record['fingerprints'][$file] !== $scope[$file])) {
                throw new RuntimeException("Changed or out-of-scope PHP source: $file");
            }
            foreach ($lines as $line => $hit) {
                if ($manifest === null) $merged[$file][$line] = max($merged[$file][$line] ?? -1, $hit);
                if ($hit > 0) $byAttempt[$owner][$file][$line] = 1;
            }
        }
        if ($onRecord !== null) $onRecord((string) $name, $metadata, $paths);
    }
    if ($manifest !== null) {
        $merged = mergeManifest($manifest, $deploymentId, $scope, $paths);
    }
    return ['merged' => $merged, 'byAttempt' => $byAttempt, 'paths' => $paths];
}
