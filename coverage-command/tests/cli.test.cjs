// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const {spawnSync} = require('node:child_process');
const api = require.resolve('@magelens/core/coverage-command/v1');
const run = {id: 'current', selectionId: 'prepared'};

function execute(t, spec, exchange, close = '') {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-suite-'));
    t.after(() => fs.rmSync(cwd, {force: true, recursive: true}));
    fs.mkdirSync(path.join(cwd, 'coverage'));
    fs.writeFileSync(path.join(cwd, 'coverage/run.json'), JSON.stringify(run));
    if (spec) fs.writeFileSync(path.join(cwd, 'case.cjs'), 'const {test, invoke} = require("./support.cjs");\n' + spec);
    fs.writeFileSync(path.join(cwd, 'support.cjs'), `
        const suite = require(process.env.API).createCliSuite();
        module.exports = {...suite, invoke: suite.command('tool')};
    `);
    const child = spawnSync(process.execPath, ['-e', `
        const {runCli} = require(process.env.API);
        const suite = require('./support.cjs');
        const ok = {code: 0, stdout: '', stderr: ''};
        let count = 0;
        runCli({suite, specs: () => ${spec ? "['case.cjs']" : '[]'},
            openRelay: () => ({
                async exchange(request) { count++; ${exchange} },
                async close() { ${close} }
            })});
    `], {cwd, timeout: 5000, encoding: 'utf8', env: {...process.env, API: api}});
    assert.ok(!child.error && !child.signal, child.stderr || child.error?.message);
    const output = path.join(cwd, 'coverage/cli-results.json');
    assert.ok(fs.existsSync(output), child.stderr);
    const report = JSON.parse(fs.readFileSync(output));
    const publish = () => require(api).reportOutcome(run, 'cli', report, {run: run.id, cli: child.status});
    return {child, report, publish};
}

const one = "test('command', () => invoke(['list']));";
for (const [label, exchange, status = 2] of [
    ['disconnect', 'throw Error("relay disconnected");'],
    ['missing', 'return undefined;'],
    ['malformed', 'return "corrupt private-content";'],
    ['conflicting code', `return '{"code":125,"code":0,"stderr":"","stdout":""}';`],
    ['duplicate escaped field', `return '{"code":0,"stderr":"","stdout":"first","\\\\u0073tdout":""}';`],
    ['missing stdout', "return {code: 0, stderr: ''};"],
    ['missing stderr', "return {code: 0, stdout: ''};"],
    ['invalid output', 'return {...ok, stdout: false};'],
    ['unexpected fields', 'return {...ok, error: "private-content"};'],
    ['non-numeric code', 'return {...ok, code: "0"};'],
    ['fractional code', 'return {...ok, code: 0.1};'],
    ['negative code', 'return {...ok, code: -1};'],
    ['out-of-range code', 'return {...ok, code: 256};'],
    ['failed host', 'return {relayExitCode: 23};', 23],
    ...[124, 125, 126, 127, 130, 137, 143].map(code => ['process ' + code, `return {...ok, code: ${code}};`, code])
]) test('CLI infrastructure evidence rejects ' + label, t => {
    const {child, report, publish} = execute(t, one, exchange);
    assert.equal(child.status, status, child.stderr);
    assert.ok(report.infrastructureError);
    assert.equal(report.nativeExitCode, undefined);
    assert.equal(report.commands, 0);
    assert.equal(report.totalFailed, 0);
    assert.doesNotMatch(JSON.stringify(report) + child.stderr, /private-content/);
    assert.throws(publish);
});

for (const [label, spec, exchange, close] of [
    ['between commands', one + one + one, "if (count === 2) throw Error('relay broke'); return ok;"],
    ['in an ignored promise', "test('pending', () => { invoke(['a']); invoke(['b']); });",
        "if (count === 2) throw Error('relay broke'); return ok;"],
    ['in a detached continuation', "test('pending', () => { invoke(['a']).then(() => invoke(['b'])).catch(() => {}); });",
        "if (count === 2) throw Error('relay broke'); return ok;"],
    ['on close', one, 'return ok;', "throw Error('relay broke');"]
]) test('CLI infrastructure failure ' + label + ' invalidates prior valid commands', t => {
    const {child, report, publish} = execute(t, spec, exchange, close);
    assert.equal(child.status, 2, child.stderr);
    assert.equal(report.commands, 1);
    assert.equal(report.status, 'infrastructure');
    assert.match(child.stderr, /relay broke/);
    assert.throws(publish);
});

test('a later relay failure cannot reuse a genuine earlier failure as a completed suite', t => {
    const {child, report, publish} = execute(t, "test('assertion', () => { throw Error('test failed'); });" + one,
        "throw Error('relay broke');");
    assert.equal(child.status, 2);
    assert.equal(report.totalFailed, 1);
    assert.match(child.stderr, /test failed/);
    assert.match(child.stderr, /relay broke/);
    assert.throws(publish);
});

test('the runner cannot confirm a completed suite before the process actually exits', t => {
    const {child, report, publish} = execute(t, "test('failure', async () => { await invoke(['a']); setTimeout(() => process.exit(1), 30); throw Error('failure'); });", 'return ok;');
    assert.equal(child.status, 1);
    assert.equal(report.nativeExitCode, undefined);
    assert.throws(publish);
});

for (const [label, spec, commands, failed] of [
    ['empty suite', '', 0, 0],
    ['expected command error', "test('negative', () => invoke(['a'], {expectedExitCode: 2}));", 1, 0],
    ['genuine command assertion', one, 1, 1],
    ['assertion before any command', "test('assertion', () => { throw Error('assertion'); });", 0, 1]
]) test('completed CLI evidence supports ' + label, t => {
    const {child, report, publish} = execute(t, spec, 'return JSON.stringify({...ok, code: 2});');
    assert.equal(child.status, failed, child.stderr);
    assert.equal(report.nativeExitCode, failed);
    assert.equal(report.commands, commands);
    assert.equal(publish().failed, failed);
});

test('a command submitted by a timer after relay close invalidates the run even when caught', t => {
    const {report, publish} = execute(t, `
        test('delayed', async () => {
            await invoke(['a']);
            setTimeout(() => invoke(['late']).catch(() => {}), 25);
        });
    `, 'return ok;');
    assert.equal(report.status, 'infrastructure');
    assert.equal(report.commands, 1);
    assert.throws(publish);
});

test('a genuine synchronous assertion and a pending transport failure retain both causes', t => {
    const {child, report, publish} = execute(t, "test('assertion', () => { invoke(['a']); throw Error('test failed'); });",
        "throw Error('relay broke');");
    assert.equal(child.status, 2);
    assert.equal(report.totalFailed, 1);
    assert.equal(report.status, 'infrastructure');
    assert.match(child.stderr, /test failed/);
    assert.match(child.stderr, /relay broke/);
    assert.throws(publish);
});

for (const event of ['beforeExit', 'exit']) {
    for (const failed of [false, true]) {
        test(`CLI command in ${event} invalidates ${failed ? 'failed' : 'passing'} tests`, t => {
            const {child, report, publish} = execute(t, `test('late', async () => {
                await invoke(['list']);
                process.once('${event}', () => invoke(['late']).catch(() => {}));
                ${failed ? "throw Error('assertion')" : ''}
            });`, 'return ok;');
            assert.equal(child.status, 2, child.stderr);
            assert.equal(report.totalFailed, Number(failed));
            assert.equal(report.infrastructureError.stage, 'late');
            assert.throws(publish);
        });
    }
}

test('a late exit handler installed while draining revokes already confirmed evidence', t => {
    const {child, report, publish} = execute(t, `test('late', async () => {
        await invoke(['list']);
        process.once('beforeExit', () => process.once('exit', () => invoke(['late']).catch(() => {})));
        throw Error('assertion');
    });`, 'return ok;');
    assert.equal(child.status, 2, child.stderr);
    assert.equal(report.infrastructureError.stage, 'late');
    assert.equal(report.nativeExitCode, undefined);
    assert.throws(publish);
});

test('uncaught exit errors cannot leave an eligible test failure behind', t => {
    const {child, report, publish} = execute(t, `test('assertion', () => {
        process.once('exit', () => { throw Error('teardown'); });
        throw Error('assertion');
    });`, 'return ok;');
    assert.notEqual(child.status, 0);
    assert.match(child.stderr, /teardown/);
    assert.equal(report.infrastructureError.stage, 'process');
    assert.equal(report.nativeExitCode, undefined);
    assert.throws(publish);
});
