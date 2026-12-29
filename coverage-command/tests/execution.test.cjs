// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const api = require.resolve('@magelens/core/coverage-command/v1');
const cli = path.resolve(path.dirname(require.resolve('playwright/package.json')), require('playwright/package.json').bin.playwright);

function workspace(t) {
    const cwd = fs.mkdtempSync(path.join(__dirname, 'suite [1] '));
    t.after(() => fs.rmSync(cwd, {force: true, recursive: true}));
    const write = (file, value = '') => fs.writeFileSync(path.join(cwd, file), value);
    function run(script, code = 0) {
        const result = spawnSync(process.execPath, ['-e', 'const api=require(process.env.API);' + script], {
            cwd, encoding: 'utf8', env: {...process.env, API: api, PLAYWRIGHT_JUNIT_OUTPUT_FILE: 'result.xml'}
        });
        assert.equal(result.status, code, result.stderr + result.stdout);
        return result;
    }
    function execute(args = [], code = 0) {
        return run(`api.executeSuite('playwright','selection',{native:true,directory:'.',
            args:${JSON.stringify(args)},load:{resolve:()=>${JSON.stringify(cli)}}})`, code);
    }
    return {cwd, write, run, execute};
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

test('Playwright requires every project even when the file inventory is unchanged', t => {
    const {run, write, execute} = workspace(t);
    write('playwright.config.cjs', "module.exports={workers:1,projects:[{name:'a'},{name:'b'}]}");
    write('shared.spec.js', "require('playwright/test').test('shared', ()=>{});");
    run("api.discoverSuite('playwright','selection')");
    assert.match(execute(['--project=a'], 1).stderr, /full Playwright suite|Playwright project/);
    execute();
});

test('filtered Playwright runs replace the previous plan in the results directory', t => {
    const {cwd, run, write, execute} = workspace(t);
    write('playwright.config.cjs', "module.exports={projects:[{name:'a',grep:/keep/},{name:'b',grep:/omit/}]}");
    write('shared.spec.js', "require('playwright/test').test('keep', ()=>{});");
    run("api.discoverSuite('playwright','selection')");
    execute();
    execute();
    const plan = JSON.parse(fs.readFileSync(path.join(cwd, 'playwright-selection.json'), 'utf8'));
    assert.deepEqual(plan.projects, [{name: 'a', specs: ['shared.spec.js']}, {name: 'b', specs: []}]);
    assert.match(execute(['--project=a'], 1).stderr, /Playwright project/);
});

test('Playwright starts web servers relative to the original configuration', t => {
    const {cwd, run, write, execute} = workspace(t);
    fs.mkdirSync(path.join(cwd, 'server'));
    const start = "console.log('ready'); setInterval(()=>{},1000);";
    write('start.cjs', start);
    write('server/second.cjs', start);
    write('playwright.config.cjs', `const server={command:'node start.cjs',wait:{stdout:/ready/},timeout:5000};
        module.exports={webServer:[server,{...server,command:'node second.cjs',cwd:'server'}]};`);
    write('server.spec.js', "require('playwright/test').test('ready', ()=>{});");
    run("api.discoverSuite('playwright','selection')");
    execute();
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

test('structural checks catch a renamed partial implementation', () => {
    const {windows} = require('@magelens/core/coverage-command/v1/contract');
    const code = fs.readFileSync(path.join(path.dirname(api), 'execution.cjs'), 'utf8');
    const altered = code.slice(code.indexOf('function fingerprint'), code.indexOf('function discoverSuite'))
        .replaceAll('hash', 'sum').replaceAll('selection', 'inventory').replace(/\s+/g, ' ');
    const original = windows(code);
    assert.ok([...windows(altered)].some(key => original.has(key)));
});

test('publication validates run identity, request, optional command and collector totals together', () => {
    const {checkCollection} = require(api);
    const request = {mode: 'hit-only'};
    const php = {run: 'current', requests: [request], commands: [request], collection: 'manifest', covered: 1, total: 2};
    const check = (change = {}, extra = {}) => checkCollection({id: 'current'}, {...php, ...change},
        {total: {statements: {covered: 0, total: 0}}}, extra);
    check({commands: undefined});
    check({}, {commands: 1});
    for (const change of [{run: 'stale'}, {requests: []}, {requests: [{}]}, {covered: 3}]) assert.throws(() => check(change));
    assert.throws(() => check({commands: [{}]}, {commands: 1}), /native hit-only/);
    assert.throws(() => check({}, {commands: 2}), /CLI PHP/);
    assert.throws(() => check({}, {totals: [{covered: NaN, total: 3}]}), /Invalid coverage totals/);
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
