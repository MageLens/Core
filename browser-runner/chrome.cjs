// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');

function verifyChrome(actual, expected = process.env.CHROME_VERSION) {
    assert.match(expected, /^\d+\.\d+\.\d+\.\d+$/, 'Missing or invalid Chrome for Testing pin');
    assert.equal(actual, expected, 'Unexpected Chrome for Testing version');
}
module.exports = {verifyChrome};
