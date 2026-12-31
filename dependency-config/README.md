<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Dependency configuration v1

The public shell module is `@magelens/core/dependency-config/v1`. Before package installation, pin the raw module to the same immutable revision and independently pin its SHA-512. Read the cached or downloaded text into memory, verify the bytes including the final newline and source that verified text. Call `core_cache_loader PATH TEXT` to atomically store it. Keep leading help ahead of this bootstrap.

Use `core_configure_dependencies TRANSPORT FILE PRINT TYPE:KEY...` for a flat YAML mapping. Supply `curl` or `wget`, an empty print option or `--print-pins`, and the required fields. Each field is a quoted string. Blank lines, comments and CRLF are accepted. Unknown keys, duplicates, unsafe syntax and missing fields fail before any pins are exported. Supported types are `version`, `release`, `browser`, `image`, `digest`, `sha256`, `sha512`, `revision` and `custom`. For the last type implement `adapter_dependency KEY VALUE`. For independent schemas use `core_read_dependencies FILE PRINT TYPE:KEY...`.

`CORE_VERSION` and `CORE_SHA512` select a tag archive. During coordinated development declare `revision:CORE_REVISION` to require an exact commit instead. A project without YAML calls `core_select_package VERSION SHA512 REVISION TRANSPORT` directly, passing an empty revision for a tag. Use `core_say` for progress and `core_fail` to print a diagnostic and exit 1. Use the resulting `CORE_ARCHIVE_URL` for image builds. `verified_core_archive` downloads into a temporary file on a cache miss, checks every read and prints the path. `source_core MEMBER...` loads versioned shell modules. `load_compose` loads both Compose ownership and the coverage command.

Use `--print-all` for complete dependency provenance, including checksums. The `@magelens/core/dependency-config/v1/npm` export supplies `npmPins(env, packages)`, returning a validated URL, version and npm integrity through the same shell rules.

After host verification, `core_stage_cache CACHE_HOME` prepares both files for an offline disposable environment. All subsequent uses verify the bootstrap and archive again.

Host-side CommonJS checks can run as `core_host_node SCRIPT [ARG...]` after selecting a package. This exposes built-in-only APIs such as `@magelens/core/shared-coverage/v1/data` and `@magelens/core/istanbul-coverage/v1/artifacts` through a disposable verified archive. A Node 24 resolution hook keeps stale local packages from shadowing the archive. The application and its installed modules stay unchanged. Use the normal locked npm installation for APIs with external dependencies.
