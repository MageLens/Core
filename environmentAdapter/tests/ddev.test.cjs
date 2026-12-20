// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const adapter = path.resolve(__dirname, '../v1/ddev.sh');
const shells = ['bash', ...(fs.existsSync('/bin/bash') ? ['/bin/bash'] : [])];

// Record each argv and cwd at the DDEV CLI boundary. Like DDEV 1.25 without --raw, the mock
// runs the exec string with bash -c in web and with sh -c 'set -eu && ( ... )' in other
// services, whose sh (dash) has no $'...' quoting, so quoting is checked end to end.
function fixture(t, shell) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddev-adapter-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    const project = path.join(fs.realpathSync(dir), 'my shop');
    fs.mkdirSync(path.join(project, '.ddev'), {recursive: true});
    fs.writeFileSync(path.join(project, '.ddev/config.yaml'), 'name: shop\ntype: magento2\n');
    const log = path.join(dir, 'calls');
    const mock = `#!/usr/bin/env node
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const args = process.argv.slice(2);
// DDEV 1.25 allocates a TTY for exec when both its stdin and its stdout are terminals.
const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
fs.appendFileSync(process.env.CALL_LOG, JSON.stringify({cwd: process.cwd(), args, tty}) + '\\n');
const responses = JSON.parse(process.env.RESPONSES);
const response = responses[args[0] === 'exec' ? args.at(-1) : args[0]] || {};
if (args[0] === 'logs') console.log('service diagnostics');
if (args[0] === 'exec' && response.status === undefined) {
    const command = args.at(-1);
    if (args[2] === 'web') {
        process.exitCode = spawnSync('bash', ['-c', command], {stdio: 'inherit'}).status;
    } else if (command.includes("$'")) {
        console.error('dash: ANSI-C quoting is not supported');
        process.exitCode = 2;
    } else {
        process.exitCode = spawnSync('sh', ['-c', 'set -eu && ( ' + command + ' )'], {stdio: 'inherit'}).status;
    }
} else {
    process.exitCode = response.status || 0;
}
`;
    fs.writeFileSync(path.join(dir, 'ddev'), mock, {mode: 0o755});
    function run(script, responses = {}, {terminal = false, input} = {}) {
        fs.writeFileSync(log, '');
        const body = path.join(dir, 'script');
        fs.writeFileSync(body, 'set -euo pipefail\nMAGELENS_DDEV_PROJECT="$PWD/my shop"\nsource "$ADAPTER"\n' + script);
        // script(1) gives the commands a terminal as stdin and stdout, as in an interactive shell.
        const command = !terminal ? [shell, [body]] : process.platform === 'darwin'
            ? ['script', ['-q', '/dev/null', shell, body]] : ['script', ['-qec', `'${shell}' '${body}'`, '/dev/null']];
        const result = spawnSync(command[0], command[1], {
            cwd: dir, encoding: 'utf8', input, stdio: terminal ? ['ignore', 'pipe', 'pipe'] : 'pipe', timeout: 10000,
            env: {...process.env, PATH: dir + path.delimiter + process.env.PATH, ADAPTER: adapter.split(path.sep).join('/'),
                CALL_LOG: log, RESPONSES: JSON.stringify(responses)}
        });
        assert.ifError(result.error);
        const calls = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
        for (const call of calls) assert.equal(call.cwd, project);
        return {...result, calls: calls.map(call => call.args), ttys: calls.map(call => call.tty)};
    }
    return {project, run};
}

for (const shell of shells) {
    test(`${shell}: DDEV exec reaches its service and keeps argv, stdin and the caller's directory`, t => {
        const {run} = fixture(t, shell);
        const result = run([
            'before=$PWD',
            "php_exec -e 'LABEL=two words' -e 'B=$HOME' sh -c 'printf \"[%s]\" \"$LABEL\" \"$B\" \"$1\"' sh '*' ",
            'web_exec cat',
            '[[ "$PWD" == "$before" ]]'
        ].join('\n'), {}, {input: 'from stdin\n'});
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, '[two words][$HOME][*]from stdin\n');
        assert.deepEqual(result.calls.map(call => call.slice(0, 3)), [['exec', '-s', 'web'], ['exec', '-s', 'web']]);
        assert.deepEqual(run('runner_exec true').calls.map(call => call.slice(0, 3)), [['exec', '-s', 'runner']]);
    });

    test(`${shell}: every service keeps newlines, quotes, a leading ~ and a leading - in arguments`, t => {
        const {run} = fixture(t, shell);
        const args = "-e 'V=~/v' sh -c 'printf \"[%s]\" \"$V\" \"$@\"' sh $'a\\nb' \"it's\" '~/x' '-n'";
        for (const exec of ['php_exec', 'runner_exec']) {
            const result = run(exec + ' ' + args);
            assert.equal(result.status, 0, exec + ' ' + result.stderr);
            assert.equal(result.stdout, "[~/v][a\nb][it's][~/x][-n]", exec);
        }
    });

    test(`${shell}: DDEV exec returns the status of the command it ran`, t => {
        const {run} = fixture(t, shell);
        assert.equal(run("php_exec sh -c 'exit 17'").status, 17);
        for (const invalid of ['php_exec -e', 'php_exec -e NAME true']) {
            const result = run(invalid);
            assert.equal(result.status, 2, invalid);
            assert.deepEqual(result.calls, []);
        }
    });

    test(`${shell}: a missing or nested project cannot select the parent DDEV project`, t => {
        const {project, run} = fixture(t, shell);
        fs.mkdirSync(path.join(project, 'nested/.ddev'), {recursive: true});
        for (const selection of ['""', '"."', '"$MAGELENS_DDEV_PROJECT/nested"']) {
            for (const command of ['php_exec true', 'start_environment', 'restart_php_process']) {
                const result = run('MAGELENS_DDEV_PROJECT=' + selection + '\n' + command);
                assert.equal(result.status, 1, selection + ' ' + command);
                assert.deepEqual(result.calls, []);
            }
        }
    });

    test(`${shell}: startup starts the project and reaches PHP and the runner`, t => {
        const {run} = fixture(t, shell);
        const result = run('start_environment');
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(result.calls.map(call => call.slice(0, 3)), [['start', '-y'], ['exec', '-s', 'web'], ['exec', '-s', 'runner']]);
    });

    test(`${shell}: startup reports diagnostics on stderr and fails`, t => {
        const {run} = fixture(t, shell);
        for (const responses of [{start: {status: 7}}, {"'env' '--' 'true' ": {status: 1}}]) {
            const result = run('start_environment', responses);
            assert.equal(result.status, 1);
            assert.deepEqual(result.calls.slice(-2), [['logs', '-s', 'web', '--tail', '80'], ['logs', '-s', 'runner', '--tail', '80']]);
            assert.match(result.stderr, /service diagnostics/);
            assert.equal(result.stdout, '');
        }
    });

    test(`${shell}: restart_php_process restarts PHP-FPM and waits for its status page`, t => {
        const {run} = fixture(t, shell);
        const result = run('restart_php_process', {
            "'env' '--' 'supervisorctl' 'restart' 'php-fpm' ": {status: 0},
            "'env' '--' 'curl' '-fsS' '-o' '/dev/null' 'http://127.0.0.1/phpstatus' ": {status: 0}
        });
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(result.calls.map(call => call.at(-1)),
            ["'env' '--' 'supervisorctl' 'restart' 'php-fpm' ", "'env' '--' 'curl' '-fsS' '-o' '/dev/null' 'http://127.0.0.1/phpstatus' "]);
    });

    test(`${shell}: a failed PHP-FPM restart is returned without waiting`, t => {
        const {run} = fixture(t, shell);
        const result = run('restart_php_process', {"'env' '--' 'supervisorctl' 'restart' 'php-fpm' ": {status: 7}});
        assert.equal(result.status, 7);
        assert.equal(result.calls.length, 1);
    });

    test(`${shell}: commands run without a TTY from an interactive terminal and keep their status`, t => {
        const {run} = fixture(t, shell);
        const result = run("php_exec sh -c 'echo out; exit 7' || echo \"status $?\"", {}, {terminal: true});
        assert.equal(result.status, 0, result.stdout + result.stderr);
        assert.match(result.stdout, /out\r?\nstatus 7/);
        assert.deepEqual(result.ttys, [false]);
    });
}
