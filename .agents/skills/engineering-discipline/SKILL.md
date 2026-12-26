---
name: engineering-discipline
description: Maintain shared tools in MageLens Core, including tool directories, versioned data contracts and tagged package dependencies.
---
<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Engineering discipline

- Give every Core tool a dedicated top-level subdirectory. Keep its source, assets, templates, tests and documentation together. For example, keep reporting code and the report stylesheet in `shared-coverage/`.
- Expose each tool through a versioned package subpath. Keep the root package focused on distribution and dependency metadata. Keep platform-specific integrations in their consuming repositories.
- Version persisted data independently of the Core package and check the version at reader boundaries. Preserve compatible readers for supported consumers when introducing a breaking change.
- Keep the root package version and Git tag aligned. Pin exact immutable tags and archive integrity in consumers. Read [Core versioning](../../../README.md#versioning) before creating a tag or changing a consumer pin.
- Before closing a migration, check each consuming diff for retained implementations, including renamed files and generated copies. Exercise the pinned dependency from a clean checkout and check that missing or corrupt dependencies fail safely.
- Test the affected tool and verify the tagged package in its consumer when changing a public contract.

## Check a migration

From the Core repository, run `node .agents/skills/engineering-discipline/check-copies.cjs CHECKOUT REVISION CORE_TAG` for each migrating checkout. Use the candidate commit and its pinned Core tag. The check compares Git file contents across all tools and fails on exact copies, even under different names. Review the diff for partial or modified copies as well.
