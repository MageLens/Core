<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# PHP coverage

Resolve `@magelens/core/php-coverage/v1` with Node's `require.resolve` and make the entire directory containing `index.php` available to the PHP processes. The adapter loads that file with `require_once`.

## Shared PHP dependencies

MageLens, PHPLens and MarkoLens select a Core tag. Core's [Composer manifest](v1/composer.json) pins both `ext-pcov` and `phpunit/php-code-coverage` and supplies the SHA-256 digest of the [MageLens PCOV](https://github.com/MageLens/PCOV) source archive. Install the [locked dependency tree](v1/composer.lock) in a dedicated report directory. Keep application and template packages separate.

In an image with PHP development headers, curl, a compiler, make and Composer, use the following build steps. Here `core` is the installed Core package directory.

```sh
tools="$core/php-coverage/v1"
sh "$tools/build-pcov.sh" /opt/pcov
echo 'extension=/opt/pcov/pcov.so' > "$PHP_INI_DIR/conf.d/pcov.ini"
mkdir -p /opt/report
cp "$tools/composer.json" "$tools/composer.lock" /opt/report/
composer install --working-dir=/opt/report --no-dev --no-plugins --no-scripts --prefer-dist
php "$tools/verify.php" /opt/report/vendor/autoload.php
```

The build script verifies the archive before extraction. It outputs the extension, license and matching manifest tools under `/opt/pcov`. Set `PHP_BIN`, `PHPIZE` and `PHP_CONFIG` when the target PHP uses versioned commands. Load `/opt/pcov/tools/pcov_manifest_tools.php` in reporters that use native records. MarkoLens can keep its request-local collection and pass original files as both roots to `reportData`. The lock includes the mbstring polyfill for PHP images without the extension.

For a separate Composer build stage, follow the [tested Dockerfile](tests/Dockerfile). Run `verify.php` against the loaded extension and report autoloader in the target image. Upgrade by editing only Core's manifest, updating the archive checksum when PCOV changes and regenerating the lock with the new extension loaded. When the default report CSS changes, replace the body of `shared-coverage/assets/php-code-coverage.css` with the generated `_css/style.css`, preserving the copyright header and license.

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

A record name contains ASCII letters, digits, underscores or hyphens. A child process may append a dot and a positive decimal PID without leading zeros, as in `worker.42`. Each name needs both a native export and matching JSON metadata. Adapter sidecars such as `worker.twig.json` must belong to an existing record and omit the PHP metadata keys `pcov` and `phpCoverageVersion`.

Core writes a native `.pcov` or `.pcov.gz` file and a JSON sidecar with `phpCoverageVersion: 1`, run ID, mode, cache, reason, PCOV version and adapter metadata. The reader also accepts the existing unversioned sidecars from MageLens and PHPLens. A non-null `attempt` must be a 32-character lowercase hexadecimal ID. Missing and null attempts are grouped as `unattributed`.

## Reporting

Load the matching PCOV manifest tools and Composer autoloader in the reporter. Recompute the deployment ID in the adapter. Keep Twig and Magento XML processing, command identity checks, failure diagnostics and publication of immutable manifests there.

```php
$records = Php\mergeRecords($directory, $run['id'], $state, $currentDeploymentId);
$coverage = Php\reportData($state['scope'], $records['merged'], $run['sources'], $label);
(new SebastianBergmann\CodeCoverage\Report\Clover)->process($coverage->getReport(), $cloverPath);

$attribution = Php\reportDataByTest($state['scope'], $records['byAttempt'], $run['sources'])->getData();
```

The optional fifth argument to `mergeRecords` receives each record's name, metadata and the map of record names to loader paths. Use it for adapter-specific checks and summaries. The returned `paths` map also supports native manifest bootstrap after full discovery. Only publish a manifest when all scoped files have been discovered and their fingerprints match. Discovery accepts only explicit full exports. A native fallback marks the manifest invalid and fails the merge, even if PCOV could not open the manifest.

Both report functions take optional original and runtime root paths, defaulting to `/source` and `/var/www/html`. The original hashes use `src/<relative-path>` keys. Runtime files can contain instrumentation. Core verifies the originals, includes unvisited files and removes markup and non-executable lines after range expansion.

Pass `byAttempt` directly to `reportDataByTest`. It is an `AttemptCoverage` object that supports indexing, iteration and `count()`. Each attempt stores only executed lines. The object shares the merged native inventory across attempts, including manifest files with no hits. The reporter initializes those lines once without assigning them to a test. Read test indexes from `lineCoverage()` and resolve them through `testIds()`.

The reporter also accepts plain arrays of per-test PCOV maps. These must supply the executable lines themselves. Converting `byAttempt` to an array or JSON drops its shared inventory.

Run `npm run test:php` from the repository root with Docker to exercise real PCOV exports, manifest hits, source checks, Clover and per-test coverage.
