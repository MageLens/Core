// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {combineLines, lineTotals, directoryTotals} = require('../lib/hierarchy.cjs');

test('combines overlapping collectors into one denominator, keeping mixed and unmeasured lines visible', () => {
    const lines = combineLines([
        new Map([[1, {hits: 1}], [2, {hits: 0}]]),
        new Map([[1, {hits: 0}], [3, {state: 'unmeasured'}]]),
        new Map([[1, {hits: 4}], [4, {hits: 2}]])
    ]);
    assert.deepEqual([...lines.values()], [{hits: 5, state: 'partial'}, {hits: 0, state: 'uncovered'},
        {hits: 0, state: 'unmeasured'}, {hits: 2, state: 'covered'}]);
    assert.deepEqual(lineTotals(lines), {covered: 2, total: 3});
});

test('directory totals weight descendant lines and retain paths for deep links', () => {
    const result = directoryTotals([{path: 'app/src/Controller.php', covered: 1, total: 2},
        {path: 'app/View.twig', covered: 90, total: 100, warnings: ['partial measurement']}]);
    assert.deepEqual(result.get('app/src'), {path: 'app/src', files: 1, covered: 1, total: 2, partial: 0});
    assert.deepEqual(result.get(''), {path: '', files: 2, covered: 91, total: 102, partial: 1});
});
