// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {createCoverageMap} = require('istanbul-lib-coverage');

const schemaVersion = 1;

function createScope(files, config, {sourceRoot, exclusion = (file, configured) => configured}) {
    if (config.metric !== undefined && config.metric !== 'statements') throw new Error('JavaScript reporting uses statements so minified lines do not distort coverage');
    if (config.inline !== undefined) throw new Error('Remove javascript.inline: JavaScript coverage measures standalone files.');
    const available = new Set(files), exclusions = new Map();
    const libraries = new Set(config.libraries || []), requiredExecuted = config.requiredExecuted || [];
    for (const entry of config.exclude || []) {
        if (typeof entry.reason !== 'string' || !entry.reason.trim() || exclusions.has(entry.path)) throw new Error(`Invalid JS exclusion: ${entry.path}`);
        exclusions.set(entry.path, entry);
    }
    for (const file of [...exclusions.keys(), ...libraries, ...requiredExecuted]) {
        if (!available.has(file)) throw new Error(`Configured JS asset is missing from the selected scope: ${file}`);
    }

    const included = [], excluded = [];
    for (const file of [...available].sort()) {
        const entry = exclusion(file, exclusions.get(file));
        if (entry) excluded.push(entry);
        else included.push({path: file, coveragePath: path.resolve(sourceRoot, file), kind: 'standalone', group: libraries.has(file) ? 'libraries' : 'application'});
    }
    const includedPaths = new Set(included.map(entry => entry.path));
    for (const entry of excluded) {
        if (entry.replacement && !includedPaths.has(entry.replacement)) throw new Error(`Missing runtime replacement for ${entry.path}`);
    }
    for (const file of requiredExecuted) if (!includedPaths.has(file)) throw new Error(`Required runtime asset excluded: ${file}`);
    return {schemaVersion, metric: 'statements', included, excluded, requiredExecuted};
}

// Playwright's out.json is a generated aggregate. An explicit (even empty)
// snapshot list restricts collection to the attempts accepted by the platform.
function* browserInputs(runner, {directory = '.nyc_output', snapshots} = {}) {
    const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
    if (runner === 'cypress') {
        const file = path.join(directory, 'out.json');
        if (fs.existsSync(file)) yield read(file);
        return;
    }
    if (runner !== 'playwright') throw new Error('Unknown browser runner');
    if (!snapshots && !fs.existsSync(directory)) return;
    const files = snapshots ?? fs.readdirSync(directory)
        .filter(file => /^playwright-.*\.json$/.test(file)).map(file => path.join(directory, file));
    for (const file of files) yield read(file);
}

function checkBaseline(baseline) {
    const nonZero = count => count !== 0;
    for (const file of baseline.files()) {
        const {path, s, f, b, bT} = baseline.fileCoverageFor(file).data;
        if (path !== file) throw new Error(`JavaScript baseline path mismatch: ${file}`);
        if (Object.values(s).some(nonZero) || Object.values(f).some(nonZero) ||
            [b, bT ?? {}].some(branches => Object.values(branches).some(counts => counts.some(nonZero)))) {
            throw new Error('JavaScript baseline contains non-zero counters');
        }
    }
}

// Snapshot and baseline IDs have identical meanings once the maps match.
// Adding by ID keeps separate counters even if their source locations coincide.
function addCounters(file, target, source) {
    const invalid = () => { throw new Error(`Invalid browser JavaScript counters: ${file}`); };
    const add = (total, count) => {
        if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(total + count)) invalid();
        return total + count;
    };
    for (const type of ['s', 'f', 'b', 'bT']) {
        const totals = target[type] ?? {}, counts = source[type] ?? {};
        if (Object.keys(counts).length !== Object.keys(totals).length) invalid();
        for (const [id, total] of Object.entries(totals)) {
            const count = counts[id];
            if (Array.isArray(total)) {
                if (!Array.isArray(count) || count.length !== total.length) invalid();
                totals[id] = total.map((value, index) => add(value, count[index]));
            } else {
                totals[id] = add(total, count);
            }
        }
    }
}

function mergeCounters({baseline, inputs, isExcluded = () => false, adjust}) {
    const all = createCoverageMap(structuredClone(baseline));
    checkBaseline(all);
    all.filter(file => !isExcluded(file));
    const inventory = new Set(all.files());
    for (const input of inputs) {
        const snapshot = createCoverageMap(input);
        for (const file of snapshot.files()) {
            if (isExcluded(file)) continue;
            if (!inventory.has(file)) throw new Error(`Browser coverage outside the discovered scope: ${file}`);
            const target = all.fileCoverageFor(file).data;
            const source = snapshot.fileCoverageFor(file).data;
            for (const key of ['path', 'statementMap', 'fnMap', 'branchMap']) {
                if (!isDeepStrictEqual(source[key], target[key])) throw new Error(`Browser JavaScript instrumentation is stale: ${file}`);
            }
            addCounters(file, target, source);
        }
    }
    adjust?.(all);
    return all;
}

function mergeCoverage({runId, scope, ...options}) {
    if (scope.schemaVersion !== schemaVersion) throw new Error('Unsupported JavaScript scope version');
    if (!runId || scope.run !== runId) throw new Error('JavaScript scope belongs to another run');
    const all = mergeCounters(options);
    const entries = new Map(scope.included.map(entry => [entry.coveragePath, entry]));
    const inventory = new Set(all.files());
    for (const entry of scope.included) {
        if (!inventory.has(entry.coveragePath)) throw new Error(`Missing JavaScript baseline: ${entry.path}`);
        if (!['application', 'libraries'].includes(entry.group)) throw new Error(`Invalid JavaScript group: ${entry.group}`);
    }
    const maps = {all, application: createCoverageMap({}), libraries: createCoverageMap({})};
    const required = new Set(scope.requiredExecuted);
    for (const file of inventory) {
        const entry = entries.get(file);
        if (!entry) throw new Error(`Missing JavaScript scope entry: ${file}`);
        const data = all.fileCoverageFor(file).toJSON();
        if (Object.values(data.s).some(count => count > 0)) required.delete(entry.path);
        maps[entry.group].addFileCoverage(structuredClone(data));
    }
    if (required.size) throw new Error(`Required JavaScript asset did not execute: ${[...required][0]}`);
    return maps;
}

module.exports = {createScope, browserInputs, mergeCounters, mergeCoverage};
