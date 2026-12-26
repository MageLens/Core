<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Maintain MageLens Core

Follow the [engineering-discipline skill](.agents/skills/engineering-discipline/SKILL.md) for changes to shared tools and their public contracts.

Use lowercase kebab-case for top-level tool directories and their public package subpaths, for example `environment-adapter/` and `@magelens/core/environment-adapter/v1`. Keep legacy subpaths as compatibility aliases while supported consumers use them.

Core owns the exact MageLens PCOV and `phpunit/php-code-coverage` versions for MageLens, PHPLens and MarkoLens. Update `php-coverage/v1/composer.json`, the PCOV archive checksum and the Composer lock together. Consumers select the Core tag and install its locked tools. Keep these pins out of consumer manifests and image recipes.
