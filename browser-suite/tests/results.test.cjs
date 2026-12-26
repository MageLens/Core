// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {cypressResults, playwrightResults, suitePassed, matchesSpecs} = require('@magelens/core/browser-suite/v1');

const browser = {name: 'chrome', version: '123.4.5.6'};
const expected = ['tests/one.js', 'tests/two.js'];
const allowBoth = {allowSkipped: true, allowPending: true};

function cypress(second = 'passed') {
    // Successful module API runs can omit status.
    return cypressResults('id', {
        browserName: browser.name, browserVersion: browser.version,
        totalTests: 2, totalPassed: second === 'passed' ? 2 : 1,
        totalSkipped: Number(second === 'skipped'), totalPending: Number(second === 'pending'),
        totalFailed: Number(second === 'failed'),
        runs: [
            {spec: {relative: 'tests\\two.js'}, tests: [{title: ['suite', 'two'], state: second}]},
            {spec: {relative: 'tests/one.js'}, tests: [{title: ['suite', 'one'], state: 'passed'}]}
        ]
    });
}

function example(index, status, outcome, identity = browser) {
    return {
        location: {file: path.resolve(expected[index])}, title: 'test ' + index,
        annotations: identity ? [{type: 'browser', description: JSON.stringify(identity)}] : [],
        results: status ? [{status}] : [], outcome: () => outcome
    };
}

function playwright(second = 'passed') {
    return playwrightResults('id', 'passed', [example(0, 'passed'), example(1, second === 'pending' ? null : second)],
        {annotation: 'browser'});
}

for (const normalize of [cypress, playwright]) {
    test(normalize.name + ' requires exactly the selected nonempty specs and coherent totals', () => {
        const report = normalize();
        assert.equal(report.run, 'id');
        assert.deepEqual(report.browser, browser);
        assert.equal(suitePassed(report, expected), true);
        assert.equal(suitePassed(report, []), false);
        assert.equal(suitePassed(report, expected.slice(1)), false);
        assert.equal(suitePassed(report, [...expected, 'missing.js']), false);
        assert.equal(suitePassed(report, [expected[0], 'other.js']), false);
        for (const change of [{schema: 2}, {specs: Array(2).fill(report.specs[0])}, {totalPassed: 0},
            {totalSkipped: -1}, {failures: 1}, {status: 'failed'}, {status: 'interrupted'}]) {
            assert.equal(suitePassed({...report, ...change}, expected, allowBoth), false);
        }
    });

    test(normalize.name + ' reports individual states before applying the caller’s policy', () => {
        for (const state of ['failed', 'skipped', 'pending']) {
            const report = normalize(state);
            assert.equal(report.tests.filter(test => test.status === state).length, 1);
            assert.equal(suitePassed(report, expected), false);
            assert.equal(suitePassed(report, expected, allowBoth), state !== 'failed');
            assert.equal(suitePassed(report, expected, {allowSkipped: true}), state === 'skipped');
        }
    });

    test(normalize.name + ' rejects missing or contradictory test details even with permissive options', () => {
        const report = normalize();
        const [first, second] = report.tests;
        for (const tests of [undefined, [first], [first, null], [first, {...second, status: 'unknown'}],
            normalize('failed').tests, normalize('pending').tests, normalize('skipped').tests]) {
            assert.equal(suitePassed({...report, tests}, expected, allowBoth), false);
        }
        const underreported = {...normalize('failed'), totalTests: 1, totalFailed: 0};
        assert.equal(suitePassed(underreported, expected, allowBoth), false);
        const skipped = normalize('skipped');
        assert.equal(suitePassed({...skipped, totalSkipped: 0, totalPending: 1}, expected, allowBoth), false);
    });
}

test('spec counts must fit the number of reported tests', () => {
    const report = cypress();
    report.specs[0].tests = 2;
    assert.equal(suitePassed(report, expected), false);
    const extra = path.resolve('tests/extra.js');
    const other = playwright();
    other.specs.push(extra);
    assert.equal(suitePassed(other, [...expected, extra]), false);
});

test('Cypress retains the leaf title and rejects empty specs and startup failures', () => {
    const report = cypress();
    assert.deepEqual(report.tests[0], {title: 'two', status: 'passed'});
    report.specs[0].tests = 0;
    assert.equal(matchesSpecs(report, expected), false);
    const failure = cypressResults('id', {failures: 1, message: 'No spec found'});
    assert.equal(failure.message, 'No spec found');
    assert.equal(failure.browser, null);
    assert.equal(suitePassed(failure, expected), false);
});

test('Playwright distinguishes last-attempt status from declared expectations and retries', () => {
    const cases = [example(0, 'failed', 'expected'), example(0, 'passed', 'unexpected'),
        example(0, 'timedOut', 'unexpected'), example(1, 'interrupted', 'skipped'),
        example(1, 'passed', 'flaky'), example(1, 'skipped', 'skipped', null), example(1, null, 'skipped', null)];
    const raw = playwrightResults('id', 'failed', cases, {annotation: 'browser'});
    assert.deepEqual(raw.tests.map(t => t.status), ['failed', 'passed', 'timedOut', 'interrupted', 'passed', 'skipped', 'pending']);
    assert.equal(raw.totalFailed, 3);
    const report = playwrightResults('id', 'failed', cases, {annotation: 'browser', useOutcome: true});
    assert.deepEqual(report.tests.map(t => t.status), ['passed', 'failed', 'failed', 'failed', 'passed', 'skipped', 'pending']);
    assert.deepEqual(report.browser, browser);
    assert.equal(matchesSpecs(report, expected), true);
    for (const identity of [null, {...browser, version: 'other'}]) {
        const mixed = playwrightResults('id', 'passed', [example(0, 'passed'), example(1, 'passed', 'expected', identity)],
            {annotation: 'browser'});
        assert.equal(mixed.browser, null);
    }
});

test('Playwright attributes shared helper registrations to their enclosing file suites', () => {
    const cases = expected.map((file, index) => {
        const parent = {type: 'file', location: {file: path.resolve(file)}};
        const location = {file: path.resolve('tests/helper.js')};
        return {...example(index, 'passed'), location, parent: {type: 'describe', location, parent}};
    });
    const report = playwrightResults('id', 'passed', cases, {annotation: 'browser'});
    assert.deepEqual(report.specs, expected.map(file => path.resolve(file)));
    assert.equal(suitePassed(report, expected), true);
});

test('Playwright requires consistent browser evidence from every executed retry', () => {
    const retried = example(0, 'passed', 'flaky');
    const final = {status: 'passed', annotations: retried.annotations};
    const report = (first, last = final) => playwrightResults('id', 'passed', [{...retried, results: [first, last]}],
        {annotation: 'browser', useOutcome: true});
    const initial = {status: 'failed', annotations: retried.annotations};
    const consistent = report(initial);
    assert.deepEqual(consistent.browser, browser);
    assert.equal(suitePassed(consistent, expected.slice(0, 1)), true);
    const other = example(0, 'failed', 'flaky', {...browser, version: 'other'}).annotations;
    for (const annotations of [undefined, [], [{type: 'browser', description: '{'}], other, [...retried.annotations, ...other]]) {
        assert.equal(report({status: 'failed', annotations}).browser, null);
        assert.equal(report(initial, {status: 'passed', annotations}).browser, null);
    }
});
