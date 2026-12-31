// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const api = require('@magelens/core/coverage-command/v1');
const suite = require('@magelens/core/browser-suite/v1');
const {completionCases, unexpectedExits, suiteReport} = require('@magelens/core/coverage-command/v1/completion-contract');

for (const runner of ['cypress', 'cli', 'playwright']) {
    test(runner + ' requires native completion, wrapper agreement and consistent results', async t => {
        const cwd = process.cwd();
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evidence-'));
        process.chdir(dir);
        t.after(() => { process.chdir(cwd); fs.rmSync(dir, {recursive: true, force: true}); });
        const run = {id: 'current', runner, selectionId: 'bound'};
        const options = {file: 'selection', executionCount: () => 1};
        let selection;
        if (runner !== 'cli') {
            fs.writeFileSync(runner + '.config.cjs', runner === 'cypress'
                ? "module.exports={e2e:{specPattern:'shop.js'}}" : "module.exports={testMatch:'**/shop.js'}");
            fs.writeFileSync('shop.js', 'throw Error("do not import")');
            await api.discoverSuite(runner, options.file);
            selection = api.selectedSuite(options.file, runner);
            run.selectionId = selection.id;
        }
        for (const {report, code, eligible} of completionCases(runner)) {
            if (selection?.projects) report.projects = selection.projects;
            const publish = () => api.reportOutcome(run, runner, report, {run: run.id, [runner]: code}, options);
            if (eligible) assert.equal(publish().failed, code);
            else assert.throws(publish, undefined, JSON.stringify({report, code}));
            if (selection && code === 0) {
                const strict = () => api.checkResults(selection, report, run.id);
                if (eligible) strict();
                else assert.throws(strict);
            }
        }
        const incomplete = suiteReport(run.id, runner);
        delete incomplete.nativeExitCode;
        if (selection?.projects) incomplete.projects = selection.projects;
        assert.throws(() => api.reportOutcome(run, runner, incomplete, {run: run.id, [runner]: 0}, options));
        if (selection) assert.throws(() => api.checkResults(selection, incomplete, run.id));
    });
}

test('Cypress run errors cannot become failed assertions or successful coverage', () => {
    for (const failed of [0, 1]) {
        const result = suiteReport('current', 'cypress', [failed ? 'failed' : 'passed']);
        const raw = {...result, runs: [{spec: {relative: 'shop.js'}, tests: [{title: ['example'], state: result.tests[0].status}]}]};
        delete raw.nativeExitCode; // The native module returns the outcome directly.
        for (const error of [null, 'could not start the browser']) {
            raw.runs[0].error = error;
            const report = suite.cypressResults('current', raw);
            assert.equal(suite.suiteCompleted('cypress', report), !error);
            assert.equal(report.nativeExitCode, error ? undefined : failed);
        }
    }
});

test('shell preserves abnormal exits, including transport failure after a runner completes', () => {
    const shell = require.resolve('@magelens/core/coverage-command/v1/command.sh');
    function status(command, ...args) {
        return spawnSync('bash', ['-euc', 'source "$1"; shift; "$@"', '_', shell, command, ...args.map(String)]).status;
    }
    for (const code of [0, 1, ...unexpectedExits]) {
        assert.equal(status('core_suite_exit', code), code > 1 ? code : 0);
        assert.equal(status('core_relay_exit', code, 0), code);
        assert.equal(status('core_relay_exit', 1, code), code === 1 ? 2 : code || 1);
    }
    for (const code of [124, 125, 130, 137, 143]) assert.equal(status('core_relay_exit', code, 1), code);
    for (const code of ['', '01', '-1', '1.1', '256', 'x']) {
        assert.equal(status('core_suite_exit', code), 2);
        assert.equal(status('core_relay_exit', 0, code), 2);
    }
});

test('CLI publication requires a possible command inventory and current completion schema', () => {
    const run = {id: 'current', executionSchema: 1};
    const exits = {run: run.id, cli: 0};
    for (const [statuses, commands] of [[[], 1], [['passed'], 0], [['skipped'], 1], [['pending'], 1]]) {
        const results = {...suiteReport(run.id, 'cli', statuses), commands};
        assert.throws(() => api.reportOutcome(run, 'cli', results, exits));
    }
    const empty = suiteReport(run.id, 'cli', []);
    assert.throws(() => api.reportOutcome({...run, executionSchema: 2}, 'cli', empty, exits));
    assert.equal(api.reportOutcome(run, 'cli', empty, exits).passed, 0);
});

test('missing native process status is a failure even if an exit signal was lost', () => {
    for (const status of [null, undefined, '0', false, -1, 256]) assert.equal(api.childExitCode(status), 2);
    for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143], ['SIGKILL', 137]])
        assert.equal(api.childExitCode(1, signal), code);
});

test('Cypress cannot discard interrupted specs or contradictory process status', () => {
    const raw = suiteReport('current', 'cypress', ['failed']);
    const spec = {spec: {relative: 'shop.js'}, tests: [{title: ['example'], state: 'failed'}]};
    raw.runs = [spec];
    for (const change of [{interrupted: true}, {signal: 'SIGTERM'}, {error: 'crash'}, {infrastructureError: 'worker'}]) {
        for (const details of [{...raw, ...change}, {...raw, runs: [{...spec, ...change}]}]) {
            const report = suite.cypressResults('current', details);
            assert.notEqual(suite.completionStatus('cypress', report, 1), 'failed', JSON.stringify(change));
        }
    }
    for (const [exitCode, nativeExitCode] of [[1, 124], [125, 1], [1, null], [1, 0]]) {
        const report = suite.cypressResults('current', {...raw, exitCode, nativeExitCode});
        assert.notEqual(suite.completionStatus('cypress', report, 1), 'failed');
        if (nativeExitCode >= 124) assert.equal(report.nativeExitCode, nativeExitCode);
    }
});

test('a current run cannot use a legacy inventory or select a different runner while reporting', t => {
    const root = require('@magelens/core/coverage-command/v1/contract').temporaryCheckout(t, 'inventory-');
    const file = path.join(root, 'selection');
    const results = suiteReport('current', 'cypress', ['failed']);
    fs.writeFileSync(file, JSON.stringify({schema: 1, runner: 'cypress', specs: results.specs.map(spec => spec.path)}));
    const publish = fields => api.reportOutcome({id: 'current', ...fields}, 'cypress', results,
        {run: 'current', cypress: 1}, {file, executionCount: () => 1});
    assert.equal(publish({}).failed, 1);
    assert.throws(() => publish({runner: 'playwright'}), /runner/);
    assert.throws(() => publish({executionSchema: 1}), /selection/);
});
