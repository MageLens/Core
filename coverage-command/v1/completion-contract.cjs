// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Wire fixtures deliberately independent of the production classifier.
const unexpectedExits = [2, 23, 124, 125, 126, 127, 128, 130, 137, 143, 255];
const malformedExits = [undefined, null, false, true, '0', '1', -1, 0.5, 256, NaN, {}, []];

function suiteReport(run, runner, statuses = ['passed'], file = 'shop.js') {
    const count = status => statuses.filter(value => value === status).length;
    const failed = count('failed');
    return {
        schema: 1, run, runner, nativeExitCode: failed ? 1 : 0,
        status: runner === 'cypress' ? 'finished' : failed ? 'failed' : 'passed',
        ...(runner === 'cli' ? {commands: statuses.length && !failed ? 1 : 0} :
            {specs: runner === 'cypress' ? [{path: file, tests: statuses.length}] : [file]}),
        tests: statuses.map((status, index) => ({title: 'test ' + index, status})),
        totalTests: statuses.length, totalPassed: count('passed'), totalFailed: failed,
        totalSkipped: count('skipped'), totalPending: count('pending')
    };
}

function* completionCases(runner) {
    for (const failed of [0, 1]) {
        const sample = suiteReport('current', runner, [failed ? 'failed' : 'passed']);
        for (const code of [0, 1, ...unexpectedExits, ...malformedExits]) {
            yield {report: sample, code, eligible: code === failed};
            yield {report: {...sample, nativeExitCode: code}, code: failed, eligible: code === failed};
            yield {report: {...sample, nativeExitCode: code}, code, eligible: code === failed};
        }
        for (const status of [undefined, 'passed', 'failed', 'finished', null, 'interrupted', 'timedout', 'incomplete', 'infrastructure']) {
            yield {report: {...sample, status}, code: failed, eligible: status === sample.status};
        }
        for (const change of [{interrupted: true}, {failures: 1}, {infrastructureError: 'transport'},
            {runner: 'other'}, {schema: 3}, {exitCode: 125}, {interrupted: 0}, {signal: 'SIGTERM'}, {message: 'incomplete collection'},
            {tests: [{status: sample.tests[0].status}]}, {tests: [{...sample.tests[0], title: 10}]},
            {tests: [{...sample.tests[0], status: 'timedOut'}]},
            {totalFailed: 1 - failed}, {tests: [{status: failed ? 'passed' : 'failed'}]}]) {
            yield {report: {...sample, ...change}, code: failed, eligible: false};
        }
    }
}

module.exports = {suiteReport, unexpectedExits, malformedExits, completionCases};
