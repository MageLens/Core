// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const path = require('node:path');

function cypressResults(run, result) {
    const runs = result.runs ?? [];
    const {browserName, browserVersion, totalTests, totalPassed, totalFailed, totalSkipped, totalPending,
        status, message, failures} = result;
    return {
        schema: 1, runner: 'cypress', run, status: status ?? (runs.length && !failures ? 'finished' : 'failed'), message, failures,
        browser: browserName && browserVersion ? {name: browserName, version: browserVersion} : null,
        totalTests, totalPassed, totalFailed, totalSkipped, totalPending,
        specs: runs.map(item => ({path: item.spec.relative, tests: item.tests.length})),
        tests: runs.flatMap(item => item.tests.map(test => ({title: test.title.at(-1), status: test.state})))
    };
}

function playwrightState(test, useOutcome) {
    const status = test.results.at(-1)?.status;
    if (!status) return 'pending';
    if (!useOutcome) return status;
    if (status === 'interrupted') return 'failed';
    // test.fail() reverses pass/fail. A successful retry is flaky but expected to pass.
    return {expected: 'passed', flaky: 'passed', unexpected: 'failed', skipped: 'skipped'}[test.outcome()] ?? 'failed';
}

function reportedBrowser(cases, annotation) {
    let identity = null;
    for (const test of cases) {
        const description = test.annotations?.find(item => item.type === annotation)?.description;
        // A statically skipped test does not start the browser fixture.
        if (!description && (!test.results.length || test.results.at(-1).status === 'skipped')) continue;
        if (!description) return null;
        let browser;
        try { browser = JSON.parse(description); }
        catch { return null; }
        const {name, version} = browser || {};
        if (typeof name !== 'string' || !name || typeof version !== 'string' || !version) return null;
        if (identity && (name !== identity.name || version !== identity.version)) return null;
        identity = {name, version};
    }
    return identity;
}

function playwrightResults(run, status, cases, {annotation, useOutcome = false}) {
    const tests = cases.map(test => ({title: test.title, status: playwrightState(test, useOutcome)}));
    const count = state => tests.filter(test => test.status === state).length;
    return {
        schema: 1, runner: 'playwright', run, status, browser: reportedBrowser(cases, annotation),
        totalTests: tests.length, totalPassed: count('passed'),
        totalFailed: count('failed') + count('timedOut') + count('interrupted'),
        totalPending: count('pending'), totalSkipped: count('skipped'),
        specs: [...new Set(cases.map(test => test.location.file))].sort(), tests
    };
}

function matchesSpecs(report, expectedSpecs) {
    if (report.schema !== 1 || !Array.isArray(expectedSpecs) || !expectedSpecs.length ||
        !Array.isArray(report.specs) || report.specs.length !== expectedSpecs.length) return false;
    const normalize = file => path.resolve(file.replaceAll('\\', '/'));
    const remaining = new Set(expectedSpecs.map(normalize));
    for (const spec of report.specs) {
        const file = report.runner === 'cypress' ? spec?.path : spec;
        if (report.runner === 'cypress' && (!Number.isSafeInteger(spec?.tests) || spec.tests < 1)) return false;
        if (typeof file !== 'string' || !file || !remaining.delete(normalize(file))) return false;
    }
    return !remaining.size;
}

function validCounts({totalTests, totalPassed, totalFailed, totalPending, totalSkipped}) {
    return [totalTests, totalPassed, totalFailed, totalPending, totalSkipped].every(n => Number.isSafeInteger(n) && n >= 0)
        && totalPassed + totalFailed + totalPending + totalSkipped === totalTests;
}

function suitePassed(report, expectedSpecs, {allowSkipped = false, allowPending = false} = {}) {
    const success = report.runner === 'cypress' ? 'finished' : 'passed';
    return matchesSpecs(report, expectedSpecs) && validCounts(report) && report.totalTests > 0 &&
        ['cypress', 'playwright'].includes(report.runner) && report.status === success && !report.failures &&
        report.totalFailed === 0 && (allowSkipped || !report.totalSkipped) && (allowPending || !report.totalPending);
}

module.exports = {cypressResults, playwrightResults, matchesSpecs, validCounts, suitePassed};
