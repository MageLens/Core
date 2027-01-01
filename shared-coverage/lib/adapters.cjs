// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const coverageState = hits => hits > 0 ? 'covered' : 'uncovered';
const hasSourceLine = line => Number.isSafeInteger(line) && line > 0;

function sourceLines(source, stateForLine) {
    return source.split(/\r\n|\n|\r/).map((text, index) => {
        const number = index + 1;
        return {number, text, ...stateForLine(number)};
    });
}

function hitLines(counts) {
    return new Map(Object.entries(counts).map(([line, hits]) => [Number(line), {hits}]));
}

function countUnits(hits) {
    return {covered: hits.filter(hit => hit > 0).length, total: hits.length};
}

function javascript(data, summary) {
    const lines = new Map();
    const counters = [];
    const add = (kind, label, location, hits) => {
        const start = location?.start;
        counters.push({kind, label, line: start?.line, column: Number.isInteger(start?.column) ? start.column + 1 : null, hits});
        if (kind !== 'Statement' || !hasSourceLine(start?.line)) return;
        const line = lines.get(start.line) ?? {covered: 0, total: 0, hits: 0};
        line.covered += Number(hits > 0);
        line.total++;
        line.hits += hits;
        lines.set(start.line, line);
    };
    for (const [id, hits] of Object.entries(data.s)) add('Statement', id, data.statementMap[id], hits);
    for (const [id, hits] of Object.entries(data.f)) {
        const fn = data.fnMap?.[id];
        add('Function', fn?.name || id, fn?.loc, hits);
    }
    for (const [id, alternatives] of Object.entries(data.b)) {
        const branch = data.branchMap?.[id];
        const condition = hasSourceLine(branch?.loc?.start?.line) ? branch.loc : undefined;
        alternatives.forEach((hits, index) => {
            const location = branch?.locations?.[index];
            add('Branch alternative', branch?.type || id, hasSourceLine(location?.start?.line) ? location : condition, hits);
        });
    }
    const metrics = {
        Statements: countUnits(Object.values(data.s)),
        Functions: countUnits(Object.values(data.f)),
        Branches: countUnits(Object.values(data.b).flat())
    };
    if (summary?.lines) metrics.Lines = summary.lines;
    return {lines, metrics, counters, unmapped: counters.filter(item => item.kind === 'Statement' && !hasSourceLine(item.line)).length};
}

function template(entry, records, includeCounters = true) {
    const warnings = [entry.executionUnsupported, ...(entry.unsupportedDirectives || []), ...(entry.measurementLimitations || [])].filter(Boolean);
    const generated = (entry.scripts || []).flatMap(script => script.generated || []);
    for (const script of entry.scripts || []) {
        if (script.status === 'unsupported') warnings.push(script.reason || 'Unsupported inline script.');
    }
    for (const fragment of generated) {
        if (['unresolved', 'unobserved'].includes(fragment.status)) {
            warnings.push(fragment.reason || 'PHP-generated script without a static source map.');
        }
    }
    const measured = Boolean(entry.instrumented && records);
    if (!entry.instrumented) warnings.push('Template instrumentation is unavailable.');
    else if (!records) warnings.push('Template inventory only. No observation records were collected.');
    const lines = new Map(measured ? Object.entries(entry.lineHits || {}).map(([line, counts]) => [Number(line), counts]) : []);
    const counters = [];
    const metrics = {Lines: countUnits([...lines.values()].map(line => line.hits))};
    for (const [items, kind] of [['statements', 'Statement'], ['functions', 'Function'], ['branches', 'Branch alternative']]) {
        const entries = measured ? entry[items] || [] : [];
        const label = items[0].toUpperCase() + items.slice(1);
        metrics[label] = countUnits(entries.map(item => item.hits));
        if (includeCounters) counters.push(...entries.map(item => ({
            kind, label: item.binding || item.name || [item.type, item.implicit ? '(implicit alternative)' : ''].filter(Boolean).join(' ') || item.id,
            line: item.start?.line, column: Number.isInteger(item.start?.column) ? item.start.column + 1 : null, hits: item.hits
        })));
    }
    const presence = measured ? entry.status === 'observed' ? `Observed (${entry.observations})` : 'Unobserved' : 'Not measured';
    return {lines, metrics, counters, warnings, presence, generated};
}

function xml(file) {
    const partial = new Set();
    for (const item of file.declarations) {
        if (item.state !== 'uncovered') continue;
        for (let line = item.startLine; line <= (item.highlightEndLine ?? item.endLine); line++) {
            if (file.lines[line]?.state === 'covered') partial.add(line);
        }
    }
    const lines = new Map(Object.entries(file.lines).map(([number, line]) => [Number(number), {
        ...line, state: partial.has(Number(number)) ? 'partial' : line.state
    }]));
    const unmeasured = [...lines.values()].filter(line => line.state === 'unmeasured').length;
    return {lines, unmeasured, metrics: {Lines: {covered: file.covered, total: file.total}}};
}

function lineState(line) {
    if (!line) return {state: 'neutral'};
    const state = line.state ?? (line.hits > 0 && line.covered < (line.total ?? line.statements) ? 'partial' : coverageState(line.hits));
    return {...line, state, hits: ['neutral', 'unmeasured'].includes(state) ? null : line.hits};
}

function audit(audit, allowedRuleLink) {
    const findings = {
        headings: ['Severity', 'Finding', 'Response line'].map(label => ({label})),
        rows: audit.messages.map(message => ({
            heading: {label: message.severity},
            cells: [
                {text: message.message, selector: message.selector, ruleLink: allowedRuleLink(message.ruleUrl), rule: message.rule},
                {text: `${message.line}:${message.column}`}
            ]
        }))
    };
    return {...audit, stopped: audit.messages.some(message => message.rule === 'parser-error'),
        clean: !audit.notValidated && !findings.rows.length, findings: findings.rows.length ? findings : null};
}

module.exports = {javascript, template, xml, sourceLines, hitLines, lineState, countUnits, audit};
