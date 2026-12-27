<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Maintain MageLens Core

Follow the [engineering-discipline skill](.agents/skills/engineering-discipline/SKILL.md) for changes to shared tools and their public contracts.

## Keep Core independent of its consumers

Core must work without knowing which projects use it. Never name consumers or branch on their identity in Core code, tests, examples or documentation. Describe and test each tool through its inputs, outputs and behavior. Keep project-specific paths, workflows and integration logic in the consuming repository. Use configuration or adapter contracts when behavior needs to vary.

## Move shared code completely

When moving code from a downstream repository into Core, prepare both sides in the same change. The Core addition and the downstream deletion and replacement calls must be available for review together. Never defer removal to a follow-up.

A migration is complete when Core owns the only implementation. Remove the old code, tracked copies, generators that reproduce it and local fallbacks from every migrating repository. Keep only the dependency pin, verified loading, configuration and calls to the public API. Compatibility aliases must delegate to the same implementation.

Link the pull requests in both directions. In the PR descriptions, map each removed file or function to its new Core entry point and show where the downstream code calls it. Explain what stays local and why. Include the verification results for both sides.

Keep the PRs in draft while either side is missing. Do not ship the Core extraction alone. Verify the pinned package in each migrating repository and check for retained copies before marking the migration complete.

## Version tags

Use plain numeric tags such as `v0.10.0` that match the package version. Keep feature names and explanations in the pull request. Never move an existing tag.

## Module naming

Use lowercase kebab-case for top-level tool directories and their public package subpaths, for example `environment-adapter/` and `@magelens/core/environment-adapter/v1`. Keep legacy subpaths as compatibility aliases while supported consumers use them.

## PHP dependency versions

Core alone pins the exact versions of `ext-pcov` and `phpunit/php-code-coverage`. Update `php-coverage/v1/composer.json`, the PCOV archive checksum and the Composer lock together. Consumers select the Core tag and install its locked tools. Keep these pins out of consumer manifests and image recipes.
