<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# MageLens Core

MageLens Core contains platform-independent coverage reporting components for [MageLens](https://github.com/MageLens/MageLens) integrations.

The Node.js package exposes a shared HTML renderer and adapters for Istanbul JavaScript counters, HTML/PHTML template coverage, XML line coverage, and HTML validation findings. The adapters retain native units and distinguish missing measurements from eligible units with no hits. Applications supply their own report paths and collector data.

Use `writeStyles(output)` once for an offline report directory. Render the shared tables, source views, or accordions with `render(name, view)` and write pages with `writePage(output, file, view)`. Paths are relative to the report directory. Use each adapter to convert the collector's native records into file metrics, line states, and any available detail.

The shared styles use the [php-code-coverage 14.5.2 stylesheet and default palette](https://github.com/sebastianbergmann/php-code-coverage/tree/14.5.2/src/Report/Html), distributed under its [BSD 3-Clause license](assets/php-code-coverage.LICENSE). `writeStyles` includes the license alongside the generated stylesheet.

Run `npm ci` and `npm test` to verify the renderer and adapters.
