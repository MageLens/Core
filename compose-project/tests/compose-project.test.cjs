// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync, execFile} = require('node:child_process');
const {promisify} = require('node:util');

const entry = require.resolve('@magelens/core/compose-project/v1');
const domain = 'core_configure_application_domain settings demo.test "$1"; printf %s "$APPLICATION_DOMAIN"';
const resolve = 'core_resolve_compose_project settings pin demo "$@"; printf %s "$COMPOSE_PROJECT_NAME"';
const install = resolve + '; core_save_compose_project settings pin';
const command = `
resolve_name() { core_resolve_compose_project settings pin demo "$1"; }
check_owner() {
    core_verify_compose_checkout "$PWD" store test.checkout "$1" || return 1
    printf '%s ' "$1"
}
core_check_compose_command resolve_name check_owner "$@" || exit 1
printf %s "$COMPOSE_PROJECT_NAME"`;

function workspace(t, settings = '') {
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'compose project-')));
    t.after(() => fs.rmSync(cwd, {force: true, recursive: true}));
    const read = file => fs.readFileSync(path.join(cwd, file), 'utf8');
    const write = (file, value) => fs.writeFileSync(path.join(cwd, file), value, {mode: 0o600});
    write('settings', settings);
    fs.copyFileSync(entry, path.join(cwd, 'bootstrap.sh'));
    // Only the standalone script and host utilities are available to the installer.
    for (const name of ['awk', 'cat', 'cp', 'mktemp', 'mv', 'rm', 'tr']) {
        const utility = execFileSync('/bin/sh', ['-c', 'command -v ' + name], {encoding: 'utf8'}).trim();
        fs.symlinkSync(utility, path.join(cwd, name));
    }
    const invocation = (script, args = [], env = {}) => [
        '/bin/bash', ['-euo', 'pipefail', '-c', 'source ./bootstrap.sh\n' + script, 'test', ...args],
        {cwd, encoding: 'utf8', env: {PATH: cwd, ...env}}
    ];
    const run = (...args) => spawnSync(...invocation(...args));
    return {cwd, read, write, run, invocation};
}

test('domain selection uses argument, environment, saved value, then unattended default', t => {
    const f = workspace(t);
    const env = {APPLICATION_DOMAIN: 'ENV.test'};
    assert.equal(f.run(domain, ['']).stdout, 'demo.test');
    f.write('settings', 'OTHER=$(touch unexpected)\nAPPLICATION_DOMAIN=old\r\n APPLICATION_DOMAIN = "Saved.test"\t# comment\r\n');
    assert.equal(f.run(domain, ['']).stdout, 'saved.test');
    assert.equal(f.run(domain, [''], env).stdout, 'env.test');
    assert.equal(f.run(domain, ['A-1.Example.TEST'], env).stdout, 'a-1.example.test');
    const saved = f.read('settings');
    assert.equal(saved, 'OTHER=$(touch unexpected)\nAPPLICATION_DOMAIN=a-1.example.test\n');
    assert.equal(f.run(domain, ['']).stdout, 'a-1.example.test');
    assert.equal(f.read('settings'), saved);
    assert.equal(fs.statSync(path.join(f.cwd, 'settings')).mode & 0o777, 0o600);
});

test('reject invalid domains without changing settings', t => {
    const f = workspace(t);
    const longest = ('a'.repeat(63) + '.').repeat(3) + 'b'.repeat(61);
    assert.equal(f.run(domain, [longest]).stdout, longest);
    for (const name of [longest + 'c', 'a'.repeat(64) + '.test', 'a-.test', '-name.test', 'a..test',
        'localhost', 'a.test\n', 'https://a.test', 'a.test:80', 'a.test/path', 'a_b.test', '127.0.0.1', '$(id).test']) {
        const result = f.run(domain, [name]);
        assert.equal(result.status, 1, name);
        assert.match(result.stderr, /Enter a domain name/);
        assert.equal(f.read('settings'), 'APPLICATION_DOMAIN=' + longest + '\n');
    }
});

test('a project can be selected before settings exist and is pinned across interrupted installs', t => {
    const f = workspace(t);
    fs.unlinkSync(path.join(f.cwd, 'settings'));
    assert.equal(f.run(resolve).stdout, 'demo');
    f.write('settings', "COMPOSE_PROJECT_NAME=old\r\n COMPOSE_PROJECT_NAME = 'saved' # last\r\nPORT=8080\n");
    const env = {COMPOSE_PROJECT_NAME: 'shell'};
    assert.equal(f.run(resolve).stdout, 'saved');
    assert.equal(f.run(resolve, [], env).stdout, 'shell');
    assert.equal(f.run(install, ['9_client-shop'], env).stdout, '9_client-shop');
    assert.equal(f.read('pin'), '9_client-shop\n');
    assert.equal(f.run(install).status, 0);
    assert.equal(f.run(install, ['9_client-shop'], env).status, 0);
    assert.match(f.run(install, [], env).stderr, /different database volumes/);
    assert.match(f.run(install, ['other']).stderr, /different database volumes/);
    assert.equal(f.read('settings'), 'PORT=8080\nCOMPOSE_PROJECT_NAME=9_client-shop\n');
    f.write('settings', 'COMPOSE_PROJECT_NAME=edited\n');
    assert.equal(f.run(resolve).status, 1);
    f.write('pin', '');
    assert.equal(f.run(resolve).status, 1);
});

test('invalid names and literal shell expressions cannot alter settings', t => {
    const input = 'COMPOSE_PROJECT_NAME=$(printf unsafe > unexpected)\n';
    const f = workspace(t, input);
    for (const name of ['', 'Upper', '_leading', '-leading', 'a.b', 'a b', 'é', 'a\nb']) {
        assert.match(f.run(install, [name]).stderr, /Invalid Compose project name/);
        assert.equal(f.read('settings'), input);
    }
    for (const name of ['unexpected', 'pin']) assert.ok(!fs.existsSync(path.join(f.cwd, name)));
});

test('global project flags are checked before dispatch without consuming service arguments', t => {
    const f = workspace(t);
    f.write('pin', 'demo\n');
    const docker = 'docker() { [[ "$1" == volume || "$*" == *"label=com.docker.compose.project=demo"* ]]; }\n';
    for (const flags of [['--project-name', 'demo'], ['--project-name=demo'], ['-pdemo'], ['-p', 'demo'], ['-p=demo']]) {
        const result = f.run(docker + command, ['-f', 'file', '--profile', '*', ...flags, 'exec', 'one', '-p', 'wrong'],
            {COMPOSE_PROJECT_NAME: 'wrong'});
        assert.equal(result.stdout, 'exec demo', result.stderr);
    }
    for (const flags of [['-p'], ['-p', '--profile'], ['--project-name='], ['-pother', 'down'], ['--project-name=other', 'config']]) {
        assert.equal(f.run(docker + command, flags).status, 1);
    }
    for (const action of ['config', 'version']) assert.equal(f.run(command, [action]).stdout, 'demo');
    assert.equal(f.run('docker() { return 23; }\n' + command, ['stop']).status, 1);
});

test('concurrent checkouts of the same project allow only the owner, including directory aliases', async t => {
    const owner = workspace(t);
    const other = workspace(t);
    const alias = path.join(owner.cwd, 'alias');
    fs.symlinkSync(owner.cwd, alias, 'dir');
    const script = 'docker() { [[ "$1" == ps ]] || return 0; printf "one\\t%s\\n" "$OWNER"; }\n' + command;
    const run = f => promisify(execFile)(...f.invocation(script, ['stop'], {OWNER: alias}));
    const [allowed, denied] = await Promise.allSettled([run(owner), run(other)]);
    assert.equal(allowed.status, 'fulfilled', allowed.reason?.message);
    assert.equal(denied.status, 'rejected');
    assert.equal(allowed.value.stdout, 'stop demo');
    assert.equal(denied.reason.stdout, '');
    assert.match(denied.reason.stderr, /another checkout/);
});

test('checks every managed service, ignores standalone containers and rejects missing owners', t => {
    const f = workspace(t);
    const script = `
docker() {
    [[ "$1" == ps ]] || return 0
    [[ "$*" == *"label=com.docker.compose.config-hash"* ]] || printf 'standalone\\t\\n'
    printf 'first\\t%s\\nsecond\\t%s\\n' "$PWD" "$OWNER"
}
` + command;
    assert.equal(f.run(script, ['ps'], {OWNER: f.cwd}).status, 0);
    assert.match(f.run(script, ['ps'], {OWNER: ''}).stderr, /unknown directory/);
    assert.match(f.run(script, ['ps'], {OWNER: '/elsewhere'}).stderr, /second containers from another checkout/);
});

const volumeScript = `
docker() {
    printf '%s\\n' "$*" >> calls
    [[ "$1" == volume ]] || return 0
    [[ "$2" != "$FAIL" ]] || return 23
    case "$2" in
        ls) printf %s "$EXISTING" ;;
        create) echo demo_store ;;
        inspect) printf %s "$OWNER" ;;
        *) return 42 ;;
    esac
}
` + command;

test('detached database volumes require a matching owner even without containers', t => {
    for (const owner of ['self', '/another', '']) {
        const f = workspace(t);
        const result = f.run(volumeScript, ['down', '--volumes'],
            {EXISTING: 'demo_store', OWNER: owner === 'self' ? f.cwd : owner, FAIL: ''});
        assert.equal(result.status, owner === 'self' ? 0 : 1, result.stderr);
        assert.match(f.read('calls'), /name=\^demo_store\$/);
        assert.doesNotMatch(f.read('calls'), /volume create/);
        if (!owner) assert.match(result.stderr, /no checkout label/);
    }
});

test('only creation commands reserve a missing volume and check the winning checkout', t => {
    for (const action of ['up', 'run', 'create', 'stop', 'exec']) {
        const f = workspace(t);
        const creates = ['up', 'run', 'create'].includes(action);
        const result = f.run(volumeScript, [action], {EXISTING: '', OWNER: '/winner', FAIL: ''});
        assert.equal(result.status, creates ? 1 : 0, action);
        const calls = f.read('calls');
        if (creates) {
            assert.match(result.stderr, /another checkout/);
            assert.ok(calls.includes('volume create --label test.checkout=' + f.cwd));
            assert.match(calls, /com.docker.compose.project=demo --label com.docker.compose.volume=store demo_store\nvolume inspect/);
        } else {
            assert.doesNotMatch(calls, /volume (create|inspect)/);
        }
    }
});

test('a Docker volume error blocks dispatch at every step', t => {
    const f = workspace(t);
    for (const step of ['ls', 'create', 'inspect']) {
        const result = f.run(volumeScript, ['up'], {EXISTING: '', OWNER: f.cwd, FAIL: step});
        assert.equal(result.status, 1, step);
        assert.equal(result.stdout, '');
    }
    assert.equal(f.run(volumeScript, ['up'], {EXISTING: '', OWNER: f.cwd, FAIL: ''}).stdout, 'up demo');
});

test('projects without a database check container ownership without touching volumes', t => {
    const first = workspace(t), second = workspace(t);
    const script = `
docker() {
    echo "$1" >> calls
    [[ "$1" == ps ]] || return 1
    printf 'app\\t%s\\n' "$OWNER"
}
core_verify_compose_containers "$PWD"`;
    const env = {OWNER: first.cwd, COMPOSE_PROJECT_NAME: 'same'};
    assert.equal(first.run(script, [], env).status, 0);
    assert.match(second.run(script, [], env).stderr, /another checkout/);
    for (const checkout of [first, second]) assert.equal(checkout.read('calls'), 'ps\n');
});
