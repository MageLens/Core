// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const adapter = path.join(__dirname, '..', 'v1', 'markshust.sh');
// macOS hosts run the system Bash 3.2; also check the Bash found on PATH.
const shells = [...new Set(['bash', ...(fs.existsSync('/bin/bash') ? ['/bin/bash'] : [])])];

// Runs `body` with the adapter sourced and a `dc` that records each call, one bracketed argument at a time.
// `dc` fails with status 7 for every call whose first argument is listed in DC_FAIL.
function run(shell, body, {fail = ''} = {}) {
    const script = [
        'set -euo pipefail',
        'dc() {',
        '    printf "dc"; printf " [%s]" "$@"; printf "\\n"',
        '    [[ " $DC_FAIL " != *" $1 "* ]] || return 7',
        '}',
        'source "$ADAPTER"',
        body
    ].join('\n');
    const result = spawnSync(shell, ['-c', script], {encoding: 'utf8', env: {...process.env, ADAPTER: adapter, DC_FAIL: fail}});
    assert.equal(result.error, undefined);
    return {status: result.status, calls: result.stdout.trim().split('\n').filter(Boolean), stderr: result.stderr};
}

for (const shell of shells) {
    test(`${shell}: each exec reaches its own service without a TTY and keeps argument boundaries`, () => {
        const {status, calls} = run(shell, [
            "php_exec bin/magento 'cache:flush' 'two words'",
            'web_exec cat /var/www/html/report.html',
            "runner_exec sh -c 'echo ok'"
        ].join('\n'));
        assert.equal(status, 0);
        assert.deepEqual(calls, [
            'dc [exec] [-T] [phpfpm] [bin/magento] [cache:flush] [two words]',
            'dc [exec] [-T] [app] [cat] [/var/www/html/report.html]',
            'dc [exec] [-T] [runner] [sh] [-c] [echo ok]'
        ]);
    });

    test(`${shell}: leading -e pairs become exec options, later -e stays part of the command`, () => {
        const {status, calls} = run(shell, "php_exec -e A=1 -e 'B=two words' php -e 'echo 1;'\nrunner_exec -v 1");
        assert.equal(status, 0);
        assert.deepEqual(calls, ['dc [exec] [-T] [-e] [A=1] [-e] [B=two words] [phpfpm] [php] [-e] [echo 1;]',
            'dc [exec] [-T] [runner] [-v] [1]']);
    });

    test(`${shell}: an exec returns the status of the command it ran`, () => {
        const {status, calls} = run(shell, 'php_exec true || echo "status $?"', {fail: 'exec'});
        assert.equal(status, 0);
        assert.deepEqual(calls, ['dc [exec] [-T] [phpfpm] [true]', 'status 7']);
    });

    test(`${shell}: start_environment waits for every service a coverage run needs`, () => {
        const {status, calls, stderr} = run(shell, 'start_environment');
        assert.equal(status, 0);
        assert.deepEqual(calls, ['dc [up] [-d] [--wait] [--wait-timeout] [180] [db] [redis] [opensearch] [phpfpm] [app] [runner]']);
        assert.equal(stderr, '');
    });

    test(`${shell}: a failed start prints service logs to stderr and fails, even when the logs cannot be read`, () => {
        for (const fail of ['up', 'up logs']) {
            // Called on its own under errexit, as a consumer script would.
            const {status, calls, stderr} = run(shell, 'start_environment', {fail});
            assert.equal(status, 1, fail);
            assert.deepEqual(calls, ['dc [up] [-d] [--wait] [--wait-timeout] [180] [db] [redis] [opensearch] [phpfpm] [app] [runner]'], fail);
            assert.equal(stderr, 'dc [logs] [--tail] [80] [db] [redis] [opensearch] [phpfpm] [app] [runner]\n', fail);
        }
    });

    test(`${shell}: restart_php_process restarts PHP-FPM and waits until it is healthy`, () => {
        const {status, calls} = run(shell, 'restart_php_process');
        assert.equal(status, 0);
        assert.deepEqual(calls, ['dc [restart] [-t] [60] [phpfpm]', 'dc [up] [-d] [--wait] [--wait-timeout] [60] [phpfpm]']);
    });

    test(`${shell}: a failed PHP-FPM restart is returned without waiting, also where errexit is off`, () => {
        const {status, calls} = run(shell, 'restart_php_process || echo "status $?"', {fail: 'restart'});
        assert.equal(status, 0);
        assert.deepEqual(calls, ['dc [restart] [-t] [60] [phpfpm]', 'status 7']);
    });
}
