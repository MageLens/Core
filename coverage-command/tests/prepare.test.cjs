// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {prepareRun, viewerURL, pcovScopeIni} = require('@magelens/core/coverage-command/v1');
const {createScope, instrumentScope, preparedJson} = require('@magelens/core/istanbul-coverage/v1');

function workspace(t) {
    const cwd = process.cwd();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'prepared '));
    process.chdir(root);
    t.after(() => { process.chdir(cwd); fs.rmSync(root, {force: true, recursive: true}); });
    for (const dir of ['src', '.runtime/app', 'coverage', '.nyc_output', 'cypress/screenshots', 'cypress/videos']) {
        fs.mkdirSync(dir, {recursive: true});
        fs.writeFileSync(dir + '/old', 'previous');
    }
}

test('instrumentation preserves original bytes and uses checkout paths for the baseline', t => {
    workspace(t);
    const scope = createScope(['a.js', 'b.ts'], {}, {sourceRoot: 'src'});
    const options = [];
    function createInstrumenter(config) {
        options.push(config);
        let source;
        return {
            instrumentSync(text, file) { source = file; return 'instrumented ' + text; },
            lastFileCoverage() { return {path: source, s: {0: 0}}; }
        };
    }
    for (const {path: file} of scope.included) {
        fs.writeFileSync('src/' + file, file);
        fs.writeFileSync('.runtime/app/' + file, file);
    }
    const configure = {targetRoot: '.runtime/app', createInstrumenter};
    const hash = instrumentScope(scope, {...configure, typescript: true, esModules: true, coverageGlobalScope: 'globalThis'});
    const baseline = preparedJson('.runtime/js-baseline.json', hash, 'baseline');
    assert.deepEqual(options.map(x => x.parserPlugins), [[], ['typescript']]);
    for (const {path: file, coveragePath} of scope.included) {
        assert.equal(fs.readFileSync('src/' + file, 'utf8'), file);
        assert.equal(fs.readFileSync('.runtime/app/' + file, 'utf8'), 'instrumented ' + file);
        assert.deepEqual(baseline[coveragePath], {path: coveragePath, s: {0: 0}});
    }
    assert.throws(() => instrumentScope(scope, {...configure, targetRoot: 'src'}), /copy/);
    fs.rmSync('.runtime/app/a.js');
    fs.symlinkSync('../../src/a.js', '.runtime/app/a.js');
    assert.throws(() => instrumentScope(scope, configure), /copy/);
    assert.equal(fs.readFileSync('src/a.js', 'utf8'), 'a.js');
});

test('fresh runs bind the scope, retain declared mounts and create only requested collector paths', t => {
    workspace(t);
    const retain = ['coverage', '.nyc_output', 'cypress/screenshots'];
    const inodes = retain.map(dir => fs.statSync(dir).ino);
    const options = {runner: 'cypress', metadata: {project: 'fixture'}, scope: {included: []}, javascriptBaselineHash: 'a'.repeat(64)};
    const run = prepareRun({...options, retain, rawMode: 0o777, extraCollectors: ['pages']});
    assert.match(run.id, /^[a-f0-9]{32}$/);
    assert.equal(new Date(run.startedAt).toISOString(), run.startedAt);
    assert.equal(run.project, 'fixture');
    assert.deepEqual(JSON.parse(fs.readFileSync('coverage/run.json')), run);
    assert.deepEqual(preparedJson('coverage/javascript-scope.json', run.javascriptScopeHash, 'scope'), {run: run.id, included: []});
    assert.deepEqual(retain.map(dir => fs.statSync(dir).ino), inodes);
    for (const dir of retain) assert.ok(!fs.existsSync(dir + '/old'));
    for (const key of ['php', 'pages'])
        assert.equal(fs.statSync('coverage/raw/' + key + '/' + run.id).mode & 0o777, 0o777);
    const next = prepareRun(options);
    assert.notEqual(next.id, run.id);
    assert.ok(!fs.existsSync('coverage/raw/pages') && !fs.existsSync('coverage/raw/php/' + run.id));
    assert.ok(!fs.existsSync('.nyc_output') && !fs.existsSync('cypress/screenshots') && !fs.existsSync('cypress/videos'));
    for (const bad of [{runner: 'unknown'}, {scope: {run: 'stale'}}, {extraCollectors: ['../other']}, {javascriptBaselineHash: ''}])
        assert.throws(() => prepareRun({...options, ...bad}));
    assert.deepEqual(JSON.parse(fs.readFileSync('coverage/run.json')), next);
});

test('viewer URLs honor explicit ports and adapters without a viewer', () => {
    const env = {APPLICATION_DOMAIN: 'example.test'};
    assert.equal(viewerURL(env), undefined);
    assert.equal(viewerURL(env, 6080), 'https://example.test:6080/');
    env.CYPRESS_VIEW_PORT = '6079';
    assert.equal(viewerURL(env, 6080), 'https://example.test:6079/');
    env.RUNNER_VIEW_PORT = '6078';
    assert.equal(viewerURL(env), 'https://example.test:6078/');
});

test('PCOV scope escapes literal roots and fails closed on empty source lists', () => {
    const ini = pcovScopeIni(['code/x.y~z'], {exclude: 'tests?|node_modules', includeDirectory: true});
    assert.equal(ini, 'pcov.directory=/var/www/html\npcov.exclude="~^(?!(?:/var/www/html/code/x\\.y\\~z/))|/(?:tests?|node_modules)/~"\n');
    assert.equal(pcovScopeIni([], {exclude: 'Test'}), 'pcov.exclude="~^(?!(?:(?!)))|/(?:Test)/~"\n');
});
