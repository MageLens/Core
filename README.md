<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# MageLens Core

MageLens Core is a library of platform-independent tools for [MageLens](https://github.com/MageLens/MageLens) projects. Each tool owns a top-level subdirectory containing its implementation, assets, tests and documentation.

- [Browser runner](browser-runner/README.md) installs pinned Chrome, builds Cypress and verifies both browser runners.
- [Environment adapter](environment-adapter/README.md) gives MageLens host commands access to the application containers of a development environment.
- [Istanbul coverage](istanbul-coverage/README.md) validates and merges browser counters with the zero-hit file inventory.
- [PHP coverage](php-coverage/README.md) pins PCOV and php-code-coverage for MageLens, PHPLens and MarkoLens, coordinates collection and maps verified lines to original sources and test attempts.
- [Shared coverage](shared-coverage/README.md) renders coverage reports and adapts JavaScript, template, XML and HTML audit data.

## Versioning

Use one immutable SemVer Git tag per Core package version, in the form `v<version>`. Use SemVer prerelease tags such as `v0.1.0-report-preview.1` for review builds. Keep the tag and the root package version in sync. Create a new tag for each version.

Each consumer pins its own Core tag and commits the lockfile with the archive integrity. For example, use the tag archive as the `@magelens/core` dependency:

```json
{
  "devDependencies": {
    "@magelens/core": "https://codeload.github.com/MageLens/Core/tar.gz/refs/tags/v0.1.0-report-preview.1"
  }
}
```

MageLens sets this pin in `compose/dependencies.yaml` and synchronizes its contributor and runtime package locks. A different project or MageLens release can select another tag.

Each tool has a lowercase kebab-case directory and a matching `@magelens/core/<tool>/v1` package entry point. For example, `require.resolve('@magelens/core/php-coverage/v1')` locates the PHP entry file. Put breaking data or API changes behind a new schema version and matching subpath. Keep the existing subpath while supported consumers use it.

Run `npm ci` and `npm test` from the Core repository root. Run `npm run test:php` with Docker for the native PCOV and Clover checks.
