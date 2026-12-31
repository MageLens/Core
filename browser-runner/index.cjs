// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {createRequire} = require('node:module');
const path = require('node:path');
const {source, provenance, verifyInstalled, verifyCypress} = require('./cypress-source/provenance.cjs');
const {launchCypress} = require('./cypress-spec.cjs');
const {verifyChrome} = require('./chrome.cjs');
const {runRegressions, verifyRegressions} = require('./regressions/run.cjs');
const {synchronize} = require('./sync-node-modules.cjs');

const {peerDependencies} = require('../package.json');
const runnerVersions = Object.freeze({
    cypress: source.version,
    '@cypress/code-coverage': peerDependencies['@cypress/code-coverage'],
    '@playwright/test': peerDependencies['@playwright/test']
});

function verifyPlaywright() {
    // Follow the same dependency chain as the test CLI, including nested installs.
    let load = createRequire(path.resolve('package.json'));
    for (const name of ['@playwright/test', 'playwright', 'playwright-core']) {
        const manifest = load.resolve(name + '/package.json');
        assert.equal(load(manifest).version, runnerVersions['@playwright/test'], name + ' must match the pinned Core version');
        load = createRequire(manifest);
    }
}

module.exports = {launchCypress, runnerVersions, verifyPlaywright, verifyCypress, source, provenance, verifyInstalled, verifyChrome, runRegressions, verifyRegressions, synchronize};
