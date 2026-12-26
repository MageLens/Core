<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Maintain MageLens Core

Follow the [engineering-discipline skill](.agents/skills/engineering-discipline/SKILL.md) for changes to shared tools and their public contracts.

Use lowercase kebab-case for top-level tool directories and their public package subpaths, for example `environment-adapter/` and `@magelens/core/environment-adapter/v1`. Keep legacy subpaths as compatibility aliases while supported consumers use them.
