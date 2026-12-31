<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# PHP coverage

Resolve `@magelens/core/php-coverage/v1` with Node's `require.resolve` and make the entire directory containing `index.php` available to the PHP processes. The adapter loads that file with `require_once`.

## Shared PHP dependencies

Core's [Composer manifest](v1/composer.json) pins both `ext-pcov` and `phpunit/php-code-coverage` and supplies the SHA-256 digest of the [MageLens PCOV](https://github.com/MageLens/PCOV) source archive. Install the [locked dependency tree](v1/composer.lock) in a dedicated report directory. Keep application and template packages separate.

In an image with PHP development headers, curl, a compiler, make and Composer, use the following build steps. Here `core` is the installed Core package directory.

```sh
tools="$core/php-coverage/v1"
sh "$tools/build-pcov.sh" /opt/pcov
sh "$tools/enable-pcov.sh" /opt/pcov
sh "$tools/install-report.sh" /opt/report
```

The build script verifies the archive before extraction. It outputs the extension, license and matching manifest tools under `/opt/pcov`. Use `enable-pcov.sh` with official PHP images. For packaged PHP installations, configure the extension with the distribution's module tools instead. Set `PHP_BIN`, `PHPIZE` and `PHP_CONFIG` when the target PHP uses versioned commands. Load `/opt/pcov/tools/pcov_manifest_tools.php` in reporters that use native records. For request-local collection on unmodified sources, pass the same directory for both roots to `reportData`. The lock includes the mbstring polyfill for PHP images without the extension.

The installer copies the manifest and lock, validates and installs the locked tools without plugins or scripts and checks the loaded extension and report package. Pass a Composer command after the output directory if it is not named `composer`. For example, `PHP_BIN=php8.4 sh "$tools/install-report.sh" /opt/report php8.4 /usr/local/bin/composer` uses that PHP runtime for installation and verification. Set `PCOV_TOOLS` to the record reader directory to check that the loaded module can export and read a hit before installation.

For a separate Composer build stage only, use `sh "$tools/install-report.sh" /opt/report --build-stage`. This defers the PCOV requirement until the target image. Copy the report directory into that image and run `php "$tools/verify.php" /opt/report/vendor/autoload.php` with PCOV loaded as in the [tested Dockerfile](tests/Dockerfile).

Upgrade by editing only Core's manifest, updating the archive checksum when PCOV changes and regenerating the lock with the new extension loaded. When the default report CSS changes, replace the body of `shared-coverage/assets/php-code-coverage.css` with the generated `_css/style.css`, preserving the copyright header and license.

## Collection

The adapter prepares `run.json`, `collector.json` and a private record directory for the run. The run ID is 32 lowercase hexadecimal characters. The collector contains the deployment's `identity.id`, a `scope` mapping absolute runtime filenames to SHA-256 fingerprints, and a `manifest` path or `null` for full discovery. Set `records` to `compressed` for gzip storage. Raw records are the default.

```php
use MageLens\Core\PhpCoverage\V1 as Php;

require_once '/opt/core/php-coverage/v1/index.php';
$collection = new Php\Collection('/coverage', '/pcov-state');
```

- Use `Php\validId($value)` for coverage IDs, including run, command, attempt and document IDs. Optional fields and tool names are adapter choices.
- `Php\readJson($file)` reads a complete evidence file and decodes JSON objects as associative arrays. It throws `RuntimeException` if the file is unreadable and `JsonException` for invalid JSON. Pass an optional second argument for an adapter-specific missing-file diagnostic. Check the returned value against the expected schema and run.
- Call `$collection->stop()` before warm-up and `$collection->start()` only after warm-up succeeds. Start reads the prepared run and writes its ID to `.active-run`.
- For a shell entry point, require `php-coverage/v1/command.php`. It dispatches `start` and `stop` to `Collection::command`.
- After choosing the SAPI, call `$collection->collect(Php\requestToken(), $start)`. For a CLI invocation pass the run token directly and supply the command ID as the third argument.
- Core acquires the active run, calls `$start($token, $requestId)` for instrumentation and starts PCOV. Return a callable that receives the record path without its suffix at shutdown, writes any adapter sidecars and returns the metadata array. Core stops PCOV, exports the record and releases the lock after all writes. Throw `Php\CollectionUnavailable` during setup to fail the run while allowing the application request to continue. Other startup failures propagate.
- For managed fixtures, `Php\runFixtureHooks($action, $hooks)` accepts a callback yielding fixture keys and relative hook paths. The adapter can declare optional modules, PHP process flags and whether cleanup must continue after a failed hook.

A record name contains ASCII letters, digits, underscores or hyphens. A child process may append a dot and a positive decimal PID without leading zeros, as in `worker.42`. Each name needs both a native export and matching JSON metadata. Adapter sidecars such as `worker.twig.json` must belong to an existing record and omit the PHP metadata keys `pcov` and `phpCoverageVersion`.

Core writes a native `.pcov` or `.pcov.gz` file and a JSON sidecar with `phpCoverageVersion: 1`, run ID, mode, cache, reason, PCOV version and adapter metadata. The reader also accepts legacy sidecars without `phpCoverageVersion`. A non-null `attempt` must be a 32-character lowercase hexadecimal ID. Missing and null attempts are grouped as `unattributed`.

## Reporting

Load the matching PCOV manifest tools and Composer autoloader in the reporter. Supply the deployment state with `Php\deploymentIdentity($root, $scope, $sources, $inventories, $attributes)`. The adapter supplies the scope, source files, groups of files such as `modules_config` and `coverage_config`, and platform-specific attributes. Use `Php\applicationFiles($directory)` for sorted inventories. Before warm-up, `Php\prepareManifest($state)` verifies any saved manifest and prepares the collector state.

Call `Php\reportCoverage($identity, commands: false)` for an HTTP-only run or enable `commands` to include CLI records. The identity callback returns the current state. Options include HTML, per-attempt attribution, metadata fields to omit and hooks for platform-specific sidecars, sanitized diagnostics and publication gates. The reporter drains active requests, checks the deployment and native inventory, publishes a verified manifest after full discovery and writes Clover, summary and line data against the original sources.

For integrations that consume merged records directly, the lower-level functions remain available.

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

For adapter tests only, `php-coverage/v1/assert-contract.php` provides `Php\assertContract($condition, $message)` even when PHP assertions are disabled. Load `php-coverage/v1/collection-contract.php` and call `Php\assertCollectionLifecycle($directory, $stateDirectory)` with disposable writable directories. It checks concurrent request locks, background processes, reporting, repeated stops and token rotation. It returns the last closed run ID for adapter assertions. The production entry point does not load it.

Load `php-coverage/v1/report-contract.php` in the reporting image to run `Php\assertReportCoverage(compressed: false)` for raw records or `compressed: true` for compressed records and attribution. Enable PCOV for the temporary directory. Adapters may supply a `metadata($run)` callback returning extra record fields and a `sidecar($record, $run)` callback writing extra evidence.
