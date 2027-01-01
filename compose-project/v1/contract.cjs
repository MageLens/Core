// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');


// The disposable Docker executable loads this module from the installed package.
// An adapter can handle framework-only docker run calls at its network boundary.
function dockerStub({runnerVariable, adapter}) {
    const args = process.argv.slice(2);
    if (args[0] === 'info') process.exit(0);
    if (args[0] === 'ps') {
        if (process.env.TEST_STANDALONE && !args.includes('label=com.docker.compose.config-hash')) console.log('runner');
        if (process.env.TEST_CHECKOUT) console.log('runner\t' + process.env.TEST_CHECKOUT);
        process.exit(Number(process.env.TEST_INSPECT_EXIT || 0));
    }
    if (args[0] === 'volume') {
        if (args[1] === 'create') fs.writeFileSync('created-volume', args.at(-1));
        if (args[1] === 'ls' && process.env.TEST_EXISTING_VOLUME) console.log(process.env.COMPOSE_PROJECT_NAME + '_dbdata');
        if (args[1] === 'inspect') console.log(process.env.TEST_VOLUME_OWNER ?? fs.realpathSync(process.cwd()));
        process.exit(0);
    }
    if (args[0] === 'compose' && args[1] === 'version') {console.log('2.24.4'); process.exit(0);}
    if (args.includes('--images')) {console.log('fixture/php'); process.exit(0);}
    if (args[0] === 'run' && adapter) require(adapter).dockerRun(args);
    const call = JSON.stringify({args, cwd: process.cwd(), project: process.env.COMPOSE_PROJECT_NAME,
        runner: process.env[runnerVariable]});
    fs.appendFileSync('calls.jsonl', call + '\n');
    if (process.env.TEST_ECHO_CALL) console.log(call);
    process.exit(Number(process.env.TEST_DOCKER_EXIT || 0));
}

function disposable(t, prefix = 'compose-project-') {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    return root;
}

function createWorkspace({source, files = [], commands = {}, runnerVariable, adapter, environment = {}, configure}) {
    return function workspace(t, content = '') {
        const root = disposable(t);
        for (const file of ['install.sh', 'dependencies.yaml', 'bin/install', 'bin/common', 'bin/dependencies',
            'bin/compose-project', 'bin/application-compose', 'bin/runner', 'bin/run-coverage', ...files]) {
            fs.cpSync(path.join(source, file), path.join(root, file), {recursive: true});
        }
        fs.mkdirSync(path.join(root, '.runtime'));
        fs.mkdirSync(path.join(root, 'commands'));
        if (content) fs.writeFileSync(path.join(root, '.env'), content, {mode: 0o600});
        const stub = `#!${process.execPath}\nrequire(${JSON.stringify(__filename)}).dockerStub(${JSON.stringify({runnerVariable, adapter})});\n`;
        for (const [command, script] of Object.entries({...commands, docker: stub})) {
            fs.writeFileSync(path.join(root, 'commands', command), script, {mode: 0o755});
        }
        const run = (script, args = [], env = {}, cwd = root) => spawnSync('bash', [script, ...args], {
            cwd, encoding: 'utf8', env: {...process.env, COMPOSE_PROJECT_NAME: '', APPLICATION_DOMAIN: '', APPLICATION_PORT: '',
                APPLICATION_HTTPS_PORT: '', RUNNER_VIEW_PORT: '', [runnerVariable]: '', PATH: `${root}/commands:${process.env.PATH}`,
                ...environment, ...env}
        });
        const read = file => fs.readFileSync(path.join(root, file), 'utf8');
        const write = (file, value) => fs.writeFileSync(path.join(root, file), value);
        const exists = file => fs.existsSync(path.join(root, file));
        const resolve = (requested = '', env = {}) => run('-c', [
            'ROOT=$PWD; source bin/compose-project; resolve_compose_project "$1" && printf "%s" "$COMPOSE_PROJECT_NAME"', 'test', requested
        ], env);
        const install = (args = [], env = {}) => run('install.sh', ['--container-only', ...args], env);
        const calls = () => exists('calls.jsonl') ? read('calls.jsonl').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
        const fixture = {root, run, read, write, exists, resolve, install, calls};
        configure?.(fixture);
        return fixture;
    };
}

function installedProject(f, version, runner = 'cypress', pinned = true) {
    f.write('.runtime/installed', version + '\n');
    if (pinned) f.write('.runtime/compose-project-name', 'client-shop\n');
    f.write('.runtime/coverage-profile', `1 application ${runner} managed\n${f.root}\n`);
}

function domainFixture(t, helper, content = 'COMPOSE_PROJECT_NAME=customer\nAPPLICATION_HTTPS_PORT=8443\n') {
    const directory = disposable(t);
    const file = path.join(directory, '.env');
    fs.writeFileSync(file, content);
    const run = (domain = '', env = {}) => spawnSync('bash', ['-eu', '-c',
        'source "$1"; configure_application_domain "$2" "$3"; printf "%s" "$APPLICATION_DOMAIN"',
        'test', helper, file, domain], {encoding: 'utf8', env: {...process.env, APPLICATION_DOMAIN: '', ...env}});
    return {file, run};
}

function domainContract(helper, domain, explicit = 'SHOP.Client.test') {
    test('default domain is saved once and preserves project settings on reruns', t => {
        const {file, run} = domainFixture(t, helper);
        const first = run();
        assert.equal(first.status, 0, first.stderr);
        assert.match(first.stdout, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
        assert.equal(first.stdout, domain);
        const saved = fs.readFileSync(file, 'utf8');
        assert.match(saved, new RegExp(`^APPLICATION_DOMAIN=${first.stdout.replaceAll('.', '\\.')}$`, 'm'));
        assert.match(saved, /^COMPOSE_PROJECT_NAME=customer$/m);
        assert.match(saved, /^APPLICATION_HTTPS_PORT=8443$/m);
        assert.equal(run().stdout, first.stdout);
        assert.equal(fs.readFileSync(file, 'utf8'), saved);
    });

    test('selected domain is normalized and reused; an explicit argument can change it', t => {
        const {file, run} = domainFixture(t, helper, 'APPLICATION_DOMAIN="Existing.test" # local shop\nCOMPOSE_PROJECT_NAME=customer\n');
        assert.equal(run().stdout, 'existing.test');
        assert.equal(run('', {APPLICATION_DOMAIN: 'env.test'}).stdout, 'env.test');
        assert.equal(run(explicit, {APPLICATION_DOMAIN: 'env.test'}).stdout, explicit.toLowerCase());
        assert.equal(run().stdout, explicit.toLowerCase());
        assert.equal(fs.readFileSync(file, 'utf8').match(/^APPLICATION_DOMAIN=/gm).length, 1);
    });

    test('invalid domain input cannot modify the saved configuration', t => {
        const {file, run} = domainFixture(t, helper);
        const original = fs.readFileSync(file, 'utf8');
        for (const domain of ['https://shop.test', 'shop.test:8443', 'shop.test/path', '-shop.test',
            'shop..test', 'shop_.test', '$(id).test', `${'a'.repeat(64)}.test`]) {
            const result = run(domain);
            assert.notEqual(result.status, 0, domain);
            assert.match(result.stderr, /Enter a domain name/);
            assert.equal(fs.readFileSync(file, 'utf8'), original);
        }
    });
}

function defaultProject(workspace, expected) {
    test('fresh installation without .env retains default ports and project name', t => {
        const f = workspace(t);
        assert.equal(f.install().status, 29);
        assert.equal(f.read('.runtime/compose-project-name'), expected + '\n');
        assert.match(f.read('.env'), new RegExp(`^COMPOSE_PROJECT_NAME=${expected}$`, 'm'));
        assert.match(f.read('.env'), /^APPLICATION_PORT=80\nAPPLICATION_HTTPS_PORT=443\nRUNNER_VIEW_PORT=6080$/m);
        assert.equal(f.resolve().stdout, expected);
    });
}

function runnerContract(workspace, prepare) {
    for (const runner of ['cypress', 'playwright']) {
        test(`${runner}: runner helper uses the saved runner, preserves arguments and returns command failures`, t => {
            const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
            prepare(f, runner);
            const invoke = (args, exit = 0) => f.run(path.join(f.root, 'bin/runner'), args, {TEST_DOCKER_EXIT: String(exit), TEST_ECHO_CALL: '1'}, os.tmpdir());
            for (const args of [['node', '-e', 'console.log("argument with spaces")'], ['npm', '--version'], ['bash']]) {
                f.write('calls.jsonl', '');
                const result = invoke(args);
                assert.equal(result.status, 0, result.stderr);
                const [call] = f.calls();
                assert.deepEqual(JSON.parse(result.stdout), call);
                assert.equal(call.cwd, f.root);
                assert.equal(call.runner, runner);
                assert.equal(call.project, 'client-shop');
                assert.deepEqual(call.args.slice(-args.length - 3), ['exec', '-T', 'runner', ...args]);
            }
            assert.equal(invoke(['node', '-e', 'process.exit(23)'], 23).status, 23);
            for (const args of [[], ['--help']]) {
                f.write('calls.jsonl', '');
                const result = invoke(args);
                assert.equal(result.status, 0);
                assert.match(result.stdout, /Usage: .\/bin\/runner/);
                assert.doesNotMatch(result.stdout, /"args":/);
                assert.deepEqual(f.calls(), []);
            }
        });
    }

}

function projectContract(workspace, {
    defaultName, legacy, missingValue, invalidName, help = [], setupServices, extraCommands = [], extraForeign = [],
    probe, refresh = []
}) {
    function seedLegacy(f) {
        for (const [file, value] of Object.entries(legacy)) f.write(file, value);
    }
    function assertLegacy(f) {
        for (const [file, value] of Object.entries(legacy)) assert.equal(f.read(file), value);
    }

    test('new projects follow argument, environment, saved name, default precedence without changing domain or ports', t => {
        for (const [content, argument, env, expected] of [
            ['', [], {}, defaultName],
            ['COMPOSE_PROJECT_NAME=saved-shop\n', [], {}, 'saved-shop'],
            ['COMPOSE_PROJECT_NAME=saved-shop\n', [], {COMPOSE_PROJECT_NAME: 'env-shop'}, 'env-shop'],
            ['COMPOSE_PROJECT_NAME=saved-shop\n', ['--project-name', 'client-shop'], {COMPOSE_PROJECT_NAME: 'env-shop'}, 'client-shop'],
            ['', ['--project-name=9_client-shop'], {}, '9_client-shop']
        ]) {
            const f = workspace(t, content + 'APPLICATION_DOMAIN=independent.test\nAPPLICATION_PORT=18080\nAPPLICATION_HTTPS_PORT=18443\nRUNNER_VIEW_PORT=16080\n');
            const result = f.install(argument, env);
            assert.equal(result.status, 29, result.stderr);
            assert.equal(f.read('.runtime/compose-project-name'), expected + '\n');
            assert.match(f.read('.env'), new RegExp(`^COMPOSE_PROJECT_NAME=${expected}$`, 'm'));
            assert.match(f.read('.env'), /^APPLICATION_DOMAIN=independent.test$/m);
            assert.match(f.read('.env'), /^APPLICATION_PORT=18080\nAPPLICATION_HTTPS_PORT=18443\nRUNNER_VIEW_PORT=16080$/m);
            assert.equal(fs.statSync(path.join(f.root, '.env')).mode & 0o777, 0o600);
            const saved = f.read('.env');
            assert.equal(f.install().status, 29);
            assert.equal(f.read('.env'), saved, 'Interrupted installation reuses its saved name');
            assert.equal(f.resolve().stdout, expected);
            assert.equal(f.exists('.runtime/workflow.lock'), false);
        }
    });

    test('literal quoted dotenv names, comments, CRLF and duplicate keys are normalized without executing code', t => {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=old\r\n COMPOSE_PROJECT_NAME = "client_shop-2"\t# comment\r\nUNRELATED=$(touch should-not-exist)\n');
        assert.equal(f.resolve().stdout, 'client_shop-2');
        assert.equal(f.install().status, 29);
        assert.equal(f.read('.env').match(/^COMPOSE_PROJECT_NAME=/gm).length, 1);
        assert.match(f.read('.env'), /^UNRELATED=\$\(touch should-not-exist\)$/m);
        assert.equal(f.exists('should-not-exist'), false);
    });

    test('invalid and missing project names fail before mutating configuration or installation state', t => {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
        seedLegacy(f);
        const original = f.read('.env');
        for (const args of [['--project-name'], ['--project-name', ''], ['--project-name='], ['--project-name', missingValue],
            ...['Uppercase', '-shop', '_shop', 'shop.test', 'two shops', '../shop', '$(touch should-not-exist)', 'éshop', 'shop\nnext'].map(name => ['--project-name', name])]) {
            const result = f.install(args);
            assert.notEqual(result.status, 0, JSON.stringify(args));
            assert.match(result.stderr, invalidName);
            assert.equal(f.read('.env'), original);
            assertLegacy(f);
            assert.equal(fs.existsSync(path.join(f.root, '.runtime/workflow.lock')), false);
        }
        assert.notEqual(f.resolve('', {COMPOSE_PROJECT_NAME: 'INVALID'}).status, 0);
        f.write('.env', 'COMPOSE_PROJECT_NAME=$(touch should-not-exist)\n');
        assert.notEqual(f.resolve().status, 0);
        assert.equal(fs.existsSync(path.join(f.root, 'should-not-exist')), false);
    });

    test('installed and legacy projects reject renames and preserve state; matching explicit names override a conflicting shell', t => {
        for (const tracked of [false, true]) {
            const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
            seedLegacy(f);
            if (tracked) f.write('.runtime/compose-project-name', 'client-shop\n');
            for (const [args, env] of [[['--project-name', 'other-shop'], {}], [[], {COMPOSE_PROJECT_NAME: 'other-shop'}]]) {
                const result = f.install(args, env);
                assert.equal(result.status, 1);
                assert.match(result.stderr, /different database volumes/);
                assert.match(result.stderr, /separate directory/);
                assert.equal(f.read('.env'), 'COMPOSE_PROJECT_NAME=client-shop\n');
                assertLegacy(f);
            }
            assert.equal(fs.existsSync(path.join(f.root, '.runtime/compose-project-name')), tracked);
            for (const [args, env] of [[['-p', 'other-shop', 'up'], {}], [['up'], {COMPOSE_PROJECT_NAME: 'other-shop'}]]) {
                const result = f.run('bin/application-compose', args, env);
                assert.equal(result.status, 1);
                assert.match(result.stderr, /different database volumes/);
            }
            assert.equal(f.install(['--project-name', 'client-shop'], {COMPOSE_PROJECT_NAME: 'other-shop'}).status, 29);
            assert.equal(f.read('.runtime/compose-project-name'), 'client-shop\n');
            f.write('.env', 'COMPOSE_PROJECT_NAME=edited-shop\n');
            assert.equal(f.resolve().status, 1, 'A manual .env edit cannot silently change the recorded project');
        }
    });

    test('service, runner and coverage entry points reuse the saved project and reject conflicting overrides', t => {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
        setupServices?.(f);
        f.installed();
        for (const [script, args] of [['bin/application-compose', ['stop']], ['bin/start', []], ...extraCommands,
            ['bin/runner', ['node', '-p', '1 + 1']], ['bin/run-coverage', []]]) {
            f.write('calls.jsonl', '');
            const result = f.run(script, args, {TEST_DOCKER_EXIT: '23'});
            assert.notEqual(result.status, 0, 'Return the container failure');
            assert.ok(f.calls().length > 0, script);
            assert.ok(f.calls().every(call => call.project === 'client-shop'), script);
            f.write('calls.jsonl', '');
            const rejected = f.run(script, args, {COMPOSE_PROJECT_NAME: 'other-shop'});
            assert.notEqual(rejected.status, 0);
            assert.match(rejected.stderr, /different database volumes/, script);
            assert.equal(f.read('calls.jsonl'), '', 'No Compose command may target the other project');
            assert.equal(f.exists('.runtime/workflow.lock'), false);
        }
        for (const args of [['-p', 'other-shop', 'down'], ['--profile', '*', '--project-name=other-shop', 'down'], ['-pother-shop', 'stop']]) {
            assert.match(f.run('bin/application-compose', args).stderr, /different database volumes/);
        }
        assert.equal(f.run('bin/application-compose', ['--project-name', 'client-shop', 'ps'], {COMPOSE_PROJECT_NAME: 'other-shop'}).status, 0);
    });

    test('installer help documents project-name input without Docker', t => {
        const f = workspace(t);
        fs.writeFileSync(path.join(f.root, 'commands/docker'), '#!/bin/sh\nexit 98\n');
        const result = f.run('install.sh', ['--help']);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /--project-name NAME/);
        for (const pattern of help) assert.match(result.stdout, pattern);
        assert.equal(f.exists('.env'), false);
    });

    test('another checkout using the same project is rejected before coverage, service or installation changes', t => {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
        const other = workspace(t);
        f.installed();
        fs.mkdirSync(path.join(f.root, 'coverage'));
        f.write('coverage/project-fixtures.json', '{"preserve":true}');
        const settings = ['.runtime/installed', '.runtime/coverage-profile', ...Object.keys(legacy)];
        const original = settings.map(file => f.read(file));
        for (const [script, args] of [['bin/run-coverage', []], ['bin/application-compose', ['stop']],
            ['bin/application-compose', ['up', '-d']], ...extraForeign, ['install.sh', ['--container-only']]]) {
            f.write('calls.jsonl', '');
            const result = f.run(script, args, {TEST_CHECKOUT: other.root});
            assert.notEqual(result.status, 0, result.stderr);
            assert.match(result.stderr, /another checkout/);
            assert.ok(result.stderr.includes(other.root));
            assert.equal(f.read('calls.jsonl'), '', 'No Compose action may reach the other application');
            assert.equal(f.read('coverage/project-fixtures.json'), '{"preserve":true}');
            assert.deepEqual(settings.map(file => f.read(file)), original);
            assert.equal(f.read('.env'), 'COMPOSE_PROJECT_NAME=client-shop\n');
            assert.equal(f.exists('.runtime/workflow.lock'), false);
        }
    });

    test('matching checkout labels and filesystem aliases still allow Compose commands', t => {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
        const alias = path.join(f.root, 'checkout-alias');
        fs.symlinkSync(f.root, alias, 'dir');
        for (const directory of [f.root, alias]) {
            const result = f.run('bin/application-compose', ['ps'], {TEST_CHECKOUT: directory});
            assert.equal(result.status, 0, result.stderr);
        }
    });

    test('container lookup failure prevents Compose actions', t => {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
        const result = f.run('bin/application-compose', ['stop'], {TEST_INSPECT_EXIT: '23'});
        assert.notEqual(result.status, 0);
        assert.deepEqual(f.calls(), []);
        assert.equal(f.exists('calls.jsonl'), false);
    });

    test('configuration rendering does not require ownership of running containers', t => {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
        const result = f.run('bin/application-compose', ['config'], {TEST_CHECKOUT: '/another/checkout'});
        assert.equal(result.status, 0, result.stderr);
        assert.equal(f.calls().length, 1);
        assert.equal(f.calls()[0].args.at(-1), 'config');
    });

    test('detached database volumes and competing first installs require ownership', t => {
        const f = workspace(t);
        const other = workspace(t);
        for (const owner of ['', other.root]) {
            const env = {TEST_EXISTING_VOLUME: '1', TEST_VOLUME_OWNER: owner};
            const result = f.install([], env);
            assert.equal(result.status, 1, result.stderr);
            assert.match(result.stderr, new RegExp('Database volume ' + defaultName + '_dbdata'));
            assert.ok(!fs.existsSync(path.join(f.root, '.env')));
            assert.equal(f.run('bin/application-compose', ['down', '--volumes'], env).status, 1);
        }
        const race = f.run('bin/application-compose', ['up', 'db'], {TEST_VOLUME_OWNER: other.root});
        assert.equal(race.status, 1, race.stderr);
        assert.match(race.stderr, /another checkout/);
        assert.ok(!fs.existsSync(path.join(f.root, 'calls.jsonl')));
        for (const command of ['up', 'create', 'run']) {
            const result = f.run('bin/application-compose', ['--profile', 'coverage', '-pclient', command, 'db'],
                {TEST_VOLUME_OWNER: other.root});
            assert.equal(result.status, 1, result.stderr);
            assert.match(result.stderr, /Database volume client_dbdata belongs to another checkout/);
            assert.deepEqual(f.calls(), []);
        }
    });

    test('Compose help, dry runs and empty runner probes never claim a database volume', t => {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
        f.installed('cypress', true);
        for (const args of [['up', '--help'], ['--dry-run', 'run', '--rm', 'runner', 'true']]) {
            const result = f.run('bin/application-compose', args);
            assert.equal(result.status, 0, result.stderr);
            assert.equal(f.exists('created-volume'), false, args.join(' '));
        }
        for (const runner of ['cypress', 'playwright']) {
            f.write('calls.jsonl', '');
            f.installed(runner, true);
            const args = ['--start', '--refresh-cache', '--refresh-assets', '--restart-php', ...refresh];
            const result = f.run('bin/run-coverage', args, {TEST_DOCKER_EXIT: '3'});
            assert.equal(result.status, 3, result.stderr);
            assert.equal(f.calls().length, 1);
            assert.match(f.calls()[0].args.join(' '), new RegExp('run --rm --no-deps -T runner node ' + probe.replaceAll('.', '\\.')));
            assert.equal(f.exists('created-volume'), false);
            const foreign = f.run('bin/run-coverage', args, {TEST_EXISTING_VOLUME: '1', TEST_VOLUME_OWNER: '/other'});
            assert.equal(foreign.status, 1);
            assert.match(foreign.stderr, /another checkout/);
            assert.equal(f.calls().length, 1);
        }
    });
}

function volumeContract(workspace, defaultName) {
    test('a standalone container inheriting runner image labels does not hide a genuine checkout conflict', t => {
        const f = workspace(t);
        const inherited = {TEST_STANDALONE: '1'};
        const matching = f.run('bin/application-compose', ['ps'], {...inherited, TEST_CHECKOUT: f.root});
        assert.equal(matching.status, 0, matching.stderr);
        const conflict = f.run('bin/application-compose', ['ps'], {...inherited, TEST_CHECKOUT: workspace(t).root});
        assert.notEqual(conflict.status, 0);
        assert.match(conflict.stderr, /another checkout/);
    });

    test('Compose dry runs check ownership without reserving a database volume', t => {
        const f = workspace(t);
        for (const args of [['--dry-run', 'up', '-d', 'db'], ['--profile', 'test', '--dry-run=true', 'create', 'db'],
            ['run', '--rm', '-e', 'TEST=1', '--dry-run', 'runner', 'node'], ['up', '-d', 'db', '--dry-run'],
            ['up', '-w', '--dry-run', 'db'], ['run', '-w', '/workspace', '--dry-run', 'runner', 'node']]) {
            const result = f.run('bin/application-compose', args);
            assert.equal(result.status, 0, result.stderr);
            assert.ok(!fs.existsSync(path.join(f.root, 'created-volume')), args.join(' '));
            const call = JSON.parse(f.read('calls.jsonl').trim().split('\n').at(-1));
            assert.deepEqual(call.args.slice(-args.length), args);
        }
        const conflict = f.run('bin/application-compose', ['--dry-run', 'up', 'db'],
            {TEST_EXISTING_VOLUME: '1', TEST_VOLUME_OWNER: workspace(t).root});
        assert.equal(conflict.status, 1);
        assert.match(conflict.stderr, /another checkout/);
    });

    test('Compose help for volume-creating commands leaves the project unclaimed', t => {
        for (const command of ['up', 'run', 'create']) {
            const f = workspace(t);
            const bundled = {up: '-wh', run: '-dh', create: '-yh'};
            for (const flag of ['--help', '-h', '--help=true', bundled[command]]) {
                const result = f.run('bin/application-compose', [command, flag]);
                assert.equal(result.status, 0, result.stderr);
                assert.ok(!fs.existsSync(path.join(f.root, 'created-volume')), command + ' ' + flag);
                const call = JSON.parse(f.read('calls.jsonl').trim().split('\n').at(-1));
                assert.deepEqual(call.args.slice(-2), [command, flag]);
            }
        }
    });

    test('disabled flags, option values and service arguments still reserve the database volume', t => {
        for (const args of [['--dry-run=false', 'up', 'db'], ['--dry-run', 'create', '--dry-run=false', 'db'],
            ['run', '--rm', 'runner', 'npm', 'install', '--dry-run'], ['run', '-e', '--dry-run', 'runner', 'node'],
            ['up', '--help=false', 'db'], ['create', '--help', '--help=false', 'db'],
            ['run', '-w', '--help', 'runner', 'node'], ['run', '-wh', 'runner', 'node'],
            ['run', '-w', '/workspace', 'runner', 'node', '--help']]) {
            const f = workspace(t);
            const result = f.run('bin/application-compose', args);
            assert.equal(result.status, 0, result.stderr);
            assert.equal(f.read('created-volume'), defaultName + '_dbdata');
        }
    });

}

module.exports = {disposable, createWorkspace, dockerStub, installedProject, domainFixture, domainContract, defaultProject, runnerContract, projectContract, volumeContract};
