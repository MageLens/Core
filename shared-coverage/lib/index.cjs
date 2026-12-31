// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const Mustache = require('mustache');
const adapters = require('./adapters.cjs');
const hierarchy = require('./hierarchy.cjs');
const {reportSchemaVersion, versionReportData} = require('./data.cjs');

const template = name => fs.readFileSync(path.join(__dirname, '..', 'templates', name + '.mustache'), 'utf8');
const names = ['page', 'table', 'source', 'details', 'audit', 'overview', 'metric', 'directory'];
const templates = Object.fromEntries(names.map(name => [name, template(name)]));
const {escapeHtml, formatPercent} = require('./format.cjs');

const render = (name, data) => Mustache.render(templates[name], data, templates, {escape: escapeHtml});

function renderDirectory({embedded = false, overviewHref = '../index.html#by-directory', directories, files, guide, embeddedPrefix = '', homeIcon}) {
    if (embedded && embeddedPrefix) files = files.map(file => ({...file, href: embeddedPrefix + file.href}));
    const data = JSON.stringify(versionReportData({embedded, overviewHref, directories, files})).replaceAll('<', '\\u003c');
    const table = render('table', {label: 'Directory coverage', bodyId: 'entries',
        headings: [{label: 'Name', className: 'name'}, {label: 'Covered / eligible lines'}, {label: 'Coverage'}, {label: 'Measurement'}]});
    return render('directory', {data, embedded, overviewHref, table, homeIcon: homeIcon ?? '⌂', guide: guide?.length ? {paragraphs: guide} : null});
}

function renderSource(source, lines, notes = []) {
    return render('source', {columns: ['Hits'], notes, lines: adapters.sourceLines(source, number => {
        const {state, hits} = adapters.lineState(lines.get(number));
        return {state, cells: [{state, text: hits ?? ''}]};
    })});
}

function metric(covered, total, percent = total ? covered / total * 100 : null) {
    return {
        covered, total, percent,
        text: formatPercent(percent),
        level: percent === null ? '' : percent >= 90 ? 'success' : percent >= 50 ? 'warning' : 'danger'
    };
}

const metricHeading = label => ({label, span: 3});
const coverageHeadings = labels => [{label: 'Name', className: 'name'}, ...labels.map(metricHeading)];

function metricCell({covered, total, percent, pct}, {useReported = false} = {}) {
    // Native summaries may truncate percentages before serialization.
    return {metric: metric(covered, total, useReported && total ? percent ?? pct : undefined)};
}

function renderTotals(metrics, options) {
    return render('table', {headings: coverageHeadings(Object.keys(metrics)),
        rows: [{heading: {label: 'Total'}, cells: Object.values(metrics).map(value => metricCell(value, options))}]});
}

function sourceLocation({line, column}) {
    if (!line) return {text: 'Unmapped'};
    return {text: column == null ? line : line + ':' + column, href: '#L' + line};
}

function renderCounters(counters = [], {details = true, nameAsNote = false, location = 'Original location', label} = {}) {
    if (details && !counters.length) return '';
    const headings = [{label: 'Unit', className: nameAsNote ? 'name' : ''}];
    if (!nameAsNote) headings.push({label: 'Name'});
    headings.push({label: location}, {label: 'Hits'});
    const rows = counters.map(counter => {
        const heading = {label: counter.kind};
        const cells = [sourceLocation(counter), {text: counter.hits}];
        if (nameAsNote) heading.note = counter.label;
        else cells.unshift({text: counter.label});
        return {heading, cells};
    });
    const content = render('table', {label, headings, rows});
    return details ? render('details', {title: 'Executable units', content}) : content;
}

function sourcePage({file, source, lines, metrics, notes, details = '', listing = 'index.html',
    overview = '../index.html#by-directory', style = 'report.css', useReported = false}) {
    const parts = file.split('/');
    const breadcrumbs = [{label: 'Coverage report', href: overview}, {label: 'Project root', href: listing},
        ...parts.slice(0, -1).map((label, index) => ({
            label, href: listing + '#' + encodeURIComponent(parts.slice(0, index + 1).join('/'))
        }))];
    return {title: file, heading: parts.at(-1), breadcrumbs, style,
        body: renderTotals(metrics, {useReported}) + renderSource(source, lines, notes) + details};
}

function page({breadcrumbs = [], ...view}) {
    return render('page', {...view, breadcrumbs: breadcrumbs.length ? {items: [...breadcrumbs, {label: view.heading ?? view.title}]} : null});
}

// Stable URLs work on a local web server and when opening a copied report from disk.
const encodePath = source => source.split('/').map(encodeURIComponent).join('/');
function link(from, to) {
    return encodePath(path.posix.relative(path.posix.dirname(from), to));
}
function writePage(output, file, view) {
    const target = path.join(output, file);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    fs.writeFileSync(target, page({style: link(file, 'report.css'), ...view}));
}
function writeStyles(output) {
    fs.mkdirSync(output, {recursive: true});
    const assets = path.join(__dirname, '..', 'assets');
    const css = ['php-code-coverage.css', 'report.css'].map(file => fs.readFileSync(path.join(assets, file), 'utf8'));
    fs.writeFileSync(path.join(output, 'report.css'), css.join('\n'));
    fs.copyFileSync(path.join(assets, 'php-code-coverage.LICENSE'), path.join(output, 'php-code-coverage.LICENSE'));
}

function writeTreeScript(file) {
    fs.copyFileSync(path.join(__dirname, '..', 'assets', 'tree.js'), file);
}

module.exports = {...require('./badges.cjs'), adapters, hierarchy, encodePath, escapeHtml, link, metric, page, render, renderDirectory, renderSource,
    metricHeading, metricCell, coverageHeadings, renderTotals, sourceLocation, renderCounters, sourcePage,
    reportSchemaVersion, versionReportData, writePage, writeStyles, writeTreeScript};
