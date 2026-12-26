<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Browser runner

Use the same Core tag and SHA-512 lock entry for the Docker recipe, the runtime package and CI. The optional `cypress` peer in [Core's manifest](../package.json) pins the CLI and the source build together. A report-only or Playwright-only install can omit Cypress.

The Core tag selects the runner version. When upgrading from `v0.4.0-browser-runner.1`, change Dockerfile, build context and script paths from `browser-runner/v1/` to `browser-runner/`. Use `@magelens/core/browser-runner/v1` for Node imports. The older `@magelens/core/browser-runner` import remains available as an alias.

## Build a runner

1. Extract the verified Core archive to `.runtime/core/` or copy the installed `node_modules/@magelens/core/` there. Include its manifest and `browser-runner/cypress-source/` in the Docker context.
2. Provide the application's locked `package.json` and `package-lock.json` in the build root. Include `.runtime/template-package/` for any local npm tarballs, leaving it empty when unused.
3. Build `.runtime/core/browser-runner/Dockerfile` using the `cypress` or `playwright` target. Pass Debian Bookworm Node images in `RUNNER_IMAGE` and `PLAYWRIGHT_RUNNER_IMAGE`. Set `CHROME_VERSION`, `CHROME_LINUX_X64_SHA256` and `CHROME_LINUX_ARM64_SHA256` to an exact Chrome for Testing release and its archive digests. Set `RUNNER_BRAND` for the desktop title and optionally override `RUNNER_COMMAND` at runtime.

The image starts a read-only desktop. Its health check covers the display, VNC handshake, noVNC page and Chrome executable. When mounting the project at `/workspace`, mount a dedicated dependency volume at `/workspace/node_modules` and run `node /opt/magelens/sync-node-modules.cjs` before using it. Synchronization replaces stale contents of that volume. It rejects a symlink at the volume root or its marker before reading the marker or clearing files.

For host-side Linux checks, run `bash node_modules/@magelens/core/browser-runner/install-chrome.sh DESTINATION` with the same Chrome environment variables. The destination must be new.

## Verify the build

Run `bash node_modules/@magelens/core/browser-runner/check-container.sh IMAGE` to test graceful and forced restarts. Add `--cypress-regressions` for a Cypress image. In a running container, use `node /opt/magelens/browser-smoke.cjs` or `node /opt/magelens/regressions/run.cjs [OUTPUT_DIRECTORY]`. Cypress smoke checks and regression runs in one Node process run one at a time. Each selects its own spec, verifies the test names and outcomes, and restores the original base URL and spec pattern even on failure. The regression suite writes `coverage/cypress-runner-results.json` only after checking the spec path, all eleven test titles and passing outcomes, Chrome version and Cypress build.

Run `verifyInstalled()` from the directory that loads Cypress. Core uses the project's Cypress CLI to resolve the cache, honors an explicit binary override and checks the metadata beside the resolved executable. A redirected binary without matching metadata fails before tests start.

Import `@magelens/core/browser-runner/v1` for `source`, `provenance(architecture)`, `verifyInstalled()`, `verifyCypress(version)`, `verifyChrome(actual, expected)` and `verifyRegressions(report, {chromeVersion, architecture})`. Schema 1 requires eleven passes, pinned Chrome, the Cypress version and matching upstream commit, patch digest, build Node and architecture. The original Cypress build record remains compatible with existing images.

## Upgrade Cypress

Change the exact peer in Core and update its lockfile. Review the upstream commit, build Node, Electron dictionary and source patch together. Run the upstream checks and the eleven regressions on the new binary. Remove the patch and source build when an upstream release passes them.

After selecting a new Core tag, regenerate the consumer's exact CLI dependency and lock from the Core peer. Run this from the consumer directory with the matching Core checkout.

```bash
version=$(node -p "require('/path/to/Core/package.json').peerDependencies.cypress")
npm install --package-lock-only --ignore-scripts --save-dev --save-exact "cypress@$version" "@magelens/core@$CORE_TAG_URL"
```

For a project with Core in production dependencies, retain its dependency group when updating the tag. The runner build rejects a CLI that differs from the peer.
