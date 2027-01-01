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
const checkout = `
resolve_name() { core_resolve_compose_project settings pin demo "$1"; }
check_owner() {
    core_verify_compose_checkout "$PWD" store test.checkout "$1" || return 1
    printf '%s ' "$1"
}
`;
const command = checkout + `core_check_compose_command resolve_name check_owner "$@" || exit 1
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

const volumeDocker = `
docker() {
    printf '%s\\n' "$*" >> calls
    if [[ $1 == compose ]]; then cat > model; return 3; fi
    [[ "$1" == volume ]] || return 0
    [[ "$2" != "$FAIL" ]] || return 23
    case "$2" in
        ls) printf %s "$EXISTING" ;;
        create) echo demo_store ;;
        inspect) printf %s "$OWNER" ;;
        *) return 42 ;;
    esac
}
`;
const volumeScript = volumeDocker + command;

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

test('help and dry runs check all existing ownership without claiming missing storage', t => {
    const f = workspace(t);
    const cases = [
        ['up', '--help'], ['--dry-run', 'run', '--rm', 'runner', 'true'],
        ['--help=true', 'create'], ['--dry-run=T', '-pdemo', 'run', '--rm', 'runner'],
        ['--profile', 'all', 'up', 'db', '--dry-run=True'], ['--', 'up', '-h'],
        ['up', '-dwh'], ['run', '-iTh'], ['create', '-yh'], ['run', '-dh=1'],
        ['run', '-de', 'VAR=1', '--help'], ['up', '-t', '60', '--dry-run'],
        ['create', '--scale', 'runner=1', '--dry-run'], ['up', '--attach', 'db', '-h'],
        ['run', '-w', '/app', '--dry-run', 'runner'], ['run', '--publish', '3000', '-h'],
        ['run', '-p', '3000', '-h'], ['run', '--entrypoint', 'sh', '-h'],
        ['--dry-run=false', 'up', '--dry-run'], ['create', '--help=false', '-h=TRUE']
    ];
    for (const args of cases) {
        f.write('calls', '');
        const result = f.run(volumeScript, args, {EXISTING: '', OWNER: f.cwd, FAIL: ''});
        assert.equal(result.status, 0, args.join(' ') + ': ' + result.stderr);
        assert.match(f.read('calls'), /volume ls/);
        assert.doesNotMatch(f.read('calls'), /volume create/, args.join(' '));
        const foreign = f.run(volumeScript, args, {EXISTING: 'demo_store', OWNER: '/foreign', FAIL: ''});
        assert.equal(foreign.status, 1, args.join(' '));
        assert.match(foreign.stderr, /another checkout/);
    }
});

test('disabled booleans, values, -- and service flags cannot bypass volume reservation', t => {
    const f = workspace(t);
    for (const args of [
        ['--dry-run', 'up', '--dry-run=false'], ['create', '-yh=false', 'db'],
        ['--help', 'up', '-h=0'], ['run', '--dry-run=f', 'runner'],
        ['--profile', '--dry-run', 'create'], ['--file', '--help', 'up'],
        ['run', '-de', '--dry-run', 'runner'], ['run', '-wh', 'runner'],
        ['run', '--entrypoint', '--help', 'runner'], ['run', '-p', '--help', 'runner'],
        ['create', '--scale', '--dry-run', 'db'], ['up', '--attach', '--help', 'db'],
        ['run', 'runner', '--help'], ['run', 'runner', 'tool', '--dry-run'],
        ['run', '--', 'runner', '-h'], ['up', '--', 'db', '--dry-run']
    ]) {
        f.write('calls', '');
        const result = f.run(volumeScript, args, {EXISTING: '', OWNER: f.cwd, FAIL: ''});
        assert.equal(result.status, 0, args.join(' ') + ': ' + result.stderr);
        assert.match(f.read('calls'), /volume create/, args.join(' '));
    }
});

test('legacy installations without a pin cannot switch away from their saved database', t => {
    const f = workspace(t, 'COMPOSE_PROJECT_NAME=owned\n');
    const script = 'core_resolve_compose_project settings pin demo "$1" marker other';
    assert.equal(f.run(script, ['new']).status, 0);
    f.write('other', 'installed');
    for (const [args, env] of [[['foreign'], {}], [[''], {COMPOSE_PROJECT_NAME: 'foreign'}]]) {
        assert.match(f.run(script, args, env).stderr, /different database volumes/);
    }
    assert.equal(f.run(script, ['owned'], {COMPOSE_PROJECT_NAME: 'foreign'}).status, 0);
    assert.equal(f.read('settings'), 'COMPOSE_PROJECT_NAME=owned\n');
});

test('a disposable runner probe checks existing ownership, never reserves and propagates an empty suite', t => {
    const f = workspace(t);
    const probe = volumeDocker + checkout + `
core_compose_runner_probe resolve_name check_owner "$PWD" modules "$PWD/images.yaml" "$@"`;
    for (const [EXISTING, OWNER, expected] of [['', f.cwd, 3], ['demo_store', f.cwd, 3], ['demo_store', '/foreign', 1]]) {
        f.write('calls', '');
        const result = f.run(probe, ['node', 'discover.cjs'], {EXISTING, OWNER, FAIL: ''});
        assert.equal(result.status, expected, result.stderr);
        const calls = f.read('calls');
        assert.doesNotMatch(calls, /volume create/);
        assert.equal(calls.includes('volume inspect'), !!EXISTING);
        assert.equal(calls.includes('run --rm --no-deps -T runner node discover.cjs'), expected === 3);
        if (expected === 3) {
            assert.ok(calls.includes('compose --project-directory ' + f.cwd + ' -f - run'));
            assert.match(f.read('model'), /extends:.*compose\.yaml.*runner/);
            assert.match(f.read('model'), /modules:.*external: true/);
            assert.match(f.read('model'), /read_only: true/);
            assert.match(f.read('model'), /\.\/:\/workspace:ro/);
            assert.match(f.read('model'), /modules:\/workspace\/node_modules:ro/);
            assert.doesNotMatch(f.read('model'), /store/);
        }
    }
    f.write('images.yaml', 'services: {}');
    f.write('calls', '');
    assert.equal(f.run(probe, [], {EXISTING: '', OWNER: '', FAIL: ''}).status, 3);
    assert.ok(f.read('calls').includes('-f - -f ' + f.cwd + '/images.yaml run'));
});

test('checked dispatch rejects malformed flags before mutation and preserves exact service arguments and status', t => {
    const f = workspace(t);
    const dispatch = volumeDocker + checkout + `
execute() { printf '%s\\n' "$@" > arguments; return 3; }
core_dispatch_compose resolve_name check_owner execute "$@"`;
    const env = {EXISTING: '', OWNER: f.cwd, FAIL: ''};
    for (const args of [['--file'], ['--dry-run=invalid', 'up'], ['up', '--help='], ['run', '-dh=yes'],
        ['create', '--scale'], ['run', '--entrypoint'], ['up', '--wait-timeout']]) {
        assert.equal(f.run(dispatch, args, env).status, 1, args.join(' '));
        for (const file of ['calls', 'arguments']) assert.ok(!fs.existsSync(path.join(f.cwd, file)));
    }
    const args = ['-p', 'demo', 'run', '--rm', 'runner', 'tool', '--help', 'arg with spaces', ''];
    const foreign = f.run(dispatch, args, {...env, EXISTING: 'demo_store', OWNER: '/foreign'});
    assert.equal(foreign.status, 1);
    assert.ok(!fs.existsSync(path.join(f.cwd, 'arguments')));
    assert.equal(f.run(dispatch, args, env).status, 3);
    assert.equal(f.read('arguments'), args.join('\n') + '\n');
    assert.match(f.read('calls'), /volume create/);
});

test('adapter settings use the environment, last literal assignment or fallback without evaluating input', t => {
    const f = workspace(t);
    const script = 'core_compose_setting settings PORT 8080';
    assert.equal(f.run(script).stdout.trim(), '8080');
    f.write('settings', 'PORT=81\nPORT = "8888" # current\r\nOTHER=$(touch unexpected)\n');
    assert.equal(f.run(script).stdout.trim(), '8888');
    assert.equal(f.run(script, [], {PORT: '9999'}).stdout.trim(), '9999');
    assert.equal(f.run('core_compose_setting settings "$1" demo', ['PORT[0]']).status, 1);
    assert.ok(!fs.existsSync(path.join(f.cwd, 'unexpected')));
});

test('native Compose project resolution requires one valid name from a successful config invocation', t => {
    const f = workspace(t);
    const script = `
compose() {
    [[ "$*" == '-f app.yaml config --environment' ]] || return 1
    printf 'OTHER=value\\n%s\\n' "$OUTPUT"
    return "$STATUS"
}
core_compose_environment_project compose -f app.yaml`;
    const valid = 'COMPOSE_PROJECT_NAME=9_client-shop';
    assert.equal(f.run(script, [], {OUTPUT: valid, STATUS: '0'}).stdout, '9_client-shop\n');
    for (const [OUTPUT, STATUS] of [['', '0'], ['COMPOSE_PROJECT_NAME=Invalid', '0'], [valid, '1'],
        [valid + '\n' + valid, '0']]) {
        const result = f.run(script, [], {OUTPUT, STATUS});
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
        assert.doesNotMatch(result.stderr, /OTHER|value/);
    }
});

test('application and viewer ports use one decimal range and distinctness check for shell and templates', t => {
    const f = workspace(t);
    const valid = value => f.run('core_valid_port "$1"', [value]).status === 0;
    for (const port of ['0', '08', '65536', '1 + 1', '-1', '123456789012345678901']) assert.equal(valid(port), false);
    for (const port of ['1', '65535']) assert.equal(valid(port), true);
    const script = 'core_compose_ports; echo "$APPLICATION_PORT $APPLICATION_HTTPS_PORT $RUNNER_VIEW_PORT"';
    assert.equal(f.run(script).stdout, '80 443 6080\n');
    const {composePorts} = require('@magelens/core/compose-project/v1/ports');
    assert.equal(composePorts({CYPRESS_VIEW_PORT: '8081'}).RUNNER_VIEW_PORT, '8081');
    assert.equal(composePorts({RUNNER_VIEW_PORT: '8082', CYPRESS_VIEW_PORT: '8081'}).RUNNER_VIEW_PORT, '8082');
    assert.deepEqual(composePorts({APPLICATION_PORT: '00089', RUNNER_VIEW_PORT: '65535'}), {
        APPLICATION_PORT: '89', APPLICATION_HTTPS_PORT: '443', RUNNER_VIEW_PORT: '65535'
    });
    assert.equal(f.run(script, [], {APPLICATION_PORT: '089'}).status, 1);
    for (const value of ['0', '65536', '443', '80', '1+1', '123\n', '$(exit 1)', '6'.repeat(32)]) {
        const env = {RUNNER_VIEW_PORT: value};
        assert.equal(f.run(script, [], env).status, 1);
        assert.throws(() => composePorts(env), /Invalid|different/);
    }
    assert.throws(() => composePorts({RUNNER_VIEW_PORT: '00443'}), /different/);
});

test('terminal dispatch adapts exec for pipes without consuming command or service arguments', t => {
    const f = workspace(t);
    const script = 'dispatch() { printf "<%s>" "$@"; return 23; }\ncore_compose_terminal dispatch "$@"';
    for (const [args, expected] of [
        [['exec','runner','node','a b','--help'], '<exec><-T><runner><node><a b><--help>'],
        [['run','runner','exec','a b'], '<run><runner><exec><a b>'],
        [['exec','-e','NAME','app','tool'], '<exec><-T><-e><NAME><app><tool>']
    ]) {
        const result = f.run(script,args);
        assert.equal(result.status, 23);
        assert.equal(result.stdout, expected);
    }
});
