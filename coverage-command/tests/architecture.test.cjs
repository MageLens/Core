// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.
const {test} = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {checkArchitecture} = require('../v1/contract.cjs');
const {digest} = require('@magelens/core/istanbul-coverage/v1');

function adapter(t, file, body) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anonymous adapter '));
    t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
    fs.mkdirSync(path.dirname(path.join(dir,file)),{recursive:true});
    fs.writeFileSync(path.join(dir,file),body);
    execFileSync('git',['init','-q'],{cwd:dir});
    execFileSync('git',['add','.'],{cwd:dir});
    return dir;
}

const parser = `load_dependencies() {
    local file=$1 number=0 line key value unique options
    while IFS= read -r line; do
        if [[ "$line" == "" ]]; then continue; fi
        number=$((number+1))
        key=$(printf "%s" "$line" | cut -d: -f1)
        value=$(printf "%s" "$line" | cut -d: -f2)
        if [[ "$unique" == *" $key "* ]]; then return 1; fi
        unique+=" $key "
        case "$key" in
            VERSION) echo from_one ;;
        esac
    done < "$file"
}`;
const graphics = `function renderBadge(type, value, color) {
    const icon = icons[type];
    if (!icon) throw new Error('unknown');
    const width = Math.max(19, icon.label.length * 5 + value.length * 9);
    const left = Math.round(width / 3);
    const right = width - left;
    const edge = Math.round(Math.max(8, right / 4));
    return '<svg>' + escape(icon.label) + rect(left,right,color) + text(value,edge) + '</svg>';
}
function next(value) { if (value) return from_one; }`;

for (const [file,code] of [['bin/dependencies',parser],['bin/badges.cjs',graphics]]) {
    test('partial control flow clones are rejected in ' + file, t => {
        const first = adapter(t,file,code);
        const second = adapter(t,file,code.replace(/VERSION\)[^]*/, 'VERSION|TAG) return 1 ;; esac; done; }').replace(/if \(value\) return from_one; }/, 'if (0 === value) throw new RangeError(); }').replaceAll('width','extent').replaceAll('number','position'));
        assert.throws(() => checkArchitecture(first,second),/Shared control flow/);
    });
}
test('renamed and generated fragments inside unrelated wrappers are checked pairwise', t => {
    const a=adapter(t,'bin/first.cjs',graphics);
    const b=adapter(t,'lib/other.cjs','module.exports = {};');
    const c=adapter(t,'vendor/output.build','function generated(){\n'+graphics.replaceAll('left','offset')+'\n}');
    assert.throws(() => checkArchitecture(a,b,c),/Shared control flow/);
    assert.throws(() => checkArchitecture(c,b,a),/Shared control flow/);
});

test('joint checks require three readable candidates, resolve the event SHA and inspect every pair', t => {
    const {joint} = require('../v1/joint.cjs');
    const summary = path.join(adapter(t,'test',''), 'summary');
    const candidates = ['org/one refs/pull/1/head', 'org/two refs/pull/2/head', 'org/three refs/heads/main'];
    const env = {CORE_REVISION: 'a'.repeat(40), TRIGGER_REVISION: 'b'.repeat(40),
        GITHUB_REPOSITORY: 'org/one', GITHUB_STEP_SUMMARY: summary, CANDIDATES: candidates.join('\n')};
    const checkout = (cwd, name, ref) => {
        fs.mkdirSync(path.join(cwd, 'bin'));
        fs.writeFileSync(path.join(cwd,'bin/run-coverage'), 'core_coverage_command ' + name);
        if (name === 'org/one') assert.equal(ref, env.TRIGGER_REVISION);
        execFileSync('git',['init','-q'],{cwd});
        execFileSync('git',['add','.'],{cwd});
        return name === 'org/one' ? env.TRIGGER_REVISION : 'c'.repeat(40);
    };
    joint(env, checkout);
    assert.equal(fs.readFileSync(summary, 'utf8').trim().split('\n').length, 4);
    assert.throws(() => joint({...env,CANDIDATES: candidates.slice(1).join('\n')},checkout), /three candidates/);
    assert.throws(() => joint({...env,CANDIDATES: candidates.concat().fill(candidates[0]).join('\n')},checkout), /Duplicate/);
    assert.throws(() => joint(env, () => { throw Error('unavailable'); }), /unavailable/);
    assert.throws(() => joint(env, () => '0'.repeat(40)), /equal/);
    assert.throws(() => joint(env, (cwd, name, ref) => {
        const sha = checkout(cwd, name, ref);
        if (name !== 'org/two') fs.appendFileSync(path.join(cwd,'bin/run-coverage'), '\n' + parser);
        return sha;
    }), /Shared control flow/);
});

test('partial copies of other Core modules fail through renames and inline comments', t => {
    const source = fs.readFileSync(path.resolve(__dirname, '../../dependency-config/v1/index.sh'), 'utf8');
    const fragment = source.slice(source.indexOf('core_read_dependencies()'),source.indexOf('core_select_package()'))
        .replaceAll('line','new_name').replaceAll('\n', '   # reformatted\n');
    assert.throws(() => checkArchitecture(adapter(t, 'generated/nested.bin', fragment)), /Shared control flow/);
});
test('pure imports and direct delegation contain no local implementation', t => {
    const body = "<?php\ndeclare(strict_types=1);\nrequire '/opt/tool.php';";
    checkArchitecture(adapter(t,'run.php',body),adapter(t,'bin/launch.php',body));
});

test('a workflow helper cannot hide a generated production copy in test infrastructure', t => {
    const first = adapter(t,'src/measure.cjs', graphics);
    const second = adapter(t, 'tests/release/produce.cjs', 'function build(){\n'+ graphics + '\n}');
    assert.throws(() => checkArchitecture(first,second),/Shared control flow/);
});

for (const [label, helper] of [
    ['different exports', digest.toString()],
    ['renamed parameter and expression body', 'const fingerprint = data => createHash("sha256") /* same */ .update(data).digest("hex")'],
    ['a returned temporary', 'function key(data) { const fp = createHash("sha256").update(data).digest("hex"); return fp; }'],
    ['generated wrapper', 'function wrap(){ return function inner(value){return crypto.createHash("sha256").update(value).digest("hex")} }']
]) {
    test('a short production implementation cannot hide behind ' + label, t => {
        const consumer = adapter(t, 'lib/checksum.cjs', helper + '\nmodule.exports = {};');
        assert.throws(() => checkArchitecture(consumer), /Shared computation in .*checksum\.cjs/);
    });
}

test('short branchless calculations are checked between adapters without matching direct calls', t => {
    const original = adapter(t, 'src/results.js', 'function percent(n, d) { return Math.floor(10000 * n / d) / 100; }');
    const copy = adapter(t, 'generated/report.mjs', 'export const metric = (covered, all) => Math.floor(10000*covered/all)/100');
    assert.throws(() => checkArchitecture(original, copy), /Shared computation in .*results\.js/);
    checkArchitecture(original, adapter(t, 'bin/first.js', 'function report(n, d) { return percent(n, d); }'),
        adapter(t, 'bin/second.js', 'const metric = (n, d) => percent(n, d)'));
});

test('Docker build steps cannot duplicate a shell installation procedure', t => {
    const install = 'composer install --no-dev --no-plugins --no-scripts --prefer-dist --no-interaction --no-progress';
    const verify = 'php /opt/tools/verify.php /opt/report/vendor/autoload.php';
    const script = adapter(t, 'tools/build.sh', '#!/bin/sh\nset -e\n' + install + '\n' + verify);
    const image = adapter(t, 'bin/runner.Dockerfile', 'FROM base\nRUN ' + install + ' \\\n    && ' + verify);
    assert.throws(() => checkArchitecture(script, image), /Shared command sequence in .*build\.sh/);
});

test('short side effects without a return statement cannot hide in generated helpers', t => {
    const source = adapter(t, 'build.cjs', 'function stage(source, file) { fs.copyFileSync(source, file); fs.chmodSync(file, 0o444); }');
    const copy = adapter(t, 'generated/build.inc', 'export const install = (input, out) => { fs.copyFileSync(input,out); /* mode */ fs.chmodSync(out,0o444) }');
    assert.throws(() => checkArchitecture(source, copy), /Shared computation in .*build\.cjs/);
});

test('expression helpers in generated files are inspected without executing them', t => {
    const file = adapter(t, 'generated/checksum.bin', 'const fp = data => (createHash("sha256").update(data).digest("hex"));');
    assert.throws(() => checkArchitecture(file), /Shared computation in .*checksum\.bin/);
});
