// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {escapeHtml, formatPercent, formatRatio} = require('./format.cjs');

function checkKey(name) {
    if (!/^[a-z][a-z0-9_-]*$/.test(name)) throw new Error('Invalid badge key');
}

function renderBadge({icons, directory}, type, value, color) {
    const icon = icons[type];
    if (!Object.hasOwn(icons, type) || !icon) throw new Error('Unknown badge icon');
    if (icon.file) checkKey(icon.file);
    const source = icon.file ? fs.readFileSync(path.join(directory, `${icon.file}.svg`), 'utf8') : '';
    const drawing = icon.file ? source.match(/<path\s+d="[^"]+"\s*\/>/g)?.join('') :
        `<text x="0" y="19" font-family="sans-serif" font-size="14">${escapeHtml(icon.text)}</text>`;
    if (!drawing) throw new Error(`Missing SVG icon: ${type}`);
    const left = 40;
    const right = Math.ceil(value.length * 8.5) + 20;
    const width = left + right;
    const label = escapeHtml(`${icon.label}: ${value}`);
    // PhpStorm's SVG preview does not reliably resolve CSS font fallback lists.
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="28" viewBox="0 0 ${width} 28" role="img" aria-label="${label}"><title>${label}</title><defs><clipPath id="bounds"><rect width="${width}" height="28" rx="4"/></clipPath></defs><g clip-path="url(#bounds)"><rect width="${left}" height="28" fill="#555"/><rect x="${left}" width="${right}" height="28" fill="${color}"/></g><g transform="translate(10 4) scale(0.8333333333)" fill="${escapeHtml(icon.color)}" aria-hidden="true">${drawing}</g><text x="${left + right / 2}" y="19" fill="white" text-anchor="middle" font-family="sans-serif" font-size="14">${escapeHtml(value)}</text></svg>\n`;
}

function createBadges(options) {
    const {icons, denominator, allowUnavailable = false} = options;
    if (!['all', 'executed'].includes(denominator)) throw new Error('Invalid suite denominator');

    function badge(type, percent, status) {
        if (percent === null && !allowUnavailable) throw new Error('Invalid coverage percentage');
        const color = percent === null ? '#555' : percent >= 80 ? '#4c1' : percent >= 50 ? '#a4a61d' : '#e05d44';
        return renderBadge(options, type, formatPercent(percent, status), color);
    }

    function suiteBadge(results, runner = 'cypress') {
        const {testOutcome, executedTests} = require('../../browser-suite/v1/results.cjs');
        const outcome = testOutcome(results);
        const total = denominator === 'all' ? results.totalTests : executedTests(outcome);
        if (!total) throw new Error('Invalid suite result counts');
        const percent = Number((100 * outcome.passed / total).toFixed(2));
        const failed = outcome.status === 'failed';
        const passed = !failed && outcome.passed === total;
        const status = passed ? 'Passed' : failed ? 'Failed' : 'Incomplete';
        return renderBadge(options, runner, `${percent}% (${outcome.passed}/${total}) - ${status}`,
            passed ? '#4c1' : failed ? '#e05d44' : '#a4a61d');
    }

    function metrics(collectors) {
        return Object.fromEntries(Object.entries(collectors).map(([type, collector]) => {
            const metric = {label: icons[type].label};
            if (collector.status !== undefined) metric.status = collector.status;
            const statements = collector.total?.statements;
            metric.percent = statements ? (statements.total ? statements.pct : 0) : collector.percent;
            return [type, metric];
        }));
    }

    return {badge, suiteBadge, metrics, prepare: input => prepareResultBadges({...input, suiteBadge, badge})};
}

// Render the complete set before publication can touch an existing report.
function prepareResultBadges({runner, tests, metrics, suiteBadge, badge}) {
    require('../../coverage-command/v1/config.cjs').checkRunner(runner);
    const files = new Map([[runner, suiteBadge(tests, runner)]]);
    for (const [type, metric] of Object.entries(metrics)) {
        checkKey(type);
        if (files.has(type)) throw new Error('Invalid badge key');
        files.set(type, badge(type, metric.percent, metric.status));
    }
    return (directory = 'coverage') => {
        const root = path.join(directory, 'badges');
        fs.mkdirSync(root, {recursive: true});
        for (const [type, svg] of files) fs.writeFileSync(path.join(root, type + '.svg'), svg);
    };
}

function writeResultBadges(options, directory) {
    prepareResultBadges(options)(directory);
}

function compactBadge(label, metric) {
    const value = formatRatio(metric);
    const width = Math.max(82, 16 + 7 * label.length);
    const color = metric.covered / metric.total >= 0.9 ? '#146c58' : '#98580a';
    label = escapeHtml(label);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width + 67}" height="20" role="img" aria-label="${label} ${value}">
<rect width="${width + 67}" height="20" rx="3" fill="#334155"/><path fill="${color}" d="M${width} 0h64q3 0 3 3v14q0 3-3 3h-64z"/>
<g fill="white" text-anchor="middle" font-family="Verdana,sans-serif" font-size="11"><text x="${width / 2}" y="14">${label}</text><text x="${width + 33}" y="14">${value}</text></g></svg>\n`;
}

function writeCompactBadge(directory, name, label, metric) {
    checkKey(name);
    fs.writeFileSync(path.join(directory, name + '.svg'), compactBadge(label, metric));
}

// All prerequisites must have passed and every SVG must be ready in memory.
// Keep the active marker until the adapter has finished its own publication.
function publishSummary({summary, saveBadges, order, after, message, directory = 'coverage'}) {
    if (!['summary-first', 'badges-first'].includes(order)) throw new Error('Declare the publication order');
    const data = JSON.stringify(summary, null, 2);
    if (order === 'badges-first') saveBadges(directory);
    fs.writeFileSync(path.join(directory, 'summary.json'), data);
    if (order === 'summary-first') saveBadges(directory);
    after?.();
    fs.rmSync(path.join(directory, '.active-run'), {force: true});
    console.log(message);
    console.log(JSON.stringify(summary.metrics, null, 2));
}

module.exports = {publishSummary, createBadges, compactBadge, writeCompactBadge, writeResultBadges, formatPercent, formatRatio};
