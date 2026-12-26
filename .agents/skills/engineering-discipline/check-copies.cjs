// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {spawn} = require('node:child_process');
const path = require('node:path');
const core = path.resolve(__dirname, '../../..');
const [checkout, revision = 'HEAD', tag = 'HEAD'] = process.argv.slice(2);
if (!checkout) throw new Error('Expected CHECKOUT [REVISION [CORE_TAG]]');

function scanBlobs(cwd, ref, visit) {
    return new Promise((resolve, reject) => {
        const git = spawn('git', ['ls-tree', '-rz', '--full-tree', '--end-of-options', ref], {
            cwd, stdio: ['ignore', 'pipe', 'inherit']
        });
        git.on('error', reject);
        let pending = '';
        git.stdout.on('error', reject);
        git.stdout.setEncoding('utf8').on('data', chunk => {
            const entries = (pending + chunk).split('\0');
            pending = entries.pop();
            for (const entry of entries) {
                const match = /^100[0-7]+ blob ([a-f0-9]+)\t(.+)$/s.exec(entry);
                if (match) visit(match[1], match[2]);
            }
        });
        git.on('close', code => {
            if (code !== 0 || pending) reject(new Error('Incomplete Git tree for ' + ref));
            else resolve();
        });
    });
}

async function checkCopies() {
    // Older tags use environmentAdapter instead of environment-adapter.
    const tools = new Map();
    await scanBlobs(core, tag, (hash, file) => {
        if (!/^[a-z][a-zA-Z0-9-]*\//.test(file) || file.includes('/tests/') || /\.(md|license)$/.test(file)) return;
        tools.set(hash, file);
    });
    await scanBlobs(checkout, revision, (hash, file) => {
        if (!tools.has(hash)) return;
        console.error(file + ' duplicates ' + tools.get(hash));
        process.exitCode = 1;
    });
}

checkCopies().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
