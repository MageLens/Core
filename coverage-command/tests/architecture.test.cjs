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

for (const [moduleName, names] of [
    ['browser-suite/v1', ['suiteInterrupted', 'suiteCompleted']],
    ['shared-coverage/v1', ['versionReportData', 'link']],
    ['coverage-command/v1', ['viewerURL', 'checkRunner', 'browserReport']]
]) {
    const api = '@magelens/core/' + moduleName;
    for (const name of names) {
        const implementation = require(api)[name].toString();
        test(name + ' cannot be copied into an unrelated module, but can delegate', t => {
            const file = 'lib/moved.cjs';
            const root = adapter(t, file, 'const label = 7;\n' + implementation + '\nexports[1] = ' + name);
            assert.throws(() => checkArchitecture(root), /Shared computation in .*moved\.cjs/);
            fs.writeFileSync(path.join(root, file), 'exports.delegate = (...values) => require(' +
                JSON.stringify(api) + ').' + name + '(...values);');
            checkArchitecture(root);
        });
    }
}

const phpCollection = fs.readFileSync(path.resolve(__dirname, '../../php-coverage/v1/collection.php'), 'utf8');
const validId = phpCollection.match(/^function validId\([^]*?^\}/m)[0];
const phpDelegate = String.raw`<?php
use MageLens\Core\PhpCoverage\V1 as Evidence;
function accepts($value) { return Evidence\validId($value); }`;

test('a short PHP production helper cannot hide among other declarations', t => {
    const file = 'lib/moved.php';
    const root = adapter(t, file, '<?php namespace Extra; const FLAG = 2;\n' + validId + '\nclass Adapter {}');
    assert.throws(() => checkArchitecture(root), /Shared computation in .*moved\.php/);
    fs.writeFileSync(path.join(root, file), phpDelegate);
    checkArchitecture(root, adapter(t, 'lib/check.php', phpDelegate));
});

test('short PHP expressions survive method, parameter, closure and local variable changes', t => {
    const predicate = validId.match(/return (.+);/)[1].replaceAll('$id', '$token');
    const copies = [
        'class Gate { private static ' + validId.replace('validId', 'check').replaceAll('$id', '$value')
            .replace('return ', 'return /* changed */ ') + ' }',
        '$check = static fn($token) => ' + predicate + ';',
        '$check = function ($token) { $result = ' + predicate + '; return $result; };',
        'function record($label, $token) { logStep($label); return ' + predicate + '; }'
    ];
    for (const copy of copies)
        assert.throws(() => checkArchitecture(adapter(t, 'tests/helper.phtml', '<?php ' + copy)), /Shared computation/, copy);
});

test('a predicate in a native request guard cannot duplicate a standalone PHP matcher', t => {
    const check = '<?php if ($value !== null && !preg_match("~^[0-9a-f]{32}$~D", $value)) stop();';
    assert.throws(() => checkArchitecture(adapter(t, 'tools/request.inc', check)), /Shared computation/);
    checkArchitecture(adapter(t, 'tools/other.php', check.replace('{32}', '{64}')));
});

test('unrelated short PHP computations match across adapters, including generated files', t => {
    const first = adapter(t, 'src/report.php', '<?php function basis($line) { return round($line * 100, 2); }');
    const second = adapter(t, 'tools/create', "cat > tool <<'PHP'\n<?php $calc = fn($x) => round($x*100,2);\nPHP");
    assert.throws(() => checkArchitecture(first, second), /Shared computation/);
    const emit = adapter(t, 'tests/build.js', 'write(' + JSON.stringify(validId) + ');');
    assert.throws(() => checkArchitecture(emit), /Shared computation/);
});

test('generated PHP files cannot embed short Core functions in PHP strings or nowdocs', t => {
    const source = '<?php ' + validId;
    for (const literal of ["'" + source.replaceAll("'", "\\'") + "'", "<<<'SOURCE'\n" + source + "\nSOURCE"]) {
        const fixture = adapter(t, 'tools/build.php', "<?php file_put_contents('v.php', " + literal + ");");
        assert.throws(() => checkArchitecture(fixture), /Shared computation/);
    }
});

test('a PHP evidence reader with renamed arguments and local storage remains a copy', t => {
    const data = fs.readFileSync(path.resolve(__dirname, '../../php-coverage/v1/data.php'), 'utf8');
    const reader = data.match(/^function readJson\([^]*?^\}/m)[0].replace(/^function .+/, 'function load($file, $missing)')
        .replaceAll('$file', '$source').replaceAll('$json', '$record').replaceAll('$missing', '$error');
    const root = adapter(t, 'tools/build.php', '<?php namespace Example;\n' + reader);
    assert.throws(() => checkArchitecture(root), /Shared computation/);
    fs.writeFileSync(path.join(root, 'tools/build.php'), phpDelegate.replace('validId', 'readJson'));
    checkArchitecture(root);
});

test('PHP forwarding without arguments does not define a shell procedure', t => {
    const body = '<?php function localCheck() { return Evidence\\check(); }';
    checkArchitecture(adapter(t, 'a.php', body), adapter(t, 'b.php', body));
});

test('one PHP call with a fixed algorithm is a computation and a namespaced alias delegates', t => {
    const source = adapter(t, 'one.php', '<?php function fingerprint($data) { return hash("sha256", $data); }');
    const copy = adapter(t, 'two.php', "<?php $digest = fn ($bytes) => \\hash('sha256', $bytes);");
    assert.throws(() => checkArchitecture(source, copy), /Shared computation/);
    checkArchitecture(source, adapter(t, 'assets.php', '<?php array_map(fn ($image) => hash("sha256", $image), $images);'));
    const alias = '<?php function load($file) { return Evidence\\readJson($file, "missing"); }';
    checkArchitecture(adapter(t, 'x.php', alias), adapter(t, 'y.php', alias));
});

test('PHP guards inside longer bodies remain visible to the checker', t => {
    const source = adapter(t, 'src/guard.php', '<?php function validate(int $count): void { if ($count < 0) throw new RangeException(); }');
    const copy = adapter(t, 'tools/check.php', '<?php function check($x): void { prepare(); if ($x < 0) {throw new RangeException();} save(); }');
    assert.throws(() => checkArchitecture(source, copy), /Shared computation/);
});

test('short JSON evidence readers match independent of encoding and path arguments', t => {
    const {readJson} = require('@magelens/core/shared-coverage/v1/data');
    const copies = [
        readJson.toString(),
        'const read = input => JSON.parse(fs.readFileSync(input))',
        'const {readFileSync: load} = require("node:fs"); function read(file) { return JSON.parse(load(file, "utf-8")); }',
        'export const load = input => { const raw = fs.readFileSync(input); return JSON.parse(raw); }',
        'const read = input => JSON.parse(fs.readFileSync(input, {encoding: "utf8"}))',
        'exports.record = name => JSON.parse(fs.readFileSync(path.join(folder, name), "utf8"))',
    ];
    for (const copy of copies)
        assert.throws(() => checkArchitecture(adapter(t, 'tools/evidence.js', copy)), /Shared computation/, copy);
    for (const helper of ['readJson(file)', 'JSON.parse(file)', 'fs.readFileSync(file, "utf8")',
        'JSON.parse(fs.readFileSync("settings.json"))', 'JSON.parse(fs.readFileSync(file), revive)'])
        checkArchitecture(adapter(t, 'tools/setup.js', 'exports.read = file => ' + helper));
});

test('renamed and reformatted implementations in nested functions retain their identity', t => {
    const {viewerURL, browserReport, checkRunner} = require('@magelens/core/coverage-command/v1');
    const {suiteInterrupted} = require('@magelens/core/browser-suite/v1');
    const copies = [
        suiteInterrupted.toString().replace('function suiteInterrupted(report) {', 'const predicate = input => {')
            .replaceAll('report.', 'input.').replaceAll('test => test.', 'item => /* comment */ item.'),
        viewerURL.toString().replace('function viewerURL', 'function probe')
            .replaceAll('environment', 'context').replaceAll('defaultPort', 'fallback').replaceAll('port', 'endpoint'),
        browserReport.toString().replace('function browserReport(run, directory) {', 'const report = (job, dir) => {')
            .replaceAll('reportRunner(run)', 'reportRunner(job)').replaceAll('directory', 'dir')
            .replace('const runner =', 'let engine =')
            .replace('{runner,', '{runner: engine,').replace('resultPath(runner,', 'resultPath(engine,'),
        checkRunner.toString().replace('function checkRunner(runner) {', 'const validate = (runner) => {')
            .replace("throw new Error(", "{ throw new Error(").replace(');', '); }')
    ];
    for (const source of copies) {
        const root = adapter(t, 'tests/release/generator.cjs', 'function factory() {\n' + source + '\n}');
        assert.throws(() => checkArchitecture(root), /Shared computation/, source);
    }
});

test('a report-building return remains a computation in a longer adapter', t => {
    const {browserReport} = require('@magelens/core/coverage-command/v1');
    const source = browserReport.toString().replace('return {runner,', 'console.log(runner); return {runner,');
    assert.throws(() => checkArchitecture(adapter(t, 'tools/export.js', source)), /Shared computation/);
});

test('one API call with a rule is not pure delegation', t => {
    const a = adapter(t, 'one.js', 'export function valid(s) { return s.trim() !== ""; }');
    const b = adapter(t, 'two.js', "exports.ok = text => text.trim() !== '';");
    assert.throws(() => checkArchitecture(a, b), /Shared computation/);
});

test('a predicate on a parameter can encode policy in one literal argument', t => {
    const a = adapter(t, 'validate.js', "function supported(file) { return file.endsWith('.json'); }");
    const b = adapter(t, 'tools/build.test.cjs', 'exports.check = input => input.endsWith(".json")');
    assert.throws(() => checkArchitecture(a, b), /Shared computation/);
});

test('JavaScript forwarding functions without arguments are not shell procedures', t => {
    const a = adapter(t, 'task.js', 'function run(){ return core.launch(); }');
    const b = adapter(t, 'runner.js', 'function main(){ return core.launch(); }');
    checkArchitecture(a, b);
});

test('embedded source is scanned as data, including strings and fragments of other languages', t => {
    const {checkRunner} = require('@magelens/core/coverage-command/v1');
    for (const body of [
        'write(' + JSON.stringify(checkRunner.toString()) + ')',
        'cat > "$target" <<\'EOF\'\n' + checkRunner.toString() + '\nEOF',
        '<script>' + checkRunner.toString() + '</script>'
    ]) {
        assert.throws(() => checkArchitecture(adapter(t, 'generator', body)), /Shared computation/, body);
    }
});

test('equivalent shell helpers are rejected even with new local names and a different wrapper', t => {
    const a = adapter(t, 'bin/one', 'valid() { local path="$1"; [[ -f "$path" && ! -L "$path" ]]; }');
    const b = adapter(t, 'hooks.sh', 'echo initializing\nfunction check {\n local p="$1" # location\n [[ -f "$p" && ! -L "$p" ]]\n}');
    assert.throws(() => checkArchitecture(a, b), /Shared shell procedure/);
});

test('short rules also match inline callbacks and projections returned as objects', t => {
    const {suiteInterrupted} = require('@magelens/core/browser-suite/v1');
    const callback = suiteInterrupted.toString().replace('function suiteInterrupted(report)', 'report =>');
    assert.throws(() => checkArchitecture(adapter(t, 'tools/test.js', 'rows.some(' + callback + ')')), /Shared computation/);

    const a = adapter(t, 'lib/state.js', 'function pick(rec){return {ok: check(rec.id),total:rec.count}}');
    const b = adapter(t, 'nested/script.ts', 'const result = (item: Record) => ({ok: check(item.id), total: item.count});');
    assert.throws(() => checkArchitecture(a, b), /Shared computation/);
});

test('direct JavaScript bindings and declarative options can be identical', t => {
    const content = "const commands = require('@magelens/core/coverage-command/v1');\n" +
        "exports.load = (...args) => commands.browserReport(...args);\n" +
        "exports.options = {include: ['one', 'two']};";
    checkArchitecture(adapter(t, 'one.js', content), adapter(t, 'two.js', content));
});

test('a Docker build cannot reuse adjacent shell commands with short arguments', t => {
    const script = adapter(t, 'lib/setup.sh', 'composer install\nphp verify.php');
    const image = adapter(t, 'Dockerfile', 'FROM base\nRUN composer install && php verify.php');
    assert.throws(() => checkArchitecture(script, image), /Shared command sequence/);
});

test('JavaScript imports in two shell scripts are declarations, not build steps', t => {
    const imports = 'const assert = require("node:assert/strict");\nconst fs = require("node:fs");\n';
    const script = adapter(t, 'lib/check.sh', "node - <<'JS'\n" + imports + 'assert.ok(fs.existsSync("a"));\nJS');
    const tool = adapter(t, 'bin/verify.sh', "node - <<'END'\n" + imports + 'assert.ok(fs.existsSync("b"));\nEND');
    checkArchitecture(script, tool);
});

test('a copied validation step remains visible inside a larger function', t => {
    const {checkRunner} = require('@magelens/core/coverage-command/v1');
    const guard = checkRunner.toString().split('{').slice(1).join('{').split('}')[0];
    const source = 'function prepare(runner) { configure(runner); ' + guard + ' return initialize(runner); }';
    assert.throws(() => checkArchitecture(adapter(t, 'tools/prepare.cjs', source)), /Shared computation/);
});
