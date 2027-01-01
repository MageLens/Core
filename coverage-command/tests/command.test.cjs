// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const entry = require.resolve('@magelens/core/coverage-command/v1/command.sh');
const api = require.resolve('@magelens/core/coverage-command/v1');
const command = 'core_coverage_command profile lock check discover execute "$@"';

function workspace(t) {
    const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'coverage command-')));
    t.after(() => fs.rmSync(cwd, {force: true, recursive: true}));
    fs.copyFileSync(entry, path.join(cwd, 'command.sh'));
    const read = file => fs.readFileSync(path.join(cwd, file), 'utf8');
    const write = (file, value) => fs.writeFileSync(path.join(cwd, file), value);
    const exists = file => fs.existsSync(path.join(cwd, file));
    function run(script, args = [], env = {}) {
        return spawnSync('/bin/bash', ['--norc', '-euo', 'pipefail', '-c', 'source ./command.sh\n' + script, 'test', ...args],
            {cwd, encoding: 'utf8', env: {HOME: cwd, PATH: process.env.PATH, ...env}});
    }
    function save(kind = 'application', runner = 'cypress', session = 'managed') {
        const result = run('core_save_profile profile "$@" "$PWD"', [kind, runner, session]);
        assert.equal(result.status, 0, result.stderr);
    }
    return {cwd, run, read, write, exists, save};
}

test('standalone help, unknown options and conflicts need no installation or host commands', t => {
    const f = workspace(t);
    const env = {PATH: f.cwd};
    for (const flag of ['--help', '-h']) {
        const result = f.run(command, [flag], env);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /--runner=cypress\|playwright/);
        assert.match(result.stdout, /--measure +Also record stage durations/);
    }
    for (const args of [['--demo'], ['--playwright'], ['profile'], ['--runner=other'], ['--measure'],
        ['--runner=cypress', '--runner=playwright']]) {
        const result = f.run(command, args, env);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Unknown option|requires --include-machine-report|Choose one/);
    }
    env.CORE_COVERAGE_FLAGS = 'start';
    assert.doesNotMatch(f.run(command, ['--help'], env).stdout, /--restart-php/);
    assert.match(f.run(command, ['--restart-php'], env).stderr, /Unsupported/);
    assert.match(f.run(command, [], env).stderr, /Reinstall/);
    assert.deepEqual(fs.readdirSync(f.cwd), ['command.sh']);
});

test('only installation selects or changes the runner and target', t => {
    const f = workspace(t);
    const install = 'core_install_options "$@"\ncore_save_profile profile "$CORE_KIND" "$CORE_RUNNER" managed "$PWD"';
    assert.equal(f.run(install, ['--demo', '--playwright']).status, 0);
    const original = f.read('profile');
    for (const args of [['--demo', '--application'], ['--cypress', '--playwright'], ['--runner=cypress']]) {
        assert.equal(f.run(install, args).status, 1);
    }
    assert.equal(f.run('core_save_profile profile demo cypress external "$PWD"').status, 1);
    assert.equal(f.read('profile'), original);
    assert.match(f.run(command, [], {CORE_EXPECTED_KIND: 'application'}).stderr, /conflicts/);
    assert.match(f.run(command, [], {CORE_EXPECTED_TARGET: '/other'}).stderr, /conflicts/);
    assert.match(f.run(command, ['--runner=cypress'], {PATH: f.cwd}).stderr, /not installed/);
    assert.equal(f.exists('lock'), false);
    assert.equal(f.run(install).status, 0);
    assert.equal(f.read('profile'), '1 application cypress managed\n' + f.cwd + '\n');
    assert.match(f.run(command, ['--runner=playwright']).stderr, /not installed/);
});

test('rejects legacy, malformed, missing and redirected targets before preflight', t => {
    const f = workspace(t);
    fs.symlinkSync(f.cwd, path.join(f.cwd, 'link'));
    for (const header of ['demo cypress', '2 application cypress managed', '1 demo other managed', '1 demo cy\0press managed',
        '1 demo cypress external', '1 application cypress managed trailing']) {
        f.write('profile', header + '\n' + f.cwd + '\n');
        assert.match(f.run(command).stderr, /invalid installation profile/);
    }
    for (const target of ['.', f.cwd + '/missing', f.cwd + '/link', f.cwd + '\nother']) {
        f.write('profile', '1 application playwright managed\n' + target + '\n');
        assert.match(f.run(command).stderr, /invalid installation profile/);
    }
});

const hooks = `
check() { [[ -d lock ]] && echo check >> calls; }
discover() { echo discover >> calls; }
execute() { echo "$CORE_KIND $CORE_RUNNER $1" >> calls; }
`;

test('lock spans discovery and execution, rejects contenders and survives callback cleanup traps', t => {
    const f = workspace(t);
    f.save('demo', 'playwright');
    const result = f.run(hooks + `
execute() {
    trap 'echo cleaned >> calls' EXIT
    if core_with_workflow_lock lock true; then return 42; fi
    [[ -d lock ]] || return 43
    echo "$CORE_KIND $CORE_RUNNER $1 $CORE_START $CORE_REFRESH_CACHE $CORE_REFRESH_ASSETS $CORE_RESTART_PHP $CORE_UPDATE_README $CORE_INCLUDE_MACHINE_REPORT $CORE_MEASURE" >> calls
    return 17
}
` + command, ['--runner=playwright', '--start', '--refresh-cache', '--refresh-assets', '--restart-php',
        '--update-readme', '--measure', '--include-machine-report']);
    assert.equal(result.status, 17, result.stderr);
    assert.equal(f.read('calls'), 'check\ndiscover\ndemo playwright managed 1 1 1 1 1 1 1\ncleaned\n');
    assert.equal(f.exists('lock'), false);
    fs.mkdirSync(path.join(f.cwd, 'lock'));
    assert.equal(f.run(hooks + command).status, 1);
    assert.equal(f.exists('lock'), true);
});

test('changing directories before exit releases only the acquired checkout lock', t => {
    const f = workspace(t);
    const result = f.run(`
core_acquire_workflow_lock lock
mkdir other
(
    cd other
    core_acquire_workflow_lock lock
    cd ..
)
if core_with_workflow_lock lock true; then exit 42; fi
`);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.exists('other/lock'), false);
    assert.equal(f.exists('lock'), false);
});

test('lock cleanup preserves the literal path and callback exit status', t => {
    const f = workspace(t);
    const lock = "project's lock $(touch unexpected)";
    const result = f.run('core_with_workflow_lock "$1" exit 3', [lock]);
    assert.equal(result.status, 3, result.stderr);
    assert.deepEqual(fs.readdirSync(f.cwd), ['command.sh']);
});

test('adapter state cannot replace the registered workflow callbacks', t => {
    const f = workspace(t);
    f.save();
    const result = f.run(`
check() { discover=workspace; }
discover() { run=unique-456; }
execute() { echo "$discover $run $1"; }
` + command);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, 'workspace unique-456 managed\n');
});

test('external applications skip discovery but still assert the installed runner before preflight', t => {
    const f = workspace(t);
    f.save('application', 'cypress', 'external');
    const mismatch = f.run(hooks + command, ['--runner=playwright']);
    assert.equal(mismatch.status, 1);
    assert.match(mismatch.stderr, /not installed/);
    assert.equal(f.exists('calls'), false);
    assert.equal(f.run(hooks + command, ['--runner=cypress']).status, 0);
    assert.equal(f.read('calls'), 'check\napplication cypress external\n');
});

test('Docker and storage checks fail before discovery and release the lock', t => {
    const f = workspace(t);
    f.save();
    const script = hooks + `
docker() {
    case "$*" in
        info) [[ "$VERSION" != unavailable ]] ;;
        'compose version --short') echo "$VERSION" ;;
        *) return 1 ;;
    esac
}
check() { core_check_record_storage "$STORAGE" && core_docker_preflight; }
` + command;
    for (const [VERSION, STORAGE] of [['unavailable', ''], ['invalid', 'raw'], ['2.24.3', 'compressed'], ['2.25.0', 'other']]) {
        assert.equal(f.run(script, [], {VERSION, STORAGE}).status, 1);
        assert.equal(f.exists('calls'), false);
        assert.equal(f.exists('lock'), false);
    }
    assert.equal(f.run(script, [], {VERSION: 'v2.24.4-desktop', STORAGE: 'raw'}).status, 0);
    assert.equal(f.read('calls'), 'discover\napplication cypress managed\n');
});

for (const runner of ['cypress', 'playwright']) {
    test(runner + ' exits 3 before mutation, then runs the same command with a single saved selection', t => {
        const f = workspace(t);
        f.save('application', runner);
        f.write('report', 'previous');
        f.write('select.cjs', `
const api = require(process.env.API);
api.discoverForCommand('selection', () => api.discoverSpecs(process.argv[2]));
`);
        const run = () => f.run(hooks + `
discover() { echo discover >> calls; node select.cjs "$CORE_RUNNER"; }
execute() { [[ -s selection ]] && echo replaced > report; }
` + command, ['--start', '--refresh-assets'], {API: api});
        const empty = run();
        assert.equal(empty.status, 3, empty.stderr);
        assert.match(empty.stdout, /No (Cypress|Playwright) tests available.*e2e/);
        assert.equal(f.read('calls'), 'check\ndiscover\n');
        assert.equal(f.read('report'), 'previous');
        assert.equal(f.exists('selection'), false);
        assert.equal(f.exists('lock'), false);
        fs.mkdirSync(path.join(f.cwd, runner, 'e2e'), {recursive: true});
        const spec = runner + '/e2e/' + (runner === 'playwright' ? 'sample.spec.ts' : 'sample.cy.js');
        f.write(spec, 'throw new Error()');
        const result = run();
        assert.equal(result.status, 0, result.stderr);
        assert.equal(f.read('report'), 'replaced\n');
        assert.deepEqual(JSON.parse(f.read('selection')), {schema: 1, runner, specs: [spec]});
    });
}

test('argument order, capabilities and installer defaults are shared by both process modes', t => {
    const f = workspace(t);
    for (const parse of ['core_coverage_options', 'core_install_options']) {
        for (const [args, status] of [[['--invalid', '--help'], 1], [['--help', '--invalid'], 0]]) {
            const result = f.run(parse + ' "$@"', args, {PATH: f.cwd});
            assert.equal(result.status, status);
        }
    }
    const parse = 'CORE_INSTALL_FLAGS="demo runner playwright domain project-name container-only"; ' +
        'CORE_DEFAULT_RUNNER=playwright; core_install_options "$@"; echo "$CORE_RUNNER $CORE_KIND $CORE_PROJECT $CORE_DOMAIN"';
    assert.equal(f.run(parse, ['--container-only', '--project-name', 'shop', 'example.test']).stdout, 'playwright application shop example.test\n');
    assert.equal(f.run(parse, ['--runner=cypress', '--demo']).stdout.trim(), 'cypress demo');
    assert.equal(f.run(parse, ['--runner=cypress', '--playwright']).status, 1);
    assert.equal(f.run(parse, ['--application']).status, 1);
});

test('current process rejects changed adapter state, preserves another owner and releases after TERM', t => {
    const f = workspace(t);
    f.save();
    const current = 'CORE_WORKFLOW_PROCESS=current\n';
    fs.mkdirSync(path.join(f.cwd, '.runtime'));
    const changed = f.run(hooks + current + 'CORE_INITIAL_STATE=$(core_installation_state)\necho changed > .runtime/installed\n' + command);
    assert.equal(changed.status, 1);
    assert.match(changed.stderr, /Installation changed/);
    assert.ok(!f.exists('lock') && !f.exists('calls'));
    const stopped = f.run(hooks + current + 'execute() { trap "exit 143" TERM; kill -TERM $$; }\n' + command);
    assert.equal(stopped.status, 143);
    assert.equal(f.exists('lock'), false);
    const lost = f.run('core_acquire_workflow_lock lock; mv lock previous; mkdir lock; core_release_workflow_lock');
    assert.equal(lost.status, 1);
    assert.ok(f.exists('lock'));
});

test('extended settings and target travel together through a locked external session', t => {
    const f = workspace(t);
    const result = f.run(hooks + 'CORE_WORKFLOW_PROCESS=current CORE_PROFILE_FORMAT=extended\n' +
        'core_save_profile profile application cypress external "$PWD" "v2 server"\n' +
        'adapter_profile_settings() { [[ $CORE_SETTINGS == "v2 server" ]]; }\n' + command);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(f.read('calls'), 'check\napplication cypress external\n');
    assert.equal(f.exists('lock'), false);
});

test('a session callback cannot replace the requested target during runner repair', t => {
    const f = workspace(t);
    fs.mkdirSync(path.join(f.cwd, 'other'));
    const record = `v2 server\n1 application damaged external\n${f.cwd}\n`;
    f.write('profile', record);
    const repair = 'adapter_session_settings() { target=$CORE_TARGET; }\n' +
        'core_check_session_replacement profile application "$1" 1';
    const refused = f.run(repair, [path.join(f.cwd, 'other')]);
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /same target/);
    assert.equal(f.read('profile'), record);
    assert.equal(f.run(repair, [f.cwd]).status, 0);
});

test('installation evidence and owned locks are checked before setup or handoff', t => {
    const f = workspace(t);
    const setup = `mkdir .runtime
CORE_INITIAL_STATE=$(core_installation_state)
verify() { echo changed > .runtime/installed; }
core_begin_install "$PWD" example true true verify
touch mutated`;
    const result = f.run(setup);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Installation changed/);
    assert.equal(f.exists('.runtime/workflow.lock'), false);
    assert.equal(f.exists('mutated'), false);
    const reserved = f.run(`mkdir session
core_reserve_workflow "$PWD" session
core_reserved_coverage "$PWD" session playwright true true --runner=cypress`);
    assert.equal(reserved.status, 1);
    assert.match(reserved.stderr, /not installed/);
    const owned = f.run(`core_owns_workflow "$PWD" session
core_reserved_coverage "$PWD" session playwright true true --runner=playwright
core_release_reservation "$PWD" session`);
    assert.equal(owned.status, 0, owned.stderr);
    assert.equal(fs.lstatSync(path.join(f.cwd, '.runtime/workflow.lock'), {throwIfNoEntry: false}), undefined);
    assert.equal(f.run('core_lock_checkout "$PWD"').status, 0);
});

test('installed runner assertions fail closed and installation can repair only the selected checkout', t => {
    const f = workspace(t);
    fs.mkdirSync(path.join(f.cwd, '.runtime'));
    f.write('.runtime/installed', 'ok\n');
    f.save();
    const install = `
CORE_INSTALL_FLAGS='runner demo playwright'
core_install_options "$@"
core_select_installation profile "$LEGACY" "$CHOICE" keep
echo "$CORE_RUNNER $CORE_KIND"
`;
    const run = (args, LEGACY = 'cypress', CHOICE = '') => f.run(install, args, {LEGACY, CHOICE});
    assert.equal(f.run('core_saved_runner profile playwright').status, 1);
    assert.equal(f.run('core_saved_runner profile cypress playwright').status, 1);
    assert.equal(run([], 'playwright').status, 1);
    assert.equal(run(['--runner=cypress'], 'playwright').stdout, 'cypress application\n');
    assert.equal(run([], 'cypress', 'playwright').stdout, 'playwright application\n');
    assert.equal(run(['--runner=cypress'], 'cypress', 'playwright').stdout, 'cypress application\n');
    assert.equal(run(['--demo', '--playwright']).status, 1);
    const demo = legacy => f.run(install.replace(' keep', ' keep allow-demo'), ['--demo', '--playwright'],
        {LEGACY: legacy, CHOICE: ''});
    assert.equal(demo('cypress').stdout, 'playwright demo\n');
    assert.equal(demo('playwright').status, 1);
    const invalid = '1 application unknown managed\n' + f.cwd + '\n';
    f.write('profile', invalid);
    assert.equal(demo('cypress').status, 1);
    assert.equal(f.run(command).status, 1);
    assert.equal(run([]).status, 1);
    assert.equal(run(['--playwright']).stdout, 'playwright application\n');
    assert.equal(f.read('profile'), invalid, 'selection must not publish a profile');
    f.write('profile', invalid.replace('unknown', ''));
    assert.equal(run([]).status, 1);
    assert.equal(run(['--playwright']).stdout, 'playwright application\n');
    f.write('profile', invalid.replace('application', 'demo'));
    assert.equal(run(['--playwright'], '').stdout, 'playwright demo\n');
    assert.equal(f.run(install.replace(' keep', ' default'), ['--playwright'], {LEGACY: '', CHOICE: ''}).status, 1);
    for (const data of ['bad\n', invalid.replace('1 ', '2 '), invalid.replace('managed', 'external'),
        invalid.replace(f.cwd, '/'), invalid + 'other\n', invalid.replace('unknown', 'unk\0nown')]) {
        f.write('profile', data);
        const result = run(['--playwright']);
        assert.equal(result.status, 1, data);
        assert.match(result.stderr, /restore|conflict/i);
        assert.equal(f.read('profile'), data);
    }
    fs.unlinkSync(path.join(f.cwd, 'profile'));
    fs.symlinkSync('missing', path.join(f.cwd, 'profile'));
    assert.equal(run(['--playwright']).status, 1);
});

test('legacy migration and atomic runner projections preserve the last completed selection on interrupted reinstall', t => {
    const f = workspace(t);
    fs.mkdirSync(path.join(f.cwd, '.runtime'));
    f.write('.runtime/installed', 'ok\n');
    const install = `
CORE_INSTALL_FLAGS='runner playwright demo'
core_install_options "$@"
core_select_installation profile "$LEGACY" '' keep
core_lock_checkout "$PWD"
core_project_runner .runtime/runner
core_project_runner .runtime/settings theme 'platform runtime'
[[ -z "$INTERRUPT" ]] || exit 130
core_save_profile profile "$CORE_KIND" "$CORE_RUNNER" managed "$PWD"`;
    const run = (args, LEGACY, INTERRUPT = '') => f.run(install, args, {LEGACY, INTERRUPT});
    assert.equal(run([], 'playwright').status, 0);
    assert.equal(f.read('.runtime/settings'), 'theme playwright platform runtime\n');
    const profile = f.read('profile');
    assert.equal(run(['--runner=cypress'], 'playwright', 'yes').status, 130);
    assert.equal(f.read('profile'), profile);
    assert.equal(f.exists('.runtime/workflow.lock'), false);
    assert.equal(run(['--runner=cypress'], 'cypress').status, 0);
    assert.equal(f.read('.runtime/runner'), 'cypress\n');
    assert.equal(f.run(hooks + command, ['--runner=cypress']).status, 0);
    assert.equal(run(['--playwright'], 'cypress').status, 0);
    assert.equal(f.run(hooks + command, ['--runner=playwright']).status, 0);
});

test('legacy projection parsing rejects ambiguous and redirected records', t => {
    const f = workspace(t);
    const read = 'core_read_projection legacy theme runner rest; echo "$runner"';
    f.write('legacy', 'theme cypress platform runtime\n');
    assert.equal(f.run(read).stdout, 'cypress\n');
    for (const value of ['theme cy\0press\n', 'theme cypress\nother\n', 'theme cypress\nother', '']) {
        f.write('legacy', value);
        assert.equal(f.run(read).status, 1);
    }
    fs.symlinkSync('legacy', path.join(f.cwd, 'link'));
    assert.equal(f.run('core_read_projection link runner').status, 1);
});

test('a runner-only projection can be rebuilt with an explicit installer selection', t => {
    const f = workspace(t);
    f.save();
    const read = 'core_read_environment profile "" BROWSER runner\n';
    const install = 'CORE_CHECK_STATE=install\n' + read + 'core_install_options "$@"\n' +
        'core_select_installation profile "$CORE_LEGACY_RUNNER" "" keep\n' +
        'core_project_runner runner';
    for (const data of ['', ' \t \n', 'playwright\ncypress\n', 'cy\0press\n']) {
        f.write('runner', data);
        assert.equal(f.run(read).status, 1);
        assert.equal(f.run(install).status, 1);
        assert.equal(f.read('runner'), data);
        const switchKind = install.replace(' keep', ' keep allow-demo');
        assert.equal(f.run(switchKind, ['--demo', '--playwright']).status, 1);
        assert.equal(f.read('runner'), data);
        assert.equal(f.run(install, ['--playwright']).status, 0);
        assert.equal(f.read('runner'), 'playwright\n');
    }
});

test('installation cannot interpret an incomplete multi-field legacy record as a new environment', t => {
    const f = workspace(t);
    const read = 'CORE_REQUIRE_LEGACY_RUNNER=1 core_read_environment profile "" BROWSER';
    assert.equal(f.run(read).status, 1);
    assert.equal(f.run('CORE_CHECK_STATE=install\n' + read + '\ncore_install_options --playwright').status, 1);
});

test('fixture cleanup keeps its marker on failure and runs exactly once after recovery', t => {
    const f = workspace(t);
    const setup = `
mkdir -p .runtime coverage
hooks() {
    [[ $1 == adapter ]] && core_fixtures_active || return 7
    echo "$2" >> calls
    [[ "$2" != "$FAIL" ]] || return 17
    if [[ $2 == prepare ]]; then echo '{"items":[]}'; fi
}
`;
    const prepare = setup + 'core_prepare_fixtures hooks adapter';
    const cleanup = setup + 'core_cleanup_fixtures hooks adapter';
    for (const FAIL of ['before', 'prepare']) {
        assert.equal(f.run(prepare, [], {FAIL}).status, 17);
        assert.equal(f.run('core_cleanup_pending').status, 0);
        assert.equal(f.run(cleanup, [], {FAIL: 'cleanup'}).status, 17);
        assert.equal(f.run('core_fixtures_active').status, 0);
        assert.equal(f.run(cleanup, [], {FAIL: ''}).status, 0);
        assert.equal(f.run('core_cleanup_pending').status, 1);
    }
    f.write('calls', '');
    assert.equal(f.run(prepare, [], {FAIL: ''}).status, 0);
    assert.deepEqual(JSON.parse(f.read('coverage/project-fixtures.json')), {items: []});
    assert.equal(f.run(cleanup, [], {FAIL: ''}).status, 0);
    assert.equal(f.run(cleanup, [], {FAIL: ''}).status, 0);
    assert.equal(f.read('calls'), 'before\nprepare\ncleanup\n');
});

test('manifest precedes collection and cleanup stops only an active collection', t => {
    const f = workspace(t);
    const setup = `
mkdir -p coverage
execute() {
    echo "$*" >> calls
    [[ $2 != "$FAIL" ]] || return 25
    case \${3:-} in
        start) touch coverage/.active-run ;;
        stop) rm coverage/.active-run ;;
    esac
}
`;
    const start = setup + 'core_start_collection /tools execute php';
    const stop = setup + 'core_stop_collection execute php /tools/collection.php';
    assert.equal(f.run(start, [], {FAIL: '/tools/manifest.php'}).status, 25);
    assert.equal(f.run(stop, [], {FAIL: ''}).status, 0);
    assert.equal(f.read('calls'), 'php /tools/manifest.php\n');
    f.write('calls', '');
    assert.equal(f.run(start, [], {FAIL: ''}).status, 0);
    assert.equal(f.run('core_cleanup_pending').status, 0);
    assert.equal(f.run(stop, [], {FAIL: '/tools/collection.php'}).status, 25);
    assert.equal(f.run('core_cleanup_pending').status, 0);
    assert.equal(f.run(stop, [], {FAIL: ''}).status, 0);
    assert.equal(f.run('core_cleanup_pending').status, 1);
    assert.equal(f.read('calls'), 'php /tools/manifest.php\nphp /tools/collection.php start\n' +
        'php /tools/collection.php stop\nphp /tools/collection.php stop\n');
});

test('runner ID checks the JSON value before shell command substitution strips newlines', t => {
    const f = workspace(t);
    const id = '1'.repeat(32);
    fs.mkdirSync(path.join(f.cwd, 'node_modules/@magelens'), {recursive: true});
    fs.symlinkSync(path.resolve(__dirname, '../..'), path.join(f.cwd, 'node_modules/@magelens/core'), 'dir');
    fs.mkdirSync(path.join(f.cwd, 'coverage'));
    for (const value of [id, id + '\n', null, {id}, [id]]) {
        f.write('coverage/run.json', JSON.stringify({id: value}));
        const result = f.run('core_run_id');
        assert.equal(result.status, value === id ? 0 : 1, JSON.stringify(value));
        assert.equal(result.stdout, value === id ? id + '\n' : '');
    }
});

test('a failed or malformed runner read cannot identify a run for publication', t => {
    const f = workspace(t);
    const id = 'a'.repeat(32);
    const command = 'runner() { echo "$ID"; return "$STATUS"; }\ncore_run_id runner';
    assert.equal(f.run(command, [], {ID: id, STATUS: '0'}).stdout.trim(), id);
    for (const [ID, STATUS] of [[id, '1'], ['', '0'], [id + '0', '0'], ['z'.repeat(32), '0']]) {
        const result = f.run(command, [], {ID, STATUS});
        assert.equal(result.status, 1);
        assert.equal(result.stdout, '');
        assert.match(result.stderr, /Cannot read the current run ID/);
    }
});

test('adapter runner fixture exercises the real discovery transport and propagates warm-up and suite failures', t => {
    const f = workspace(t);
    const script = `
source "$COMPOSE"
source "$STUB"
dc() { echo "$*"; return 3; }
adapter_test_selection() { return 23; }
`;
    const run = (command, TEST_FAILURE = '') => f.run(script + command, [], {
        COMPOSE: require.resolve('@magelens/core/compose-project/v1'),
        STUB: require.resolve('@magelens/core/coverage-command/v1/runner-stub.sh'), TEST_FAILURE
    });
    const result = run('dc_probe node check');
    assert.equal(result.status, 3);
    assert.match(result.stdout, /run --rm --no-deps -T runner node check/);
    for (const program of ['run-browser', 'run-playwright']) {
        const invoke = 'core_test_browser "node bin/' + program + '.cjs ';
        assert.equal(run(invoke + '--warmup"').status, 0);
        assert.equal(run(invoke + '--warmup"', 'warmup').status, 124);
        assert.equal(run(invoke + '--selection saved"').status, 23);
    }
});
