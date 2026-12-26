// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {verifyCypress} = require('@magelens/core/browser-runner/v1');

verifyCypress(require('cypress/package.json').version);
const tasks = {};
require('@cypress/code-coverage/task')((event, handlers) => {
    if (event === 'task') Object.assign(tasks, handlers);
}, {expose: {}});
assert.equal(typeof tasks.combineCoverage, 'function');
assert.equal(typeof tasks.coverageReport, 'function');
