// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const {Worker} = require('node:worker_threads');
const {readJson} = require('../../shared-coverage/lib/data.cjs');
const path = require('node:path');
const {sync: expandDirectories} = require('dir-glob');
const {braceExpand, makeRe} = require('micromatch');
const {sync: matchSpecs} = require('globby');
const {testOutcome} = require('../../browser-suite/v1/index.cjs');
const {readConfig, validateConfig, composerPackageRoots, vendorRoots, specPatterns, checkPattern, checkRunner} = require('./config.cjs');

const specExtensions = ['js', 'ts', 'jsx', 'tsx', 'cjs', 'cts', 'cjsx', 'ctsx', 'mjs', 'mts', 'mjsx', 'mtsx'];

class NoSpecsError extends Error {
    constructor(runner, searched) {
        const name = runner === 'cypress' ? 'Cypress' : 'Playwright';
        super('No ' + name + ' tests available. Searched: ' + searched.join(', '));
        this.exitCode = 3;
    }
}

function isCheckoutPath(file) {
    return typeof file === 'string' && file !== '.runtime' && !file.startsWith('.runtime/') && !/[\\:\x00-\x1f]/.test(file)
        && !file.split('/').some(part => !part || part === '.' || part === '..' || part === 'node_modules');
}

function checkPath(file) {
    if (!isCheckoutPath(file) || !specExtensions.some(extension => file.endsWith('.' + extension))) {
        throw new Error('Invalid browser spec path: ' + file);
    }
}

function checkTestDirectory(directory) {
    if (directory !== undefined && directory !== '.' && !isCheckoutPath(directory))
        throw new Error('Invalid Playwright test directory: ' + directory);
}

function checkedFile(root, file) {
    const relative = path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
    checkPath(relative);
    const absolute = path.join(root, relative);
    const stat = fs.lstatSync(absolute);
    if (stat.isSymbolicLink()) throw new Error('Symlinked browser spec: ' + relative);
    if (!stat.isFile() || fs.realpathSync(absolute) !== absolute) {
        throw new Error('Symlinked or invalid browser spec: ' + file);
    }
    return relative;
}

function expandSpecDirectories(patterns, cwd) {
    // Include only runnable files from directories, but exclude whole directories on negation.
    return patterns.flatMap(pattern => expandDirectories(pattern, {
        cwd, extensions: pattern.startsWith('!') ? undefined : specExtensions
    }));
}

// An adapter can supply runner configuration. Explicit tests in coverage config
// replace both the configured patterns and the combined checkout defaults.
function discoverSpecs(runner, {root = process.cwd(), config = {}, defaults, patterns, exclude = []} = {}) {
    const base = fs.realpathSync(root);
    let selected = specPatterns(runner, {config, defaults});
    if (patterns !== undefined && !config.tests?.[runner]) {
        selected = [].concat(patterns).map(pattern => {
            if (typeof pattern !== 'string') throw new Error('Expected a test pattern');
            const negative = pattern.startsWith('!');
            const glob = negative ? pattern.slice(1) : pattern;
            const relative = glob.startsWith(base + path.sep) ? glob.slice(base.length + 1) : glob;
            checkPattern(relative);
            return negative ? '!' + relative : relative;
        });
    }
    const ignore = [].concat(exclude);
    ignore.forEach(checkPattern);
    ignore.push('**/node_modules/**', '.runtime/**');
    // Globby 11 expands ignored directories relative to process.cwd(). Resolve
    // both ordered negations and exclusions against the selected checkout.
    const files = matchSpecs(expandSpecDirectories(selected, base), {
        cwd: base, ignore: expandDirectories(ignore, {cwd: base}), dot: runner === 'playwright',
        expandDirectories: false, followSymbolicLinks: false, onlyFiles: false})
        .filter(file => !fs.lstatSync(path.join(base, file)).isDirectory());
    const specs = [...new Set(files.map(file => checkedFile(base, file)))].sort();
    if (!specs.length) throw new NoSpecsError(runner, selected);
    return {schema: 1, runner, specs};
}

// Keep the original search paths available after directory and brace expansion.
const playwrightGlobs = new WeakMap();

// Playwright implicitly prefixes string globs with **/. Anchor patterns to
// the checkout so copies under fixture directories cannot join the suite.
function playwrightSpecMatch({root = process.cwd(), config, defaults} = {}) {
    const base = path.resolve(root);
    const prefix = (base + path.sep).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const patterns = specPatterns('playwright', {config, defaults});
    // Match fast-glob's brace expansion before compiling globs, including padded ranges.
    return patterns.flatMap(pattern => {
        // dir-glob stats its input. Keep link names literal for the native collector.
        const glob = hasLink(base, pattern) ? pattern : expandSpecDirectories([pattern], base)[0];
        return braceExpand(glob, {nodupes: true, keepEscaping: true}).map(expanded => {
            const expression = makeRe(expanded, {dot: true, posix: true});
            const matcher = new RegExp('^' + prefix + expression.source.slice(1));
            playwrightGlobs.set(matcher, pattern);
            return matcher;
        });
    });
}

// A configured testDir can itself point through a link. Check each component
// before Playwright starts its walk, including ancestors of missing directories.
function hasLink(base, relative) {
    let current = base;
    for (const part of relative.split('/')) {
        current = path.join(current, part);
        const stat = fs.lstatSync(current, {throwIfNoEntry: false});
        if (!stat) break;
        if (stat.isSymbolicLink()) return true;
    }
    return false;
}

function checkPlaywrightPath(base, relative) {
    checkTestDirectory(relative);
    if (hasLink(base, relative)) throw new Error('Symlinked Playwright path: ' + relative);
}

function collectPlaywrightFiles(runner, projects) {
    return new Promise((resolve, reject) => {
        const worker = new Worker(require.resolve('./playwright-files.cjs'), {workerData: {runner, projects}});
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', code => reject(new Error('Playwright discovery exited without a result: ' + code)));
    });
}

// Use the runner's file matcher without evaluating tests before fixtures exist.
async function playwrightSelection({root = process.cwd(), configFile = 'playwright.config.cjs', load = require, config: coverage = {}, exclude = [], snapshot = false} = {}) {
    const base = fs.realpathSync(root);
    const {configLoader, config: {defaultGrep}} = load('playwright/lib/common');
    const {projectUtils} = load('playwright/lib/runner');
    const relativeDir = directory => path.relative(base, directory).split(path.sep).join('/') || '.';
    const configPath = path.resolve(base, configFile);
    checkPlaywrightPath(base, relativeDir(configPath));
    // Resolve once using Playwright's filename precedence. A directory can
    // be physical even when the configuration file selected inside it is not.
    const location = configLoader.resolveConfigLocation(configPath);
    if (location.resolvedConfigFile) {
        const file = location.resolvedConfigFile;
        checkPlaywrightPath(base, relativeDir(file));
        if (!fs.lstatSync(file).isFile()) throw new Error('Invalid Playwright configuration: ' + file);
    }
    const config = await configLoader.loadConfig(location);
    const override = validateConfig(coverage).tests?.playwright && playwrightSpecMatch({root: base, config: coverage});
    const ignored = exclude.length ? playwrightSpecMatch({root: base, config: {tests: {playwright: exclude}}}) : [];
    // Include opt-in dependencies and teardowns, but keep configuration order for reporting.
    const active = projectUtils.buildProjectsClosure(projectUtils.filterProjects(config.projects));
    const projects = [], skippedProjects = [];
    const inputs = [], files = new Set(), required = new Set(), searched = new Set();
    for (const [index, project] of config.projects.entries()) {
        if (!active.has(project)) {
            skippedProjects.push(index);
            continue;
        }
        const {testDir, testIgnore, grep, grepInvert, name} = project.project;
        checkPlaywrightPath(base, relativeDir(testDir));
        const testMatch = override || project.project.testMatch;
        for (const matcher of [].concat(testMatch)) searched.add(playwrightGlobs.get(matcher) ?? String(matcher));
        inputs.push({respectGitIgnore: project.respectGitIgnore,
            project: {testDir, testMatch, testIgnore: [].concat(testIgnore || [], ignored)}});
        const members = [];
        const filtered = grep !== defaultGrep || !!grepInvert;
        const entry = {name, specs: members};
        if (snapshot) entry.testDir = relativeDir(project.project.testDir);
        if (filtered) {
            entry.filtered = true;
            // JSON alone loses RegExp sources and flags from the selection digest.
            if (grep !== defaultGrep) entry.grep = [].concat(grep).map(String);
            if (grepInvert) entry.grepInvert = [].concat(grepInvert).map(String);
        }
        projects.push(entry);
    }
    const inventories = await collectPlaywrightFiles((load.resolve ?? require.resolve)('playwright/lib/runner'), inputs);
    for (const [index, {specs: members, filtered}] of projects.entries()) {
        for (const file of inventories[index]) {
            const spec = checkedFile(base, file);
            members.push(spec);
            files.add(spec);
            if (!filtered) required.add(spec);
        }
        members.sort();
    }
    if (!files.size) throw new NoSpecsError('playwright', searched.size ? [...searched] : [configFile]);
    const specs = [...files].sort();
    const selection = {schema: 1, runner: 'playwright', specs};
    if (snapshot) {
        // Grep titles include root-relative paths and the global tags in order.
        selection.rootDir = relativeDir(config.config.rootDir);
        selection.tags = [...config.config.tags];
        selection.projects = projects;
        if (skippedProjects.length) selection.skippedProjects = skippedProjects;
    }
    // A project may filter a shared file even when the file union cannot shrink.
    if (required.size !== files.size || (snapshot && projects.some(project => project.filtered)))
        selection.grepSpecs = specs.filter(file => !required.has(file));
    return selection;
}

function checkSelection(selection, runner) {
    checkRunner(runner);
    if (selection?.schema !== 1 || selection.runner !== runner || !Array.isArray(selection.specs)
        || !selection.specs.length || new Set(selection.specs).size !== selection.specs.length) {
        throw new Error('Invalid browser spec selection');
    }
    selection.specs.forEach(checkPath);
    const {grepSpecs, tags} = selection;
    if (tags !== undefined && (runner !== 'playwright' || !Array.isArray(tags)
        || tags.some(tag => typeof tag !== 'string' || !tag.startsWith('@')))) {
        throw new Error('Invalid Playwright tags');
    }
    if (grepSpecs !== undefined && (runner !== 'playwright' || !Array.isArray(grepSpecs)
        || new Set(grepSpecs).size !== grepSpecs.length || grepSpecs.some(file => !selection.specs.includes(file)))) {
        throw new Error('Invalid Playwright grep selection');
    }
    if (selection.projects !== undefined) {
        const union = new Set();
        if (runner !== 'playwright' || !Array.isArray(selection.projects)) throw new Error('Invalid project selection');
        const {skippedProjects = []} = selection;
        if (!Array.isArray(skippedProjects) || skippedProjects.some((index, i) => !Number.isSafeInteger(index) ||
            index < 0 || index >= selection.projects.length + skippedProjects.length || (i && index <= skippedProjects[i - 1])))
            throw new Error('Invalid skipped Playwright projects');
        checkTestDirectory(selection.rootDir);
        for (const {name, specs, testDir, filtered, grep, grepInvert} of selection.projects) {
            checkTestDirectory(testDir);
            if (typeof name !== 'string' || !Array.isArray(specs) || new Set(specs).size !== specs.length ||
                (filtered !== undefined && typeof filtered !== 'boolean'))
                throw new Error('Invalid project selection');
            if (testDir && testDir !== '.' && specs.some(file => !file.startsWith(testDir + '/')))
                throw new Error('Playwright spec outside saved test directory');
            for (const patterns of [grep, grepInvert]) {
                if (patterns !== undefined && (!filtered || !Array.isArray(patterns) || patterns.some(re => typeof re !== 'string')))
                    throw new Error('Invalid Playwright project filters');
            }
            specs.forEach(file => union.add(file));
        }
        if (union.size !== selection.specs.length || selection.specs.some(file => !union.has(file)))
            throw new Error('Inconsistent project selection');
    }
    return selection;
}

function readSelection(file, runner) {
    if (!fs.lstatSync(file).isFile()) throw new Error('Expected a regular spec selection file');
    return checkSelection(readJson(file), runner);
}

function writeSelection(file, selection) {
    checkSelection(selection, selection.runner);
    fs.writeFileSync(file, JSON.stringify(selection), {flag: 'wx'});
}

// The command owns the process exit code. Keep library discovery side-effect free.
async function discoverForCommand(file, discover) {
    try {
        const selection = await discover();
        if (file !== undefined) writeSelection(file, selection);
    } catch (error) {
        if (!(error instanceof NoSpecsError)) throw error;
        console.log(error.message);
        process.exitCode = error.exitCode;
    }
}

function checkProjects(expected, actual, allowFiltering = false) {
    if (!Array.isArray(actual) || actual.length !== expected.length)
        throw new Error('Playwright project inventory changed');
    for (const [index, project] of expected.entries()) {
        const entry = actual[index];
        const remaining = new Set(project.specs);
        if (entry?.name !== project.name || !Array.isArray(entry.specs) ||
            entry.specs.some(file => !remaining.delete(file)) || (remaining.size && !(allowFiltering && project.filtered)))
            throw new Error('Playwright project inventory changed: ' + project.name);
    }
}

function expectedSpecs(selection, {root = process.cwd(), run, plan, report} = {}) {
    checkSelection(selection, selection.runner);
    const {runner, specs, grepSpecs} = selection;
    root = path.resolve(root);

    if (grepSpecs !== undefined) {
        // Only files selected exclusively by filtered projects may drop out.
        checkSelection(plan, runner);
        const discovered = new Set(specs), planned = new Set(plan.specs), filtered = new Set(grepSpecs);
        if (!run || plan.run !== run || plan.specs.some(file => !discovered.has(file))) throw new Error('Invalid Playwright plan');
        for (const file of specs) {
            if (planned.has(file)) continue;
            if (!filtered.has(file)) throw new Error('Missing unfiltered Playwright spec: ' + file);
            checkedFile(root, file);
        }
        if (selection.projects) checkProjects(selection.projects, plan.projects, true);
    }
    const expected = grepSpecs !== undefined ? plan : selection;
    if (selection.projects && report) {
        checkProjects(expected.projects, report.projects);
        const memberships = expected.projects.reduce((sum, project) => sum + project.specs.length, 0);
        if (report.totalTests < memberships) throw new Error('Playwright project counts exceed test results');
    }
    return expected.specs;
}

function selectionOutcome(selection, report, {root = process.cwd(), run, plan} = {}) {
    const {runner} = selection;
    if (runner !== report.runner) throw new Error('Unexpected browser runner');
    if (run !== undefined && report.run !== run) throw new Error('Unexpected browser run');
    const expected = expectedSpecs(selection, {root, run, plan, report});
    const absolute = file => typeof file === 'string' ? path.resolve(root, file) : file;
    const executed = report.specs?.map(spec => runner === 'cypress'
        ? {...spec, path: absolute(spec?.path)} : absolute(spec));
    return testOutcome({...report, specs: executed}, {expectedSpecs: expected.map(absolute)});
}

module.exports = {readConfig, validateConfig, composerPackageRoots, vendorRoots, specPatterns, checkRunner,
    discoverSpecs, playwrightSpecMatch, playwrightSelection,
    NoSpecsError, readSelection, writeSelection, discoverForCommand, expectedSpecs, selectionOutcome};

Object.assign(module.exports, require('./execution.cjs'), require('./prepare.cjs'), require('./cli.cjs'));
