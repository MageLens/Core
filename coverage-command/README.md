<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Coverage command

Use `@magelens/core/coverage-command/v1` for Node and source `coverage-command/v1/command.sh` from the verified package in Bash 3.2 or newer. Resolve the shell file through `@magelens/core/coverage-command/v1/command.sh` when Node is available. The file itself needs no dependencies. If first use requires a download, expose the launcher's local usage text for `-h` and `--help` before bootstrap.

## Installation

Pass the shared installer arguments to `core_install_options "$@"`. It sets `CORE_HELP`, `CORE_KIND` (application by default or demo) and `CORE_RUNNER` (cypress by default or playwright). Use `--demo`, `--application`, `--cypress` and `--playwright`. Stop after help. Keep adapter options and their validation in the installer.

Use `core_with_workflow_lock LOCK CALLBACK [ARGS...]` for installation. Create the parent directory first. Inside the callback, after a successful install, call
`core_save_profile FILE "$CORE_KIND" "$CORE_RUNNER" managed "$target"` with the physical absolute directory. This atomically replaces the selection. Only applications can choose `external` for tests driven outside the command.

Profile version 1 stores `1 KIND RUNNER SESSION` on line one and the physical target on line two. Both lines end with a newline. `core_read_profile FILE [EXPECTED_KIND [EXPECTED_TARGET]]` validates the version, fields and directory, then sets `CORE_KIND`, `CORE_RUNNER`, `CORE_SESSION` and `CORE_TARGET`. Keep platform settings separate. Resolve legacy selections explicitly during installation. A missing or ambiguous profile cannot select a demo.

### Runner selection and recovery

For a persistent managed checkout, read a one-line legacy record with `core_read_projection FILE FIELD...`. Pass its runner to `core_read_environment PROFILE LEGACY_RUNNER VARIABLE_NAME [RUNNER_FILE]`. For a legacy file containing only the runner, pass the path as `RUNNER_FILE` and an empty `LEGACY_RUNNER`. The parsed field is returned as `CORE_LEGACY_RUNNER`. This exports the installed runner to the named variable and rejects conflicts with the environment or legacy record. Set `CORE_CHECK_STATE=install` before loading installer settings to defer this check until the installer has parsed the options.

Call `core_select_installation PROFILE LEGACY_RUNNER [ENVIRONMENT_RUNNER [default|keep]]` after `core_installation_command "$@"`. An explicit installer flag takes priority over an environment selection. The `default` policy then uses the installer's default. The `keep` policy retains the installed runner and, when the kind was omitted, the installed kind. On the first upgrade it can take the runner from a legacy record. `CORE_DEMO` indicates a requested demo setup, so a plain reinstall need not repeat demo setup. Use `core_project_runner FILE [PREFIX [SUFFIX]]` to write a compatibility record from the selected runner. Commit the authoritative profile only after setup succeeds.

A runner mismatch or damaged runner field requires an explicit selection. Core checks the version, installation kind, session and physical directory before allowing repair. Restore a verified backup when these fields cannot be recovered. Coverage only asserts the installed selection with `--runner=cypress|playwright`.

For extended profiles, call `core_check_session_replacement PROFILE KIND TARGET EXPLICIT_SELECTION` under the lock before changing the session. Pass `CORE_EXPLICIT_RUNNER` for managed sessions or `1` when the external target is explicitly selected. The adapter validates its settings line in `adapter_session_settings` and can translate a single legacy record in `adapter_legacy_session LINE` by setting the four profile fields. A malformed runner can only be replaced on the same target. Use `core_assert_target KIND TARGET` to check an already loaded profile.

## Fixture and collector lifecycle

Framework callbacks retain their service and signal handling. Pass each executor followed by its fixed arguments as separate words.

- `core_prepare_fixtures HOOK_COMMAND...` records pending cleanup, runs `before` and writes the `prepare` output to `coverage/project-fixtures.json`. Use `core_cleanup_fixtures HOOK_COMMAND...` on exit and during recovery. The marker survives a failed cleanup.
- `core_start_collection TOOLS PHP_COMMAND...` builds the manifest before starting collection. Use `core_stop_collection COLLECTION_COMMAND...` to stop an active collection. A recovery image can supply its own collection path.
- `core_cleanup_pending` and `core_fixtures_active` indicate whether a store adapter must restore its instrumented services or database for cleanup.
- `core_run_id RUNNER_COMMAND...` reads and validates the current run ID through the installed runner. The Node API `readRunId()` checks the original JSON value before it enters the shell.

## Running coverage

```bash
check_environment() {
    core_check_record_storage "${records:-}" || return 1
    core_docker_preflight || return 1
    core_verify_compose_containers "$checkout"
}
discover_tests() {
    node "$discovery_script" "$CORE_RUNNER" "$selection"
}
run_tests() {
    if [[ "$1" == external ]]; then
        explain_external_session "$CORE_TARGET"
        return
    fi
    run_selected_suite "$CORE_TARGET" "$CORE_RUNNER" "$selection"
}
core_coverage_command "$profile" "$lock" check_environment discover_tests run_tests "$@"
```

Set `CORE_EXPECTED_KIND` and `CORE_EXPECTED_TARGET` when the caller identifies a specific target. The command parses options, verifies the saved selection and checks `--runner=cypress|playwright` as an assertion. It holds the installation lock across read-only checks, discovery and execution. Callbacks run in a subshell and must return failures explicitly. An existing lock blocks the command. An interrupted workflow may require checking for active processes before removing a stale lock.

`core_coverage_options` is also available separately. It prints help and sets `CORE_HELP=1` on a help request. Set `CORE_COVERAGE_FLAGS` to a space-separated subset of the following names without leading dashes to restrict the options. Each sets a corresponding 0 or 1 variable such as `CORE_REFRESH_ASSETS`.

- `--start`, `--refresh-cache`, `--refresh-assets` and `--restart-php`
- `--update-readme`, `--include-machine-report` and `--measure` (requires `--include-machine-report`)

For scripts that own signal handling, `core_acquire_workflow_lock LOCK` acquires the same lock and installs an exit trap in the calling shell. The trap uses the absolute path captured at acquisition, so the script can change directories safely. If you replace that trap, release the lock in your cleanup. Pass an optional second argument to `core_check_record_storage` to name the adapter setting in diagnostics.

The example checks Docker, Compose 2.24.4 or newer and storage (empty, raw or compressed). Source [compose-project](../compose-project/README.md) and resolve the project before checking ownership. For persistent databases use `core_verify_compose_checkout ROOT KEY LABEL` during preflight and supply the Compose command at execution time.

## Discovery

For Compose workflows, pass `core_runner_probe` to `core_discover_managed`. It uses `dc exec -T runner` for running services. With `--start` it first calls the adapter's `dc_probe`, which delegates to [`core_compose_runner_probe`](../compose-project/README.md#contract-v1) with the same project, ownership and execution callbacks as `dc`. This disposable probe can return status 3 without claiming a database volume or starting application services.

Use a fresh selection path under the lock. Keep service startup, cache changes, fixture setup and report replacement in the execution callback. Discovery must return the Node process status unchanged, including 3 for an empty managed suite. An external session bypasses managed discovery and receives the explicit `external` argument.

```js
const {readConfig, discoverSpecs, discoverForCommand} = require('@magelens/core/coverage-command/v1');
const [runner, file] = process.argv.slice(2);
const config = readConfig();
const defaults = runner === 'cypress' ? ['src/**/*.cy.{js,ts}'] : ['src/**/*.spec.{js,ts}'];
discoverForCommand(file, () => discoverSpecs(runner, {config, defaults, exclude: ['examples/**']}));
```

- `readConfig(file)` defaults to `coverage.config.json` and returns an empty object for a missing file. `validateConfig(config)` checks both runner keys, vendor roots and JavaScript scope settings. `vendorRoots(source, config)` selects existing, non-overlapping physical package directories. Use [Istanbul coverage](../istanbul-coverage/README.md) to check JavaScript assets against the actual source inventory.
- `specPatterns(runner, {config, defaults})` adds adapter globs to `cypress/e2e/**/*.cy.js` or `playwright/e2e/**/*.spec.{js,ts}`. A nonempty array in `tests.cypress` or `tests.playwright` replaces that runner's defaults. Use checkout-relative paths with forward slashes.
- Both `discoverSpecs` and `playwrightSpecMatch` search existing directories recursively for JavaScript and TypeScript files, including JSX and TSX. Directory searches skip assets such as `README.md`. In globs, `[!s]` excludes `s` and `{01..03}` expands to `01`, `02` and `03`.
- `sourceExclusion(options)` from `coverage-command/v1/config` returns a predicate for files that must stay out of coverage. It matches whole directory names, browser support paths and spec suffixes. The adapter can declare `directories`, a `script` extension expression, `testSuffix`, `supportTrees` and an extra `exclude` callback. Use `includeSupport` only to inventory helpers for configuration checks.
- `discoverSpecs` accepts those options plus `root` (defaults to the working directory), `patterns` for native runner overrides including ordered negations, and `exclude`. Explicit configuration takes precedence. Exclusions remain active. Results contain sorted, unique checkout-relative files. Symlinked files and paths outside the checkout are rejected.
- For native Playwright projects use `playwrightSelection({configFile, root, load})` with the runner's configuration and optionally its own `require` function. It uses Playwright's matcher without loading tests. Use `playwrightSpecMatch({root, config, defaults})` in that file for checkout-anchored matchers. Configure project exclusions there. Both discovery functions raise `NoSpecsError` on an empty suite.
- `discoverForCommand(file, discover)` awaits discovery once and calls `writeSelection` with exclusive creation. It prints the search diagnostic and sets exit code 3 on an empty suite. Pass `undefined` for the file during an installation probe that needs only the exit status. Use `readSelection(file, runner)` at execution and reporting time. Schema 1 records contain `schema`, `runner` and nonempty `specs`.
- `selectionOutcome(selection, report, {root, run, plan})` validates the runner, supplied run ID, file inventory and [test outcomes](../browser-suite/README.md#test-results). Use `expectedSpecs(selection, {root, run, plan, report})` to validate project membership before calling `suitePassed`. Failed tests still yield a validated outcome. If `grepSpecs` is present, capture the filtered Playwright file plan before execution in the same schema with the current `run` field. Only existing files subject to filtering in every selecting project may be absent.

## Managed commands

Use `core_installation_command "$@"` with `CORE_INSTALL_FLAGS` and `CORE_DEFAULT_RUNNER`. The adapter may supply `adapter_usage` and `adapter_option`. The latter handles one framework-specific option and sets `CORE_CONSUMED` to the number of additional arguments it consumed. For an offline distribution, dispatch a leading help request to the same usage text before loading dependencies.

Capture `CORE_INITIAL_STATE=$(core_installation_state)` before reading installation settings. Use `core_begin_install ROOT PROJECT RESOLVE PREFLIGHT VERIFY [locked]` for a persistent Compose checkout. Pass `locked` only after reserving the checkout with `core_lock_checkout`. Use `core_handoff_coverage ROOT` when installation starts coverage. A temporary integration can reserve and resume with `core_reserve_workflow`, `core_reserved_coverage` and `core_release_reservation`. Set `CORE_WORKFLOW_PROCESS=current` before `core_coverage_command` when the execution hook installs its own signal handlers. Call `core_release_workflow_lock` from a replacement EXIT handler. An extended profile saves an optional settings line as the sixth argument to `core_save_profile`. Read it with `CORE_PROFILE_FORMAT=extended` and validate `CORE_SETTINGS` in `adapter_profile_settings`.

Use `cypressConfig({origin, specPattern, expose, exclude, setup, onCoverage, trackPages, load})` and `playwrightConfig({origin, testMatch, exclude, checkout})` for native configuration defaults. Pass the application’s `require` as `load`. Cypress calls `setup` for all runs and `onCoverage` only during collection. Enable `trackPages` to retain the warm-up page inventory alongside diagnostics.

Call `discoverSuite(runner, file)` before changes. This reads the checkout's native configuration and records the selected inputs, a unique identifier and the Playwright files in each project. `selectedSuite(file, runner)` verifies that snapshot. Pass `--selection FILE` to an entry point calling `runBrowser(runner, options)`. Its separate `--warmup` mode accepts initialization and readiness hooks. Use `reporter(options)` for Playwright results. For a native command with separate reporting, use `runBrowser(runner, {native: true, selection: file, directory})`. The library form `executeSuite(runner, file, {native: true, directory})` rejects with the native Playwright `exitCode` and `signal` on process failure. Both routes restrict the runner through configuration files without expanding the inventory into process arguments.

Use `core_browser_commands` for the warm-up and selected suite argument arrays. `browserReport` loads results for a validated runner. `recordedOutcome` validates a prepared browser run against its saved selection and any filtered project plan before a report can be published. Older raw report inputs can be inspected but cannot start a managed browser. Leading help needs no package. Parsing other arguments offline requires the verified archive in the bootstrap cache.

### Preparing evidence

Call `prepareRun({runner, scope, javascriptBaselineHash, metadata})` after selection and source checks. It replaces stale output, creates a fresh run and binds its ID to the serialized JavaScript scope. Pass the digest from `instrumentScope` or the verified cache. Supply output paths in `retain` for bind mounts whose contents should be cleared in place. The PHP evidence directory is always created. Supply additional collector names in `extraCollectors` and a numeric `rawMode` for collectors writing as a different user.

Use `pcovScopeIni(roots, {exclude, includeDirectory})` for the PHP startup filter. Roots are literal source paths, and `exclude` is the adapter's directory expression. Call `announceViewer(defaultPort)` after initialization. Omit the default when only explicitly published ports are accessible.

### CLI suites

Use `createCliSuite({usage})` to supply test registration and command functions. Run `runCli({suite, specs, openRelay, projectPath, startAttempt, finishAttempt})` in a dedicated Node process. Pass the selected spec paths through `specs()` and provide a platform transport through `openRelay(onError)`. Its `exchange(request)` resolves one response containing exactly `code` (integer from 0 to 123), `stdout` and `stderr` (strings). A relay can reject or supply `relayExitCode`. Reserve codes from 124 for execution failures, including timeouts and signals. A test may assert an expected nonzero application code.

For host tools that do not need discovery, `@magelens/core/coverage-command/v1/cli` exposes the same `createCliSuite` and `runCli` using only built-ins.

The runner waits for queued commands and `close()`, records transport failures separately from assertions and confirms success or failure only on natural process exit. Diagnostics go to stderr. An empty suite is valid. Call `cliOutcome()` before preparing exports and `cliOutcome(run, exits)` at publication. Both return `{results, outcome}` for validated evidence. The `coverage-command/v1/completion-contract` entry supplies wire fixtures and a common status matrix for integration tests.

## Publication checks

- Use `preparedSelection(file, run, results, policy)` to bind the inventory to a prepared run. For installations storing both a selection and a spec list in the run descriptor, pass `{requireSpecs: true}` here and in the `runBrowser` policy. Both must match the saved inputs. Use `checkBrowserIdentity(results, run.browser)` to require the pinned Chrome version in a report.
- Use `reportOutcome(run, runner, results, exits, {file, executionCount})` to allow completed test failures. Supply the saved selection path and a callback counting observed browser executions. Every prepared suite requires matching run IDs, individual outcomes, native completion evidence and a wrapper exit of 0 for passing tests or 1 for failed tests. For strict browser success use `checkResults`. Only historical, unbound reports without a prepared selection or `executionSchema` may omit `nativeExitCode` or the CLI status.
- Cypress completes through its module API. A resolved run with no infrastructure errors has status `finished` and a native code derived from the failed test count unless the module supplies a code. Playwright's parent records the actual child exit after the reporter writes its result. Both Playwright and CLI report `passed` or `failed` according to the test outcomes. Worker errors, broken transport, missing evidence and interrupted attempts block publication even alongside genuine failures.
- Use `core_suite_exit CODE` before beginning exports. It accepts both completed wrapper codes and propagates other statuses. `core_relay_exit RUNNER_STATUS RELAY_STATUS` combines the two processes without converting a broken transport into a test failure. `core_download_with_retry COMMAND...` preserves signal exits without starting another download.
- Use `childExitCode(status, signal)` in Node relays, `interruptedExit(code)` in JavaScript and `core_interrupted_exit CODE` in shell. They preserve the shell convention of 128 plus the signal number. Stop the workflow and perform cleanup on interruption.
- Call `checkCollection(run, php, js, options)` before generating any combined report. Set `options.cli` to `'required'` and pass `cliResults` plus an optional `commandTools` allowlist, or declare `'unsupported'`. Required CLI results must have a current run ID and a nonnegative safe integer command count, including zero. Each command needs a distinct current-run PHP record. Require the PHP collection mode and current-run evidence on every request and command. Manifest records must be hit-only and discovery records must be full exports. Pass additional covered and total pairs as `options.totals`.
- Use `checkReportPages(files, directory)` to verify the expected HTML pages. Prepare SVGs with the [shared badge renderer](../shared-coverage/README.md#badges) before writing reports.

Playwright discovery starts with the default projects and includes their dependencies and teardowns. Projects marked `default: false` participate only when required by those projects. If the selected projects have no specs, discovery exits 3.

Playwright applies `testMatch`, `testIgnore` and Git ignore rules during discovery. Execution uses each project's saved file list and test directory. It also restores the original root directory because Playwright includes root-relative paths in the titles that grep matches. Relative snapshot directories, snapshot templates, screenshot styles and `webServer.cwd` paths resolve from the checkout configuration at both project and top level. Global setup and teardown scripts resolve first as local files, then as modules from the checkout.

Playwright plans and reports list each project's name and checkout-relative specs in configuration order. Each project must account for its own files, including files shared with other projects. A project's configured `grep` or `grepInvert` can leave it with an empty file list. Playwright includes global configuration tags in grep titles in their configured order. Run discovery again if the tags, their order, the expressions or their flags change, or if a filtered selection lacks saved tags, expressions or directories. Each filtered run creates a fresh plan in its results directory.

Saved suites reject focused tests, sharding, positional filters and command-line selection overrides such as `--project` and `--grep`. The Playwright `args` option accepts `--output`, `--workers` (`-j`), `--retries`, `--timeout`, `--trace`, `--global-timeout`, `--max-failures`, `--headed`, `--quiet`, `--fully-parallel`, `--fail-on-flaky-tests` and `--forbid-only`.

For isolated shell tests only, source `coverage-command/v1/runner-stub.sh` after the Compose API. It redirects the disposable probe to the fixture’s `dc` function. Forward simulated commands to `core_test_browser` with the command text and define `adapter_test_selection` for application-specific interruption handling. The Node contract module provides `copyFixtureFiles(source, destination, entries)`, `registerWarmupTests()` and `assertSourcePaths(exclude, {excluded, included})` for adapter test suites.

The `coverage-command/v1/contract` export checks a standalone adapter with `checkAdapter(root)`. Run `checkArchitecture(...roots)` across checkouts to compare normalized control flow in addition to the Git blob comparison. It parses JavaScript, TypeScript and PHP functions, checks shell and Docker command sequences, and compares production code with tracked test tooling. Short predicates, renamed methods and JSON reader implementations are covered. Direct delegation to a shared helper is permitted.

### Joint architecture check

Call the composite action at `coverage-command/v1@<full Core SHA>` on unprivileged pull request events with no token permissions. The `candidates` input has three lines, each consisting of a public owner/repository and a full commit, a pull request head ref or a branch ref. Pin the companion pull request heads during migration and change those inputs to the maintained branches after adoption. The event head overrides the triggering repository's input.

The action fetches all three revisions without credentials and logs the four exact commits before comparing the packaged tools and tracked adapter scripts pairwise. It never installs dependencies or executes code from those checkouts. Missing checkouts, missing commands or unexpected revisions fail the job. For local checks pass the three repositories to `node coverage-command/v1/contract.cjs`. Negative fixtures cover partial copies, renamed symbols and generated wrappers. Review semantic overlap separately.

Pass `{required: true}` as the third argument of `vendorRoots` to reject absent configured directories. Otherwise only existing roots are included.

The optional fifth argument `allow-demo` of `core_select_installation` permits an explicit `--demo` request for a consistent managed application at the same physical checkout. Use this only with an adapter that checks database eligibility before applying the demo. Repairs never change the installation kind.
