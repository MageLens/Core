// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {runnerVersions, verifyPlaywright, source} = require('@magelens/core/browser-runner/v1');

test('both runner selections use the exact optional peers in the package and lock', () => {
    const manifest = require('../../package.json');
    const lock = require('../../package-lock.json').packages;
    assert.equal(runnerVersions.cypress, source.version);
    for (const name of ['cypress', '@cypress/code-coverage', '@playwright/test']) {
        assert.match(runnerVersions[name], /^\d+\.\d+\.\d+$/);
        for (const entry of [manifest, lock['']]) {
            assert.equal(entry.peerDependencies[name], runnerVersions[name]);
            assert.equal(entry.peerDependenciesMeta[name].optional, true);
        }
        assert.equal(lock['node_modules/' + name], undefined);
    }
});

test('the adapter tracked by Dependabot matches the optional coverage peer', () => {
    const {devDependencies} = require('./coverage/package.json');
    assert.equal(devDependencies['@cypress/code-coverage'], runnerVersions['@cypress/code-coverage']);
});

for (const stale of [null, '@playwright/test', 'playwright', 'playwright-core']) {
    test(stale ? 'reject a stale ' + stale : 'verify Playwright without Cypress', t => {
        const cwd = process.cwd();
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-versions-'));
        t.after(() => {
            process.chdir(cwd);
            fs.rmSync(root, {recursive: true, force: true});
        });
        process.chdir(root);
        function install(parent, name, version) {
            const directory = path.join(parent, 'node_modules', name);
            fs.mkdirSync(directory, {recursive: true});
            fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({name, version}));
            return directory;
        }
        const version = runnerVersions['@playwright/test'];
        const cli = install(root, '@playwright/test', stale === '@playwright/test' ? '0.0.0' : version);
        const library = install(root, 'playwright', version);
        install(root, 'playwright-core', version);
        if (stale === 'playwright') install(cli, stale, '0.0.0');
        if (stale === 'playwright-core') install(library, stale, '0.0.0');
        if (stale) assert.throws(verifyPlaywright, error => error.message.startsWith(stale + ' must match the pinned Core version'));
        else verifyPlaywright();
    });
}
