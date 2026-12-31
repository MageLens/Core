// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {browserIdentityFixture, observeApplicationErrors, withPlaywrightCoverage} = require('@magelens/core/browser-suite/v1');

test('auto fixture records actual identity and application errors from existing and new pages', async () => {
    const [identity, {auto}] = browserIdentityFixture('browser');
    assert.equal(auto, true);
    const info = {annotations: []};
    const browser = {browserType: () => ({name: () => 'chromium'}),
        newBrowserCDPSession: () => ({send: () => ({product: 'Chrome/1.2.3.4'}), detach() {}})};
    await identity({browser}, () => assert.equal(info.annotations.length, 1), info);
    assert.deepEqual(JSON.parse(info.annotations[0].description), {name: 'chrome', version: '1.2.3.4'});
    const pages = [new EventEmitter()];
    const context = Object.assign(new EventEmitter(), {pages: () => pages.filter(page => !page.closed)});
    const first = [];
    await assert.rejects(observeApplicationErrors(context, async () => {
        pages[0].emit('pageerror', Error('first'));
        pages.push(new EventEmitter());
        context.emit('page', pages[1]);
        pages[1].emit('pageerror', Error('second'));
        pages[1].closed = true;
    }, errors => ({toEqual(expected) { assert.deepEqual(errors, expected); }}), error => first.push(error.message)), /second/);
    assert.deepEqual(first, ['first']);
    assert.equal(context.listenerCount('page'), 0);
    for (const page of pages) assert.equal(page.listenerCount('pageerror'), 0);
});

test('Playwright rejects invalid evidence before installing browser hooks or cookies', async t => {
    const cwd = process.cwd();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'invalid-'));
    t.after(() => { process.chdir(cwd); fs.rmSync(root, {force: true, recursive: true}); });
    process.chdir(root);
    fs.mkdirSync('coverage');
    for (const id of [null, 100, 'a'.repeat(32) + '\n', 'x'.repeat(32), ['a'.repeat(32)]]) {
        fs.writeFileSync('coverage/run.json', JSON.stringify({id}));
        await assert.rejects(withPlaywrightCoverage({}, 'https://example.test', assert.fail), /Invalid coverage run ID/);
    }
});

for (const failure of ['close', 'teardown', 'navigation', null]) {
    test('frame transfer, run cookies and cleanup with ' + (failure || 'successful publication'), async t => {
        const cwd = process.cwd();
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fixture-'));
        t.after(() => { process.chdir(cwd); fs.rmSync(root, {force: true, recursive: true}); });
        process.chdir(root);
        fs.mkdirSync('coverage');
        fs.writeFileSync('coverage/run.json', JSON.stringify({id: 'a'.repeat(32)}));
        let transfers = 0, collected, recorded;
        const close = async () => {};
        const page = {close, frames: () => [{evaluate() {
            transfers++;
            if (failure === 'navigation')
                throw Error('frame.evaluate: Execution context was destroyed, most likely because of a navigation.');
            if (failure === 'teardown' || (failure === 'close' && transfers === 1))
                throw Error('frame.evaluate: Error: Missing coverage map for src/navigation.js');
        }}]};
        const context = Object.assign(new EventEmitter(), {
            pages: () => [page], addInitScript() {},
            addCookies(cookies) {
                assert.deepEqual(cookies.map(cookie => [cookie.domain, cookie.value]), [['example.test', 'a'.repeat(32)], ['example.test', 'attempt']]);
            },
            exposeBinding(binding, receive) { receive({}, {id: 'document', coverage: {}}); }
        });
        const result = withPlaywrightCoverage(context, 'https://example.test', async () => {
            if (failure === 'close') await assert.rejects(page.close(), /Missing coverage map/);
        }, {attempt: 'attempt', publisher() {}, onCollected: (_, state) => { collected = state; },
            onError: error => { recorded = error.message; }});
        if (failure === 'teardown') {
            await assert.rejects(result, /Missing coverage map/);
            assert.match(recorded, /Missing coverage map/);
            assert.equal(collected, undefined);
            assert.ok(!fs.existsSync('.nyc_output'));
        } else {
            await result;
            assert.equal(collected.flushFailed, failure === 'close');
            assert.equal(fs.readdirSync('.nyc_output').length, 1);
        }
        assert.equal(page.close, close);
        assert.equal(context.listenerCount('page'), 0);
    });
}
