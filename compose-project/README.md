<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Compose project

Use Bash 3.2 or newer. Resolve the installed entry point with `require.resolve('@magelens/core/compose-project/v1')` or read `compose-project/v1/index.sh` from the [verified Core archive](../README.md#using-shared-tools) before Node is available. The example uses the verified package root as `$core`.

## Contract v1

| Function | Behavior |
| --- | --- |
| `core_compose_setting FILE KEY DEFAULT` | Reads an uppercase setting from the environment, a literal dotenv assignment or the supplied default. |
| `core_compose_terminal DISPATCH [ARG...]` | For interactive command helpers, disables the `exec` pseudo-terminal when either end is redirected. Forwards arguments and status through the dispatch callback. |
| `core_valid_port PORT` | Checks one canonical decimal port from 1 through 65535. |
| `core_compose_ports [normalize]` | Validates distinct HTTP, HTTPS and viewer ports, defaulting to 80, 443 and 6080. The `normalize` policy accepts padded decimals for templates. Node callers use `composePorts(environment)` from `@magelens/core/compose-project/v1/ports` for that policy. The same module exports `viewerPort(environment)` for the current and legacy viewer settings. |
| `core_valid_compose_project NAME` | Checks a project name without printing it. |
| `core_compose_environment_project COMPOSE [ARG...]` | Prints the validated name resolved by `COMPOSE [ARG...] config --environment`. Requires one project name and a successful command. |
| `core_configure_application_domain FILE DEFAULT [REQUESTED]` | Selects the argument, environment, saved value or default, in that order. Prompts on a terminal before using the default. Lowercases and validates the hostname, saves it and exports `APPLICATION_DOMAIN`. |
| `core_resolve_compose_project FILE PIN DEFAULT [REQUESTED [MARKER...]]` | Selects and exports `COMPOSE_PROJECT_NAME` with the same precedence, without prompting or writing. Refuses a name that conflicts with the pin. For legacy checkouts, pass the paths that mark a prior installation. If any exists before the pin is written, the saved project name protects that database. |
| `core_save_compose_project FILE PIN` | Saves the resolved project and records its name. Call under the installation lock before creating volumes. |
| `core_check_compose_command RESOLVE VERIFY [ARG...]` | Reads global Compose options and calls `RESOLVE REQUESTED` with the project override or an empty string. Calls `VERIFY COMMAND` before commands other than `config` and `version`. Help and dry runs pass an empty command for read-only verification. |
| `core_dispatch_compose RESOLVE VERIFY EXECUTE [ARG...]` | Checks the request with `core_check_compose_command`. Forwards the original arguments to `EXECUTE` only on success and returns its status. |
| `core_compose_runner_probe RESOLVE VERIFY ROOT MODULES IMAGES [ARG...]` | Checks existing ownership without reserving storage. Runs the `runner` service from `ROOT/compose.yaml` in isolation with the existing `MODULES` volume. Pass an image override file or an empty string for `IMAGES`. The override must not declare volumes. No database volumes are included. The runner has no network and reads the checkout and installed dependencies through read-only mounts. It writes temporary files under `/tmp` and saves the selection under `.runtime/`. |
| `core_verify_compose_containers ROOT` | Checks running and stopped containers against the physical checkout path for projects without persistent database storage. |
| `core_verify_compose_checkout ROOT KEY LABEL [COMMAND]` | Checks running and stopped Compose containers against the physical checkout path, then checks the database volume owner. Omit COMMAND for a read-only installation preflight. |
| `core_compose_volume KEY` | Prints the exact existing volume name for the resolved project and volume key, or nothing if absent. |

Pass the project's defaults, paths, Compose volume key and checkout label. Declare the same label on the volume in Compose with the physical checkout path as its value. All helpers return nonzero on failure.

The checkout check includes every service with a Compose configuration hash. Standalone containers can inherit service labels from images and are excluded. Existing volumes must carry a matching checkout label even when no containers remain. For `up`, `run` and `create`, Core reserves a missing volume through Docker and inspects the winning label before allowing the command. A competing checkout cannot claim the same volume. Other commands leave missing volumes alone.

The dispatcher distinguishes Compose flags from their values, stops at `--` and treats everything after `run SERVICE` as service arguments. For example, `--dry-run run runner true` checks ownership without reserving storage. In `run runner program --dry-run` the flag belongs to the program and the command can create volumes. Discovery uses the separate runner probe because it actually runs the discovery command even on a stopped project.

The v1 files retain their existing formats. FILE is a dotenv file with literal assignments. The last matching assignment wins. Writes require an existing file, preserve its mode and replace duplicate assignments. PIN is a single lowercase Compose project name followed by a newline. Its parent directory must exist before saving.

```bash
source "$core/compose-project/v1/index.sh" || exit 1
resolve_project() {
    core_resolve_compose_project "$settings" "$pin" "$default_project" "$1"
}
verify_project() {
    core_verify_compose_checkout "$checkout" storage org.example.checkout "$1"
}
execute_compose() { docker compose "$@"; }
core_dispatch_compose resolve_project verify_project execute_compose "$@"
```

Run `npm test` for the standalone Bash contract. With Docker running, `bash compose-project/tests/volume-race.sh` checks concurrent first installs against a disposable volume.

## Adapter contracts

Use `@magelens/core/compose-project/v1/contract` in Node integration tests. `createWorkspace` stages an adapter’s commands, settings and Docker fixture in a temporary checkout. `disposable(t, prefix)` supplies just the temporary directory and cleanup. Register shared cases with `domainContract`, `defaultProject`, `projectContract`, `runnerContract` and `volumeContract`. Pass adapter settings, installation markers and integration callbacks so the tests can exercise the same commands as users.

To exercise two independent checkouts on a real Docker host, source `compose-project/v1/isolation.sh` from the verified package after loading the adapter. Run `core_compose_isolation ROOT PREFIX TEMP_DIRECTORY CHECKOUT_LABEL CHECKOUT_VARIABLE`. It builds two disposable Compose projects, checks help and dry runs before creation, verifies their services and database separation, and tears down its own projects on exit.
