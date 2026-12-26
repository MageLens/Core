// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

test('versioned adapter imports resolve to the same scripts through both spellings', () => {
    const adapters = require('@magelens/core/environment-adapter/v1');
    for (const name of ['ddev', 'markshust', 'warden']) {
        const script = `${name}.sh`;
        const current = require.resolve(`@magelens/core/environment-adapter/v1/${script}`);
        assert.equal(adapters[name], current);
        assert.equal(current, path.resolve(__dirname, '../v1', script));
        assert.equal(require.resolve(`@magelens/core/environmentAdapter/v1/${script}`), current);
    }
});
