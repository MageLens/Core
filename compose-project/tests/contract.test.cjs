// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {createWorkspace} = require('@magelens/core/compose-project/v1/contract');

test('disposable adapter contract retains checkout paths, argv and the real environment boundary', t => {
    const source = fs.mkdtempSync(path.join(os.tmpdir(), 'contract adapter '));
    t.after(() => fs.rmSync(source, {force: true, recursive: true}));
    fs.mkdirSync(path.join(source, 'bin'));
    for (const name of ['install.sh', 'dependencies.yaml', 'bin/install', 'bin/common', 'bin/dependencies',
        'bin/compose-project', 'bin/application-compose', 'bin/runner', 'bin/run-coverage']) {
        fs.writeFileSync(path.join(source, name), 'docker compose "$@"\n');
    }
    const workspace = createWorkspace({source, runnerVariable: 'ADAPTER_RUNNER'});
    const f = workspace(t);
    const args = ['exec', 'runner', 'argument with spaces'];
    const result = f.run('bin/application-compose', args, {TEST_DOCKER_EXIT: '23', ADAPTER_RUNNER: 'playwright'});
    assert.equal(result.status, 23, result.stderr);
    assert.deepEqual(f.calls(), [{args: ['compose', ...args], cwd: f.root, project: '', runner: 'playwright'}]);
    assert.notEqual(f.root, source);
    assert.ok(!fs.existsSync(path.join(source, 'calls.jsonl')));
});

test('the isolation helper is a sourceable package export with no services started at load time', () => {
    const file = require.resolve('@magelens/core/compose-project/v1/isolation.sh');
    execFileSync('bash', ['-euc', 'source "$1"; declare -F core_compose_isolation', 'test', file], {env: {PATH: '/usr/bin:/bin'}});
});
