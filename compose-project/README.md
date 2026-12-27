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
| `core_configure_application_domain FILE DEFAULT [REQUESTED]` | Selects the argument, environment, saved value or default, in that order. Prompts on a terminal before using the default. Lowercases and validates the hostname, saves it and exports `APPLICATION_DOMAIN`. |
| `core_resolve_compose_project FILE PIN DEFAULT [REQUESTED]` | Selects and exports `COMPOSE_PROJECT_NAME` with the same precedence, without prompting or writing. Refuses a name that conflicts with the pin. |
| `core_save_compose_project FILE PIN` | Saves the resolved project and records its name. Call under the installation lock before creating volumes. |
| `core_check_compose_command RESOLVE VERIFY [ARG...]` | Reads global Compose options and calls `RESOLVE REQUESTED` with the project override or an empty string. Calls `VERIFY COMMAND` before commands other than `config` and `version`. Dispatch the original arguments only on success. |
| `core_verify_compose_containers ROOT` | Checks running and stopped containers against the physical checkout path for projects without persistent database storage. |
| `core_verify_compose_checkout ROOT KEY LABEL [COMMAND]` | Checks running and stopped Compose containers against the physical checkout path, then checks the database volume owner. Omit COMMAND for a read-only installation preflight. |
| `core_compose_volume KEY` | Prints the exact existing volume name for the resolved project and volume key, or nothing if absent. |

Pass the project's defaults, paths, Compose volume key and checkout label. Declare the same label on the volume in Compose with the physical checkout path as its value. All helpers return nonzero on failure.

The checkout check includes every service with a Compose configuration hash. Standalone containers can inherit service labels from images and are excluded. Existing volumes must carry a matching checkout label even when no containers remain. For `up`, `run` and `create`, Core reserves a missing volume through Docker and inspects the winning label before allowing the command. A competing checkout cannot claim the same volume. Other commands leave missing volumes alone.

The v1 files retain their existing formats. FILE is a dotenv file with literal assignments. The last matching assignment wins. Writes require an existing file, preserve its mode and replace duplicate assignments. PIN is a single lowercase Compose project name followed by a newline. Its parent directory must exist before saving.

```bash
source "$core/compose-project/v1/index.sh" || exit 1
resolve_project() {
    core_resolve_compose_project "$settings" "$pin" "$default_project" "$1"
}
verify_project() {
    core_verify_compose_checkout "$checkout" storage org.example.checkout "$1"
}
core_check_compose_command resolve_project verify_project "$@" && docker compose "$@"
```

Run `npm test` for the standalone Bash contract. With Docker running, `bash compose-project/tests/volume-race.sh` checks concurrent first installs against a disposable volume.
