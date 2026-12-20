// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {source, provenance, verifyInstalled, verifyCypress} = require('./cypress-source/provenance.cjs');
const {verifyChrome} = require('./chrome.cjs');
const {runRegressions, verifyRegressions} = require('./regressions/run.cjs');
const {synchronize} = require('./sync-node-modules.cjs');

module.exports = {verifyCypress, source, provenance, verifyInstalled, verifyChrome, runRegressions, verifyRegressions, synchronize};
