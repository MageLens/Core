// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

function exercise(t, scenario) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-cleanup-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    fs.writeFileSync(path.join(root, 'docker'), `#!/bin/sh
echo "$*" >> calls
case "$1" in
    run) [ "$2" = "--rm" ] || exit 125 ;;
    create)
        case "$SCENARIO" in
            collision) echo 'container name in use' >&2; exit 125 ;;
            invalid) echo 'another-container' ;;
            *) echo "$ID" ;;
        esac ;;
    start) exit 42 ;;
esac
`, {mode: 0o755});
    const id = 'a'.repeat(64);
    const result = spawnSync('bash', [path.resolve(__dirname, '../check-container.sh'), 'runner'], {
        cwd: root, encoding: 'utf8',
        env: {...process.env, PATH: root + ':' + process.env.PATH, SCENARIO: scenario, ID: id}
    });
    const calls = fs.readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n');
    return {result, calls, id};
}

test('failed creation or invalid output never inspects or deletes a container', t => {
    for (const scenario of ['collision', 'invalid']) {
        const {result, calls} = exercise(t, scenario);
        assert.equal(result.status, scenario === 'collision' ? 125 : 1, result.stderr);
        assert.equal(calls.filter(call => call.startsWith('create ')).length, 1);
        assert.deepEqual(calls.filter(call => /^(?:start|inspect|logs|rm) /.test(call)), []);
    }
});

test('a failed start logs and removes only the newly created ID', t => {
    const {result, calls, id} = exercise(t, 'start');
    assert.equal(result.status, 42, result.stderr);
    assert.deepEqual(calls.slice(-3), ['start ' + id, 'logs ' + id, 'rm -f ' + id]);
});
