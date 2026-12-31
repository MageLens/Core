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
// PCOV record format v1, pcov_dump.c. A failed manifest open also has a zero manifest ID.
const REASON_MATCH = 0;
const REASON_EXPLICIT_FULL = 9;

function validRecordName(string $name): bool
{
    return preg_match('/^[A-Za-z0-9_-]+(?:\.[1-9][0-9]*)?$/D', $name) === 1;
}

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
    if (!is_dir($directory)) return [];
    $compressed = $storage === 'compressed';
    $suffix = $compressed ? '.pcov.gz' : '.pcov';
    $records = [];
    foreach (new \FilesystemIterator($directory) as $entry) {
        $filename = $entry->getFilename();
        if (str_ends_with($filename, $compressed ? '.pcov' : '.pcov.gz')) {
            throw new RuntimeException('PHP records do not match the run storage: ' . ($compressed
                ? 'compressed (a raw record remains; a request may have been interrupted during compression)' : 'raw'));
        }
        if (!str_ends_with($filename, $suffix)) continue;
        $name = substr($filename, 0, -strlen($suffix));
        if (!validRecordName($name)) throw new RuntimeException('Invalid PHP request record name');
        $path = $entry->getPathname();
        // The zlib wrapper passes plain files through unchanged. Require gzip with DEFLATE.
        if ($compressed && @file_get_contents($path, false, null, 0, 3) !== "\x1f\x8b\x08") {
            throw new RuntimeException('Invalid gzip header in PHP coverage record: ' . basename($path));
        }
        $records[$name] = ($compressed ? 'compress.zlib://' : '') . $path;
    }
    ksort($records, SORT_STRING);
    return $records;
}

/** Call after pcov\stop(), while still holding the request lock. */
function exportRecord(string $base, string $run, array $state, array $metadata): void
{
    if (!validId($run)) throw new RuntimeException('Invalid PHP coverage run');
    if (!validRecordName(basename($base)) || str_ends_with($base, '/')) {
        throw new RuntimeException('Invalid PHP request record name');
    }
    requireNativeExport();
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
    $metadata = readJson($path, 'Missing PHP request metadata');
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

function requiredRecordPaths(string $directory, ?string $storage, ?callable $failed = null): array
{
    $paths = recordPaths($directory, $storage);
    checkRecordPairs($directory, $paths, $failed);
    return $paths;
}

function checkRecordPairs(string $directory, array $paths, ?callable $failed = null): void
{
    $errors = $metadata = [];
    if (is_dir($directory)) {
        foreach (new \FilesystemIterator($directory) as $entry) {
            if ($entry->getExtension() === 'error') $errors[] = $entry->getPathname();
            if ($entry->getExtension() === 'json') $metadata[$entry->getBasename('.json')] = $entry->getPathname();
        }
    }
    if (!$paths || $errors) {
        if ($failed) {
            sort($errors, SORT_STRING);
            $failed($errors);
        }
        throw new RuntimeException('Missing or failed PHP collection');
    }
    foreach ($metadata as $name => $path) {
        if (isset($paths[$name])) continue;

        // Only a named sidecar of an existing request may lack its own export.
        // Old PHP metadata can also have a dotted name and must not be skipped.
        if (preg_match('/^(.+)\.[A-Za-z][A-Za-z0-9_-]*$/D', (string) $name, $match) && isset($paths[$match[1]])) {
            try {
                $data = readJson($path);
            } catch (\JsonException) {
                // A malformed sidecar cannot account for the missing export.
                $data = null;
            }
            if (is_array($data) && !array_key_exists('phpCoverageVersion', $data) &&
                !array_key_exists('pcov', $data)) continue;
        }
        throw new RuntimeException('Missing native PHP request record');
    }
}

function rejectFallback(string $manifest): never
{
    // Keep the immutable generation for old records, but fence it from reuse.
    pcov_atomic_publish($manifest . '.invalid', 'Native full fallback requires fresh discovery');
    throw new RuntimeException('Native full fallback detected. Rerun coverage to rebuild the manifest.');
}

function verifyManifest(string $manifest, string $deploymentId, array $scope): void
{
    $base = pcov_record_load($manifest);
    if ($base['record_type'] !== PCOV_RECORD_MANIFEST || $base['environment_id'] !== $deploymentId ||
        $base['fingerprints'] !== $scope) {
        throw new RuntimeException('PCOV manifest does not match the deployment and source inventory');
    }
}

function mergeManifest(string $manifest, string $deploymentId, array $scope, array $paths): array
{
    verifyManifest($manifest, $deploymentId, $scope);
    $result = pcov_manifest_merge($manifest, array_values($paths));
    if (!$result['coverage_complete']) rejectFallback($manifest);
    return $result['coverage'];
}

/** Sparse hits indexed by attempt, with a single shared native line map. */
final class AttemptCoverage extends \ArrayObject
{
    public function __construct(array $hits, public readonly array $inventory)
    {
        parent::__construct($hits);
    }
}

/**
 * Read a drained run. The adapter can consume request metadata without retaining
 * platform payloads for the entire suite.
 *
 * @return array{merged: array, byAttempt: AttemptCoverage, paths: array}
 */
function mergeRecords(string $directory, string $run, array $state, string $deploymentId,
    ?callable $onRecord = null): array
{
    $paths = requiredRecordPaths($directory, $state['records'] ?? null);
    return mergeRecordPaths($paths, $directory, $run, $state, $deploymentId, $onRecord);
}

/** @internal Called only with the drained, current-run inventory. */
function mergeRecordPaths(array $paths, string $directory, string $run, array $state, string $deploymentId,
    ?callable $onRecord): array
{
    if (!validId($run)) throw new RuntimeException('Invalid PHP coverage run');
    if (($state['identity']['id'] ?? null) !== $deploymentId) {
        throw new RuntimeException('Deployment changed during the suite');
    }
    $scope = $state['scope'];
    $manifest = $state['manifest'];
    $merged = $byAttempt = [];
    foreach ($paths as $name => $path) {
        $metadata = readMetadata("$directory/$name.json", $run);
        $record = pcov_record_load($path);
        if ($record['php_version_id'] !== PHP_VERSION_ID || $record['environment_id'] !== $deploymentId) {
            throw new RuntimeException('Record runtime/deployment identity mismatch');
        }
        if ($manifest === null) {
            if ($record['record_type'] !== PCOV_RECORD_FULL || $record['reason'] !== REASON_EXPLICIT_FULL ||
                $record['manifest_id'] !== str_repeat('0', 64)) {
                throw new RuntimeException('Expected full discovery records');
            }
        } elseif ($record['record_type'] === PCOV_RECORD_FULL && $record['reason'] > REASON_MATCH &&
            $record['reason'] < REASON_EXPLICIT_FULL) {
            // Handle fallback before the native merger tries to open or match the failed manifest.
            rejectFallback($manifest);
        } elseif ($record['record_type'] !== PCOV_RECORD_HITS || $record['reason'] !== REASON_MATCH) {
            throw new RuntimeException('Expected manifest hit records');
        }
        $owner = $metadata['attempt'] ?? 'unattributed';
        foreach ($record['records'] as $file => $lines) {
            // The native merger checks hit records against their manifest. Discovery can be partial.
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
    return ['merged' => $merged, 'byAttempt' => new AttemptCoverage($byAttempt, $merged), 'paths' => $paths];
}
