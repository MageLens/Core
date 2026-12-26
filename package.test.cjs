// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const pkg = require('./package.json');

test('each packaged tool has a kebab-case directory and matching versioned export', () => {
    const tools = new Set(pkg.files.filter(file => file.includes('/')).map(file => file.split('/')[0]));
    for (const tool of tools) {
        assert.match(tool, /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/);
        const prefix = `./${tool}/`;
        const versions = Object.keys(pkg.exports).filter(name =>
            name.startsWith(prefix) && /^v[1-9]\d*$/.test(name.slice(prefix.length)));
        assert.ok(versions.length, `Missing versioned export for ${tool}`);
        for (const name of versions) {
            const entry = require.resolve(pkg.name + name.slice(1));
            assert.ok(entry.startsWith(path.join(__dirname, tool) + path.sep), `Wrong directory for ${name}`);
        }
    }
});
