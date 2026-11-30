// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const Mustache = require('mustache');
const adapters = require('./adapters.cjs');
const {reportSchemaVersion, versionReportData} = require('./data.cjs');

const template = name => fs.readFileSync(path.join(__dirname, '..', 'templates', name + '.mustache'), 'utf8');
const names = ['page', 'table', 'source', 'details', 'audit', 'overview', 'metric'];
const templates = Object.fromEntries(names.map(name => [name, template(name)]));
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[character]);

const render = (name, data) => Mustache.render(templates[name], data, templates, {escape: escapeHtml});

function metric(covered, total, percent = total ? covered / total * 100 : null) {
    return {
        covered, total, percent,
        text: percent === null ? 'N/A' : percent.toFixed(2) + '%',
        level: percent === null ? '' : percent >= 90 ? 'success' : percent >= 50 ? 'warning' : 'danger'
    };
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

module.exports = {adapters, encodePath, escapeHtml, link, metric, page, render, reportSchemaVersion, versionReportData, writePage, writeStyles};
