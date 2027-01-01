// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {adapters, link, metric, page, render, renderDirectory, reportSchemaVersion, versionReportData} = require('@magelens/core/shared-coverage/v1');

const {directoryData} = require('@magelens/core/shared-coverage/v1/data');

test('embedded directory evidence requires a complete JSON script', () => {
    const tag = '<script type="application/json" id="coverage-data">';
    for (const body of ['', tag, tag + '{}', tag + '{</script>']) assert.throws(() => directoryData(body));
    assert.deepEqual(directoryData('<main>' + tag + '\n{"files":[]}\n</script></main>'), {files: []});
});

test('browser diagnostics and rendered reports use the same HTML escaping', () => {
    const {escapeHtml} = require('@magelens/core/shared-coverage/v1/format');
    assert.equal(escapeHtml, require('@magelens/core/shared-coverage/v1').escapeHtml);
    assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
});

test('Istanbul counters preserve distinct native metrics while combining mapped statement lines', () => {
    const loc = {start: {line: 2, column: 0}};
    const result = adapters.javascript({s: {0: 0, 1: 3, 2: 1}, statementMap: {0: loc, 1: loc},
        f: {0: 1}, b: {0: [0, 1]}});
    assert.deepEqual(result.metrics, {
        Statements: {covered: 2, total: 3}, Functions: {covered: 1, total: 1}, Branches: {covered: 1, total: 2}
    });
    assert.equal(result.unmapped, 1);
    assert.equal(adapters.lineState(result.lines.get(2)).state, 'partial');
});

test('implicit branch alternatives use the containing condition for their source location', () => {
    const loc = {start: {line: 2, column: 2}, end: {line: 2, column: 25}};
    const explicit = {start: {line: 4, column: 4}, end: {line: 4, column: 17}};
    const result = adapters.javascript({s: {}, statementMap: {}, f: {}, b: {0: [1, 0], 1: [0]}, branchMap: {
        0: {type: 'if', loc, locations: [explicit, {start: {}, end: {}}]},
        1: {type: 'if', locations: [{start: {}, end: {}}]}
    }});
    assert.deepEqual(result.counters.map(({line, column, hits}) => [line, column, hits]), [
        [4, 5, 1], [2, 3, 0], [undefined, null, 0]
    ]);
    assert.deepEqual(result.metrics.Branches, {covered: 1, total: 3});
});

test('embedded directory links use the configured relative path without changing standalone links', () => {
    const model = {files: [{href: 'view.html'}], directories: [], embeddedPrefix: 'sub/'};
    for (const [embedded, href] of [[true, 'sub/view.html'], [false, 'view.html']]) {
        const html = renderDirectory({...model, embedded});
        const data = directoryData(html);
        assert.equal(data.files[0].href, href);
        if (!embedded) assert.ok(html.includes('>⌂</span>'));
    }
});

test('both directory navigation links use the same default or custom overview URL', () => {
    const model = {directories: [], files: []};
    for (const [options, expected] of [[model, '../index.html#by-directory'],
        [{...model, overviewHref: '../report.html#by-test'}, '../report.html#by-test']]) {
        const html = renderDirectory(options);
        for (const id of ['report-back', 'report-overview']) {
            assert.ok(html.includes(`id="${id}" href="${expected}"`), id);
        }
        const data = directoryData(html);
        assert.equal(data.overviewHref, expected);
    }
});

test('templates without observations and unmeasured XML preserve their measurement limitations', () => {
    const result = adapters.template({instrumented: true, lineHits: {1: {hits: 0}}}, 0);
    assert.deepEqual(result.metrics.Lines, {covered: 0, total: 0});
    assert.match(result.warnings[0], /inventory only/);
    const xml = adapters.xml({covered: 1, total: 1, lines: {1: {state: 'covered', hits: 3}, 2: {state: 'unmeasured', hits: 0}},
        declarations: [{state: 'uncovered', startLine: 1, endLine: 2}]});
    assert.equal(xml.lines.get(1).state, 'partial');
    assert.equal(adapters.lineState(xml.lines.get(2)).hits, null);
    assert.equal(xml.unmeasured, 1);
});

test('shared reports escape source and labels and link to encoded paths', () => {
    const body = render('source', {columns: ['Hits'], lines: adapters.sourceLines('<script>\rsecond', number => ({
        state: number === 1 ? 'covered' : 'neutral', cells: [{text: number === 1 ? 3 : ''}]
    }))});
    const html = page({title: '<file>', style: '../report.css', breadcrumbs: [{href: '../index.html', label: 'Coverage'}], body});
    assert.match(html, /&lt;script&gt;/);
    assert.match(html, /<td class="code">second/);
    assert.match(html, /aria-current="page">&lt;file&gt;/);
    assert.equal(link('files/a/index.html', 'files/test #.html'), '../test%20%23.html');
    const table = render('table', {headings: [{label: 'Coverage', span: 3}], rows: [{cells: [{metric: metric(1, 2)}]}]});
    assert.match(table, /50\.00%/);
    assert.match(table, /data-level="warning"/);
    assert.match(table, /1 \/ 2/);
});

test('the v1 import stamps report data with the v1 schema version', () => {
    assert.equal(reportSchemaVersion, 1);
    const data = {directories: [], files: [], embedded: true};
    assert.deepEqual(versionReportData(data), {...data, schemaVersion: 1});
    assert.ok(!Object.hasOwn(data, 'schemaVersion'));
});

test('source counters preserve mapped positions, unmapped counters, name styles and empty tables', () => {
    const {renderCounters} = require('@magelens/core/shared-coverage/v1');
    const counters = [
        {kind: 'Function', label: '<start>', line: 9, column: 1, hits: 0},
        {kind: 'Statement', label: '1', line: 12, column: null, hits: 3},
        {kind: 'Branch', label: 'else', hits: 2}
    ];
    for (const options of [{}, {nameAsNote: true}, {details: false, location: 'Location', label: 'Counters'}]) {
        const html = renderCounters(counters, options);
        assert.match(html, /href="#L9">9:1<\/a>/);
        assert.match(html, /href="#L12">12<\/a>/);
        assert.match(html, /Unmapped/);
        assert.match(html, /&lt;start&gt;/);
        assert.equal(html.includes('<small>&lt;start&gt;</small>'), !!options.nameAsNote);
        assert.equal(html.includes('Executable units'), options.details !== false);
        assert.equal(html.includes('aria-label="Counters"'), options.details === false);
    }
    assert.equal(renderCounters([]), '');
    assert.match(renderCounters([], {details: false}), /<table/);
});

test('source pages preserve original lines, path links and explicit native rounding', () => {
    const {sourcePage, metricCell} = require('@magelens/core/shared-coverage/v1');
    const counts = {covered: 2, total: 3, pct: 66.66};
    assert.equal(metricCell(counts).metric.text, '66.67%');
    const lines = adapters.hitLines({1: 0, 3: 4});
    assert.deepEqual([...lines], [[1, {hits: 0}], [3, {hits: 4}]]);
    const view = sourcePage({file: 'x y/sub/name.js', metrics: {Lines: counts}, useReported: true,
        source: 'a\nb\nc', lines, overview: '../home', listing: 'list.html'});
    assert.equal(view.heading, 'name.js');
    assert.deepEqual(view.breadcrumbs.map(entry => entry.href), ['../home', 'list.html', 'list.html#x%20y', 'list.html#x%20y%2Fsub']);
    assert.match(view.body, /66\.66%/);
});

test('the evidence reader observes replacements and rejects malformed or missing records', t => {
    const {jsonReader} = require('@magelens/core/shared-coverage/v1/data');
    const {temporaryCheckout} = require('@magelens/core/coverage-command/v1/contract');
    const fs = require('node:fs');
    const directory = temporaryCheckout(t, 'records-');
    const read = jsonReader(directory);
    const file = 'run.json';
    assert.throws(() => read(file), {code: 'ENOENT'});
    for (const id of ['one', 'two']) {
        fs.writeFileSync(require('node:path').join(directory, file), JSON.stringify({id}));
        assert.equal(read(file).id, id);
    }
    fs.writeFileSync(require('node:path').join(directory, file), '{');
    assert.throws(() => read(file), SyntaxError);
});
