// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {provenance, source, verifyInstalled} = require('@magelens/core/browser-runner/v1');
test('local and CI runner validation rejects absent, stale and mismatched Cypress builds', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-cypress-build-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    const file = path.join(directory, 'build.json');
    assert.throws(() => verifyInstalled(file), /Rerun .\/install.sh/);
    fs.writeFileSync(file, JSON.stringify(provenance()));
    assert.deepEqual(verifyInstalled(file), provenance());
    for (const patch of [{commit: 'older'}, {version: '16.2.0'}, {patchSha256: 'stale'},
        {architecture: 'wrong'}, {distribution: 'stock'}, {buildNode: 'wrong'}]) {
        fs.writeFileSync(file, JSON.stringify({...provenance(), ...patch}));
        assert.throws(() => verifyInstalled(file), /missing or stale/);
    }
});
test('isolated runner regressions override and restore the shop URL on success and failure', async () => {
    const {runAgainstFixture} = require('../v1/regressions/run.cjs');
    const original = process.env.CYPRESS_BASE_URL;
    try {
        for (const previous of [undefined, 'https://shop.example.test']) {
            for (const failure of [false, true]) {
                if (previous === undefined) delete process.env.CYPRESS_BASE_URL;
                else process.env.CYPRESS_BASE_URL = previous;
                const cypress = {async run(options) {
                    await Promise.resolve();
                    assert.equal(process.env.CYPRESS_BASE_URL, 'http://localhost:8123');
                    assert.equal(options.project, '/isolated-project');
                    assert.equal(options.browser, 'chrome-for-testing');
                    if (failure) throw new Error('browser failed');
                    return {totalPassed: 11};
                }};
                const run = runAgainstFixture(cypress, {baseUrl: 'http://localhost:8123'}, '/isolated-project');
                if (failure) await assert.rejects(run, /browser failed/);
                else assert.deepEqual(await run, {totalPassed: 11});
                assert.equal(process.env.CYPRESS_BASE_URL, previous);
            }
        }
    } finally {
        if (original === undefined) delete process.env.CYPRESS_BASE_URL;
        else process.env.CYPRESS_BASE_URL = original;
    }
});

test('the Core peer pin selects the CLI and the exact binary without installing it for other tools', () => {
    const {verifyCypress} = require('@magelens/core/browser-runner/v1');
    const manifest = require('../../package.json');
    assert.equal(manifest.peerDependenciesMeta.cypress.optional, true);
    assert.match(source.version, /^\d+\.\d+\.\d+$/);
    verifyCypress(manifest.peerDependencies.cypress);
    for (const version of [undefined, 'latest', '0.0.0']) assert.throws(() => verifyCypress(version), /pinned Core/);
});

test('both browser runners require an exact Chrome for Testing version', () => {
    const {verifyChrome} = require('@magelens/core/browser-runner/v1');
    verifyChrome('123.4.5.6', '123.4.5.6');
    assert.throws(() => verifyChrome('123.4.5.7', '123.4.5.6'), /Unexpected Chrome/);
    assert.throws(() => verifyChrome('latest', 'latest'), /invalid Chrome/);
});

test('regression evidence requires all eleven passes, pinned Chrome and matching cross-platform provenance', () => {
    const {verifyRegressions} = require('@magelens/core/browser-runner/v1');
    const options = {chromeVersion: '123.4.5.6', architecture: 'arm64'};
    const report = {schema: 1, browserName: 'chrome-for-testing', browserVersion: options.chromeVersion,
        cypressVersion: source.version, totalTests: 11, totalPassed: 11, totalFailed: 0, totalPending: 0, totalSkipped: 0,
        build: provenance(options.architecture)};
    verifyRegressions(report, options);
    for (const change of [{schema: 2}, {browserName: 'electron'}, {browserVersion: '123.4.5.7'},
        {cypressVersion: '0.0.0'}, {totalTests: 10}, {totalPassed: 10}, {totalFailed: 1}, {totalPending: 1},
        {totalSkipped: 1}, {build: provenance('x64')}, {build: {...report.build, patchSha256: 'wrong'}}]) {
        assert.throws(() => verifyRegressions({...report, ...change}, options));
    }
});
