// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createScope, browserInputs, digest, mergeCounters, mergeCoverage} = require('@magelens/core/istanbul-coverage/v1');

const sourceRoot = path.resolve('src');
const app = path.join(sourceRoot, 'app.js');
const library = path.join(sourceRoot, 'lib.js');
const loc = {start: {line: 1, column: 0}, end: {line: 1, column: 8}};
function counters(file, hits = 0) {
    return {path: file, statementMap: {0: loc}, fnMap: {0: {name: 'read', loc, decl: loc}},
        branchMap: {0: {type: 'if', loc, locations: [loc, loc]}},
        s: {0: hits}, f: {0: hits}, b: {0: [hits, 0]}};
}

function fixture() {
    const scope = createScope(['lib.js', 'app.js'], {libraries: ['lib.js'], requiredExecuted: ['app.js']}, {sourceRoot});
    return {runId: 'current', scope: {run: 'current', ...scope},
        baseline: {[app]: counters(app), [library]: counters(library)}, inputs: [{[app]: counters(app, 1)}]};
}

test('digest preserves exact bytes and hexadecimal SHA-256 across UTF-8 strings and buffers', () => {
    const source = 'café\r\n\0';
    assert.equal(digest(source), require('node:crypto').hash('sha256', source));
    assert.equal(digest(Buffer.from(source)), digest(source));
    const binary = Buffer.from([255, 0, 0x80]);
    assert.equal(digest(binary), require('node:crypto').hash('sha256', binary));
});

test('scope validates the selected inventory, exclusions, replacements and required assets', () => {
    const exclude = {path: 'app.js', reason: 'duplicate', replacement: 'lib.js'};
    const scope = config => createScope(['app.js', 'lib.js'], config, {sourceRoot});
    assert.deepEqual(scope({exclude: [exclude]}).excluded, [exclude]);
    assert.throws(() => scope({exclude: [exclude, exclude]}), /Invalid JS exclusion/);
    assert.throws(() => scope({exclude: [exclude], requiredExecuted: ['app.js']}), /Required runtime asset excluded/);
    assert.throws(() => scope({exclude: [{...exclude, replacement: 'other.js'}]}), /Missing runtime replacement/);
    assert.throws(() => scope({libraries: ['missing.js']}), /missing from the selected scope/);
    assert.throws(() => scope({metric: 'lines'}), /statements/);
    assert.throws(() => scope({inline: true}), /javascript.inline/);
});

test('each runner reads only its own inputs and retains the unvisited library', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'istanbul-inputs-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    for (const [file, hits] of [['out.json', 7], ['playwright-first.json', 1], ['playwright-second.json', 2], ['other.json', 9]]) {
        fs.writeFileSync(path.join(directory, file), JSON.stringify({[app]: counters(app, hits)}));
    }
    for (const [runner, snapshots, hits] of [
        ['cypress', undefined, 7], ['playwright', undefined, 3], ['playwright', [path.join(directory, 'playwright-second.json')], 2]
    ]) {
        const input = fixture();
        const maps = mergeCoverage({...input, inputs: browserInputs(runner, {directory, snapshots})});
        assert.deepEqual(maps.all.files(), [app, library]);
        assert.deepEqual(maps.application.files(), [app]);
        assert.deepEqual(maps.libraries.files(), [library]);
        assert.deepEqual(maps.all.fileCoverageFor(app).data, counters(app, hits));
        assert.deepEqual(maps.application.fileCoverageFor(app).data, counters(app, hits));
        assert.deepEqual(maps.libraries.fileCoverageFor(library).data, counters(library));
        assert.deepEqual(input.baseline[app], counters(app));
    }
    assert.deepEqual([...browserInputs('playwright', {directory, snapshots: []})], []);
    assert.throws(() => [...browserInputs('unknown')], /Unknown browser runner/);
});

test('explicit Playwright inputs reject aggregates, unrelated files and duplicate snapshots', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'istanbul-inputs-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    const snapshot = path.join(directory, 'playwright-first.json');
    const aggregate = path.join(directory, 'out.json');
    const other = path.join(directory, 'other.json');
    for (const file of [snapshot, aggregate, other]) fs.writeFileSync(file, JSON.stringify(fixture().inputs[0]));
    const read = snapshots => [...browserInputs('playwright', {directory, snapshots})];
    for (const file of [aggregate, other]) assert.throws(() => read([snapshot, file]), /Invalid Playwright snapshot/);
    for (const alias of [snapshot, path.relative('.', snapshot)]) {
        assert.throws(() => read([snapshot, alias]), /Duplicate Playwright snapshot/);
    }
    const link = path.join(directory, 'playwright-link.json');
    fs.symlinkSync(aggregate, link);
    assert.throws(() => read([link]), /Invalid Playwright snapshot/);
});

test('a malformed browser file cannot disappear behind a valid snapshot', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'istanbul-inputs-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    fs.writeFileSync(path.join(directory, 'playwright-first.json'), JSON.stringify(fixture().inputs[0]));
    for (const [runner, file] of [['cypress', 'out.json'], ['playwright', 'playwright-second.json']]) {
        fs.writeFileSync(path.join(directory, file), 'null');
        const input = fixture();
        input.scope.requiredExecuted = [];
        assert.throws(() => mergeCoverage({...input, inputs: browserInputs(runner, {directory})}),
            /Invalid browser JavaScript snapshot/);
    }
});

test('both mergers reject malformed raw maps, including snapshots after valid hits', () => {
    for (const merge of [mergeCounters, mergeCoverage]) {
        const input = fixture();
        for (const value of [null, undefined, false, 0, 1, '', [], new Map()]) {
            assert.throws(() => merge({...input, baseline: value, inputs: []}), /Invalid JavaScript baseline/);
            assert.throws(() => merge({...input, inputs: [...input.inputs, value]}), /Invalid browser JavaScript snapshot/);
        }
    }
});

test('a filename cannot stand in for the counters of an unvisited file', () => {
    for (const merge of [mergeCounters, mergeCoverage]) {
        const input = fixture();
        for (const record of [library, null, [], {}, {...counters(library), s: [0]}, {...counters(library), fnMap: []}]) {
            const baseline = {...input.baseline, [library]: record};
            assert.throws(() => merge({...input, baseline}), /Invalid JavaScript baseline/);
            assert.throws(() => merge({...input, inputs: [...input.inputs, {[library]: record}]}),
                /Invalid browser JavaScript snapshot/);
        }
    }
});

test('empty coverage objects are valid for empty scopes and documents without hits', () => {
    const scope = {...createScope([], {}, {sourceRoot}), run: 'empty'};
    const input = {scope, runId: 'empty', baseline: {}, inputs: [{}]};
    assert.deepEqual(mergeCoverage(input).all.files(), []);
    assert.deepEqual(mergeCounters(input).files(), []);
    const {baseline} = fixture();
    const map = mergeCounters({baseline, inputs: [{}, Object.create(null)]});
    assert.deepEqual(map.files(), [app, library]);
    assert.equal(map.getCoverageSummary().statements.covered, 0);
});

test('rejects a stale snapshot even when Istanbul would reconcile its locations with a valid one', () => {
    for (const change of [
        file => { file.statementMap[0].start.line++; },
        file => { file.fnMap[0].name = 'old'; },
        file => { file.branchMap[0].type = 'cond-expr'; },
        file => { file.path = library; }
    ]) {
        const input = fixture();
        const stale = structuredClone(input.inputs[0]);
        change(stale[app]);
        input.inputs.push(stale);
        assert.throws(() => mergeCoverage(input), /instrumentation is stale/);
    }
});

test('both inventories must agree after platform exclusions', () => {
    const input = fixture();
    const other = path.join(sourceRoot, 'other.js');
    input.inputs[0][other] = counters(other, 1);
    assert.throws(() => mergeCoverage(input), /outside the discovered scope/);
    input.baseline[other] = counters(other);
    assert.throws(() => mergeCoverage(input), /Missing JavaScript scope entry/);
    input.isExcluded = file => file === other;
    assert.deepEqual(mergeCoverage(input).all.files(), [app, library]);
    delete input.baseline[library];
    assert.throws(() => mergeCoverage(input), /Missing JavaScript baseline/);
});

test('the scope must belong to this run and use the supported schema', () => {
    const input = fixture();
    assert.throws(() => mergeCoverage({...input, runId: 'other'}), /another run/);
    input.scope.schemaVersion++;
    assert.throws(() => mergeCoverage(input), /scope version/);
});

test('requires a zero baseline, well-formed counters and a statement hit after skipped attempts are removed', () => {
    const input = fixture();
    for (const change of [file => file.s[0]++, file => file.f[0]++, file => file.b[0][1]++, file => { file.bT = {0: [1, 0]}; }]) {
        const baseline = structuredClone(input.baseline);
        change(baseline[library]);
        assert.throws(() => mergeCoverage({...input, baseline}), /non-zero counters/);
    }
    for (const change of [file => { file.s[0] = -1; }, file => { delete file.f[0]; }, file => file.b[0].pop()]) {
        const inputs = structuredClone(input.inputs);
        change(inputs[0][app]);
        assert.throws(() => mergeCoverage({...input, inputs}), /Invalid browser JavaScript counters/);
    }
    assert.throws(() => mergeCoverage({...input, inputs: []}), /did not execute/);
    const adjust = actual => { actual.fileCoverageFor(app).s[0]--; };
    assert.throws(() => mergeCoverage({...input, adjust}), /did not execute/);
});

test('ungrouped document snapshots keep distinct counters at the same location and reject unsafe sums', () => {
    const file = 'public/app.mjs';
    const data = (a, b) => ({...counters(file), statementMap: {0: loc, 1: loc}, s: {0: a, 1: b}});
    const merge = hits => mergeCounters({baseline: {[file]: data(0, 0)},
        inputs: [{[file]: data(1, 0)}, {[file]: data(hits, 2)}]});
    assert.deepEqual(merge(2).fileCoverageFor(file).s, {0: 3, 1: 2});
    assert.throws(() => merge(Number.MAX_SAFE_INTEGER), /Invalid browser JavaScript counters/);
});

test('required assets must be an explicit list of included source paths', () => {
    const input = fixture();
    input.inputs = [{[library]: counters(library, 1)}];
    assert.throws(() => mergeCoverage(input), /Required JavaScript asset did not execute/);
    delete input.scope.requiredExecuted;
    assert.throws(() => mergeCoverage(input), /requiredExecuted/);
    for (const requiredExecuted of [null, '', {}, [null], [''], ['other.js'], ['app.js', 'app.js']]) {
        input.scope.requiredExecuted = requiredExecuted;
        assert.throws(() => mergeCoverage(input), /requiredExecuted/);
    }
    input.scope.requiredExecuted = [];
    assert.equal(mergeCoverage(input).all.fileCoverageFor(app).s[0], 0);
});

test('coverage paths cannot be swapped, aliased or duplicated to credit another source', () => {
    for (const change of [
        ([a, b]) => { [a.coveragePath, b.coveragePath] = [b.coveragePath, a.coveragePath]; },
        ([a, b]) => { b.path = a.path; },
        ([a, b]) => { b.coveragePath = a.coveragePath; },
        entries => entries.push({...entries[0]}),
        ([a]) => { a.path = 'sub/../app.js'; },
        ([a]) => { a.path = a.coveragePath; }
    ]) {
        const input = fixture();
        input.inputs = [{[library]: counters(library, 1)}];
        change(input.scope.included);
        assert.throws(() => mergeCoverage(input), /JavaScript scope mapping/);
    }
});

test('a nested source must resolve under the same root as the rest of the inventory', () => {
    const root = path.resolve('other project');
    const scope = createScope(['a/app.js', 'b/app.js'], {requiredExecuted: ['a/app.js']}, {sourceRoot: root});
    const [a, b] = scope.included.map(entry => entry.coveragePath);
    const input = {scope: {...scope, run: 'nested'}, runId: 'nested',
        baseline: {[a]: counters(a), [b]: counters(b)}, inputs: [{[a]: counters(a, 1)}]};
    assert.deepEqual(mergeCoverage(input).all.files(), [a, b]);
    assert.throws(() => mergeCoverage({...input, sourceRoot}), /JavaScript scope mapping/);
    const moved = path.resolve('elsewhere', 'b/app.js');
    input.scope.included[1].coveragePath = moved;
    delete input.baseline[b];
    input.baseline[moved] = counters(moved);
    assert.throws(() => mergeCoverage(input), /JavaScript scope mapping/);
});

test('unvisited files require the exact mapped counter IDs and branch widths', () => {
    for (const key of ['s', 'f', 'b']) {
        for (const change of [
            counts => { delete counts[0]; },
            counts => { counts[1] = counts[0]; },
            counts => { counts[1] = counts[0]; delete counts[0]; }
        ]) {
            const input = fixture();
            change(input.baseline[library][key]);
            assert.throws(() => mergeCoverage(input), /Invalid JavaScript baseline/);
        }
    }
    for (const counts of [0, [0], [0, 0, 0], Array(2)]) {
        const input = fixture();
        input.baseline[library].b[0] = counts;
        assert.throws(() => mergeCounters(input), /Invalid JavaScript baseline/);
    }
});

test('invalid map locations fail even for unvisited files or identical snapshots', () => {
    for (const change of [
        file => { file.statementMap[0] = null; },
        file => { file.statementMap[0] = {}; },
        file => { file.statementMap[0] = {start: {}, end: {}}; },
        file => { file.statementMap[0].start.line = 0; },
        file => { file.statementMap[0].end.column = -1; },
        file => { file.statementMap[0].start.column = 9; },
        file => { file.fnMap[0].loc = {}; },
        file => { file.fnMap[0].decl = null; },
        file => { file.branchMap[0].loc = {}; },
        file => { file.branchMap[0].locations[0] = {start: {}, end: {}}; },
        file => { file.branchMap[0].locations[1] = {start: {}, end: loc.end}; },
        file => { file.branchMap[0].locations[1] = null; },
        file => { file.branchMap[0].type = 'binary-expr'; file.branchMap[0].locations[1] = {start: {}, end: {}}; }
    ]) {
        const input = fixture();
        input.baseline[library] = JSON.parse(JSON.stringify(input.baseline[library]));
        change(input.baseline[library]);
        assert.throws(() => mergeCounters(input), /Invalid JavaScript baseline location/);
        input.inputs.push({[library]: structuredClone(input.baseline[library])});
        assert.throws(() => mergeCoverage(input), /Invalid JavaScript baseline location/);
    }
});

test('optional truthiness counters match only binary expression branches', () => {
    const input = fixture();
    const file = input.baseline[library];
    file.branchMap[2] = {...file.branchMap[0], type: 'binary-expr'};
    file.b[2] = [0, 0];
    file.bT = {2: [0, 0]};
    assert.deepEqual(mergeCounters(input).fileCoverageFor(library).data.bT, file.bT);
    for (const counts of [{}, {0: [0, 0]}, {2: [0]}, {2: [0, 0], 3: [0, 0]}]) {
        file.bT = counts;
        assert.throws(() => mergeCounters(input), /Invalid JavaScript baseline/);
    }
});

test('implicit else locations match across JSON without hiding a changed coordinate', () => {
    const input = fixture();
    const position = {line: undefined, column: undefined};
    const branch = input.baseline[app].branchMap[0];
    branch.locations = [loc, {start: position, end: position}];
    const snapshot = JSON.parse(JSON.stringify(input.baseline[app]));
    snapshot.s[0] = 1;
    input.inputs = [{[app]: snapshot}];
    assert.equal(mergeCoverage(input).all.fileCoverageFor(app).s[0], 1);
    assert.ok(Object.hasOwn(branch.locations[1].start, 'line'));
    snapshot.branchMap[0].locations[1].start.line = 2;
    assert.throws(() => mergeCoverage(input), /instrumentation is stale/);
});

test('ignoring the if arm can leave only an implicit else', () => {
    const input = fixture();
    const file = input.baseline[library];
    file.branchMap[0].locations = [{start: {}, end: {}}];
    file.b[0] = [0];
    assert.equal(mergeCoverage(input).libraries.getCoverageSummary().branches.total, 1);
});

test('browser reporting binds both prepared files, retains inputs on request and renders each group', t => {
    const {reportBrowser} = require('@magelens/core/istanbul-coverage/v1');
    const previous = process.cwd();
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'evidence '));
    process.chdir(cwd);
    t.after(() => { process.chdir(previous); fs.rmSync(cwd, {force:true, recursive:true}); });
    for (const dir of ['.runtime', 'coverage', '.nyc_output']) fs.mkdirSync(dir);
    const {baseline, scope, inputs} = fixture();
    const write = (file, data) => {
        const bytes = JSON.stringify(data);
        fs.writeFileSync(file, bytes);
        return digest(bytes);
    };
    const run = {id: 'current', runner: 'cypress', javascriptScopeHash: write('coverage/javascript-scope.json',scope),
        javascriptBaselineHash: write('.runtime/js-baseline.json',baseline)};
    write('.nyc_output/out.json',inputs[0]);
    const pages = [];
    const publish = () => reportBrowser(run, {sourceRoot, aggregate:false, createContext: ({dir}) => dir,
        reports: {create: name => ({execute: dir => pages.push([dir,name])})}});
    assert.equal(publish().all.statements.total, 2);
    assert.deepEqual(pages.filter(([,name]) => name === 'text-summary'), [['coverage/js','text-summary']]);
    assert.deepEqual(JSON.parse(fs.readFileSync('.nyc_output/out.json')),inputs[0]);
    assert.equal(JSON.parse(fs.readFileSync('coverage/javascript-summary.json')).run,run.id);
    fs.appendFileSync('.runtime/js-baseline.json',' ');
    assert.throws(publish,/JavaScript baseline changed/);
    fs.unlinkSync('.runtime/js-baseline.json');
    fs.symlinkSync('../coverage/javascript-scope.json','.runtime/js-baseline.json');
    assert.throws(publish,/regular JavaScript baseline/);
});

test('source selection preserves configured and intrinsic exclusion priority and source-relative paths', () => {
    const {createSourceScope} = require('@magelens/core/istanbul-coverage/v1');
    const input = ['src/a.js', 'src\\lib\\helper.js', 'src/styles.css'];
    const config = {exclude: [{path: 'lib/helper.js', reason: 'bundled'}]};
    const policy = {accept: file => file.endsWith('.js'), exclude: file => file.startsWith('lib/'), reason: 'helper'};
    const selected = createSourceScope(input, config, policy);
    assert.deepEqual(selected.included.map(f => f.path), ['a.js']);
    assert.equal(selected.excluded[0].reason, 'helper');
    assert.equal(createSourceScope(input, config, {...policy, configuredFirst: true}).excluded[0].reason, 'bundled');
});
