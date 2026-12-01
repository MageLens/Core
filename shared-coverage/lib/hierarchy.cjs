// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const path = require('node:path').posix;
const {lineState} = require('./adapters.cjs');

function combineLines(dimensions) {
    const byLine = new Map();
    for (const lines of dimensions) {
        for (const [number, evidence] of lines) {
            const line = byLine.get(number) ?? {hits: 0, states: new Set()};
            const {state, hits} = lineState(evidence);
            line.states.add(state);
            line.hits += hits ?? 0;
            byLine.set(number, line);
        }
    }
    return new Map([...byLine].map(([number, {hits, states}]) => {
        const covered = states.has('covered') || states.has('partial');
        const partial = states.has('partial') || covered && states.has('uncovered');
        const state = partial ? 'partial' : covered ? 'covered' : states.has('uncovered') ? 'uncovered'
            : states.has('unmeasured') ? 'unmeasured' : 'neutral';
        return [number, {hits, state}];
    }));
}

function lineTotals(lines) {
    let total = 0;
    let covered = 0;
    for (const evidence of lines.values()) {
        const {state} = lineState(evidence);
        if (state === 'neutral' || state === 'unmeasured') continue;
        total++;
        if (state === 'covered' || state === 'partial') covered++;
    }
    return {covered, total};
}

function directoryTotals(files) {
    const empty = name => ({path: name, covered: 0, total: 0, files: 0, partial: 0});
    const directories = new Map([['', empty('')]]);
    for (const file of files) {
        for (let parent = path.dirname(file.path);; parent = path.dirname(parent)) {
            const name = parent === '.' ? '' : parent;
            const entry = directories.get(name) ?? empty(name);
            entry.covered += file.covered;
            entry.total += file.total;
            entry.files++;
            entry.partial += Number(Boolean(file.partial ?? file.warnings?.length));
            directories.set(name, entry);
            if (!name) break;
        }
    }
    return directories;
}

module.exports = {combineLines, lineTotals, directoryTotals};
