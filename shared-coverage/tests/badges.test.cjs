// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {createBadges, compactBadge, formatRatio} = require('@magelens/core/shared-coverage/v1');
const icons = {cypress: {label: 'Browser', text: 'B', color: '#555'},
    lines: {label: 'Lines & tags', text: '<T>', color: '#555'},
    php: {label: 'PHP', text: 'P', color: '#555'}, js: {label: 'JS', text: 'J', color: '#555'}};
const results = {totalPassed: 2, totalFailed: 0, totalSkipped: 1, totalPending: 0, totalTests: 3};

test('suite denominators, incomplete outcomes and unavailable percentages follow explicit policy', () => {
    const all = createBadges({icons, denominator: 'all'});
    const executed = createBadges({icons, denominator: 'executed', allowUnavailable: true});
    assert.match(all.suiteBadge(results), /66\.67% \(2\/3\) - Incomplete/);
    assert.match(executed.suiteBadge(results), /100% \(2\/2\) - Passed/);
    for (const badges of [all, executed]) {
        assert.match(badges.suiteBadge({...results, interrupted: true}), /Failed/);
        assert.match(badges.suiteBadge({...results, totalSkipped: 0, totalFailed: 1}), /66\.67% \(2\/3\) - Failed/);
        assert.throws(() => badges.suiteBadge({...results, totalPassed: 3}), /Invalid/);
        for (const value of [-1, 101, Infinity, NaN, '0', undefined]) assert.throws(() => badges.badge('lines', value));
        for (const [percent, color] of [[0, '#e05d44'], [50, '#a4a61d'], [80, '#4c1']])
            assert.ok(badges.badge('lines', percent).includes('fill="' + color + '"'));
    }
    assert.throws(() => all.badge('lines', null));
    assert.match(executed.badge('lines', null, 'inventory_only'), /N\/A \(inventory only\)/);
    const svg = all.badge('lines', 37.125);
    assert.match(svg, /width="111" height="28"/);
    assert.match(svg, /aria-label="Lines &amp; tags: 37\.13%"/);
    assert.match(svg, /&lt;T&gt;/);
    assert.throws(() => createBadges({icons, denominator: 'other'}));
});

test('icon paths alone enter the SVG and all metrics are checked before the first write', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'badge '));
    t.after(() => fs.rmSync(root, {force: true, recursive: true}));
    fs.writeFileSync(path.join(root, 'sample.svg'), '<svg><path d="M1 2"/><script>bad</script></svg>');
    const badges = createBadges({icons: {...icons, lines: {label: 'Count', file: 'sample', color: '#333'}},
        directory: root, denominator: 'all'});
    const svg = badges.badge('lines', 0);
    assert.ok(svg.includes('<path d="M1 2"/>') && !svg.includes('script'));
    const prepare = percent => badges.prepare({runner: 'cypress', tests: results, metrics: {lines: {percent}}});
    assert.throws(() => prepare(-1), /Invalid coverage/);
    const save = prepare(0);
    assert.deepEqual(fs.readdirSync(root), ['sample.svg']);
    save(root);
    assert.equal(fs.readFileSync(path.join(root, 'badges/lines.svg'), 'utf8'), svg);
    assert.deepEqual(badges.metrics({php: {percent: 2}, js: {total: {statements: {total: 0}}}}),
        {php: {label: 'PHP', percent: 2}, js: {label: 'JS', percent: 0}});
});

test('compact badges use unrounded ratios for color, preserve dimensions and escape labels', () => {
    const metric = {covered: 104, total: 148};
    assert.equal(formatRatio(metric), '70.27%');
    assert.equal(formatRatio({covered: 0, total: 0}, {allowEmpty: true}), 'N/A');
    const svg = compactBadge('PHP lines', metric);
    assert.match(svg, /width="149" height="20"/);
    assert.match(svg, /fill="#98580a"/);
    assert.match(compactBadge('A < B', {covered: 9, total: 10}), /A &lt; B 90\.00%/);
    assert.match(compactBadge('A', {covered: 9, total: 10}), /fill="#146c58"/);
    for (const value of [{covered: 0, total: 0}, {covered: 2, total: 1}, {covered: -1, total: 2}])
        assert.throws(() => compactBadge('X', value));
});

test('summary and badge order is explicit and the active marker survives publication errors', t => {
    const {publishSummary} = require('@magelens/core/shared-coverage/v1');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'publish '));
    t.after(() => fs.rmSync(root, {force:true, recursive:true}));
    for (const order of ['badges-first', 'summary-first']) {
        const directory = path.join(root, order);
        fs.mkdirSync(directory);
        const marker = path.join(directory, '.active-run');
        const summary = {run: 'abc', metrics: {}};
        fs.writeFileSync(marker, summary.run);
        const file = path.join(directory, 'summary.json');
        const saveBadges = () => assert.equal(fs.existsSync(file), order === 'summary-first');
        const after = () => {
            assert.deepEqual(JSON.parse(fs.readFileSync(file)), summary);
            assert.ok(fs.existsSync(marker));
            throw Error('publication error');
        };
        assert.throws(() => publishSummary({summary, directory, order, saveBadges, after}), /publication error/);
        assert.ok(fs.existsSync(marker));
        fs.unlinkSync(file);
        publishSummary({summary, directory, order, saveBadges, message:'verified'});
        assert.ok(!fs.existsSync(marker));
    }
});

test('standalone compact rendering needs no browser or command installation', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'report-only '));
    t.after(() => fs.rmSync(root, {force:true, recursive:true}));
    for (const dir of ['lib', 'templates']) fs.cpSync(path.resolve(__dirname, '..', dir), path.join(root,dir), {recursive:true});
    fs.mkdirSync(path.join(root, 'node_modules'));
    fs.cpSync(path.resolve(__dirname, '../../node_modules/mustache'), path.join(root, 'node_modules/mustache'), {recursive:true});
    const {compactBadge} = require(path.join(root, 'lib/index.cjs'));
    assert.match(compactBadge('Measured', {covered:1,total:2}),/50\.00%/);
});
