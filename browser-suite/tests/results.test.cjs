// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {cypressResults, playwrightResults, suiteInterrupted, suitePassed, matchesSpecs, testOutcome} = require('@magelens/core/browser-suite/v1');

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
    const report = playwrightResults('id', 'passed', [example(0, 'passed'), example(1, second === 'pending' ? null : second)],
        {annotation: 'browser'});
    return {...report, nativeExitCode: 0};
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

    test(normalize.name + ' validates failed reports independently of success', () => {
        const report = normalize('failed');
        const outcome = changes => testOutcome({...report, ...changes}, {expectedSpecs: expected});
        assert.deepEqual(outcome(), {status: 'failed', passed: 1, failed: 1,
            failedTests: [report.tests.find(test => test.status === 'failed').title]});
        assert.throws(() => outcome({tests: normalize().tests}), /Individual test outcomes/);
        assert.throws(() => outcome({tests: undefined}), /Invalid test result details/);
        assert.throws(() => outcome({specs: report.specs.slice(1)}), /suite did not run/);
        assert.throws(() => outcome({schema: 2}), /Unsupported browser results/);
        assert.throws(() => testOutcome(report, {expectedSpecs: []}), /suite did not run/);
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

test('summaries support aggregate badges and require complete evidence on request', () => {
    const counts = {totalTests: 3, totalPassed: 0, totalFailed: 2, totalPending: 0, totalSkipped: 1};
    assert.equal(testOutcome(counts).failed, 2);
    assert.throws(() => testOutcome(counts, {requireDetails: true}), /Invalid test result details/);
    const tests = ['timedOut', 'skipped', 'interrupted'].map(status => ({status, title: status}));
    assert.deepEqual(testOutcome({...counts, tests}).failedTests, ['timedOut', 'interrupted']);
    assert.throws(() => testOutcome({...counts, totalPassed: 1}), /Invalid test result counts/);
    assert.throws(() => testOutcome({...counts, tests: [null, ...tests.slice(1)]}), /Invalid test result status/);
});

test('spec counts must fit the number of reported tests', () => {
    const report = cypress();
    report.specs[0].tests = 2;
    assert.equal(suitePassed(report, expected), false);
    assert.throws(() => testOutcome(report, {expectedSpecs: expected}), /spec counts/);
    const extra = path.resolve('tests/extra.js');
    const other = playwright();
    other.specs.push(extra);
    assert.equal(suitePassed(other, [...expected, extra]), false);
    assert.throws(() => testOutcome(other, {expectedSpecs: [...expected, extra]}), /spec counts/);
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
    assert.equal(report.interrupted, true);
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
    assert.equal(suitePassed(report, expected), false, "reporter alone cannot confirm the process exit");
    report.nativeExitCode = 0;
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
    assert.equal(suitePassed(consistent, expected.slice(0, 1)), false, "reporter alone cannot confirm the process exit");
    consistent.nativeExitCode = 0;
    assert.equal(suitePassed(consistent, expected.slice(0, 1)), true);
    const other = example(0, 'failed', 'flaky', {...browser, version: 'other'}).annotations;
    for (const annotations of [undefined, [], [{type: 'browser', description: '{'}], other, [...retried.annotations, ...other]]) {
        assert.equal(report({status: 'failed', annotations}).browser, null);
        assert.equal(report(initial, {status: 'passed', annotations}).browser, null);
    }
});

test('a later successful attempt cannot conceal an interrupted Playwright run', () => {
    const retried = example(0, 'passed', 'flaky');
    retried.results = ['interrupted', 'passed'].map(status => ({status, annotations: retried.annotations}));
    const report = playwrightResults('id', 'passed', [retried, example(1, 'passed', 'expected')],
        {annotation: 'browser', useOutcome: true});
    assert.deepEqual(report.browser, browser);
    assert.equal(report.totalPassed, 2);
    assert.equal(report.interrupted, true);
    assert.equal(suitePassed(report, expected, allowBoth), false);
    assert.equal(testOutcome(report).status, 'failed');
    assert.equal(suiteInterrupted(report), true);
    retried.results[0].status = 'failed';
    const completed = playwrightResults('id', 'passed', [retried, example(1, 'passed', 'expected')],
        {annotation: 'browser', useOutcome: true});
    assert.equal(suitePassed(completed, expected), false, "reporter alone cannot confirm the process exit");
    completed.nativeExitCode = 0;
    assert.equal(suitePassed(completed, expected), true);
    assert.equal(testOutcome(completed).status, 'passed');
});
