// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function scopeContract(createJavascriptScope, {unvisited, original, minified, excluded, example}) {
    test('duplicate build selection retains unloaded application features and records reasons', () => {
        const files = [unvisited, original, minified, excluded];
        const scope = createJavascriptScope(files.map(file => `src/${file}`), {
            libraries: [minified],
            exclude: [{path: original, replacement: minified, reason: 'Templates load the minified build.'}],
            requiredExecuted: [minified]
        });
        assert.deepEqual(scope.included.map(entry => [entry.path, entry.group]), [[unvisited, 'application'], [minified, 'libraries']]);
        assert.equal(scope.excluded.length, 2);
        assert.deepEqual(scope.excluded.map(entry => entry.path), [excluded, original].sort());
        assert.equal(scope.metric, 'statements');
        assert.equal(scope.inline, undefined);
        assert.ok(scope.included.every(entry => entry.path.endsWith('.js')));
    });

    test('scope mistakes fail explicitly instead of silently changing the denominator', () => {
        const files = [`src/${example}`];
        for (const config of [
            {libraries: ['missing.js']}, {requiredExecuted: ['missing.js']},
            {exclude: [{path: example}]},
            {exclude: [{path: example, replacement: 'missing.js', reason: 'duplicate'}]},
            {metric: 'lines'}, {inline: 'false'}
        ]) assert.throws(() => createJavascriptScope(files, config));
    });
}

const loadedSource = 'globalThis.probe = function(input) { if (input) return 1; return 0; }; probe(true);';

// Preserve Istanbul's distinct statement counts for a function declaration
// and an assigned expression. Exercise both true and false branches.
const branch = 'value ? 1 : 0';
const expression = `value => ${branch}`;
const declaration = `function choose(value) { return ${branch}; }`;
const branchSources = {
    browser: `window.run = ${expression};`,
    global: `globalThis.admin = ${expression};`,
    declaration,
    executed: declaration + ' choose(true);'
};

function writeGroupFixture(write, loaded, library) {
    write('src/' + library, `globalThis.lib = ${expression}; lib(false);`);
    write('coverage.config.json', JSON.stringify({javascript: {libraries: [library], requiredExecuted: [loaded]}}));
}

function browserInput(runner) {
    return runner === 'cypress' ? '.nyc_output/out.json' : '.nyc_output/playwright-example.json';
}

function checkRebuild(report, root = process.cwd()) {
    const file = path.join(root, 'coverage/js/coverage-final.json');
    report();
    const first = fs.readFileSync(file, 'utf8');
    report();
    assert.equal(fs.readFileSync(file, 'utf8'), first);
}

function checkGroups({loaded, unvisited, library, root = process.cwd()}) {
    const read = require('../../shared-coverage/lib/data.cjs').jsonReader(root);
    const {groups} = read('coverage/javascript-summary.json');
    for (const [group, inventory, expected] of [
        ['all', [loaded, unvisited, library], [[7, 9], [2, 3], [2, 4]]],
        ['application', [loaded, unvisited], [[4, 6], [1, 2], [1, 2]]],
        ['libraries', [library], [[3, 3], [1, 1], [1, 2]]]
    ]) {
        const dir = group === 'all' ? 'coverage/js' : 'coverage/js-' + group;
        const counters = read(dir + '/coverage-final.json');
        const {total, ...files} = read(dir + '/coverage-summary.json');
        const paths = inventory.map(file => path.resolve(root, 'src', file)).sort();
        assert.deepEqual(Object.keys(counters).sort(), paths);
        assert.deepEqual(Object.keys(files).sort(), paths);
        for (const [index, unit] of ['statements', 'functions', 'branches'].entries()) {
            assert.deepEqual([total[unit].covered, total[unit].total], expected[index], group + ' ' + unit);
            assert.deepEqual(groups[group][unit], total[unit]);
        }
    }
}

module.exports = {scopeContract, loadedSource, branchSources, writeGroupFixture, browserInput, checkRebuild, checkGroups};
