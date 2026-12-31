// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const {readJson} = require('../../shared-coverage/lib/data.cjs');
const {randomUUID} = require('node:crypto');
const {coverageCookies, disablePageTransitions, isCoverageId} = require('./browser.cjs');
const {installCoveragePublisher, recordCoverageSnapshot} = require('./snapshots.cjs');

async function observeApplicationErrors(context, use, expect, onFirst) {
    const errors = [];
    const record = error => {
        errors.push(error.message);
        if (errors.length === 1) onFirst?.(error);
    };
    // Closed pages disappear from context.pages() before fixture teardown.
    const tracked = new Set();
    const track = page => {
        if (tracked.has(page)) return;
        tracked.add(page);
        page.on('pageerror', record);
    };
    context.on('page', track);
    try {
        for (const page of context.pages()) track(page);
        await use();
    } finally {
        context.off('page', track);
        for (const page of tracked) page.off('pageerror', record);
        expect(errors, 'Uncaught application errors').toEqual([]);
    }
}

function readCoverageRun() {
    const run = readJson('coverage/run.json');
    if (!isCoverageId(run?.id)) throw new Error('Invalid coverage run ID');
    return run;
}

// Install before navigation and keep attempt-specific evidence in adapter hooks.
async function withPlaywrightCoverage(context, baseURL, use, {
    attempt, initialize, publisher, publisherOptions, receive, beforeMerge, output, onCollected, onError
} = {}) {
    const run = readCoverageRun();
    await context.addInitScript(disablePageTransitions);
    await initialize?.(run);
    await context.addCookies(coverageCookies(baseURL, run.id, attempt, {sameSite: 'Lax', secure: true}));

    const snapshots = new Map();
    const binding = '__coverageJS' + randomUUID().replaceAll('-', '');
    await context.exposeBinding(binding, (_source, payload) => {
        if (receive) return receive(snapshots, payload);
        if (publisherOptions?.incremental) return recordCoverageSnapshot(snapshots, payload);
        snapshots.set(payload.id, payload);
    });
    if (publisher) await context.addInitScript(publisher, binding);
    else await context.addInitScript(installCoveragePublisher, {...publisherOptions, binding});

    let flushFailed = false;
    const flush = async page => {
        for (const frame of page.frames()) {
            try { await frame.evaluate(key => window[key]?.(), binding + '_flush'); }
            catch (error) {
                // Publisher failures can contain any filename, including navigation.js.
                const message = error.message?.replace(/^frame\.evaluate: /, '');
                if (message === 'Frame was detached' || message === 'Target page, context or browser has been closed' ||
                    /^Execution context was destroyed, most likely because of a navigation\.?$/.test(message)) continue;
                flushFailed = true;
                throw error;
            }
        }
    };
    const closeMethods = new Map();
    const track = page => {
        if (closeMethods.has(page)) return;
        const close = page.close;
        closeMethods.set(page, close);
        page.close = async function (...args) { await flush(page); return close.apply(this, args); };
    };
    context.on('page', track);
    try {
        for (const page of context.pages()) track(page);
        await use(context);
    } finally {
        context.off('page', track);
        for (const [page, close] of closeMethods) page.close = close;
        try {
            for (const page of context.pages()) await flush(page);
            await beforeMerge?.();
            const coverage = require('istanbul-lib-coverage').createCoverageMap({});
            for (const snapshot of snapshots.values()) coverage.merge(snapshot.coverage);
            fs.mkdirSync('.nyc_output', {recursive: true});
            fs.writeFileSync(output ?? `.nyc_output/playwright-${randomUUID()}.json`, JSON.stringify(coverage));
            await onCollected?.(coverage, {flushFailed});
        } catch (error) {
            onError?.(error);
            throw error;
        }
    }
}

module.exports = playwrightBrowser => ({
    readCoverageRun, observeApplicationErrors, withPlaywrightCoverage, installCoveragePublisher, recordCoverageSnapshot,
    browserIdentityFixture: type => [async ({browser}, use, testInfo) => {
        testInfo.annotations.push({type, description: JSON.stringify(await playwrightBrowser(browser))});
        await use();
    }, {auto: true}]
});
