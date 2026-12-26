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

function parseBrowser(description) {
    let browser;
    try { browser = JSON.parse(description); }
    catch { return null; }
    const {name, version} = browser || {};
    if (typeof name !== 'string' || !name || typeof version !== 'string' || !version) return null;
    return {name, version};
}

function reportedBrowser(cases, annotation) {
    let identity = null;
    for (const test of cases) {
        for (const result of test.results) {
            // TestCase.annotations describes only the final attempt.
            const annotations = result.annotations ?? (test.results.length === 1 ? test.annotations : undefined);
            const evidence = annotations?.filter(item => item.type === annotation) ?? [];
            if (!evidence.length && result.status !== 'skipped') return null;
            for (const {description} of evidence) {
                const browser = parseBrowser(description);
                if (!browser) return null;
                if (identity && (browser.name !== identity.name || browser.version !== identity.version)) return null;
                identity = browser;
            }
        }
    }
    return identity;
}

function playwrightSpec(test) {
    for (let suite = test.parent; suite; suite = suite.parent) {
        if (suite.type === 'file') return suite.location?.file ?? test.location.file;
    }
    return test.location.file;
}

function testCounts(tests) {
    const counts = {totalTests: tests.length, totalPassed: 0, totalFailed: 0, totalPending: 0, totalSkipped: 0};
    for (const test of tests) {
        switch (test?.status) {
            case 'passed': counts.totalPassed++; break;
            case 'pending': counts.totalPending++; break;
            case 'skipped': counts.totalSkipped++; break;
            case 'failed':
            case 'timedOut':
            case 'interrupted': counts.totalFailed++; break;
        }
    }
    return counts;
}

function playwrightResults(run, status, cases, {annotation, useOutcome = false}) {
    const tests = cases.map(test => ({title: test.title, status: playwrightState(test, useOutcome)}));
    return {
        schema: 1, runner: 'playwright', run, status, browser: reportedBrowser(cases, annotation),
        ...testCounts(tests), specs: [...new Set(cases.map(playwrightSpec))].sort(), tests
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

function matchesDetails(report) {
    if (!Array.isArray(report.tests) || report.tests.length !== report.totalTests) return false;
    if (report.runner === 'cypress') {
        const sum = report.specs.reduce((total, spec) => total + spec.tests, 0);
        if (sum !== report.totalTests) return false;
    } else if (report.specs.length > report.totalTests) return false;
    return Object.entries(testCounts(report.tests)).every(([key, count]) => report[key] === count);
}

function suitePassed(report, expectedSpecs, {allowSkipped = false, allowPending = false} = {}) {
    const success = report.runner === 'cypress' ? 'finished' : 'passed';
    return matchesSpecs(report, expectedSpecs) && validCounts(report) && report.totalTests > 0 &&
        ['cypress', 'playwright'].includes(report.runner) && report.status === success && !report.failures &&
        report.totalFailed === 0 && (allowSkipped || !report.totalSkipped) && (allowPending || !report.totalPending) &&
        matchesDetails(report);
}

module.exports = {cypressResults, playwrightResults, matchesSpecs, validCounts, suitePassed};
