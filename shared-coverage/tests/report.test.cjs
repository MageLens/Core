// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {adapters, link, metric, page, render, renderDirectory, reportSchemaVersion, versionReportData} = require('@magelens/core/shared-coverage/v1');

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

test('both directory navigation links use the same default or custom overview URL', () => {
    const model = {directories: [], files: []};
    for (const [options, expected] of [[model, '../index.html#by-directory'],
        [{...model, overviewHref: '../report.html#by-test'}, '../report.html#by-test']]) {
        const html = renderDirectory(options);
        for (const id of ['report-back', 'report-overview']) {
            assert.ok(html.includes(`id="${id}" href="${expected}"`), id);
        }
        const data = JSON.parse(html.match(/<script type="application\/json" id="coverage-data">([^<]+)/)[1]);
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
