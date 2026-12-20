// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {source, provenance, verifyInstalled} = require('./cypress-source/provenance.cjs');
const {verifyChrome} = require('./chrome.cjs');
const {runRegressions, verifyRegressions} = require('./regressions/run.cjs');
const {synchronize} = require('./sync-node-modules.cjs');

function verifyCypress(version) {
    require('node:assert/strict').equal(version, source.version, 'Cypress must match the pinned Core source build');
}

module.exports = {verifyCypress, source, provenance, verifyInstalled, verifyChrome, runRegressions, verifyRegressions, synchronize};
