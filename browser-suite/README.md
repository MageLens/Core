<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Browser suite

Use `@magelens/core/browser-suite/v1` from Node and `@magelens/core/browser-suite/v1/browser` from browser support files.

Both entry points expose `newCoverageId()` for run, attempt and snapshot identifiers. It returns 16 random bytes as 32 lowercase hexadecimal characters. Use `isCoverageId(value)` to check a candidate without coercion. Both functions can be serialized into a page without a module loader.

## Warm-up

Run warm-up before starting collection. `warmupPaths(fixtures)` visits the root first and deduplicates each fixture's optional `warmupPaths` array in order. Only origin-relative paths starting with one slash are accepted.

- Pass `cypressWarmupOptions({projectFixtures, specPattern, supportFile, screenshotsFolder})` to a separate Cypress run. Register diagnostics instead of coverage tasks when `config.expose.warmup` is true. Use `visitWarmupPages` as the test body and call `installCypressWarmup({initialize, inspect, checkReady, onReady})` in the dedicated support file. The optional callbacks initialize each window, extend diagnostics, assert readiness and inspect the ready page. Register a `warmup:diagnostics` task for each test's final state. Use `pendingModules(win)` to inspect unresolved RequireJS dependencies.
- Await `warmupPlaywright({chromium, baseURL, projectFixtures, initialize, onReady})`. The optional `initialize(context)` may return a final check. Use `onReady(page)` for diagnostics after network idle, including on hash routes that stay in the same document. HTTP failures and uncaught application errors reject the run. The browser closes before a successful schema 1 summary is returned.

Install `disablePageTransitions` before document scripts in measured runs as well. Use Cypress's `window:before:load` event or Playwright's `context.addInitScript`.

## Test results

Call `cypressResults(runId, result)` or `playwrightResults(runId, status, suite.allTests(), {annotation, useOutcome})`. In the Playwright browser fixture, store the JSON returned by `await playwrightBrowser(browser)` as the description of the named annotation on each attempt. Missing or conflicting browser evidence across attempts or tests produces a null browser. Static skips need no annotation.

Schema 1 reports contain the run ID, runner, status, browser identity, specs, test titles and states, and runner totals. Cypress specs include paths and test counts. Playwright uses the enclosing file suite to identify the spec even when a shared helper registers the test. Playwright defaults to final attempt status and counts timeouts and interruptions as failures. Set `useOutcome` to honor expected failures and successful retries. Tests without results are pending. `suiteInterrupted(report)` checks the run, individual test states and the interruption marker retained across retries. An interrupted attempt or unexpected Playwright worker exit blocks success and publication even if a later attempt passes.

Save the report before deciding how to handle failures. Use `testOutcome(report, {expectedSpecs})` to validate a browser report even when tests failed. It checks the schema, runner, selection, spec counts and individual results. It throws on inconsistent evidence and returns `{status, passed, failed, failedTests}` for a valid report. Skipped and pending tests do not count as executed. Use `executedTests(outcome)` for the executed count. Use [the coverage command](../coverage-command/README.md#publication-checks) to check run identity and exit status during publication.

For results without a browser selection, `testOutcome(report, {requireDetails: true})` checks every test against the totals. Use `testOutcome(report)` for aggregate summaries. Any supplied test details are always checked.

`suitePassed(report, expectedSpecs, {allowSkipped, allowPending})` requires schema 1, the exact nonempty spec inventory and a successful run. Both options default to false. Individual test states must match the totals. Cypress spec counts must add up to the test count. Playwright reports must have at least as many tests as specs. Use `matchesSpecs` for the inventory check alone and `validCounts` for aggregate totals. A reporter alone cannot confirm completion. `completionStatus(runner, report, exitCode)` checks native evidence and wrapper agreement, returning `passed` or `failed` only for completed suites with consistent details. Other classifications include `interrupted`, `timeout`, `launch-failure`, `infrastructure`, `incomplete` and `invalid`. Use `suiteCompleted(runner, report)` to inspect native completion alone. The coverage command also verifies wrapper status and inventory before publication.

## Playwright fixtures

Use `browserIdentityFixture(annotation)` as an automatic fixture. Pass the context, fixture continuation, Playwright assertion function and an optional first-error callback to `observeApplicationErrors`. It observes existing and newly opened pages and removes its listeners during teardown.

`readCoverageRun()` reads the current `coverage/run.json` and rejects invalid coverage IDs. `withPlaywrightCoverage(context, baseURL, use, options)` sets the current run cookie and optional `attempt` cookie. The default publisher sends the full Istanbul map on an interval, on page hide and at explicit teardown. Set `publisherOptions.incremental` to transfer acknowledged source maps only once per document. Set `publisherOptions.observer` to the name of a window property with a `snapshot()` method and call `recordCoverageSnapshot(snapshots, payload, onObservation)` in `receive(snapshots, payload)` for additional evidence. Custom `publisher(binding)` hooks can install their own flush method at `window[binding + '_flush']`. Optional `initialize`, `beforeMerge`, `onCollected` and `onError` callbacks preserve framework evidence and publication rules. A failed transfer during page close remains visible as `flushFailed` even if the final transfer succeeds.

Use `registerCypressWarmup()` in the dedicated warm-up spec. Set `requireModules: true` on `installCypressWarmup` for pages that must finish loading RequireJS modules before collection.

Use `installCypressCoverage({attempt, onSnapshot})` from `@magelens/core/browser-suite/v1/browser` to collect page maps by identity. The optional callbacks attach each structured clone to its test attempt. Call `setCoverageCookies(attempt)` before the first visit and after clearing a browser session.
