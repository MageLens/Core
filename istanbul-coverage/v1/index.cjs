// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {createCoverageMap} = require('istanbul-lib-coverage');

const {checkRequired, assetPath, validateScopeConfig} = require('./config.cjs');

const {digest} = require('./artifacts.cjs');

const schemaVersion = 1;

function sourcePath(file, sourceRoot = 'src') {
    return path.relative(sourceRoot, file.replaceAll('\\', '/')).replaceAll(path.sep, '/');
}

function createSourceScope(files, config, {sourceRoot = 'src', accept, exclude, reason, configuredFirst = false}) {
    return createScope(files.filter(accept).map(file => sourcePath(file, sourceRoot)), config, {
        sourceRoot,
        exclusion(file, configured) {
            if (configuredFirst && configured) return configured;
            return exclude(file) ? {path: file, reason} : configured;
        }
    });
}

function createScope(files, config, {sourceRoot, exclusion = (file, configured) => configured}) {
    const available = new Set(files);
    const {libraries, exclusions, requiredExecuted} = validateScopeConfig(config);
    for (const file of [...exclusions.keys(), ...libraries, ...requiredExecuted]) {
        if (!available.has(file)) throw new Error(`Configured JS asset is missing from the selected scope: ${file}`);
    }

    const included = [], excluded = [];
    for (const file of [...available].sort()) {
        const entry = exclusion(file, exclusions.get(file));
        if (entry) excluded.push(entry);
        else included.push({path: file, coveragePath: assetPath(sourceRoot, file), kind: 'standalone', group: libraries.has(file) ? 'libraries' : 'application'});
    }
    const includedPaths = new Set(included.map(entry => entry.path));
    for (const entry of excluded) {
        if (entry.replacement && !includedPaths.has(entry.replacement)) throw new Error(`Missing runtime replacement for ${entry.path}`);
    }
    for (const file of requiredExecuted) if (!includedPaths.has(file)) throw new Error(`Required runtime asset excluded: ${file}`);
    return {schemaVersion, metric: 'statements', included, excluded, requiredExecuted};
}

// Write only to disposable copies. Istanbul keys and source maps refer to
// the original absolute source paths even when the target tree is elsewhere.
function instrumentScope(scope, {createInstrumenter, targetRoot, sourceRoot = 'src', coverageGlobalScope = 'window',
    esModules, typescript = false, baselineFile = '.runtime/js-baseline.json'}) {
    const baseline = {};
    for (const entry of scope.included) {
        const original = assetPath(sourceRoot, entry.path);
        const target = assetPath(targetRoot, entry.path);
        if (entry.coveragePath !== original || fs.realpathSync(original) !== original ||
            target === original || fs.realpathSync(target) !== target || fs.statSync(target).nlink !== 1)
            throw new Error('Expected a separate JavaScript instrumentation copy: ' + entry.path);
        const instrumenter = createInstrumenter({compact: false, preserveComments: true,
            coverageGlobalScope, coverageGlobalScopeFunc: false, ...(esModules === undefined ? {} : {esModules}),
            ...(typescript ? {parserPlugins: /\.[cm]?ts$/.test(entry.path) ? ['typescript'] : []} : {})});
        const instrumented = instrumenter.instrumentSync(fs.readFileSync(original, 'utf8'), original);
        fs.writeFileSync(target, instrumented);
        baseline[original] = instrumenter.lastFileCoverage();
    }
    const bytes = JSON.stringify(baseline);
    const previous = fs.lstatSync(baselineFile, {throwIfNoEntry: false});
    if (previous && (!previous.isFile() || previous.nlink !== 1)) throw new Error('Expected a regular JavaScript baseline file');
    fs.writeFileSync(baselineFile, bytes);
    return digest(bytes);
}

// Playwright's out.json is a generated aggregate. An explicit (even empty)
// snapshot list restricts collection to the attempts accepted by the platform.
function* browserInputs(runner, {directory = '.nyc_output', snapshots} = {}) {
    const {readJson: read} = require('../../shared-coverage/lib/data.cjs');
    if (runner === 'cypress') {
        const file = path.join(directory, 'out.json');
        if (fs.existsSync(file)) yield read(file);
        return;
    }
    if (runner !== 'playwright') throw new Error('Unknown browser runner');
    if (!snapshots && !fs.existsSync(directory)) return;
    const isSnapshot = file => /^playwright-.*\.json$/.test(path.basename(file));
    const files = snapshots ?? fs.readdirSync(directory)
        .filter(isSnapshot).map(file => path.join(directory, file));
    const seen = new Set();
    for (const file of files) {
        if (typeof file !== 'string' || !isSnapshot(file)) throw new Error(`Invalid Playwright snapshot: ${file}`);
        const resolved = fs.realpathSync(file);
        if (!isSnapshot(resolved)) throw new Error(`Invalid Playwright snapshot: ${file}`);
        if (seen.has(resolved)) throw new Error(`Duplicate Playwright snapshot: ${file}`);
        seen.add(resolved);
        yield read(resolved);
    }
}

function isRecord(value) {
    if (value === null || typeof value !== 'object') return false;
    // Accept plain objects from other JavaScript realms and dictionaries without a prototype.
    const prototype = Object.getPrototypeOf(value);
    return prototype === null || Object.getPrototypeOf(prototype) === null;
}

// Istanbul treats falsy inputs as empty maps and filenames as empty file coverage.
// Check the raw data before either conversion can discard evidence.
function checkRawCoverage(raw, label) {
    if (!isRecord(raw)) throw new Error(`Invalid ${label}`);
    for (const [file, data] of Object.entries(raw)) {
        if (!isRecord(data) || typeof data.path !== 'string' || !data.path ||
            ![data.statementMap, data.fnMap, data.branchMap, data.s, data.f, data.b].every(isRecord) ||
            (data.bT !== undefined && !isRecord(data.bT))) {
            throw new Error(`Invalid ${label} file record: ${file}`);
        }
    }
}

function checkBaselineGroup(file, counts, map, branches = false) {
    const invalid = () => { throw new Error(`Invalid JavaScript baseline counters: ${file}`); };
    const zero = count => {
        if (count === undefined) invalid();
        if (count !== 0) throw new Error('JavaScript baseline contains non-zero counters');
    };
    for (const [id, count] of Object.entries(counts)) {
        if (branches) {
            if (!Array.isArray(count)) invalid();
            for (const hit of count) zero(hit);
            const locations = map[id]?.locations;
            if (!Array.isArray(locations) || count.length !== locations.length) invalid();
        } else {
            zero(count);
        }
        if (!Object.hasOwn(map, id)) invalid();
    }
    if (Object.keys(counts).length !== Object.keys(map).length) invalid();
}

function validPosition({line, column}) {
    return Number.isSafeInteger(line) && line > 0 && Number.isSafeInteger(column) && column >= 0;
}

function checkLocations(file, statementMap, fnMap, branchMap) {
    const invalid = () => { throw new Error(`Invalid JavaScript baseline location: ${file}`); };
    const check = (loc, implicitElse = false) => {
        if (!isRecord(loc) || !isRecord(loc.start) || !isRecord(loc.end)) invalid();
        const {start, end} = loc;
        if (implicitElse && start.line === undefined && start.column === undefined &&
            end.line === undefined && end.column === undefined) return;
        if (!validPosition(start) || !validPosition(end) || end.line < start.line ||
            (end.line === start.line && end.column < start.column)) invalid();
    };
    for (const loc of Object.values(statementMap)) check(loc);
    for (const fn of Object.values(fnMap)) {
        check(fn?.loc);
        check(fn.decl);
    }
    for (const branch of Object.values(branchMap)) {
        check(branch.loc);
        // An ignored 'if' can leave the implicit 'else' as the only path.
        for (const [index, loc] of branch.locations.entries()) {
            check(loc, branch.type === 'if' && index === branch.locations.length - 1);
        }
    }
}

function checkBaseline(baseline) {
    for (const file of baseline.files()) {
        const {path, s, f, b, bT, statementMap, fnMap, branchMap} = baseline.fileCoverageFor(file).data;
        if (path !== file) throw new Error(`JavaScript baseline path mismatch: ${file}`);
        checkBaselineGroup(file, s, statementMap);
        checkBaselineGroup(file, f, fnMap);
        checkBaselineGroup(file, b, branchMap, true);
        checkLocations(file, statementMap, fnMap, branchMap);
        if (bT !== undefined) {
            // Istanbul only tracks truthiness for logical expressions.
            const logical = Object.entries(branchMap).filter(([, branch]) => branch.type === 'binary-expr');
            checkBaselineGroup(file, bT, Object.fromEntries(logical), true);
        }
    }
}

// Implicit else locations can have undefined line and column properties in
// memory. Compare their JSON form when the original structures differ.
function sameMap(left, right) {
    if (isDeepStrictEqual(left, right)) return true;
    return isDeepStrictEqual(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)));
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
    checkRawCoverage(baseline, 'JavaScript baseline');
    const all = createCoverageMap(structuredClone(baseline));
    checkBaseline(all);
    all.filter(file => !isExcluded(file));
    const inventory = new Set(all.files());
    for (const input of inputs) {
        checkRawCoverage(input, 'browser JavaScript snapshot');
        const snapshot = createCoverageMap(input);
        for (const file of snapshot.files()) {
            if (isExcluded(file)) continue;
            if (!inventory.has(file)) throw new Error(`Browser coverage outside the discovered scope: ${file}`);
            const target = all.fileCoverageFor(file).data;
            const source = snapshot.fileCoverageFor(file).data;
            if (source.path !== file || !['statementMap', 'fnMap', 'branchMap'].every(key => sameMap(source[key], target[key]))) {
                throw new Error(`Browser JavaScript instrumentation is stale: ${file}`);
            }
            addCounters(file, target, source);
        }
    }
    adjust?.(all);
    return all;
}

function scopeEntries(scope, sourceRoot) {
    checkRequired(scope.requiredExecuted);
    if (!Array.isArray(scope.included)) throw new Error('Invalid JavaScript scope inventory');
    const entries = new Map(), paths = new Set();
    for (const entry of scope.included) {
        const {path: file, coveragePath, group} = entry;
        if (typeof file !== 'string' || typeof coveragePath !== 'string') throw new Error('Invalid JavaScript scope mapping');
        // A v1 scope can be read without passing the root again. Infer it once
        // from the first pair and require every source to resolve under it.
        if (sourceRoot === undefined) {
            sourceRoot = file.split('/').reduce(directory => path.dirname(directory), coveragePath);
        }
        if (coveragePath !== assetPath(sourceRoot, file) || paths.has(file) || entries.has(coveragePath)) {
            throw new Error(`Invalid JavaScript scope mapping: ${file}`);
        }
        if (!['application', 'libraries'].includes(group)) throw new Error(`Invalid JavaScript group: ${group}`);
        entries.set(coveragePath, entry);
        paths.add(file);
    }
    for (const file of scope.requiredExecuted) {
        if (!paths.has(file)) throw new Error(`Unknown JavaScript requiredExecuted asset: ${file}`);
    }
    return entries;
}

function mergeCoverage({runId, scope, sourceRoot, ...options}) {
    if (scope.schemaVersion !== schemaVersion) throw new Error('Unsupported JavaScript scope version');
    if (!runId || scope.run !== runId) throw new Error('JavaScript scope belongs to another run');
    const entries = scopeEntries(scope, sourceRoot);
    const all = mergeCounters(options);
    const inventory = new Set(all.files());
    for (const entry of entries.values()) {
        if (!inventory.has(entry.coveragePath)) throw new Error(`Missing JavaScript baseline: ${entry.path}`);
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

function artifactBytes(file, label) {
    const stat = fs.lstatSync(file, {throwIfNoEntry: false});
    if (!stat) return;
    if (!stat.isFile()) throw new Error(`Expected a regular ${label} file`);
    return fs.readFileSync(file);
}

function preparedJson(file, expected, label) {
    const bytes = artifactBytes(file, label);
    if (!bytes || digest(bytes) !== expected) throw new Error(`${label} changed during collection`);
    return JSON.parse(bytes);
}

// Consumers supply the installed Istanbul backends, exclusion rules and
// optional presentation hook. Preserve raw counters when replay is required.
function reportBrowser(run, {createContext, reports, sourceRoot = 'src', snapshots, exclusions, adjust,
    aggregate = true, html = false, render, unsupported = false}) {
    const scope = preparedJson('coverage/javascript-scope.json', run.javascriptScopeHash, 'JavaScript scope');
    const maps = mergeCoverage({
        runId: run.id, scope, sourceRoot, adjust, isExcluded: exclusions?.(scope),
        baseline: preparedJson('.runtime/js-baseline.json', run.javascriptBaselineHash, 'JavaScript baseline'),
        inputs: browserInputs(run.runner || 'cypress', {snapshots})
    });
    if (aggregate) {
        fs.mkdirSync('.nyc_output', {recursive: true});
        fs.writeFileSync('.nyc_output/out.json', JSON.stringify(maps.all));
    }
    const groups = {};
    for (const [group, coverageMap] of Object.entries(maps)) {
        const dir = group === 'all' ? 'coverage/js' : `coverage/js-${group}`;
        const context = createContext({dir, coverageMap, sourceFinder: file => fs.readFileSync(file, 'utf8')});
        const reporters = ['json', 'json-summary', ...(group === 'all' ? ['text-summary'] : [])];
        if (html) reporters.unshift('html');
        for (const reporter of reporters) reports.create(reporter).execute(context);
        groups[group] = coverageMap.getCoverageSummary().toJSON();
        render?.(dir, coverageMap, groups[group], group);
    }
    fs.writeFileSync('coverage/javascript-summary.json', JSON.stringify({run: run.id, metric: 'statements', groups,
        excluded: scope.excluded, ...(unsupported ? {unsupported: scope.unsupported || []} : {})}, null, 2));
    return groups;
}

module.exports = {sourcePath, createSourceScope, digest, instrumentScope, createScope, browserInputs, mergeCounters, mergeCoverage, artifactBytes, preparedJson, reportBrowser};
