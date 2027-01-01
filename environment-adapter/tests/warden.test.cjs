// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const adapter = path.resolve(__dirname, '../v1/warden.sh');
const shells = ['bash', ...(fs.existsSync('/bin/bash') ? ['/bin/bash'] : [])];

// Record each argv and cwd at the Warden CLI boundary. No Magento install or daemon is needed.
function fixture(t, shell) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warden-adapter-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    const project = path.join(fs.realpathSync(dir), 'my shop');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, '.env'), 'WARDEN_ENV_NAME=shop\nWARDEN_ENV_TYPE=magento2\n');
    const log = path.join(dir, 'calls');
    const mock = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALL_LOG, JSON.stringify({cwd: process.cwd(), args}) + '\\n');
const response = JSON.parse(process.env.RESPONSES)[args[1]] || {};
if (args[1] === 'config') console.log(response.stdout ?? 'php-fpm\\nnginx\\nrunner\\nvalkey');
if (args[1] === 'ps') console.log(response[args.at(-1)] ?? 'running healthy');
if (args[1] === 'logs') console.log('service diagnostics');
if (args[1] === 'exec' && args.at(-1) === 'cat') process.stdout.write(fs.readFileSync(0));
process.exitCode = response.status || 0;
`;
    fs.writeFileSync(path.join(dir, 'warden'), mock, {mode: 0o755});
    // A command rejected by argument validation exits without reading stdin.
    // Only attach a writer for an invocation which actually consumes the pipe.
    function run(script, responses = {}, input) {
        fs.writeFileSync(log, '');
        const result = spawnSync(shell, ['-c', 'set -euo pipefail\nMAGELENS_WARDEN_PROJECT="$PWD/my shop"\nsource "$ADAPTER"\n' + script], {
            cwd: dir, encoding: 'utf8', input, timeout: 10000,
            env: {...process.env, PATH: dir + path.delimiter + process.env.PATH, ADAPTER: adapter.split(path.sep).join('/'),
                CALL_LOG: log, RESPONSES: JSON.stringify(responses)}
        });
        assert.ifError(result.error);
        const calls = fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
        for (const call of calls) assert.equal(call.cwd, project);
        return {...result, calls: calls.map(call => call.args)};
    }
    return {project, run};
}

for (const shell of shells) {
    test(`${shell}: Warden exec preserves argv, streams and the caller's directory`, t => {
        const {run} = fixture(t, shell);
        const result = run([
            'before=$PWD',
            "php_exec -e 'LABEL=two words' -e B=2 php -e '' '*'",
            'web_exec cat',
            'runner_exec node --help',
            '[[ "$PWD" == "$before" ]]'
        ].join('\n'), {}, 'from stdin\n');
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, 'from stdin\n');
        assert.deepEqual(result.calls, [
            ['env', 'exec', '-T', '-e', 'LABEL=two words', '-e', 'B=2', 'php-fpm', 'php', '-e', '', '*'],
            ['env', 'exec', '-T', 'nginx', 'cat'],
            ['env', 'exec', '-T', 'runner', 'node', '--help']
        ]);
        assert.equal(run('php_exec true', {exec: {status: 17}}).status, 17);
        const missingValue = run('php_exec -e');
        assert.equal(missingValue.status, 2);
        assert.deepEqual(missingValue.calls, []);
    });

    test(`${shell}: a missing or nested project cannot select the parent Warden store`, t => {
        const {project, run} = fixture(t, shell);
        const nested = path.join(project, 'nested');
        fs.mkdirSync(nested);
        fs.writeFileSync(path.join(nested, '.env'), 'WARDEN_ENV_NAME=incomplete\n');
        for (const selection of ['""', '"."', '"$MAGELENS_WARDEN_PROJECT/nested"']) {
            const result = run('MAGELENS_WARDEN_PROJECT=' + selection + '\nphp_exec true');
            assert.equal(result.status, 1);
            assert.deepEqual(result.calls, []);
        }
    });

    test(`${shell}: a linked .env must keep Warden inside the selected project`, t => {
        const {project, run} = fixture(t, shell);
        const nested = path.join(project, 'nested');
        const config = path.join(nested, '.env');
        fs.mkdirSync(nested);
        const select = 'MAGELENS_WARDEN_PROJECT="$MAGELENS_WARDEN_PROJECT/nested"\n';
        fs.symlinkSync('../.env', path.join(nested, 'env-link'));
        for (const target of ['../.env', path.join(project, '.env'), 'env-link']) {
            fs.symlinkSync(target, config);
            for (const command of ['php_exec true', 'start_environment', 'restart_php_process']) {
                const result = run(select + command);
                assert.equal(result.status, 1, target);
                assert.match(result.stderr, /selected Warden project/);
                assert.deepEqual(result.calls, []);
            }
            fs.unlinkSync(config);
        }

        const original = path.join(project, '.env');
        fs.renameSync(original, path.join(project, 'env.local'));
        fs.symlinkSync('./env.local', path.join(project, 'selected config'));
        fs.symlinkSync('selected config', original);
        const result = run('php_exec true');
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(result.calls, [['env', 'exec', '-T', 'php-fpm', 'true']]);
    });

    test(`${shell}: startup uses the configured Warden stack and checks all three coverage services`, t => {
        const {run} = fixture(t, shell);
        const result = run('start_environment', {ps: {'php-fpm': 'running healthy\nrunning healthy'}});
        assert.equal(result.status, 0, result.stderr);
        assert.deepEqual(result.calls, [
            ['env', 'config', '--services'],
            ['env', 'up', '-d', '--wait', '--wait-timeout', '180'],
            ...['php-fpm', 'nginx', 'runner'].map(s => ['env', 'ps', '--format', '{{.State}} {{.Health}}', s])
        ]);
        for (const config of [{stdout: 'php-fpm\nnginx\nmy-runner'}, {status: 8}]) {
            const result = run('start_environment', {config});
            assert.equal(result.status, 1);
            assert.deepEqual(result.calls, [['env', 'config', '--services']]);
        }
    });

    test(`${shell}: startup reports diagnostics and fails on missing or unhealthy containers`, t => {
        const {run} = fixture(t, shell);
        for (const responses of [
            {up: {status: 7}, logs: {status: 9}}, {ps: {runner: ''}},
            {ps: {nginx: 'running '}}, {ps: {'php-fpm': 'running healthy\nrunning unhealthy'}}, {ps: {status: 4}}
        ]) {
            const result = run('start_environment', responses);
            assert.equal(result.status, 1);
            assert.deepEqual(result.calls.at(-1), ['env', 'logs', '--tail', '80', 'php-fpm', 'nginx', 'runner']);
            assert.match(result.stderr, /service diagnostics/);
            assert.equal(result.stdout, '');
        }
    });

    test(`${shell}: restart waits for PHP only and preserves Warden failure status`, t => {
        const {run} = fixture(t, shell);
        const restart = ['env', 'restart', '--no-deps', '-t', '60', 'php-fpm'];
        const ps = ['env', 'ps', '--format', '{{.State}} {{.Health}}', 'php-fpm'];
        const expected = [restart, ps];
        for (const [responses, status, count] of [
            [{}, 0, 2], [{restart: {status: 12}}, 12, 1], [{ps: {status: 3}}, 3, 2],
            [{ps: {'php-fpm': ''}}, 1, 2], [{ps: {'php-fpm': 'running '}}, 1, 2]
        ]) {
            const result = run('restart_php_process', responses);
            assert.equal(result.status, status);
            assert.deepEqual(result.calls, expected.slice(0, count));
        }

        for (const health of ['starting', 'unhealthy']) {
            const responses = {ps: {'php-fpm': 'running healthy\nrunning ' + health}};
            const recovers = run("sleep() { export RESPONSES='{}'; }\nrestart_php_process", responses);
            assert.equal(recovers.status, 0, recovers.stderr);
            assert.deepEqual(recovers.calls, [restart, ps, ps]);
        }
        const timeout = run('sleep() { SECONDS=$((SECONDS + 60)); }\nrestart_php_process',
            {ps: {'php-fpm': 'running starting'}});
        assert.equal(timeout.status, 1);
        assert.match(timeout.stderr, /60 seconds/);
        assert.deepEqual(timeout.calls, [restart, ps, ps]);
    });
}
