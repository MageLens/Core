// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Cypress starts its plugin in the config directory, inside the package.
process.chdir(process.env.CORE_PROJECT_ROOT);
const {selectedSuite} = require('./index.cjs');
const original = require(require('node:path').resolve('cypress.config.cjs'));
const {specs} = selectedSuite(process.env.CORE_SELECTION, 'cypress', process.env.CORE_SELECTION_ID);
// Cypress reads config in its plugin process. Keep the list out of CLI argv.
const specPattern = specs.map(file => file.replace(/[!*?()[\]{}+@|]/g, '\\$&'));
const {setupNodeEvents} = original.e2e;
module.exports = {...original, e2e: {...original.e2e, specPattern, async setupNodeEvents(on, config) {
    const configured = await setupNodeEvents?.(on, config) || config;
    return {...configured, specPattern};
}}};
