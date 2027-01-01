// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const api = require.resolve('@magelens/core/coverage-command/v1');
const unknownTypes = ['--require', require.resolve('./unknown-types.cjs')];
const cli = path.resolve(path.dirname(require.resolve('playwright/package.json')), require('playwright/package.json').bin.playwright);

function workspace(t) {
    const cwd = fs.mkdtempSync(path.join(__dirname, 'suite [1] '));
    t.after(() => fs.rmSync(cwd, {force: true, recursive: true}));
    const write = (file, value = '') => fs.writeFileSync(path.join(cwd, file), value);
    function run(script, code = 0, flags = []) {
        const result = spawnSync(process.execPath, [...flags, '-e', 'const api=require(process.env.API);' + script], {
            cwd, encoding: 'utf8', env: {...process.env, API: api, PLAYWRIGHT_JUNIT_OUTPUT_FILE: 'result.xml'}
        });
        assert.equal(result.status, code, result.stderr + result.stdout);
        return result;
    }
    function execute(args = [], code = 0, env = {}) {
        return run(`api.executeSuite('playwright','selection',{native:true,directory:'.',
            args:${JSON.stringify(args)},env:${JSON.stringify(env)},load:{resolve:()=>${JSON.stringify(cli)}}})`, code);
    }
    return {cwd, write, run, execute};
}

for (const [termination, code] of [['SIGTERM', 143], ['SIGINT', 130], ['SIGKILL', 137], [143, 143], [124, 124], [2, 2], [1, 1], [0, 1]]) {
    test(`Playwright exit ${termination} is checked after the reporter writes a completed failure`, t => {
        const {cwd, run, write} = workspace(t);
        fs.mkdirSync(path.join(cwd, 'coverage'));
        write('playwright.config.cjs', "module.exports={testMatch:'**/*.spec.js'}");
        write('selected.spec.js');
        run("api.discoverSuite('playwright','selection')");
        const selection = JSON.parse(fs.readFileSync(path.join(cwd, 'selection')));
        const current = {id: 'current', runner: 'playwright', selectionId: selection.id};
        write('coverage/run.json', JSON.stringify(current));
        const failed = {schema: 1, runner: 'playwright', run: current.id, status: 'failed',
            specs: selection.specs, projects: selection.projects, totalTests: 1, totalPassed: 0,
            totalFailed: 1, totalSkipped: 0, totalPending: 0, tests: [{title: 'one', status: 'failed'}]};
        write('cli.cjs', `require('node:fs').writeFileSync('coverage/playwright-results.json', ${JSON.stringify(JSON.stringify(failed))});
            const termination = ${JSON.stringify(termination)};
            if (typeof termination === 'number') process.exit(termination);
            process.kill(process.pid, termination);`);
        const load = "load:{resolve:()=>require.resolve('./cli.cjs')}";
        const launch = run(`api.runBrowser('playwright',{argv:['--selection','selection'],${load}})`, code);
        if (typeof termination === 'string') assert.match(launch.stderr, new RegExp(termination));
        run(`const fs=require('node:fs'), read=file=>JSON.parse(fs.readFileSync(file));
            const publish=()=>api.reportOutcome(read('coverage/run.json'),'playwright',read('coverage/playwright-results.json'),
                {run:'current',playwright:${launch.status}},{file:'selection',executionCount:()=>1});
            ${termination === 1 ? "require('node:assert').equal(publish().failed,1)" : "require('node:assert').throws(publish,/exit status/)"}`);
        if (termination === 0) {
            // The reporter completed, but the parent couldn't record the native exit.
            const blocked = run(`require('node:fs').writeFileSync=()=>{throw Error('Read-only evidence')};
                api.runBrowser('playwright',{argv:['--selection','selection'],${load}})`, 1);
            assert.match(blocked.stderr, /Read-only evidence/);
            run(`const report=require('./coverage/playwright-results.json');
                const assert=require('node:assert/strict');
                assert.ok(!Object.hasOwn(report,'nativeExitCode'));
                assert.throws(()=>api.reportOutcome(require('./coverage/run.json'),'playwright',report,
                    {run:'current',playwright:1},{file:'selection',executionCount:()=>1}),/exit status/);`);
        }
        if (typeof termination === 'string') {
            run(`require('node:assert').rejects(api.executeSuite('playwright','selection',{native:true,${load}}),
                {signal:'${termination}',exitCode:${code}})`);
        }
        run(`api.runBrowser('playwright',{native:true,selection:'selection',${load}})`, code);
    });
}

test('an unfinished reporter cannot replace a Playwright signal with a read error', t => {
    const {write, run} = workspace(t);
    write('playwright.config.cjs', "module.exports={testMatch:'**/*.spec.js'}");
    write('selected.spec.js');
    run("api.discoverSuite('playwright','selection')");
    for (const before of ['', "require('node:fs').writeFileSync('playwright-results.json', '{');"]) {
        write('cli.cjs', before + "process.kill(process.pid,'SIGTERM')");
        const child = run(`api.runBrowser('playwright',{native:true,selection:'selection',directory:'.',
            load:{resolve:()=>require.resolve('./cli.cjs')}})`, 143);
        assert.match(child.stderr, /SIGTERM/);
    }
});

for (const runner of ['playwright', 'cypress', 'cli']) {
    test(`${runner} publication checks its declared completion status against test outcomes`, t => {
        const {cwd, write} = workspace(t);
        const {reportOutcome} = require(api);
        const file = path.join(cwd, 'selection');
        write('selection', JSON.stringify({schema: 1, runner, specs: ['a.js']}));
        for (const failed of [0, 1]) {
            const results = {schema: 1, run: 'current', runner,
                specs: runner === 'cypress' ? [{path: 'a.js', tests: 1}] : ['a.js'],
                totalTests: 1, totalPassed: 1 - failed, totalFailed: failed, totalPending: 0, totalSkipped: 0,
                tests: [{title: 'one', status: failed ? 'failed' : 'passed'}]};
            const expected = runner === 'cypress' ? 'finished' : failed ? 'failed' : 'passed';
            for (const status of [undefined, null, 'passed', 'failed', 'finished', 'timedout', 'interrupted']) {
                const publish = () => reportOutcome({id: 'current'}, runner, {...results, status},
                    {run: 'current', [runner]: failed}, {file, executionCount: () => 1});
                if (status === expected || (runner === 'cli' && status === undefined))
                    assert.equal(publish().failed, failed);
                else assert.throws(publish, /exit status/, `${status} with ${failed} failures`);
                if (runner === 'playwright' && status === expected) {
                    for (const nativeExitCode of [1 - failed, 143, null, '1']) {
                        assert.throws(() => reportOutcome({id: 'current'}, runner, {...results, status, nativeExitCode},
                            {run: 'current', [runner]: failed}, {file, executionCount: () => 1}), /exit status/);
                    }
                }
            }
        }
    });
}

test('Playwright runner errors cannot hide behind an ordinary assertion failure', t => {
    const {write, run, execute} = workspace(t);
    write('playwright.config.cjs', "module.exports={workers:1,globalTeardown:'./teardown.cjs'}");
    write('teardown.cjs', "module.exports=async()=>{throw Error('cleanup failed')}");
    write('example.spec.js', "require('playwright/test').test('failure',()=>{throw Error('assertion')})");
    run("api.discoverSuite('playwright','selection')");
    const result = execute([], 1);
    assert.match(result.stderr, /cleanup failed/);
    run(`const report=require('./playwright-results.json'),assert=require('node:assert/strict');
        assert.equal(report.totalFailed,1);
        assert.equal(report.nativeExitCode,1);
        assert.ok(report.infrastructureError);
        assert.throws(()=>api.reportOutcome({id:report.run,selectionId:report.run},'playwright',
            report,{run:report.run,playwright:1},{file:'selection',executionCount:()=>1}),/infrastructure/);`);
});

for (const retries of [0, 1]) {
    test(`Playwright worker exit blocks publication with ${retries} retries`, t => {
        const {write, run, execute} = workspace(t);
        write('playwright.config.cjs', `module.exports={workers:1,retries:${retries}}`);
        write('example.spec.js', `
            const {test} = require('playwright/test');
            test('completed', () => {});
            test('crash', ({}, info) => { if (!info.retry) process.exit(2); });
        `);
        run("api.discoverSuite('playwright','selection')");
        execute([], 1);
        run(`const report=require('./playwright-results.json'),assert=require('node:assert/strict');
            assert.equal(report.totalPassed, ${1 + retries});
            assert.equal(report.totalFailed, ${1 - retries});
            assert.ok(report.infrastructureError);
            assert.throws(()=>api.reportOutcome({id:report.run,selectionId:report.run},'playwright',
                report,{run:report.run,playwright:1},{file:'selection',executionCount:()=>1}),/infrastructure/);`);
    });
}

test('Playwright only evaluates selected project members and preserves grep and grepInvert', t => {
    const {cwd, run, write, execute} = workspace(t);
    write('playwright.config.cjs', `module.exports = {workers:1, projects:[
        {name:'a', testMatch:'**/*.spec.js', grep:/keep/, grepInvert:/never/},
        {name:'b', testMatch:'**/other.spec.js'}]};`);
    write('chosen [1].spec.js', `const {test}=require('playwright/test');
        test('keep', ({}, info)=>require('node:fs').writeFileSync('executed', info.project.name));
        test('keep never', ()=>{throw Error('inverted')});`);
    write('other.spec.js', "require('playwright/test').test('other', ()=>{});");
    run("api.discoverSuite('playwright','selection')");
    assert.equal(fs.existsSync(path.join(cwd, 'executed')), false);
    write('added.spec.js', "throw Error('must never import this file')");
    execute();
    assert.equal(fs.readFileSync(path.join(cwd, 'executed'), 'utf8'), 'a');
    fs.renameSync(path.join(cwd, 'other.spec.js'), path.join(cwd, 'renamed.spec.js'));
    assert.match(run("api.executeSuite('playwright','selection',{native:true,directory:'.'})", 1).stderr, /ENOENT/);
});

test('Playwright lists the original root and adapter globs or their explicit replacements', t => {
    const {cwd, write, run} = workspace(t);
    write('playwright.config.cjs', `module.exports = {testDir: '.', testMatch:
        require(process.env.API).playwrightSpecMatch({defaults:['app/**/*.spec.ts', 'plugins/*/tests']})};`);
    const discover = () => run("api.discoverSuite('playwright','selection')", 3).stdout;
    assert.equal(discover(), 'No Playwright tests available. Searched: playwright/e2e/**/*.spec.{js,ts}, app/**/*.spec.ts, plugins/*/tests\n');
    write('coverage.config.json', JSON.stringify({tests: {playwright: ['custom/**/*.check.js']}}));
    assert.equal(discover(), 'No Playwright tests available. Searched: custom/**/*.check.js\n');
    assert.ok(!fs.existsSync(path.join(cwd, 'selection')));
});

test('Playwright rejects matching symlinks even alongside real tests and respects project exclusions', t => {
    const {cwd, write, run} = workspace(t);
    write('playwright.config.cjs', `module.exports = {testDir: '.', projects: [
        {testMatch:'**/*.spec.js', testIgnore:'**/ignored.spec.js'},
        {default:false, testMatch:'**/*.helper.js'}]};`);
    write('target.js', "throw Error('must never import tests')");
    write('playwright-results.json', 'previous');
    const link = name => fs.symlinkSync('target.js', path.join(cwd, name));
    link('ignored.spec.js');
    link('extra.helper.js');
    link('linked.spec.js');
    const discover = code => run("api.discoverSuite('playwright','selection')", code);
    for (const mixed of [false, true]) {
        if (mixed) write('valid.spec.js');
        assert.match(discover(1).stderr, /Symlinked.*linked\.spec\.js/);
        assert.ok(!fs.existsSync(path.join(cwd, 'selection')));
        assert.equal(fs.readFileSync(path.join(cwd, 'playwright-results.json'), 'utf8'), 'previous');
    }
    fs.unlinkSync(path.join(cwd, 'linked.spec.js'));
    discover(0);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'selection'))).specs, ['valid.spec.js']);
});

for (const mixed of [false, true]) {
    test('Playwright rejects a re-included link ' + (mixed ? 'beside a regular spec' : 'alone'), t => {
        const {cwd, write, run} = workspace(t);
        const discover = "api.discoverSuite('playwright','selection')";
        const spec = 'specs/linked.spec.js';
        fs.mkdirSync(path.join(cwd, 'specs'));
        write('playwright.config.cjs', 'module.exports = {respectGitIgnore:true}');
        write('.gitignore', 'specs/\n!specs/linked.spec.js\n');
        write(spec);
        run(discover);
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'selection'))).specs, [spec]);
        fs.unlinkSync(path.join(cwd, 'selection'));
        fs.renameSync(path.join(cwd, spec), path.join(cwd, 'target.js'));
        fs.symlinkSync('../target.js', path.join(cwd, spec));
        if (mixed) write('valid.spec.js');
        write('playwright-results.json', 'previous');
        assert.match(run(discover, 1).stderr, /Symlinked.*linked\.spec\.js/);
        assert.equal(fs.existsSync(path.join(cwd, 'selection')), false);
        assert.equal(fs.readFileSync(path.join(cwd, 'playwright-results.json'), 'utf8'), 'previous');
    });
}

test('Playwright applies nested case-sensitive ignores, overrides and exclusions to links', t => {
    const {cwd, write, run} = workspace(t);
    fs.mkdirSync(path.join(cwd, 'specs'));
    write('playwright.config.cjs', "module.exports={respectGitIgnore:true,testMatch:'**/valid.spec.js'}");
    write('valid.spec.js');
    write('specs/.gitignore', 'Linked.spec.js\nignored.spec.js\n');
    for (const name of ['linked', 'ignored']) fs.symlinkSync('../valid.spec.js', path.join(cwd, 'specs', name + '.spec.js'));
    write('coverage.config.json', JSON.stringify({tests: {playwright: ['**/*.spec.js']}}));
    run("api.discoverSuite('playwright','excluded',{exclude:['specs/linked.spec.js']})");
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'excluded'))).specs, ['valid.spec.js']);
    assert.match(run("api.discoverSuite('playwright','selection')", 1).stderr, /Symlinked.*linked\.spec\.js/);
});

test('Playwright never reads inaccessible ignore files through unrelated directory links', t => {
    const {cwd, write, run} = workspace(t);
    const external = fs.mkdtempSync(path.join(__dirname, 'outside-'));
    t.after(() => fs.rmSync(external, {recursive: true, force: true}));
    fs.writeFileSync(path.join(external, '.gitignore'), 'valid.spec.js', {mode: 0});
    fs.writeFileSync(path.join(external, 'outside.spec.js'), '');
    write('playwright.config.cjs', 'module.exports={respectGitIgnore:true}');
    write('.gitignore', 'ignored/\n');
    fs.mkdirSync(path.join(cwd, 'local'));
    fs.symlinkSync(path.join(external, '.gitignore'), path.join(cwd, 'local/.gitignore'));
    write('valid.spec.js');
    for (const name of ['ignored', 'unrelated']) {
        fs.symlinkSync(external, path.join(cwd, name), 'dir');
        run("api.discoverSuite('playwright','selection')");
        assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'selection'))).specs, ['valid.spec.js']);
        fs.unlinkSync(path.join(cwd, 'selection'));
        fs.unlinkSync(path.join(cwd, name));
    }
});

test('Playwright refuses a testDir under a directory link before reading its ignore rules', t => {
    const {cwd, write, run} = workspace(t);
    fs.mkdirSync(path.join(cwd, 'physical/specs'), {recursive: true});
    fs.symlinkSync('physical', path.join(cwd, 'alias'), 'dir');
    write('playwright.config.cjs', "module.exports={testDir:'alias/specs',respectGitIgnore:true}");
    assert.match(run("api.discoverSuite('playwright','selection')", 1).stderr, /Symlinked.*alias/);
});

for (const mixed of [false, true]) {
    test('DT_UNKNOWN rejects a matching link ' + (mixed ? 'beside a regular spec' : 'alone'), t => {
        const {cwd, write, run} = workspace(t);
        const discover = "api.discoverSuite('playwright','selection')";
        write('playwright.config.cjs', 'module.exports = {}');
        write('target.js', 'throw Error("must not load a spec")');
        write('playwright-results.json', 'published');
        fs.symlinkSync('target.js', path.join(cwd, 'linked.spec.js'));
        if (mixed) write('valid.spec.js');
        const result = run(discover, 1, unknownTypes);
        assert.match(result.stderr, /Symlinked browser spec: linked\.spec\.js/);
        assert.ok(fs.existsSync(path.join(cwd, 'worker-ran')));
        assert.equal(fs.existsSync(path.join(cwd, 'selection')), false);
        assert.equal(fs.readFileSync(path.join(cwd, 'playwright-results.json'), 'utf8'), 'published');
        fs.unlinkSync(path.join(cwd, 'linked.spec.js'));
        run(discover, mixed ? 0 : 3, unknownTypes);
        if (mixed) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(cwd, 'selection'))).specs, ['valid.spec.js']);
    });
}

test('DT_UNKNOWN honors nested negations, project filters and explicit exclusions without following links', t => {
    const {cwd, write, run} = workspace(t);
    const external = fs.mkdtempSync(path.join(__dirname, 'outside-'));
    t.after(() => fs.rmSync(external, {recursive: true, force: true}));
    fs.writeFileSync(path.join(external, '.gitignore'), 'valid.spec.js', {mode: 0});
    fs.mkdirSync(path.join(cwd, 'local/specs'), {recursive: true});
    fs.symlinkSync(external, path.join(cwd, 'unrelated'), 'dir');
    fs.symlinkSync(path.join(external, '.gitignore'), path.join(cwd, '.gitignore'));
    write('playwright.config.cjs', `module.exports={respectGitIgnore:true,projects:[
        {testMatch:'**/absent.js',testIgnore:'**/omit.spec.js',dependencies:['setup']},
        {name:'setup',default:false,teardown:'cleanup',testIgnore:'**/omit.spec.js'},
        {name:'cleanup',default:false,testIgnore:'**/omit.spec.js'},
        {name:'inactive',default:false}]}`);
    write('local/.gitignore', 'specs/\n!specs/linked.spec.js\n');
    write('coverage.config.json', JSON.stringify({tests: {playwright: ['**/*.spec.js']}}));
    write('valid.spec.js');
    for (const file of ['local/specs/linked.spec.js', 'local/specs/ignored.spec.js', 'omit.spec.js'])
        fs.symlinkSync(path.join(cwd, 'valid.spec.js'), path.join(cwd, file));
    run("api.discoverSuite('playwright','saved',{exclude:['local/specs/linked.spec.js']})", 0, unknownTypes);
    const saved = JSON.parse(fs.readFileSync(path.join(cwd, 'saved')));
    assert.deepEqual(saved.specs, ['valid.spec.js']);
    assert.deepEqual(saved.projects.map(p => p.name), ['', 'setup', 'cleanup']);
    assert.ok(fs.existsSync(path.join(cwd, 'worker-ran')));
    const result = run("api.discoverSuite('playwright','selection')", 1, unknownTypes);
    assert.match(result.stderr, /Symlinked browser spec: local\/specs\/linked\.spec\.js/);
    assert.equal(fs.existsSync(path.join(cwd, 'selection')), false);
});

for (const directory of ['.', 'nested']) {
    test('Playwright validates the resolved configuration before evaluation in ' + directory, t => {
        const {cwd, write, run} = workspace(t);
        const outside = fs.mkdtempSync(path.join(__dirname, 'external-config-'));
        t.after(() => fs.rmSync(outside, {recursive: true, force: true}));
        const marker = path.join(cwd, 'evaluated');
        const external = path.join(outside, 'playwright.config.cjs');
        fs.writeFileSync(external, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'loaded'); module.exports={}`);
        fs.mkdirSync(path.join(cwd, directory), {recursive: true});
        const config = path.join(directory, 'playwright.config.cjs');
        write(path.join(directory, 'valid.spec.js'));
        fs.symlinkSync(external, path.join(cwd, config));
        fs.symlinkSync(outside, path.join(cwd, 'alias'), 'dir');
        const select = file => 'api.playwrightSelection({configFile:' + JSON.stringify(file) + '})';
        for (const file of [config, 'alias', 'alias/playwright.config.cjs', external, outside, directory]) {
            const result = run(select(file) + '.catch(error => console.log(error.message))');
            assert.equal(fs.existsSync(marker), false, 'evaluated external config via ' + file);
            assert.match(result.stdout, /Symlinked|Invalid Playwright/, file);
        }
        // A higher-priority physical config wins even with a linked lower-priority file.
        const preferred = path.join(directory, 'playwright.config.ts');
        write(preferred, "export default {testMatch:'**/valid.spec.js'}");
        for (const file of [directory, preferred]) run(select(file));
        assert.equal(fs.existsSync(marker), false);
        fs.unlinkSync(path.join(cwd, preferred));
        fs.unlinkSync(path.join(cwd, config));
        write(config, 'module.exports = {}');
        for (const file of [directory, config]) run(select(file));
    });
}

test('Playwright discovery exits 3 before mutation when only opt-in tests exist', t => {
    const {cwd, write, run} = workspace(t);
    write('playwright.config.cjs', `module.exports={projects:[
        {name:'extra',default:false},{name:'normal',testMatch:'**/absent.spec.js'}]};`);
    write('extra.spec.js', "throw Error('must never import opt-in tests');");
    write('playwright-results.json', 'previous');
    const result = run("api.discoverSuite('playwright','selection')", 3);
    assert.equal(result.stdout, 'No Playwright tests available. Searched: **/absent.spec.js\n');
    assert.equal(fs.existsSync(path.join(cwd, 'selection')), false);
    assert.equal(fs.readFileSync(path.join(cwd, 'playwright-results.json'), 'utf8'), 'previous');
});

test('Playwright skips opt-in projects but includes required setup and teardown in configuration order', t => {
    const {cwd, write, run, execute} = workspace(t);
    write('playwright.config.cjs', `module.exports={workers:1,projects:[
        {name:'extra',default:false,testMatch:'**/extra.spec.js'},
        {name:'main',testMatch:'**/main.spec.js',dependencies:['setup']},
        {name:'setup',default:false,testMatch:'**/setup.spec.js',teardown:'cleanup'},
        {name:'cleanup',default:false,testMatch:'**/cleanup.spec.js'}]};`);
    write('extra.spec.js', "throw Error('must never import opt-in tests');");
    for (const name of ['main', 'setup', 'cleanup'])
        write(name + '.spec.js', `require('playwright/test').test('${name}',()=>require('node:fs').appendFileSync('calls','${name} '));`);
    run("api.discoverSuite('playwright','selection')");
    execute();
    const selection = JSON.parse(fs.readFileSync(path.join(cwd, 'selection'), 'utf8'));
    assert.deepEqual(selection.specs, ['cleanup.spec.js', 'main.spec.js', 'setup.spec.js']);
    assert.deepEqual(selection.projects.map(project => project.name), ['main', 'setup', 'cleanup']);
    assert.equal(fs.readFileSync(path.join(cwd, 'calls'), 'utf8'), 'setup main cleanup ');
});

test('Playwright requires every project even when the file inventory is unchanged', t => {
    const {run, write, execute} = workspace(t);
    write('playwright.config.cjs', "module.exports={workers:1,projects:[{name:'a'},{name:'b'}]}");
    write('shared.spec.js', "require('playwright/test').test('shared', ()=>{});");
    run("api.discoverSuite('playwright','selection')");
    execute();
    run(`const report = require('./playwright-results.json');
        const selection = api.selectedSuite('selection','playwright');
        const {nativeExitCode, ...unconfirmed} = report;
        require('node:assert/strict').equal(nativeExitCode, 0);
        require('node:assert/strict').throws(()=>api.checkResults(selection,unconfirmed,selection.id), /suite did not pass/);
        report.projects.pop();
        require('node:assert/strict').throws(()=>api.checkResults(selection,report,selection.id), /Playwright project/);`);
});

for (const filter of ['grep', 'grepInvert']) {
    test('Playwright rejects changed ' + filter + ' expressions before importing tests', t => {
        const {cwd, write, run, execute} = workspace(t);
        const settings = filter === 'grep' ? 'grep: [changed ? /keep/ : /keep/i, /other/]' :
            'projects: [{name:"one", grepInvert: changed ? /exclude/ : /unrelated/}]';
        write('playwright.config.cjs', `const changed = process.env.FILTER_CHANGED === 'yes';
            module.exports = {${settings}};`);
        write('one.spec.js', "require('node:fs').writeFileSync('imported',''); require('playwright/test').test('keep', ()=>{});");
        write('two.spec.js', "require('playwright/test').test('KEEP exclude', ()=>{throw Error('failure')});");
        run("process.env.FILTER_CHANGED='no'; api.discoverSuite('playwright','selection')");
        const result = execute([], 1, {FILTER_CHANGED: 'yes'});
        assert.match(result.stderr + result.stdout, /Playwright filters changed/);
        assert.equal(fs.existsSync(path.join(cwd, 'imported')), false);
    });
}

for (const [change, settings] of [
    ['removed', "tag:changed ? undefined : '@all', projects:[{name:'a', grep:/@all|keep/}]"],
    ['added', "tag:changed ? '@skip' : undefined, grepInvert:/@skip fails/"],
    ['reordered', "tag:changed ? ['@b','@a'] : ['@a','@b'], grep:/@a @b|keep/"]
]) {
    test('Playwright rejects ' + change + ' global tags before they hide a failing spec', t => {
        const {cwd, write, run, execute} = workspace(t);
        write('playwright.config.cjs', `const changed = process.env.CHANGE_TAGS === 'yes';
            module.exports = {${settings}};`);
        write('one.spec.js', "require('node:fs').writeFileSync('imported',''); require('playwright/test').test('keep', ()=>{});");
        write('two.spec.js', "require('playwright/test').test('fails', ()=>{throw Error('failure')});");
        run("process.env.CHANGE_TAGS='no'; api.discoverSuite('playwright','selection')");
        const result = execute([], 1, {CHANGE_TAGS: 'yes'});
        assert.match(result.stderr + result.stdout, /Playwright filters changed: tag/);
        assert.equal(fs.existsSync(path.join(cwd, 'imported')), false);
    });
}

for (const rule of ['testIgnore', 'testDir', '.gitignore']) {
    test('Playwright runs the saved failing spec after changes to ' + rule, t => {
        const {cwd, write, run, execute} = workspace(t);
        fs.mkdirSync(path.join(cwd, 'specs', 'passing'), {recursive: true});
        write('playwright.config.cjs', `const change = process.env.CHANGE_RULE;
            module.exports = {workers:1, testDir:change === 'testDir' ? '.' : 'specs', respectGitIgnore:true,
                testIgnore:change === 'testIgnore' ? '**/failure.spec.js' : '**/excluded.spec.js',
                projects:[{name:'a', grep:/included pass|^a failure[.]spec[.]js/,
                    testDir:change === 'testDir' ? 'specs/passing' : 'specs'}]};`);
        write('specs/passing/pass.spec.js', "require('playwright/test').test('included pass', ()=>{});");
        write('specs/failure.spec.js', "require('playwright/test').test('included failure', ()=>{throw Error('saved failure')});");
        write('specs/excluded.spec.js', "throw Error('excluded at discovery');");
        run("delete process.env.CHANGE_RULE; api.discoverSuite('playwright','selection')");
        if (rule === '.gitignore') write('specs/.gitignore', 'failure.spec.js\n');
        const result = execute([], 1, {CHANGE_RULE: rule});
        assert.match(result.stdout + result.stderr, /saved failure/);
        const report = JSON.parse(fs.readFileSync(path.join(cwd, 'playwright-results.json'), 'utf8'));
        assert.equal(report.totalPassed, 1);
        assert.equal(report.totalFailed, 1);
        assert.deepEqual(report.projects, [{name: 'a', specs: ['specs/failure.spec.js', 'specs/passing/pass.spec.js']}]);
    });
}

test('filtered Playwright runs replace the previous plan in the results directory', t => {
    const {cwd, run, write, execute} = workspace(t);
    write('playwright.config.cjs', `module.exports={tag:process.env.TAG_ARRAY ? ['@all'] : '@all',
        projects:[{name:'a',grep:/@all/},{name:'b',grep:/omit/}]}`);
    write('shared.spec.js', "require('playwright/test').test('keep', ()=>{});");
    run("delete process.env.TAG_ARRAY; api.discoverSuite('playwright','selection')");
    execute([], 0, {TAG_ARRAY: 'yes'});
    execute();
    const plan = JSON.parse(fs.readFileSync(path.join(cwd, 'playwright-selection.json'), 'utf8'));
    assert.deepEqual(plan.projects, [{name: 'a', specs: ['shared.spec.js']}, {name: 'b', specs: []}]);
    assert.match(execute(['--project=a'], 1).stderr, /Playwright argument.*--project/);
});

for (const [label, args] of [['positional filter', ['passing.spec.js']], ['grep', ['--grep', 'passes']], ['focus', []]]) {
    test('configured Playwright grep cannot hide a failing spec through ' + label, t => {
        const {run, write, execute} = workspace(t);
        write('playwright.config.cjs', "module.exports={forbidOnly:false,projects:[{name:'a',grep:/included/}]}");
        write('passing.spec.js', `require('playwright/test').test${args.length ? '' : '.only'}('included passes', ()=>{});`);
        write('failing.spec.js', "require('playwright/test').test('included fails', ()=>{throw Error('failure')});");
        run("api.discoverSuite('playwright','selection')");
        const result = execute(args, 1);
        assert.match(result.stderr + result.stdout, args.length ? /Playwright argument/ : /forbid.only|\.only/i);
    });
}

test('Playwright rejects selection overrides before replacing results or launching the CLI', t => {
    const {write, run} = workspace(t);
    write('playwright.config.cjs', 'module.exports={grep:/included/}');
    write('one.spec.js');
    write('playwright-results.json', 'previous');
    run("api.discoverSuite('playwright','selection')");
    run(`const assert = require('node:assert/strict');
        (async () => {
            for (const args of [['-g', 'title'], ['-Gtitle'], ['--grep-invert=title'], ['--shard=1/2'],
                ['--only-changed'], ['--last-failed'], ['--test-list=list'], ['--config=other'], ['--','one']]) {
                await assert.rejects(api.executeSuite('playwright','selection',{native:true,directory:'.',args}), /Playwright argument/);
            }
            assert.equal(require('node:fs').readFileSync('playwright-results.json','utf8'),'previous');
        })();`);
});

test('recorded outcomes validate an embedded selection without a separate selection ID', t => {
    const {run, write} = workspace(t);
    write('cypress.config.cjs', "module.exports={e2e:{specPattern:'one.cy.js'}}");
    write('one.cy.js');
    run("api.discoverSuite('cypress','selection')");
    run(`const assert = require('node:assert/strict');
        const selection = api.selectedSuite('selection','cypress');
        const run = {id:'run', runner:'cypress', selection};
        const results = {schema:1, runner:'cypress', run:'run', status:'finished',
            specs:[{path:'one.cy.js', tests:1}], tests:[{status:'passed'}],
            totalTests:1, totalPassed:1, totalSkipped:0, totalFailed:0, totalPending:0};
        assert.equal(api.recordedOutcome('selection',run,results).status,'passed');
        run.selection = {...selection, id:'other'};
        assert.throws(()=>api.recordedOutcome('selection',run,results), /inventory changed/);
        delete run.selection;
        assert.throws(()=>api.preparedSelection('selection',run,results), /Missing prepared selection/);
        assert.throws(()=>api.recordedOutcome('selection',run,results), /Missing prepared selection/);
        assert.throws(()=>api.preparedSelection('selection',{...run,selection},results,{requireSpecs:true}), /inventory/);
        assert.throws(()=>api.preparedSelection('selection',{...run,selection,specs:null},results), /inventory/);
        assert.throws(()=>api.recordedOutcome('selection',{...run,selectionId:''},results), /inventory/);
        require('node:fs').writeFileSync('legacy', JSON.stringify({schema:1,runner:'cypress',specs:selection.specs}));
        assert.equal(api.recordedOutcome('legacy',run,results).status,'passed');`);
});

test('Playwright resolves inherited and project snapshot directories from the checkout', t => {
    const {cwd, write, run, execute} = workspace(t);
    for (const name of ['inherited', 'custom']) {
        fs.mkdirSync(path.join(cwd, name));
        write(name + '/message.txt', name);
    }
    write('playwright.config.cjs', `module.exports={workers:1,updateSnapshots:'none',snapshotDir:'inherited',
        snapshotPathTemplate:'{snapshotDir}/{arg}{ext}',projects:[{name:'inherited'},{name:'custom',snapshotDir:'custom'}]};`);
    write('message.spec.js', `const {test,expect}=require('playwright/test');
        test('message',({},info)=>expect(info.project.name).toMatchSnapshot('message.txt'));`);
    run("api.discoverSuite('playwright','selection')");
    execute();
});

test('Playwright resolves snapshot templates and screenshot styles from the checkout', t => {
    const {cwd, write, run, execute} = workspace(t);
    for (const name of ['inherited', 'custom']) {
        fs.mkdirSync(path.join(cwd, name));
        write(name + '/message.txt', name);
    }
    write('playwright.config.cjs', `const paths=(name,stylePath)=>({
        snapshotPathTemplate:name+'/{arg}{ext}',
        expect:{toHaveScreenshot:{pathTemplate:name+'/screens/{arg}{ext}',stylePath},
            toMatchAriaSnapshot:{pathTemplate:name+'/aria/{arg}{ext}'}}});
        module.exports={workers:1,updateSnapshots:'none',...paths('inherited','one.css'),
            projects:[{name:'inherited'},{name:'custom',...paths('custom',['one.css','two.css'])}]};`);
    write('message.spec.js', `const {test,expect}=require('playwright/test');
        test('message',({},info)=>{
            const name=info.project.name;
            expect(name).toMatchSnapshot('message.txt');
            for (const [kind,dir,file] of [['screenshot','screens','one.png'],['aria','aria','one.aria.yml']])
                expect(info.snapshotPath(file,{kind})).toBe(require('path').resolve(name,dir,file));
        });`);
    run("api.discoverSuite('playwright','selection')");
    run(`process.env.CORE_SELECTION='selection';
        const path=require('path'), assert=require('assert/strict');
        const config=require(path.join(path.dirname(process.env.API),'playwright.config.cjs'));
        assert.equal(config.expect.toHaveScreenshot.stylePath,path.resolve('one.css'));
        assert.deepEqual(config.projects[1].expect.toHaveScreenshot.stylePath,[path.resolve('one.css'),path.resolve('two.css')]);`);
    execute();
});

test('Playwright resolves bare setup and teardown filenames from the checkout', t => {
    const {cwd, write, run, execute} = workspace(t);
    write('playwright.config.cjs', "module.exports={globalSetup:'setup.cjs',globalTeardown:['teardown.cjs']};");
    write('setup.cjs', "module.exports=async()=>require('node:fs').writeFileSync('calls','setup');");
    write('teardown.cjs', "module.exports=async()=>require('node:fs').appendFileSync('calls',' teardown');");
    write('one.spec.js', "require('playwright/test').test('one',()=>require('node:fs').appendFileSync('calls',' test'));");
    run("api.discoverSuite('playwright','selection')");
    execute();
    assert.equal(fs.readFileSync(path.join(cwd, 'calls'), 'utf8'), 'setup test teardown');
});

for (const scope of ['top-level', 'project']) test('Playwright starts ' + scope + ' web servers relative to the original configuration', t => {
    const {cwd, run, write, execute} = workspace(t);
    fs.mkdirSync(path.join(cwd, 'server'));
    const start = "console.log('ready'); setInterval(()=>{},1000);";
    write('start.cjs', start);
    write('server/second.cjs', start);
    write('playwright.config.cjs', `const server={command:'node start.cjs',wait:{stdout:/ready/},timeout:5000};
        const webServer=[server,{...server,command:'node second.cjs',cwd:'server'}];
        module.exports=${scope === 'project' ? "{projects:[{name:'a',webServer}]}" : '{webServer}'};`);
    write('server.spec.js', "require('playwright/test').test('ready', ()=>{});");
    run("api.discoverSuite('playwright','selection')");
    execute(['--output=artifacts', '--workers', '1']);
});

test('native exclusions survive explicit replacement and checkout metacharacters stay literal', t => {
    const {run, write} = workspace(t);
    for (const runner of ['cypress', 'playwright']) {
        const config = runner === 'cypress' ? "{e2e:{specPattern:'wrong.js',excludeSpecPattern:'omit.js'}}"
            : "{testMatch:'**/wrong.js',testIgnore:'**/omit.js'}";
        write(runner + '.config.cjs', 'module.exports=' + config);
        write('coverage.config.json', JSON.stringify({tests: {[runner]: ['*.js']}}));
        write('omit.js', 'throw Error()');
        write('one [a],{x}!.js', 'throw Error()');
        run(`api.discoverSuite('${runner}','${runner}')`);
        run(`const {specs}=api.selectedSuite('${runner}','${runner}');
            require('assert').deepStrictEqual(specs,['one [a],{x}!.js']);`);
        if (runner === 'cypress') {
            run(`process.env.CORE_PROJECT_ROOT=process.cwd(); process.env.CORE_SELECTION='cypress';
                const {e2e}=require(require('path').join(require('path').dirname(process.env.API),'cypress.config.cjs'));
                require('fs').writeFileSync('one a,x!.js','');
                require('assert').deepStrictEqual(require('globby').sync(e2e.specPattern),['one [a],{x}!.js']);
                require('fs').unlinkSync('one a,x!.js');`);
        }
        write('one [a],{x}!.js', 'different');
        assert.match(run(`api.selectedSuite('${runner}','${runner}')`, 1).stderr, /stale/);
    }
});

test('publication validates run identity, request, required command and collector totals together', () => {
    const {checkCollection} = require(api);
    const request = {run: 'current', mode: 'hit-only'};
    const command = {...request, commandId: '1'.repeat(32), tool: 'console'};
    const php = {run: 'current', requests: [request], commands: [command], collection: 'manifest', covered: 1, total: 2};
    const required = {cli: 'required', cliResults: {run: 'current', commands: 1}, commandTools: ['console']};
    const check = (change = {}, extra = required) => checkCollection({id: 'current'}, {...php, ...change},
        {total: {statements: {covered: 0, total: 0}}}, extra);
    check({commands: undefined}, {cli: 'unsupported'});
    check({}, required);
    for (const change of [{run: 'stale'}, {requests: []}, {requests: [{}]}, {covered: 3}, {covered: 0.1},
        {requests: [command]}, {requests: [{...request, run: 'stale'}]}]) assert.throws(() => check(change));
    assert.throws(() => check({commands: [{...command, mode: 'full'}]}), /native hit-only/);
    const full = {collection: 'full-discovery', requests: [{...request, mode: 'full'}], commands: [{...command, mode: 'full'}]};
    check(full);
    assert.throws(() => check({...full, commands: [command]}), /native full/);
    assert.throws(() => check({collection: 'other'}), /collection mode/);
    assert.throws(() => check({collection: undefined}), /collection mode/);
    assert.throws(() => check({...full, requests: [{mode: 'full'}]}));
    assert.throws(() => check({...full, commands: [{...command, mode: undefined}]}), /native full/);
    assert.throws(() => check({}, {...required, cliResults: {...required.cliResults, commands: 2}}), /CLI PHP/);
    assert.throws(() => check({}, {...required, totals: [{covered: NaN, total: 3}]}), /Invalid coverage totals/);
});

test('missing evidence cannot disable the declared CLI collector', () => {
    const {checkCollection} = require(api);
    const record = {commandId: '1'.repeat(32), run: 'current', tool: 'console', mode: 'full'};
    const required = {cli: 'required', commandTools: ['console']};
    const check = (options, commands) => checkCollection({id: 'current'},
        {run: 'current', collection: 'full-discovery', requests: [{run: 'current', mode:'full'}], commands, covered: 1, total: 1},
        {total: {statements: {covered: 0, total: 0}}}, options);
    const count = commands => ({...required, cliResults: {run: 'current', commands}});
    check(count(0), []);
    check(count(1), [record]);
    check({cli: 'unsupported'}, undefined);
    for (const policy of [undefined, {}, required, {cli: 'optional'}, {commands: undefined},
        {...required, cliResults: {run: 'stale', commands: 0}}]) assert.throws(() => check(policy, []), /CLI/);
    for (const n of [undefined, null, false, '0', -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
        assert.throws(() => check(count(n), []), /CLI command count/);
    for (const change of [{commandId: 'bad'}, {commandId: undefined}, {run: undefined}, {run: 'stale'}, {tool: 'unknown'},
        {tool: null}, {attempt: 'bad'}, {uri: '/'}])
        assert.throws(() => check(count(1), [{...record, ...change}]), /CLI/);
    for (const records of [null, undefined, {}, [record]]) assert.throws(() => check(count(0), records), /CLI/);
    assert.throws(() => check(count(2), [record, record]), /CLI/);
    assert.throws(() => check({cli: 'unsupported'}, [record]), /CLI/);
    assert.throws(() => check({...count(0), cli: 'unsupported'}, []), /CLI/);
});

test('collection requires an identified run and arrays of PHP evidence outside manifest mode', () => {
    const {checkCollection} = require(api);
    const check = (id, requests, commands = []) => checkCollection({id}, {run: id, collection: 'full-discovery', requests, commands, covered: 1, total: 1},
        {total: {statements: {covered: 1, total: 1}}}, {cli: 'required', cliResults: {run: id, commands: commands.length}});
    const request = {run: 'current', mode: 'full'};
    check('current', [request]);
    assert.throws(() => check('current', [{}]));
    for (const id of [undefined, null, '', '  ', 1]) assert.throws(() => check(id, [{...request, run: id}]));
    for (const records of ['x', {length: 1}, [null]]) {
        assert.throws(() => check('current', records));
        assert.throws(() => check('current', [request], records));
    }
});

test('suite publication checks the exit status against current-run failures, including failed CLI tests', () => {
    const {reportOutcome} = require(api);
    const run = {id: 'current'};
    const results = {run: run.id, totalTests: 1, totalPassed: 0, totalFailed: 1, totalSkipped: 0, totalPending: 0,
        tests: [{status: 'failed', title: 'some failure'}]};
    const outcome = (cli, id = run.id) => reportOutcome(run, 'cli', results, {run: id, cli});
    assert.equal(outcome(1).failed, 1);
    assert.throws(() => outcome(1, 'stale'), /another run/);
    for (const code of [undefined, '1', 0, -1, 0.1, 129, 130, 137, 143, 256]) assert.throws(() => outcome(code), /exit status/);
    for (const status of ['interrupted', 'timedout', 'unknown']) {
        results.status = status;
        assert.throws(() => outcome(1), /exit status/);
    }
    results.status = 'failed';
    results.tests[0].status = 'interrupted';
    assert.throws(() => outcome(1), /exit status/);
});

test('pinned result identity requires the reported Chrome name and exact version', () => {
    const {checkBrowserIdentity} = require(api);
    const pin = {name: 'chrome-for-testing', version: '100.0.0.1'};
    checkBrowserIdentity({browser: pin}, pin);
    checkBrowserIdentity({browser: {...pin, name: 'chrome'}}, pin);
    for (const browser of [undefined, {}, {...pin, name: 'chromium'}, {...pin, version: '100.0.0.2'}])
        assert.throws(() => checkBrowserIdentity({browser}, pin), /Chrome/);
    assert.throws(() => checkBrowserIdentity({browser: pin}, {}), /Chrome/);
});

test('result files use adapter rendering only after every output is valid', t => {
    const {cwd} = workspace(t);
    const {writeResultBadges} = require(api);
    const options = {runner: 'cypress', tests: {count: 1}, metrics: {lines: {percent: 25}},
        suiteBadge: tests => String(tests.count), badge: (type, percent) => type + percent};
    assert.throws(() => writeResultBadges({...options, metrics: {'../bad': {}}}, cwd), /Invalid badge/);
    assert.ok(!fs.existsSync(path.join(cwd, 'badges')));
    writeResultBadges(options, cwd);
    assert.equal(fs.readFileSync(path.join(cwd, 'badges/cypress.svg'), 'utf8'), '1');
    assert.equal(fs.readFileSync(path.join(cwd, 'badges/lines.svg'), 'utf8'), 'lines25');
});

test('Cypress module failures preserve native status without certifying partial output', t => {
    const {cwd, write, run} = workspace(t);
    write('cypress.config.cjs', "module.exports = { e2e: { specPattern: 'shop.cy.js' } };");
    write('shop.cy.js');
    run("api.discoverSuite('cypress','selection')");
    const output = path.join(cwd, 'cypress-results.json');
    const {suiteReport, unexpectedExits} = require('@magelens/core/coverage-command/v1/completion-contract');
    const result = suiteReport('current', 'cypress', ['failed'], 'shop.cy.js');
    result.runs = [{spec: {relative: 'shop.cy.js'}, tests: [{title: ['example'], state: 'failed'}]}];
    for (const exitCode of [1, ...unexpectedExits]) {
        for (const rejected of [false, true]) {
            run(`const load = name => name === 'cypress' ? {async run() {
                require('node:fs').writeFileSync('cypress-results.json', '{"nativeExitCode":1}');
                const raw = ${JSON.stringify({...result, nativeExitCode: exitCode})};
                if (${rejected}) throw Object.assign(Error('native failure'), {exitCode: raw.nativeExitCode});
                return raw;
            }} : {verifyInstalled() {}};
            api.runBrowser('cypress', {native:true, directory:'.', selection:'selection', load});`, exitCode);
            if (rejected) assert.equal(fs.existsSync(output), false);
            else assert.equal(JSON.parse(fs.readFileSync(output)).nativeExitCode, exitCode);
        }
    }
});
