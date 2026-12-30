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
- `discoverSpecs` accepts those options plus `root` (defaults to the working directory), `patterns` for native runner overrides including ordered negations, and `exclude`. Explicit configuration takes precedence. Exclusions remain active. Results contain sorted, unique checkout-relative files. Symlinked files and paths outside the checkout are rejected.
- For native Playwright projects use `playwrightSelection({configFile, root, load})` with the runner's configuration and optionally its own `require` function. It uses Playwright's matcher without loading tests. Use `playwrightSpecMatch({root, config, defaults})` in that file for checkout-anchored matchers. Configure project exclusions there. Both discovery functions raise `NoSpecsError` on an empty suite.
- `discoverForCommand(file, discover)` awaits discovery once and calls `writeSelection` with exclusive creation. It prints the search diagnostic and sets exit code 3 on an empty suite. Pass `undefined` for the file during an installation probe that needs only the exit status. Use `readSelection(file, runner)` at execution and reporting time. Schema 1 records contain `schema`, `runner` and nonempty `specs`.
- `selectionOutcome(selection, report, {root, run, plan})` validates the runner, supplied run ID, file inventory and [test outcomes](../browser-suite/README.md#test-results). Use `expectedSpecs(selection, {root, run, plan, report})` to validate project membership before calling `suitePassed`. Failed tests still yield a validated outcome. If `grepSpecs` is present, capture the filtered Playwright file plan before execution in the same schema with the current `run` field. Only existing files subject to filtering in every selecting project may be absent.

## Managed commands

Use `core_installation_command "$@"` with `CORE_INSTALL_FLAGS` and `CORE_DEFAULT_RUNNER`. The adapter may supply `adapter_usage` and `adapter_option`. The latter handles one framework-specific option and sets `CORE_CONSUMED` to the number of additional arguments it consumed. For an offline distribution, dispatch a leading help request to the same usage text before loading dependencies.

Capture `CORE_INITIAL_STATE=$(core_installation_state)` before reading installation settings. Use `core_begin_install ROOT PROJECT RESOLVE PREFLIGHT VERIFY [locked]` for a persistent Compose checkout. Pass `locked` only after reserving the checkout with `core_lock_checkout`. Use `core_handoff_coverage ROOT` when installation starts coverage. A temporary integration can reserve and resume with `core_reserve_workflow`, `core_reserved_coverage` and `core_release_reservation`. Set `CORE_WORKFLOW_PROCESS=current` before `core_coverage_command` when the execution hook installs its own signal handlers. Call `core_release_workflow_lock` from a replacement EXIT handler. An extended profile saves an optional settings line as the sixth argument to `core_save_profile`. Read it with `CORE_PROFILE_FORMAT=extended` and validate `CORE_SETTINGS` in `adapter_profile_settings`.

Call `discoverSuite(runner, file)` before changes. This reads the checkout's native configuration and records the selected inputs, a unique identifier and the Playwright files in each project. `selectedSuite(file, runner)` verifies that snapshot. Pass `--selection FILE` to an entry point calling `runBrowser(runner, options)`. Its separate `--warmup` mode accepts initialization and readiness hooks. Use `reporter(options)` for Playwright results. For a native suite with separate reporting, use `executeSuite(runner, file, {native: true, directory})`. Both routes restrict the runner through configuration files without expanding the inventory into process arguments.

Use `core_browser_commands` for the warm-up and selected suite argument arrays. `browserReport` loads results for a validated runner. `checkCollection` verifies current PHP request evidence, optional CLI evidence and collector totals. `writeResultBadges` writes the files rendered by adapter callbacks after the adapter approves publication. `recordedOutcome` validates a prepared browser run against its saved selection and any filtered project plan before a report can be published. Older raw report inputs can be inspected but cannot start a managed browser. Leading help needs no package. Parsing other arguments offline requires the verified archive in the bootstrap cache.

Playwright discovery starts with the default projects and includes their dependencies and teardowns. Projects marked `default: false` participate only when required by those projects. If the selected projects have no specs, discovery exits 3.

Playwright applies `testMatch`, `testIgnore` and Git ignore rules during discovery. Execution uses each project's saved file list and test directory. It also restores the original root directory because Playwright includes root-relative paths in the titles that grep matches. Relative snapshot directories, snapshot templates, screenshot styles and `webServer.cwd` paths resolve from the checkout configuration at both project and top level. Global setup and teardown scripts resolve first as local files, then as modules from the checkout.

Playwright plans and reports list each project's name and checkout-relative specs in configuration order. Each project must account for its own files, including files shared with other projects. A project's configured `grep` or `grepInvert` can leave it with an empty file list. Playwright includes global configuration tags in grep titles in their configured order. Run discovery again if the tags, their order, the expressions or their flags change, or if a filtered selection lacks saved tags, expressions or directories. Each filtered run creates a fresh plan in its results directory.

Saved suites reject focused tests, sharding, positional filters and command-line selection overrides such as `--project` and `--grep`. The Playwright `args` option accepts `--output`, `--workers` (`-j`), `--retries`, `--timeout`, `--trace`, `--global-timeout`, `--max-failures`, `--headed`, `--quiet`, `--fully-parallel`, `--fail-on-flaky-tests` and `--forbid-only`.

The `coverage-command/v1/contract` export checks a standalone adapter with `checkAdapter(root)`. Run `checkArchitecture(...roots)` across checkouts to compare normalized control flow in addition to the Git blob comparison. It scans tracked production JavaScript, TypeScript and shell scripts throughout each checkout, including helpers outside the command entry points.
