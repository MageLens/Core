// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createScope, browserInputs, mergeCounters, mergeCoverage} = require('@magelens/core/istanbul-coverage/v1');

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
