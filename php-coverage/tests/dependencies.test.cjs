// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('Core ships one exact PCOV and report toolchain', () => {
    const tools = '@magelens/core/php-coverage/v1';
    const manifest = require(`${tools}/composer.json`);
    const lock = JSON.parse(fs.readFileSync(require.resolve(`${tools}/composer.lock`), 'utf8'));
    const pcov = manifest.require['ext-pcov'];
    const coverage = manifest.require['phpunit/php-code-coverage'];
    for (const version of [pcov, coverage]) assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.match(manifest.extra['pcov-source-sha256'], /^[a-f0-9]{64}$/);
    assert.equal(lock.platform['ext-pcov'], pcov);
    assert.equal(lock.packages.find(pkg => pkg.name === 'phpunit/php-code-coverage').version, coverage);
    for (const file of ['build-pcov.sh', 'enable-pcov.sh', 'install-report.sh', 'verify.php']) {
        assert.ok(fs.statSync(require.resolve(`${tools}/${file}`)).isFile());
    }
});

function installer(t) {
    const {spawnSync} = require('node:child_process');
    const path = require('node:path');
    const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'report image '));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const script = require.resolve('@magelens/core/php-coverage/v1/install-report.sh');
    const out = path.join(root, 'report vendor');
    const log = path.join(root, 'calls');
    const runtime = path.join(root, 'target php');
    fs.writeFileSync(runtime, `#!/bin/sh
set -eu
if [ "$1" = -d ]; then printf '%s\\n' "$4" >> "$CALLS"; exit "$PROBE"; fi
printf '%s\\n' "$*" >> "$CALLS"
case "$*" in
    *verify.php*) exit "$VERIFY" ;;
    *" validate "*) exit "$VALIDATION" ;;
    *" install "*) exit "$INSTALL" ;;
    *) exit 99 ;;
esac
`, {mode: 0o755});
    function run(flags, overrides = {}) {
        const env = {...process.env, CALLS: log, PHP_BIN: runtime, PCOV_TOOLS: '', PROBE: '0', VALIDATION: '0', INSTALL: '0', VERIFY: '0', ...overrides};
        const result = spawnSync('sh', [script, out, ...flags, runtime, '/opt/composer.phar'], {env, cwd: root, encoding: 'utf8'});
        assert.equal(result.stderr, '');
        return {code: result.status, calls: fs.readFileSync(log, 'utf8').trimEnd().split('\n')};
    }
    return {run, out, directory: path.dirname(script)};
}

test('install the locked report separately and verify it with the target PHP', t => {
    const {run, out, directory} = installer(t);
    const {code, calls} = run([]);
    assert.equal(code, 0);
    for (const file of ['composer.json', 'composer.lock']) {
        assert.deepEqual(fs.readFileSync(out + '/' + file), fs.readFileSync(directory + '/' + file));
    }
    assert.equal(calls.length, 3);
    assert.match(calls[0], /validate --strict/);
    assert.match(calls[1], /install --no-dev/);
    for (const command of calls.slice(0, 2)) {
        assert.ok(command.startsWith('/opt/composer.phar '));
        for (const option of ['--working-dir=' + out, '--no-plugins', '--no-scripts', '--no-interaction']) {
            assert.ok(command.includes(option), command);
        }
        assert.doesNotMatch(command, /--ignore-platform-req/);
    }
    assert.equal(calls[2], directory + '/verify.php ' + out + '/vendor/autoload.php');
});

test('only an explicit separate build stage defers PCOV verification to the runtime image', t => {
    const {code, calls} = installer(t).run(['--build-stage']);
    assert.equal(code, 0);
    assert.equal(calls.length, 2);
    assert.match(calls[0], /validate --strict/);
    assert.match(calls[1], /install --no-dev/);
    assert.deepEqual(calls[1].match(/--ignore-platform-req\S*/g), ['--ignore-platform-req=ext-pcov']);
});

test('a failed native round trip stops before Composer and cleans up the temporary record', t => {
    const {code, calls} = installer(t).run([], {PCOV_TOOLS: '/opt/pcov-tools', PROBE: '9'});
    assert.equal(code, 9);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /^pcov\.directory=.+/);
    assert.equal(fs.existsSync(calls[0].slice('pcov.directory='.length)), false);
});

for (const [phase, count] of [['VALIDATION', 1], ['INSTALL', 2], ['VERIFY', 3]]) {
    test('report installation stops on ' + phase.toLowerCase() + ' failure', t => {
        const {code, calls} = installer(t).run([], {[phase]: '9'});
        assert.equal(code, 9);
        assert.equal(calls.length, count);
    });
}
