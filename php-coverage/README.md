<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# PHP coverage

Resolve `@magelens/core/php-coverage/v1` with Node's `require.resolve` and make the entire directory containing `index.php` available to the PHP processes. The adapter loads that file with `require_once`. The examples use PHP 8.4, VitaliyBoyko PCOV 2.1 with native export, its matching `pcov_manifest_tools.php`, and `phpunit/php-code-coverage` 14.

## Collection

The adapter prepares `run.json`, `collector.json` and a private record directory for the run. The run ID is 32 lowercase hexadecimal characters. The collector contains the deployment's `identity.id`, a `scope` mapping absolute runtime filenames to SHA-256 fingerprints, and a `manifest` path or `null` for full discovery. Set `records` to `compressed` for gzip storage. Raw records are the default.

```php
use MageLens\Core\PhpCoverage\V1 as Php;

require_once '/opt/core/php-coverage/v1/index.php';
$collection = new Php\Collection('/coverage', '/pcov-state');
```

- Call `$collection->stop()` before warm-up and `$collection->start()` only after warm-up succeeds. Start reads the prepared run and writes its ID to `.active-run`.
- In the request adapter, call `$lock = $collection->acquire($token)`. Return immediately on `null`. Only requests carrying the active token can join the run. Choose the SAPI, extract the token, start any platform hooks and call `pcov\start()` in the adapter.
- Capture the lock in the shutdown handler. Call `pcov\stop()`, finish the hooks and call `Php\exportRecord($base, $token, $state, $metadata)`. Use a unique filename without a suffix in the run directory for `$base`. On failure write a `.error` sidecar. Close the lock with `fclose($lock)` in a `finally` block after all writes.
- Call `$collection->stop()` before reporting. This waits for active requests and closes the run. Repeated stops are safe.

Core writes a native `.pcov` or `.pcov.gz` file and a JSON sidecar with `phpCoverageVersion: 1`, run ID, mode, cache, reason, PCOV version and adapter metadata. The reader also accepts the existing unversioned sidecars from MageLens and PHPLens. A non-null `attempt` must be a 32-character lowercase hexadecimal ID. Missing and null attempts are grouped as `unattributed`.

## Reporting

Load the matching PCOV manifest tools and Composer autoloader in the reporter. Recompute the deployment ID in the adapter. Keep Twig and Magento XML processing, command identity checks, failure diagnostics and publication of immutable manifests there.

```php
$records = Php\mergeRecords($directory, $run['id'], $state, $currentDeploymentId);
$coverage = Php\reportData($state['scope'], $records['merged'], $run['sources'], $label);
(new SebastianBergmann\CodeCoverage\Report\Clover)->process($coverage->getReport(), $cloverPath);

$attribution = Php\reportDataByTest($state['scope'], $records['byAttempt'], $run['sources'])->getData();
```

The optional fifth argument to `mergeRecords` receives each record's name, metadata and the map of record names to loader paths. Use it for adapter-specific checks and summaries. The returned `paths` map also supports native manifest bootstrap after full discovery. Only publish a manifest when all scoped files have been discovered and their fingerprints match. A native fallback marks the manifest invalid and fails the merge.

Both report functions take optional original and runtime root paths, defaulting to `/source` and `/var/www/html`. The original hashes use `src/<relative-path>` keys. Runtime files can contain instrumentation. Core verifies the originals, includes unvisited files and removes markup and non-executable lines after range expansion. Read test indexes from `lineCoverage()` and resolve them through `testIds()`.

Run `npm run test:php` from the repository root with Docker to exercise real PCOV exports, manifest hits, source checks, Clover and per-test coverage.
