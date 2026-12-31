// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {provenance, source, verifyInstalled, runRegressions} = require('@magelens/core/browser-runner/v1');

function projectFixture(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-cypress-build-'));
    const cwd = process.cwd();
    const env = {...process.env};
    t.after(() => {
        process.chdir(cwd);
        for (const key of Object.keys(process.env)) if (!(key in env)) delete process.env[key];
        Object.assign(process.env, env);
        fs.rmSync(directory, {recursive: true, force: true});
    });
    process.chdir(directory);
    process.env.CHROME_VERSION = '123.4.5.6';
    process.env.CYPRESS_CACHE_FOLDER = path.resolve('cache');
    for (const key of Object.keys(process.env)) if (/cypress_run_binary$/i.test(key)) delete process.env[key];

    const cli = path.resolve('node_modules/cypress');
    fs.mkdirSync(cli, {recursive: true});
    fs.writeFileSync(path.join(cli, 'package.json'), JSON.stringify({version: source.version, bin: {cypress: 'cli.js'}}));
    fs.writeFileSync(path.join(cli, 'cli.js'), `
        require('node:assert/strict').deepEqual(process.argv.slice(2), ['cache', 'path']);
        console.log(process.env.CYPRESS_CACHE_FOLDER);
    `);
    fs.writeFileSync(path.join(cli, 'index.js'), 'module.exports = {};');
    const folder = path.resolve('cache', source.version, 'Cypress');
    const executable = path.join(folder, 'Cypress');
    const metadata = path.join(folder, 'magelens-build.json');
    fs.mkdirSync(folder, {recursive: true});
    fs.writeFileSync(executable, '', {mode: 0o755});
    fs.writeFileSync(metadata, JSON.stringify(provenance()));
    return {executable, metadata, cypress: require(cli)};
}

test('the versioned import and tag-based import share one implementation', () => {
    assert.equal(require('@magelens/core/browser-runner/v1'), require('@magelens/core/browser-runner'));
});

test('native Cypress launches always use the installed headed Chrome and preserve project options', async () => {
    const {launchCypress} = require('@magelens/core/browser-runner/v1');
    const result = await launchCypress({run: async options => options},
        {project: 'probe', runnerUi: false, browser: 'electron', headed: false});
    assert.deepEqual(result, {project: 'probe', runnerUi: false, browser: 'chrome-for-testing', headed: true});
});

test('provenance hashes the exact patch bytes in a standalone source stage without npm', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-source-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    for (const file of ['package.json', 'browser-runner/cypress-source', 'istanbul-coverage/v1/artifacts.cjs']) {
        fs.cpSync(path.resolve(__dirname, '../..', file), path.join(root, file), {recursive: true});
    }
    const source = path.join(root, 'browser-runner/cypress-source');
    const patch = fs.readFileSync(path.join(source, 'runner-fixes.patch'));
    const record = JSON.parse(require('node:child_process').execFileSync(process.execPath, [path.join(source, 'provenance.cjs')], {
        cwd: root, env: {NODE_PATH: ''}
    }));
    assert.equal(record.patchSha256, require('node:crypto').hash('sha256', patch));
});

test('local and CI runner validation rejects absent, stale and mismatched Cypress builds', t => {
    const {metadata, executable} = projectFixture(t);
    assert.deepEqual(verifyInstalled(), provenance());
    fs.chmodSync(executable, 0o644);
    assert.throws(() => verifyInstalled(), /missing or stale/);
    fs.chmodSync(executable, 0o755);
    fs.unlinkSync(metadata);
    assert.throws(() => verifyInstalled(), /Rerun .\/install.sh/);
    for (const patch of [{commit: 'older'}, {version: '16.2.0'}, {patchSha256: 'stale'},
        {architecture: 'wrong'}, {distribution: 'stock'}, {buildNode: 'wrong'}]) {
        fs.writeFileSync(metadata, JSON.stringify({...provenance(), ...patch}));
        assert.throws(() => verifyInstalled(), /missing or stale/);
    }
});

test('provenance follows the selected cache, binary overrides and executable links', t => {
    const {executable, metadata} = projectFixture(t);
    const redirected = path.resolve('other', source.version, 'Cypress');
    const other = path.join(redirected, 'Cypress');
    fs.mkdirSync(redirected, {recursive: true});
    fs.copyFileSync(executable, other);
    process.env.CYPRESS_CACHE_FOLDER = path.resolve('other');
    assert.throws(() => verifyInstalled(), /missing or stale/);
    process.env.CYPRESS_RUN_BINARY = executable;
    assert.deepEqual(verifyInstalled(), provenance());
    delete process.env.CYPRESS_RUN_BINARY;
    process.env.CYPRESS_CACHE_FOLDER = path.resolve('cache');
    for (const key of ['CYPRESS_RUN_BINARY', 'npm_config_cypress_run_binary', 'npm_package_config_CYPRESS_RUN_BINARY']) {
        process.env[key] = other;
        assert.throws(() => verifyInstalled(), /missing or stale/);
        delete process.env[key];
    }
    fs.unlinkSync(executable);
    fs.symlinkSync(other, executable);
    assert.throws(() => verifyInstalled(), /missing or stale/);
    fs.symlinkSync(metadata, path.join(redirected, 'magelens-build.json'));
    assert.throws(() => verifyInstalled(), /missing or stale/);
});

function passingRun(spec, titles = Object.values(require('../regressions/titles'))) {
    const tests = titles.map(title => ({title: [title], state: 'passed'}));
    return {
        browserName: 'chrome-for-testing', browserVersion: process.env.CHROME_VERSION, cypressVersion: source.version,
        totalTests: tests.length, totalPassed: tests.length, totalFailed: 0, totalPending: 0, totalSkipped: 0,
        runs: [{spec: {absolute: spec, relative: path.basename(spec)}, tests}]
    };
}

test('recovery requires the isolated smoke spec and its one passing browser test', async t => {
    const {cypress} = projectFixture(t);
    const smoke = require('../browser-smoke.cjs');
    process.env.MAGELENS_RUNNER = 'cypress';
    process.env.CYPRESS_BASE_URL = 'https://store.invalid';
    process.env.CYPRESS_SPEC_PATTERN = '/unrelated.cy.js';
    const recovery = ({project, spec, config}) => {
        assert.equal(spec, path.join(project, 'recovery.cy.js'));
        assert.equal(process.env.CYPRESS_SPEC_PATTERN, 'recovery.cy.js');
        assert.equal(process.env.CYPRESS_BASE_URL, undefined);
        assert.equal(config.baseUrl, null);
        return passingRun(spec, ['recovers the visible Chrome browser']);
    };
    cypress.run = recovery;
    await smoke();
    assert.equal(process.env.CYPRESS_BASE_URL, 'https://store.invalid');
    assert.equal(process.env.CYPRESS_SPEC_PATTERN, '/unrelated.cy.js');

    for (const change of [
        run => { run.spec.absolute = '/unrelated.cy.js'; },
        run => { run.spec.relative = 'unrelated.cy.js'; },
        run => { run.tests[0].title = ['some other passing test']; },
        run => { run.tests[0].state = 'failed'; },
        run => { run.tests = []; }
    ]) {
        cypress.run = options => {
            const result = recovery(options);
            change(result.runs[0]);
            return result;
        };
        await assert.rejects(smoke(), /Unexpected Cypress/);
    }
    assert.equal(process.env.CYPRESS_BASE_URL, 'https://store.invalid');
    assert.equal(process.env.CYPRESS_SPEC_PATTERN, '/unrelated.cy.js');
});

test('overlapping fixture checks restore the environment and continue after rejection', async t => {
    const {cypress} = projectFixture(t);
    const {runAgainstFixture} = require('../regressions/run.cjs');
    const environment = () => [process.env.CYPRESS_BASE_URL, process.env.CYPRESS_SPEC_PATTERN];
    for (const supplied of [false, true]) {
        if (supplied) {
            process.env.CYPRESS_BASE_URL = 'https://store.invalid';
            process.env.CYPRESS_SPEC_PATTERN = 'store.cy.js';
        } else {
            delete process.env.CYPRESS_BASE_URL;
            delete process.env.CYPRESS_SPEC_PATTERN;
        }
        const original = environment();
        const calls = [];
        cypress.run = async ({project}) => {
            calls.push([project, ...environment()]);
            await new Promise(resolve => setImmediate(resolve));
            calls.push([project, ...environment()]);
            if (project === '/first') throw new Error('first run failed');
            return 'second run passed';
        };
        const first = runAgainstFixture(cypress, {baseUrl: 'http://localhost:8123'}, '/first');
        const second = runAgainstFixture(cypress, {baseUrl: 'http://localhost:8124'}, '/second');
        await Promise.all([assert.rejects(first, /first run failed/), second.then(value => assert.equal(value, 'second run passed'))]);
        const a = ['/first', 'http://localhost:8123', 'runner.cy.js'];
        const b = ['/second', 'http://localhost:8124', 'runner.cy.js'];
        assert.deepEqual(calls, [a, a, b, b]);
        assert.deepEqual(environment(), original);
    }
});

test('overlapping public calls serialize fixture and report lifetimes even with the same destination', async t => {
    const {cypress} = projectFixture(t);
    const previous = [process.env.CYPRESS_BASE_URL, process.env.CYPRESS_SPEC_PATTERN];
    const projects = new Set();
    cypress.run = async ({project, spec}) => {
        for (const previous of projects) assert.equal(fs.existsSync(previous), false);
        projects.add(project);
        await new Promise(resolve => setImmediate(resolve));
        return passingRun(spec);
    };
    await Promise.all([runRegressions(), runRegressions()]);
    assert.equal(projects.size, 2);
    assert.deepEqual([process.env.CYPRESS_BASE_URL, process.env.CYPRESS_SPEC_PATTERN], previous);
    assert.equal(JSON.parse(fs.readFileSync('coverage/cypress-runner-results.json')).totalPassed, 11);
});

test('only the bundled spec and all eleven expected passing tests can produce evidence', async t => {
    const {cypress, metadata} = projectFixture(t);
    const output = path.resolve('coverage/cypress-runner-results.json');
    process.env.CYPRESS_SPEC_PATTERN = '/unrelated.cy.js';
    cypress.run = async ({spec, project}) => {
        assert.equal(spec, path.join(project, 'runner.cy.js'));
        assert.equal(process.env.CYPRESS_SPEC_PATTERN, 'runner.cy.js');
        assert.equal(fs.readFileSync(spec, 'utf8'), fs.readFileSync(path.join(__dirname, '../regressions/runner.cy.js'), 'utf8'));
        return passingRun(spec);
    };
    await runRegressions();
    assert.equal(JSON.parse(fs.readFileSync(output)).totalPassed, 11);
    for (const change of [
        r => { r.runs[0].spec.absolute = '/unrelated.cy.js'; },
        r => { r.runs.push(r.runs[0]); },
        r => { r.runs[0].tests.forEach((test, i) => { test.title = ['other ' + i]; }); },
        r => { r.runs[0].tests[1] = r.runs[0].tests[0]; },
        r => { r.runs[0].tests.pop(); },
        r => { r.runs[0].tests[0].state = 'failed'; },
        r => { r.runs[0].error = 'spec failed'; },
        r => { r.failures = 1; },
        r => { r.totalPassed = 10; },
        r => { r.browserVersion = '1.2.3.4'; }
    ]) {
        cypress.run = async ({spec}) => {
            const result = passingRun(spec);
            change(result);
            return result;
        };
        await assert.rejects(runRegressions(), {name: 'AssertionError'});
        assert.equal(fs.existsSync(output), false);
        assert.equal(process.env.CYPRESS_SPEC_PATTERN, '/unrelated.cy.js');
    }
    fs.writeFileSync(output, 'stale');
    fs.unlinkSync(metadata);
    cypress.run = () => assert.fail('Cypress started without provenance');
    await assert.rejects(runRegressions(), /missing or stale/);
    assert.equal(fs.existsSync(output), false);
});

test('isolated runner regressions override and restore the shop URL on success and failure', async () => {
    const {runAgainstFixture} = require('../regressions/run.cjs');
    const original = process.env.CYPRESS_BASE_URL;
    const pattern = process.env.CYPRESS_SPEC_PATTERN;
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
                assert.equal(process.env.CYPRESS_SPEC_PATTERN, pattern);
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
