<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# MageLens Core

MageLens Core provides platform-independent tools for browser testing and coverage reporting. Each tool owns a top-level subdirectory containing its implementation, assets, tests and documentation.

- [Browser runner](browser-runner/README.md) installs pinned Chrome, builds Cypress and verifies both browser runners.
- [Browser suite](browser-suite/README.md) warms pages outside coverage collection and checks Cypress and Playwright results.
- [Compose project](compose-project/README.md) validates domains, saves project names and checks container and database volume ownership before running Compose.
- [Coverage command](coverage-command/README.md) validates installation profiles and options, locks workflows and compares selected specs with browser results.
- [Environment adapter](environment-adapter/README.md) lets host commands run in development containers.
- [Istanbul coverage](istanbul-coverage/README.md) validates and merges browser counters with the zero-hit file inventory.
- [PHP coverage](php-coverage/README.md) pins PCOV and php-code-coverage, coordinates collection and maps verified lines to original sources and test attempts.
- [Shared coverage](shared-coverage/README.md) renders coverage reports and adapts JavaScript, template, XML and HTML audit data.

## Using shared tools

Keep each implementation in Core. Remove the previous implementation when adopting a tool, including any bundled or generated copies in source control. Consumers supply configuration and call the versioned entry point.

When a host command runs before package installation, it can fetch the pinned tag archive and cache it outside the checkout. Verify the archive against the locked checksum before each use. Stop on failure. A verified cache supports offline use after the first download.

## Versioning

Use one immutable Git tag per Core package version in the form `vMAJOR.MINOR.PATCH`. Match the root package version and describe the changes in the pull request.

Each consumer pins its own Core tag and commits the lockfile with the archive integrity. For example, use the tag archive as the `@magelens/core` dependency:

```json
{
  "devDependencies": {
    "@magelens/core": "https://codeload.github.com/MageLens/Core/tar.gz/refs/tags/v0.9.0"
  }
}
```

Each tool has a lowercase kebab-case directory and a matching `@magelens/core/<tool>/v1` package entry point. For example, `require.resolve('@magelens/core/php-coverage/v1')` locates the PHP entry file. Put breaking data or API changes behind a new schema version and matching subpath. Keep the existing subpath while supported consumers use it.

Run `npm ci` and `npm test` from the Core repository root. Run `npm run test:php` with Docker for the native PCOV and Clover checks.
