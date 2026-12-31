// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {cypressConfig, playwrightConfig} = require('@magelens/core/coverage-command/v1');
const {newCoverageId, isCoverageId, installCypressCoverage, setCoverageCookies} = require('@magelens/core/browser-suite/v1/browser');
const {installCoveragePublisher, recordCoverageSnapshot} = require('@magelens/core/browser-suite/v1');

test('coverage identifiers work in Node and serialized browser code with shadowed global names', () => {
    const {runInNewContext} = require('node:vm');
    const first = newCoverageId();
    assert.match(first, /^[a-f0-9]{32}$/);
    assert.notEqual(newCoverageId(), first);
    const crypto = {getRandomValues(bytes) {
        assert.equal(bytes.length, 16);
        return bytes.map((_, i) => i * 17);
    }};
    const program = 'const crypto = null, Array = null, Uint8Array = null; (' + newCoverageId + ')()';
    assert.equal(runInNewContext(program, {crypto}), '00112233445566778899aabbccddeeff');
});

test('coverage identity checks agree in Node and serialized browser observers', () => {
    const {runInNewContext} = require('node:vm');
    const page = runInNewContext('(' + isCoverageId + ')');
    assert.equal(isCoverageId, require('@magelens/core/browser-suite/v1').isCoverageId);
    const id = 'a0'.repeat(16);
    for (const check of [isCoverageId, page]) {
        assert.equal(check(id), true);
        for (const invalid of [null, undefined, [id], id.toUpperCase(), id.slice(1), id + '0', id + '\n'])
            assert.equal(check(invalid), false);
    }
});

test('native configurations share origin precedence and preserve adapter exclusions', t => {
    const origin = 'https://store.test';
    const options = {origin, exclude: ['examples/**'], checkout: '/app'};
    for (const key of ['CYPRESS_BASE_URL', 'PLAYWRIGHT_BASE_URL']) {
        const saved = process.env[key];
        t.after(() => { if (saved === undefined) delete process.env[key]; else process.env[key] = saved; });
        delete process.env[key];
    }
    const pw = () => playwrightConfig(options);
    assert.equal(pw().use.baseURL, origin);
    assert.ok(pw().testIgnore.includes('/app/examples/**'));
    process.env.CYPRESS_BASE_URL = 'https://one.test';
    assert.equal(pw().use.baseURL, 'https://one.test');
    process.env.PLAYWRIGHT_BASE_URL = 'https://two.test';
    assert.equal(pw().use.baseURL, 'https://two.test');
    const {e2e} = cypressConfig(options);
    assert.equal(e2e.baseUrl, 'https://one.test');
    assert.deepEqual(e2e.excludeSpecPattern, ['*.hot-update.js', 'examples/**']);
});

test('native warm-up registers diagnostics without loading coverage tasks', t => {
    const cwd = process.cwd();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-config-'));
    t.after(() => { process.chdir(cwd); fs.rmSync(root, {force: true, recursive: true}); });
    process.chdir(root);
    fs.mkdirSync('coverage');
    for (const trackPages of [true, false]) {
        const tasks = {}, calls = [];
        const on = (event, record) => { assert.equal(event, 'task'); Object.assign(tasks, record); };
        const {setupNodeEvents} = cypressConfig({trackPages, setup: () => calls.push('setup'),
            load: id => () => calls.push(id), onCoverage: () => calls.push('collect')}).e2e;
        setupNodeEvents(on, {expose: {warmup: true}});
        assert.deepEqual(calls, ['setup']);
        assert.equal(!!tasks['warmup:page'], trackPages);
        tasks['warmup:page']?.('page');
        assert.equal(tasks['warmup:diagnostics']({failed: false}), null);
        assert.deepEqual(JSON.parse(fs.readFileSync('coverage/warmup-diagnostics.json')),
            trackPages ? {failed: false, pages: ['page']} : {failed: false});
        setupNodeEvents(on, {expose: {warmup: false}});
        assert.deepEqual(calls, ['setup', 'setup', '@cypress/code-coverage/task', 'collect']);
    }
});

test('Cypress collection records every live document, resets between tests and scopes cookies', t => {
    const hooks = {}, tasks = [], cookies = [], snapshots = [];
    const run = 'a'.repeat(32);
    const globals = {
        Cypress: {config: key => key === 'baseUrl' ? 'https://site.test:1234' : false, expose: () => run,
            on(name, callback) { hooks[name] = callback; }},
        cy: {task: (...args) => tasks.push(args), setCookie: (...args) => cookies.push(args)},
        expect: value => ({to: {equal: expected => assert.equal(value, expected)}})
    };
    for (const name of ['before', 'beforeEach', 'afterEach', 'after']) globals[name] = callback => { hooks[name] = callback; };
    Object.assign(globalThis, globals);
    t.after(() => { for (const name of Object.keys(globals)) delete globalThis[name]; });
    installCypressCoverage({attempt: () => 'attempt', onSnapshot: (...args) => snapshots.push(args)});
    hooks.before();
    hooks.beforeEach();
    const documents = [{}, {}, {}];
    documents.forEach(doc => hooks['window:before:load'](doc));
    documents[0].__coverage__.first = 1;
    documents[1].__coverage__.second = 2;
    hooks.afterEach();
    hooks.beforeEach();
    hooks.afterEach();
    hooks.after();
    assert.deepEqual(tasks.map(([name]) => name), ['resetCoverage', 'combineCoverage', 'combineCoverage', 'coverageReport']);
    assert.deepEqual(snapshots, [['attempt', {first: 1}], ['attempt', {second: 2}]]);
    assert.notEqual(snapshots[0][1], documents[0].__coverage__);
    setCoverageCookies();
    setCoverageCookies('attempt');
    assert.deepEqual(cookies.map(([key, value]) => [key, value]),
        [['application_coverage', run], ['application_coverage', run], ['application_coverage_attempt', 'attempt']]);
    assert.ok(cookies.every(([, , options]) => options.domain === 'site.test' && options.httpOnly));
});

test('Playwright handles full and incremental page snapshots and rejects missing maps', async () => {
    for (const incremental of [false, true]) {
        const snapshots = new Map(), observations = [];
        const win = {crypto, __coverage__: {a: {statementMap: {}, s: {0: 0}}}, observer: {snapshot: () => ['page']},
            setInterval(tick, ms) { this.tick = tick; assert.equal(ms, 250); },
            addEventListener(event, callback) { this[event] = callback; },
            send(payload) {
                if (incremental) return recordCoverageSnapshot(snapshots, payload, value => observations.push(value));
                assert.equal(typeof payload, 'object');
                snapshots.set(payload.id, payload);
            }};
        installCoveragePublisher({binding: 'send', incremental, observer: 'observer'}, win);
        await win.tick();
        win.__coverage__.a.s[0]++;
        await win.pagehide();
        await win.send_flush();
        assert.equal(snapshots.size, 1);
        assert.deepEqual([...snapshots.values()][0].coverage, win.__coverage__);
        assert.deepEqual(observations, incremental ? ['page', 'page', 'page'] : []);
    }
    const invalid = JSON.stringify({id: 1, sequence: 1, coverage: {a: {s: {}}}, ui: []});
    assert.throws(() => recordCoverageSnapshot(new Map(), invalid), /Missing Playwright coverage maps/);
});
