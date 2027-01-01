// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.
const {test} = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {spawnSync, execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');

function fixture(t) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'pins and tools '));
    t.after(() => fs.rmSync(cwd, {force:true, recursive:true}));
    const run = (script, env = {}) => spawnSync('bash', ['-euc', 'source "$1"; ' + script, 'test',
        path.resolve(__dirname, '../v1/index.sh')], {cwd, encoding:'utf8', env:{...process.env, XDG_CACHE_HOME:cwd, ...env}});
    return {cwd, run};
}

test('dependency schema supports CRLF, inline comments and immutable versions without shell expansion', t => {
    const {cwd,run} = fixture(t);
    const script = 'core_read_dependencies pins --print-pins "version:LIB" "sha256:LIB_SHA256"; echo "$LIB"';
    const pins = 'LIB: "1.2.3" # current\r\nLIB_SHA256: \'' + 'a'.repeat(64) + '\'';
    const probe = content => {
        fs.writeFileSync(path.join(cwd,'pins'), content);
        return run(script,{LIB:'old'});
    };
    assert.equal(probe(pins).stdout,'LIB=1.2.3\n1.2.3\n');
    for (const extra of ['LIB: "2.0.0"','OTHER: "3.2.1"', 'LIB: "$(touch executed)"','\0#']) {
        const result = probe(pins + '\n' + extra);
        assert.equal(result.status,1);
        assert.equal(result.stdout,'');
    }
    for (const value of ['latest','0.1','../unsafe']) assert.equal(probe(pins.replace('1.2.3',value)).status,1);
    assert.equal(probe(pins.split('\n')[1]).status,1);
    assert.equal(fs.existsSync(path.join(cwd,'executed')),false);
});

test('one verified archive handles concurrent-safe caching, offline reuse and corrupt or failed downloads', t => {
    const {cwd,run} = fixture(t);
    fs.mkdirSync(path.join(cwd,'Core-1.0.0'));
    fs.writeFileSync(path.join(cwd,'Core-1.0.0/tool.sh'),'echo loaded\n');
    const data = execFileSync('tar',['czf','-','Core-1.0.0'],{cwd});
    const digest = createHash('sha512').update(data).digest('hex');
    fs.writeFileSync(path.join(cwd,'upstream'),data);
    const select = 'core_select_package 1.0.0 ' + digest + ' "" curl; ';
    const load = select + 'source_core tool.sh';
    const cache = path.join(cwd,'magelens/core');
    const archive = path.join(cache,digest + '.tar.gz');
    const download = 'curl() { cp upstream "${!#}"; }; ';
    const offline = 'curl() { return 7; }; ';
    for (const failure of [offline, download + 'openssl() { return 5; }; ', download + 'mv() { return 6; }; ']) {
        assert.notEqual(run(failure+load).status,0);
        assert.deepEqual(fs.readdirSync(cache),[]);
    }
    assert.equal(run(download+load).stdout,'loaded\n');
    assert.equal(run(offline+load).stdout,'loaded\n');
    fs.writeFileSync(archive,'bad');
    assert.notEqual(run(offline+load).status,0);
    assert.deepEqual(fs.readdirSync(cache),[]);
    for (const bad of ['1.0','latest','../']) assert.notEqual(run(select.replace('1.0.0',bad)).status,0);
    assert.notEqual(run(select.replace(digest,'a')).status,0);
    assert.notEqual(run(select.replace('""','main')).status,0);
});

test('npm and shell select identical immutable tag and candidate archives', () => {
    const {npmPins} = require('../v1/npm.cjs');
    const env = {CORE_VERSION:'1.2.3', CORE_SHA512:'df'.repeat(64)};
    const pins = npmPins(env, {tool:'2.0.1'});
    assert.ok(pins.url.endsWith('/refs/tags/v1.2.3'));
    assert.equal(pins.integrity,'sha512-' + Buffer.alloc(64,223).toString('base64'));
    assert.ok(npmPins({...env,CORE_REVISION:'f'.repeat(40)},{}).url.endsWith('/' + 'f'.repeat(40)));
    for (const bad of [{CORE_VERSION:'latest'},{CORE_SHA512:'0'},{CORE_REVISION:'main'}]) {
        assert.throws(() => npmPins({...env,...bad},{}));
    }
    assert.throws(() => npmPins(env,{tool:'*'}),/invalid configured version/);
});

test('host evidence tools resolve the verified package offline and clean up even on failure', t => {
    const {cwd, run} = fixture(t);
    const {seedHostTools} = require('@magelens/core/coverage-command/v1/contract');
    const {file, digest} = seedHostTools(cwd, '1.0.0');
    fs.writeFileSync(path.join(cwd, 'check.cjs'), `
        const {createCliSuite} = require('@magelens/core/coverage-command/v1/cli');
        const {readJson, jsonReader} = require('@magelens/core/shared-coverage/v1/data');
        const {digest} = require('@magelens/core/istanbul-coverage/v1/artifacts');
        const fs = require('node:fs'), assert = require('node:assert/strict');
        assert.deepEqual(createCliSuite().tests, []);
        assert.equal(digest('abc'), require('node:crypto').hash('sha256','abc'));
        const read = jsonReader('.');
        fs.writeFileSync('record', '1');
        assert.equal(read('record'), 1);
        fs.writeFileSync('record', '2');
        assert.equal(read('record'), 2);
        fs.writeFileSync('record', '{');
        assert.throws(() => readJson('record'), SyntaxError);
        fs.unlinkSync('record');
        assert.throws(() => read('record'), {code: 'ENOENT'});
        console.log(process.argv[2]);
        process.exitCode = Number(process.argv[3]);
    `);
    const temp = path.join(cwd, "tmp ' $unset [meta]");
    fs.mkdirSync(temp);
    const invoke = code => run('curl() { return 7; }; core_select_package 1.0.0 ' +
        digest + ' "" curl; core_host_node check.cjs "two words" ' + code, {TMPDIR: temp, NODE_PATH: ''});
    // Local packages take precedence over NODE_PATH. They must never shadow
    // the freshly verified implementation, even after changing revisions.
    const stale = path.join(cwd, 'node_modules/@magelens/core');
    fs.mkdirSync(stale, {recursive: true});
    fs.writeFileSync(path.join(stale, 'package.json'), JSON.stringify({exports: {'./*': './stale.cjs'}}));
    fs.writeFileSync(path.join(stale, 'stale.cjs'), 'throw Error("loaded stale host tools")');
    const initial = fs.readdirSync(cwd);
    for (const code of [0, 17]) {
        const result = invoke(code);
        assert.equal(result.status, code, result.stderr);
        assert.equal(result.stdout, 'two words\n');
        assert.deepEqual(fs.readdirSync(temp), []);
        assert.deepEqual(fs.readdirSync(cwd), initial);
    }
    fs.writeFileSync(file, 'invalid');
    assert.match(invoke(0).stderr, /checksum mismatch/);
    assert.notEqual(invoke(0).status, 0);
    assert.deepEqual(fs.readdirSync(cwd), initial);
});
