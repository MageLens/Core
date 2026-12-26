// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {execFileSync} = require('node:child_process');
const path = require('node:path');
const core = path.resolve(__dirname, '../../..');
const [checkout, revision = 'HEAD', tag = 'HEAD'] = process.argv.slice(2);
if (!checkout) throw new Error('Expected CHECKOUT [REVISION [CORE_TAG]]');

function blobs(cwd, ref) {
    const tree = execFileSync('git', ['ls-tree', '-rz', '--full-tree', '--end-of-options', ref], {cwd, encoding: 'utf8'});
    return tree.split('\0').flatMap(entry => {
        const match = /^100[0-7]+ blob ([a-f0-9]+)\t(.+)$/s.exec(entry);
        return match ? [[match[1], match[2]]] : [];
    });
}

// A blob ID follows the file contents even when a copy has a different name.
const tools = new Map(blobs(core, tag).filter(([, file]) =>
    /^[a-z][a-z0-9-]*\//.test(file) && !file.includes('/tests/') && !/\.(md|license)$/.test(file)));
for (const [hash, file] of blobs(checkout, revision)) {
    if (!tools.has(hash)) continue;
    console.error(file + ' duplicates ' + tools.get(hash));
    process.exitCode = 1;
}
