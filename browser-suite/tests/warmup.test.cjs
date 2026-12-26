// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {warmupPaths, cypressWarmupOptions, warmupPlaywright} = require('@magelens/core/browser-suite/v1');
const {disablePageTransitions, pendingModules} = require('@magelens/core/browser-suite/v1/browser');

const projectFixtures = {first: {warmupPaths: ['/one', '/', '/two?q=1']}, second: {warmupPaths: ['/one']}};
test('paths stay on the application origin and run once in fixture order', () => {
    assert.deepEqual(warmupPaths({}), ['/']);
    assert.deepEqual(warmupPaths(projectFixtures), ['/', '/one', '/two?q=1']);
    for (const value of [null, '/one', [null], [42], ['https://other.test'], ['//other.test'], ['/\\other.test'],
        ['relative'], ['/a b'], ['/a\n'], ['/\t/other.test'], ['/\0']]) {
        assert.throws(() => warmupPaths({fixture: {warmupPaths: value}}), /warmupPaths/);
    }
});

test('Cypress uses separate support with no coverage token and no retries', () => {
    const {config, expose} = cypressWarmupOptions({projectFixtures, specPattern: ['warm.cy.js'], supportFile: 'warm.js'});
    assert.equal(expose.warmup, true);
    assert.equal(expose.coverageRun, null);
    assert.deepEqual(expose.warmupPaths, ['/', '/one', '/two?q=1']);
    assert.equal(config.supportFile, 'warm.js');
    assert.equal(config.retries, 0);
    assert.throws(() => cypressWarmupOptions({projectFixtures}), /dedicated/);
});

test('transition override runs in the document realm without replacing adopted sheets', () => {
    const document = {adoptedStyleSheets: ['existing']};
    class CSSStyleSheet { replaceSync(rule) { this.rule = rule; } }
    disablePageTransitions({document, CSSStyleSheet});
    assert.equal(document.adoptedStyleSheets[0], 'existing');
    assert.equal(document.adoptedStyleSheets[1].rule, '@view-transition { navigation: none; }');
});

test('module diagnostics include only enabled, unresolved dependencies', () => {
    const registry = {ready: {enabled: true, defined: true}, unused: {}, loading: {enabled: true, map: {url: '/data'}}};
    assert.deepEqual(pendingModules({requirejs: {s: {contexts: {main: {registry}}}}}),
        [{context: 'main', id: 'loading', url: '/data', error: undefined}]);
    assert.deepEqual(pendingModules(), []);
});

function launch({broken, httpError, fixtures = projectFixtures, onHash} = {}) {
    const events = [];
    const context = new EventEmitter();
    context.addInitScript = script => assert.equal(script, disablePageTransitions);
    const page = Object.assign(new EventEmitter(), {
        context: () => context,
        goto(url) {
            events.push(url);
            if (broken) context.emit('weberror', {error: () => new Error('application crashed')});
            if (new URL(url).hash) {
                onHash?.(page, events);
                return null;
            }
            return {ok: () => !httpError, status: () => 503};
        },
        waitForLoadState(state) { assert.equal(state, 'networkidle'); }
    });
    const browser = {
        browserType: () => ({name: () => 'chromium'}),
        newBrowserCDPSession: () => ({
            send: command => { assert.equal(command, 'Browser.getVersion'); return {product: 'Chrome/1.2.3.4'}; },
            detach() { events.push('detached'); }
        }),
        newPage(options) {
            assert.deepEqual(options, {ignoreHTTPSErrors: true});
            return page;
        },
        close() { events.push('closed'); }
    };
    const chromium = {launch: () => browser};
    const run = () => warmupPlaywright({
        chromium, projectFixtures: fixtures, baseURL: 'https://app.test/',
        initialize(active) {
            assert.equal(active, context);
            events.push('initialized');
            return () => events.push('checked');
        },
        onReady(current) { assert.equal(current, page); events.push('ready'); }
    });
    return {events, run, page};
}

test('Playwright warms a fresh browser without a collector and reports the observed product', async () => {
    const {events, run} = launch();
    assert.deepEqual(await run(), {schema: 1, runner: 'playwright', status: 'passed', browser: {name: 'chrome', version: '1.2.3.4'}});
    assert.deepEqual(events, ['detached', 'initialized', 'https://app.test/', 'ready', 'https://app.test/one',
        'ready', 'https://app.test/two?q=1', 'ready', 'checked', 'closed']);
});

test('Playwright runs readiness checks after same-document hash navigation', async () => {
    const {events, run, page} = launch({
        fixtures: {shop: {warmupPaths: ['/#/checkout']}},
        onHash(current, events) {
            const request = {};
            current.emit('request', request);
            setTimeout(() => {
                events.push('loaded');
                current.emit('requestfinished', request);
            }, 550);
        }
    });
    assert.equal((await run()).status, 'passed');
    assert.deepEqual(events, ['detached', 'initialized', 'https://app.test/', 'ready',
        'https://app.test/#/checkout', 'loaded', 'ready', 'checked', 'closed']);
    assert.deepEqual(page.eventNames(), []);
});

test('Playwright catches application errors following an asynchronous hash route request', async () => {
    const {events, run, page} = launch({
        fixtures: {shop: {warmupPaths: ['/#/checkout']}},
        onHash(current) {
            const request = {};
            setTimeout(() => current.emit('request', request), 50);
            setTimeout(() => current.emit('requestfailed', request), 350);
            setTimeout(() => current.context().emit('weberror', {error: () => new Error('route crashed')}), 600);
        }
    });
    await assert.rejects(run(), /route crashed/);
    assert.equal(events.filter(event => event === 'ready').length, 1);
    assert.equal(events.at(-1), 'closed');
    assert.deepEqual(page.eventNames(), []);
});

test('HTTP and uncaught application errors fail warm-up and close the browser', async () => {
    for (const [options, error] of [[{broken: true}, /application crashed/], [{httpError: true}, /HTTP 503/]]) {
        const {events, run} = launch(options);
        await assert.rejects(run(), error);
        assert.equal(events.at(-1), 'closed');
        assert.equal(events.includes('ready'), false);
    }
});
