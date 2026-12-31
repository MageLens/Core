// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {AsyncLocalStorage} = require('node:async_hooks');
const {setImmediate} = require('node:timers/promises');
const {newCoverageId} = require('../../browser-suite/v1/browser.cjs');
const {testCounts, completedExitCode, interruptedExit} = require('../../browser-suite/v1/results.cjs');

// A command can intentionally return an application error. The timeout utility
// reserves 124 and higher for execution failures and signals.
const applicationCode = code => Number.isInteger(code) && code >= 0 && code < 124;

function createCliSuite({usage = 'Run CLI specs with the coverage command'} = {}) {
    let transport;
    const tests = [];
    function test(title, runTest) {
        assert.ok(transport, usage);
        assert.ok(typeof title === 'string' && title.trim() && typeof runTest === 'function', 'Pass a title and a test function');
        tests.push({title, runTest});
    }
    function command(tool) {
        return async (args, {timeout = 60000, expectedExitCode = 0} = {}) => {
            assert.ok(transport, usage);
            assert.ok(Array.isArray(args) && args.length && args.every(arg => typeof arg === 'string' && !arg.includes('\0')),
                'Pass CLI arguments as an array of strings');
            assert.ok(Number.isInteger(timeout) && timeout >= 1 && timeout <= 300000, 'Timeout must be 1–300000 ms');
            assert.ok(applicationCode(expectedExitCode), 'Invalid expected exit code');
            const result = await transport({tool, args, timeout});
            assert.equal(result.code, expectedExitCode,
                `${tool} exited with status ${result.code}; expected ${expectedExitCode}\n${result.stderr || result.stdout}`);
            return result;
        };
    }
    return {test, tests, command, setTransport(execute) { transport = execute; }};
}

class CommandFailure extends Error {
    constructor(stage, code) {
        super(`CLI ${stage} exited with status ${code}`);
        this.stage = stage;
        this.code = code;
    }
}

function commandResponse(value) {
    if (typeof value === 'string') {
        const frame = value;
        try { value = JSON.parse(frame); }
        catch { throw new Error('Invalid JSON from the CLI command relay'); }
        // Replies are flat records. Parse first, then count separators outside
        // JSON strings to catch keys silently overwritten by JSON.parse,
        // including different escape spellings of the same key.
        const fields = frame.match(/"(?:[^"\\]|\\.)*"|:/g)?.filter(token => token === ':').length;
        if (!fields || fields !== Object.keys(value ?? {}).length)
            throw new Error('Invalid CLI command response');
    }
    if (Number.isInteger(value?.relayExitCode) && value.relayExitCode > 0 && value.relayExitCode <= 255)
        throw new CommandFailure('relay', value.relayExitCode);
    const {code, stdout, stderr} = value ?? {};
    if (!Number.isInteger(code) || code < 0 || code > 255 || typeof stdout !== 'string' || typeof stderr !== 'string' ||
        Object.keys(value).length !== 3) throw new Error('Invalid CLI command response');
    if (!applicationCode(code)) throw new CommandFailure('command', code);
    return value;
}

// A CLI suite owns its Node process. Only a natural exit after all attempts,
// pending commands and the transport close can attest to completion.
async function runCli({suite, specs, openRelay, projectPath = file => file, startAttempt, finishAttempt, directory = 'coverage'}) {
    const {id: run} = require('../../shared-coverage/lib/data.cjs').readJson(path.join(directory, 'run.json'));
    const output = path.join(directory, 'cli-results.json');
    fs.rmSync(output, {force: true});
    const report = {schema: 1, runner: 'cli', run, commands: 0, tests: []};
    let failure, finished = false, drained = false;
    function fail(error, stage = 'relay', exitCode = 2) {
        if (failure && failure.error === error) return;
        console.error(error?.stack || error);
        if (error instanceof CommandFailure) {
            stage = error.stage;
            exitCode = error.code;
        }
        // Preserve the first failure even when a test caught the rejected
        // promise or closing the broken relay produces a secondary error.
        failure ??= {error, stage, exitCode};
        // Exit listeners can themselves issue commands or throw after the
        // normal confirmation. Revoke the evidence in the same synchronous turn.
        if (report.nativeExitCode !== undefined) persist();
    }
    process.on('unhandledRejection', error => fail(error, 'async'));
    process.on('uncaughtExceptionMonitor', error => fail(error, 'process'));
    process.once('beforeExit', () => { drained = true; });
    process.once('exit', code => {
        if (code || !drained || !finished) fail(new Error('CLI process did not complete'), 'process', code || 2);
        Object.assign(report, testCounts(report.tests));
        if (!failure) {
            report.status = report.totalFailed ? 'failed' : 'passed';
            report.nativeExitCode = completedExitCode('cli', report);
            if (report.nativeExitCode === undefined)
                fail(new Error('CLI suite did not execute a CLI command'), 'suite', 1);
        }
        persist();
    });
    function persist() {
        if (failure) {
            delete report.nativeExitCode;
            report.status = interruptedExit(failure.exitCode) ? 'interrupted' : 'infrastructure';
            report.infrastructureError = {stage: failure.stage, exitCode: failure.exitCode};
            process.exitCode = failure.exitCode;
        } else process.exitCode = report.nativeExitCode;
        fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
    }

    const attempts = new AsyncLocalStorage();
    let relay, pending = Promise.resolve();
    suite.setTransport(request => {
        const attempt = attempts.getStore() ?? null;
        const response = pending.then(async () => {
            if (failure) throw failure.error;
            relay ??= openRelay(fail);
            const result = commandResponse(await relay.exchange({run, attempt, ...request}));
            report.commands++;
            return result;
        });
        pending = response.catch(error => fail(error));
        return response;
    });
    async function drain() {
        // A .then() continuation can enqueue another command after the
        // previous one settled. Let the whole turn drain before comparing.
        let last;
        do {
            last = pending;
            await last;
            await setImmediate();
        } while (last !== pending);
    }

    try {
        for (const file of specs()) {
            const before = suite.tests.length;
            require(path.resolve(file));
            assert.ok(suite.tests.length > before, `CLI spec registered no tests: ${file}`);
            for (const entry of suite.tests.slice(before)) entry.spec = projectPath(file);
        }
        for (const {title, spec, runTest} of suite.tests) {
            const id = newCoverageId();
            startAttempt?.({id, runner: 'cli', spec, test: [title]});
            let testFailed = false;
            try {
                await attempts.run(id, () => runTest());
            } catch (error) {
                testFailed = !failure || failure.error !== error;
                if (testFailed) console.error(`  FAIL ${title}\n${error?.stack || error}`);
            }
            await drain();
            if (testFailed || !failure) report.tests.push({title, status: testFailed ? 'failed' : 'passed'});
            finishAttempt?.({id, outcome: failure ? 'interrupted' : testFailed ? 'failed' : 'passed'});
            if (failure) break;
            if (!testFailed) console.error(`  PASS ${title}`);
        }
    } catch (error) {
        fail(error, 'suite', 1);
    } finally {
        await drain();
        suite.setTransport(() => {
            const error = new Error('CLI command requested after the suite closed');
            fail(error, 'late');
            throw error;
        });
        if (relay) {
            try { await relay.close(); }
            catch (error) { fail(error, 'close'); }
        }
    }
    finished = report.tests.length === suite.tests.length || Boolean(failure);
}

module.exports = {createCliSuite, runCli};
