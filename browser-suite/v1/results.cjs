// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const path = require('node:path');

function cypressResults(run, result) {
    const runs = result.runs ?? [];
    const {browserName, browserVersion, totalTests, totalPassed, totalFailed, totalSkipped, totalPending,
        status, message, failures} = result;
    const report = {
        schema: 1, runner: 'cypress', run,
        status: status === undefined ? (runs.length && !failures ? 'finished' : 'failed') : status, message, failures,
        browser: browserName && browserVersion ? {name: browserName, version: browserVersion} : null,
        totalTests, totalPassed, totalFailed, totalSkipped, totalPending,
        specs: runs.map(item => ({path: item.spec.relative, tests: item.tests.length})),
        tests: runs.flatMap(item => item.tests.map(test => ({title: test.title.at(-1), status: test.state})))
    };
    // Cypress resolves its module API with a run, not a process exit. Do
    // not count a spec-level launch failure as an ordinary assertion.
    const stages = [result, ...runs];
    if (stages.some(item => item.error != null || item.infrastructureError != null))
        report.infrastructureError = 'Cypress could not complete a spec';
    const signal = stages.find(item => item.signal != null);
    if (signal) report.signal = signal.signal;
    if (stages.some(item => item.interrupted || item.status === 'interrupted')) report.interrupted = true;
    const codes = ['nativeExitCode', 'exitCode'].filter(key => Object.hasOwn(result, key)).map(key => result[key]);
    if (new Set(codes).size > 1) report.infrastructureError = 'Conflicting Cypress process statuses';
    if (codes.length) report.nativeExitCode = codes.find(code => interruptedExit(code)) ??
        codes.find(code => Number.isInteger(code) && code > 1) ?? codes[0];
    else report.nativeExitCode = completedExitCode('cypress', report);
    return report;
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

function testCounts(tests, failedTests) {
    const counts = {totalTests: tests.length, totalPassed: 0, totalFailed: 0, totalPending: 0, totalSkipped: 0};
    for (const test of tests) {
        switch (test?.status) {
            case 'passed': counts.totalPassed++; break;
            case 'pending': counts.totalPending++; break;
            case 'skipped': counts.totalSkipped++; break;
            case 'failed':
            case 'timedOut':
            case 'interrupted':
                counts.totalFailed++;
                failedTests?.push(test.title);
                break;
        }
    }
    return counts;
}

// Playwright attaches an unexpected worker exit to the running test instead
// of calling onError. Keep that failure even when a later retry succeeds.
function workerExited(result) {
    return result.errors?.some(error => !error.stack &&
        /^Error: worker process exited unexpectedly \(code=[^,]+, signal=[^)]+\)$/.test(error.message));
}

function playwrightResults(run, status, cases, {annotation, useOutcome = false}) {
    const tests = cases.map(test => ({title: test.title, status: playwrightState(test, useOutcome)}));
    return {
        schema: 1, runner: 'playwright', run, status, browser: reportedBrowser(cases, annotation),
        ...(cases.some(test => test.results.some(workerExited)) ? {infrastructureError: 'Playwright worker exited unexpectedly'} : {}),
        // Outcome normalization can map interrupted attempts to a failed test.
        // Keep the distinction for consumers that publish actual test failures.
        ...(cases.some(test => test.results.some(result => result.status === 'interrupted')) ? {interrupted: true} : {}),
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

function resultError(report, options, failedTests) {
    if (!validCounts(report)) return 'Invalid test result counts';
    if ('expectedSpecs' in options) {
        const name = report.runner === 'cypress' ? 'Cypress' : report.runner === 'playwright' ? 'Playwright' : null;
        if (!name || report.schema !== 1) return 'Unsupported browser results';
        if (!matchesSpecs(report, options.expectedSpecs)) return `The full ${name} suite did not run`;
        const inconsistent = report.runner === 'cypress'
            ? report.specs.reduce((sum, spec) => sum + spec.tests, 0) !== report.totalTests
            : report.specs.length > report.totalTests;
        if (inconsistent) return `The ${name} spec counts do not match the test results`;
    } else if (!options.requireDetails && report.tests === undefined) return;
    if (!Array.isArray(report.tests) || report.tests.length !== report.totalTests) return 'Invalid test result details';
    const counts = testCounts(report.tests, failedTests);
    if (!validCounts(counts)) return 'Invalid test result status';
    if (Object.keys(counts).some(key => report[key] !== counts[key])) return 'Individual test outcomes do not match result counts';
}

function suiteInterrupted(report) {
    return Boolean(report.interrupted || report.status === 'interrupted' ||
        report.tests?.some(test => test.status === 'interrupted'));
}

// A failed test can still supply a complete, internally consistent report.
function testOutcome(report, options = {}) {
    const failedTests = [];
    const error = resultError(report, options, failedTests);
    if (error) throw new Error(error);
    const failed = suiteInterrupted(report) || report.totalFailed > 0 || report.failures > 0 || ![undefined, 'passed', 'finished'].includes(report.status);
    return {status: failed ? 'failed' : 'passed', passed: report.totalPassed, failed: report.totalFailed, failedTests};
}

function executedTests(outcome) {
    return outcome.passed + outcome.failed;
}

// Map only native *completed* results onto the two wrapper outcomes.
// Inventory and test detail checks are performed by resultError.
function completedExitCode(runner, report, {legacy = false} = {}) {
    if (Object.hasOwn(report, 'exitCode') && report.exitCode !== report.nativeExitCode) return;
    if (Object.hasOwn(report, 'interrupted') && report.interrupted !== false) return;
    if (report.runner !== runner && !(legacy && runner === 'cli' && report.runner === undefined)) return;
    if (report.schema !== 1 && !(legacy && runner === 'cli' && report.schema === undefined)) return;
    if (suiteInterrupted(report) || report.signal != null || report.infrastructureError != null ||
        report.message || report.failures || report.error != null) return;
    if (!Number.isSafeInteger(report.totalFailed) || report.totalFailed < 0) return;
    if (!legacy) {
        const states = runner === 'cli' ? ['passed', 'failed'] : ['passed', 'failed', 'skipped', 'pending'];
        if (!Array.isArray(report.tests) || report.tests.some(test => typeof test?.title !== 'string' ||
            !states.includes(test.status) || (runner === 'cli' && !test.title.trim()))) return;
    }
    const code = Number(report.totalFailed > 0);
    // A module run finishes even when assertions fail. Only historical CLI
    // reports without a prepared selection may omit the overall result.
    if (runner === 'cypress') return report.status === 'finished' ? code : undefined;
    if (runner === 'cli') {
        if (legacy && report.status === undefined) return code;
        if (!legacy && (!Number.isSafeInteger(report.commands) || report.commands < 0 ||
            (report.totalTests === 0 ? report.commands !== 0 : !report.commands && !code))) return;
    }
    if ((runner === 'playwright' || runner === 'cli') && report.status === (code ? 'failed' : 'passed')) return code;
}

function completionStatus(runner, report, exitCode, {legacy = false} = {}) {
    if (!report || typeof report !== 'object' || resultError(report, {requireDetails: true})) return 'invalid';
    if (report.signal != null || suiteInterrupted(report) || interruptedExit(exitCode) || interruptedExit(report.nativeExitCode)) return 'interrupted';
    const codes = [exitCode, report.nativeExitCode];
    if (codes.includes(124)) return 'timeout';
    if (codes.includes(126) || codes.includes(127)) return 'launch-failure';
    if (report.infrastructureError != null || report.status === 'infrastructure' || report.failures || codes.includes(125))
        return 'infrastructure';
    if (exitCode !== 0 && exitCode !== 1) return 'invalid';
    if (!Object.hasOwn(report, 'nativeExitCode')) {
        if (!legacy) return 'incomplete';
    } else if (report.nativeExitCode !== exitCode) return 'invalid';
    if (completedExitCode(runner, report, {legacy}) !== exitCode) return 'invalid';
    return exitCode === 0 ? 'passed' : 'failed';
}

function interruptedExit(code) {
    return Number.isInteger(code) && code >= 128 && code <= 255;
}

function suiteCompleted(runner, report) {
    return ['passed', 'failed'].includes(completionStatus(runner, report, report?.nativeExitCode));
}

function suitePassed(report, expectedSpecs, {allowSkipped = false, allowPending = false} = {}) {
    return !resultError(report, {expectedSpecs}) && report.totalTests > 0 &&
        completionStatus(report.runner, report, 0) === 'passed' &&
        (allowSkipped || !report.totalSkipped) && (allowPending || !report.totalPending);
}

module.exports = {testCounts, completedExitCode, completionStatus, interruptedExit, cypressResults, playwrightResults, matchesSpecs, validCounts, testOutcome, executedTests, suiteInterrupted, suiteCompleted, suitePassed};
