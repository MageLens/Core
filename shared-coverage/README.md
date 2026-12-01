<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Shared coverage

`@magelens/core/shared-coverage/v1` exposes the v1 HTML renderer and adapters for Istanbul JavaScript counters, HTML/PHTML templates, XML line coverage and HTML validation. Adapters retain native units and distinguish missing measurements from eligible units with zero hits. Collector input schemas remain owned by their respective collectors.

Use `writeStyles(output)` once per offline report directory. Render shared tables, source views and accordions with `render(name, view)` and write pages with `writePage(output, file, view)`. Links and asset locations are relative to the report directory.

Use `versionReportData(data)` to stamp serialized report views with `schemaVersion: 1`. MageLens uses this version on the overview summary and the directory view data. The directory view reads `directories`, `files` and `embedded`, and checks the schema version before using them. Test attribution inputs keep the collector's own schema version.

The theme uses the [php-code-coverage 14.5.2 stylesheet and default palette](https://github.com/sebastianbergmann/php-code-coverage/tree/14.5.2/src/Report/Html), distributed under its [BSD 3-Clause license](assets/php-code-coverage.LICENSE). The generated report includes the license alongside the stylesheet.

`hierarchy.combineLines` merges platform-neutral collector maps keyed by original source line. `hierarchy.lineTotals` counts each measured line once, and `hierarchy.directoryTotals` rolls those file totals up the directory tree. `writeTreeScript` writes the offline directory browser. Its schema-v1 payload accepts directory totals, file totals and relative source links; the browser skips single-child folder chains while retaining direct links to every original directory. Consumers decide which files and observations belong to a report view.

Use `renderDirectory` with the same model and `renderSource` with the selected line map to keep filtered reports visually consistent. Supply collector-specific measurement notes through `guide`.
