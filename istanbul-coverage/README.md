<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Istanbul coverage

Use `@magelens/core/istanbul-coverage/v1` with `istanbul-lib-coverage` 3.2.2. The platform selects source files, instruments them, verifies the run and original sources, and renders the reports. Templates stay with the platform.

## Standalone JavaScript reports

Call `createScope(files, config, {sourceRoot, exclusion})` with paths relative to the source root. The optional `exclusion(file, configured)` callback returns the applicable exclusion entry or a falsy value to include the file. The default uses the configured entry. Core checks exclusions, replacements, libraries and required assets. Save the returned schema-v1 scope with the current run ID in `run`. Keep `requiredExecuted` as an array of unique included paths, even when empty.

```js
const {browserInputs, mergeCoverage} = require('@magelens/core/istanbul-coverage/v1');
const maps = mergeCoverage({
    runId: run.id, scope, sourceRoot: 'src', baseline,
    inputs: browserInputs(run.runner, {snapshots}),
    isExcluded
});
```

`browserInputs` reads Cypress's `out.json` or Playwright's `playwright-*.json` files from `.nyc_output`. Set `directory` to change the input directory. Pass `snapshots` as a list of accepted Playwright paths to restrict collection to those files. An empty list collects no hits. Playwright rejects duplicate resolved paths and files outside the `playwright-*.json` naming pattern, including the generated `out.json` aggregate.

`createSourceScope(files, config, options)` converts checkout paths to source-relative paths with `sourcePath`. Declare an `accept` predicate, an `exclude` predicate, the exclusion `reason` and whether `configuredFirst` should preserve a configured reason over the automatic one.

`mergeCoverage` checks the scope version and run, matches the baseline inventory to the scope and requires a statement hit for each required asset. Pass the same `sourceRoot` used for preparation to verify each source against its absolute coverage path. When omitted, Core infers one common root from the first entry. It returns independent Istanbul maps for `all`, `application` and `libraries`.

## Other collectors

`mergeCounters({baseline, inputs, isExcluded, adjust})` returns the complete map without grouping. Supply raw Istanbul objects keyed by file path. Use `{}` for an empty map. Both merge functions reject `null`, arrays and filenames in place of file records. Each input must represent independent hits. For cumulative uploads, first keep the maximum value of each counter per document.

Both merge functions check the zero-hit baseline, filter paths through the optional `isExcluded` predicate and validate each snapshot's maps and counts before adding by counter ID. Even unvisited files need one zero counter per mapped statement and function, and one per branch location. Locations require ordered start and end positions with one-based lines and zero-based columns. Istanbul's implicit `else` can have empty positions. In-memory maps from `lastFileCoverage()` and their JSON snapshots can be used together. The optional `adjust(map)` callback can subtract skipped attempts before required execution is checked.

`reportBrowser(run, options)` reads the hash-bound baseline and scope, merges the selected browser inputs and renders the three Istanbul groups. Supply `createContext` and `reports` from the installed Istanbul packages. Options include `snapshots`, `exclusions(scope)`, `adjust`, `aggregate`, `html`, `render` and `unsupported`. Use `artifactBytes(file, label)` for regular cached files and `preparedJson(file, digest, label)` to verify a prepared JSON artifact before parsing it.

Use `instrumentScope(scope, {createInstrumenter, targetRoot, coverageGlobalScope, esModules, typescript})` with the installed Istanbul factory. The target must contain disposable copies of each included source. The function instruments those copies, writes `.runtime/js-baseline.json` and returns its SHA-256 digest for `prepareRun`. Use `digest(bytes)` to verify cached inputs. Host tools can import the same function from `@magelens/core/istanbul-coverage/v1/artifacts` without installing the reporting backends.

## Adapter tests

Import `@magelens/core/istanbul-coverage/v1/contract` in Node tests. Call `scopeContract(createJavascriptScope, {unvisited, original, minified, excluded, example})` with source-relative fixture paths to register scope selection and validation checks.

Use `loadedSource` and `writeGroupFixture(write, loaded, library)` alongside an unvisited function in the adapter's source language. After preparation, execute the instrumented files, save the counters to `browserInput(runner)` and run the real reporter. Call `checkGroups({root, loaded, unvisited, library})` to verify each output inventory and the statement, function and branch totals. Use `checkRebuild(report, root)` with a synchronous reporter callback to verify that rebuilding a Playwright report produces identical counters. Both checks default to the current directory.
