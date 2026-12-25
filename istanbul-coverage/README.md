<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Istanbul coverage

Use `@magelens/core/istanbul-coverage/v1` with `istanbul-lib-coverage` 3.2.2. The platform selects source files, instruments them, verifies the run and original sources, and renders the reports. Templates stay with the platform.

## Standalone JavaScript reports

Call `createScope(files, config, {sourceRoot, exclusion})` with paths relative to the source root. The optional `exclusion(file, configured)` callback returns the applicable exclusion entry or a falsy value to include the file. The default uses the configured entry. Core checks exclusions, replacements, libraries and required assets. Save the returned schema-v1 scope with the current run ID in `run`.

```js
const {browserInputs, mergeCoverage} = require('@magelens/core/istanbul-coverage/v1');
const maps = mergeCoverage({
    runId: run.id, scope, baseline,
    inputs: browserInputs(run.runner, {snapshots}),
    isExcluded
});
```

`browserInputs` reads Cypress's `out.json` or Playwright's `playwright-*.json` files from `.nyc_output`. Set `directory` to change the input directory. Pass `snapshots` as a list of accepted Playwright paths to restrict collection to those files. An empty list collects no hits.

`mergeCoverage` checks the scope version and run, matches the baseline inventory to the scope and requires a statement hit for each required asset. It returns independent Istanbul maps for `all`, `application` and `libraries`.

## Other collectors

`mergeCounters({baseline, inputs, isExcluded, adjust})` returns the complete map without grouping. Supply raw Istanbul objects keyed by file path. Each input must represent independent hits. For cumulative uploads, first keep the maximum value of each counter per document.

Both merge functions check the zero-hit baseline, filter paths through the optional `isExcluded` predicate and validate each snapshot's maps and counts before adding by counter ID. Unvisited files retain zero hits. The optional `adjust(map)` callback can subtract skipped attempts before required execution is checked.
