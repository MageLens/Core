// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {parseArgs} = require('node:util');
const loadRunner = require('node:module').createRequire(path.resolve('package.json'));
const suite = require('../../browser-suite/v1/index.cjs');
const {readConfig, checkRunner, discoverSpecs, playwrightSelection, discoverForCommand, readSelection,
    writeSelection, expectedSpecs, selectionOutcome} = require('./index.cjs');

const configPath = runner => path.resolve(runner + '.config.cjs');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2));
const resultPath = (runner, directory = 'coverage') => path.join(directory, runner + '-results.json');
const planPath = (directory = 'coverage') => path.join(directory, 'playwright-selection.json');
const cypressExcludes = ['*.hot-update.js'];

function nativeSelection(runner, {config = readConfig(), exclude = [], load = require} = {}) {
    if (runner === 'playwright') return playwrightSelection({config, exclude, load, snapshot: true});
    if (runner !== 'cypress') throw new Error('Unknown browser runner: ' + runner);
    const {e2e = {}} = load(configPath(runner));
    return discoverSpecs(runner, {config, patterns: e2e.specPattern ?? 'cypress/e2e/**/*.cy.{js,jsx,ts,tsx}',
        exclude: [...exclude, ...[].concat(e2e.excludeSpecPattern ?? cypressExcludes)]});
}

// Bind the selection to its inputs. Rechecking these files never expands a glob
// or imports a test. Additional files cannot join the run.
function fingerprint(selection) {
    const {digest, ...data} = selection;
    const hash = createHash('sha256').update(JSON.stringify(data));
    const config = 'coverage.config.json';
    for (const file of [configPath(data.runner), ...(fs.existsSync(config) ? [config] : []), ...data.specs]) {
        const absolute = path.resolve(file);
        if (fs.realpathSync(absolute) !== absolute || !fs.statSync(absolute).isFile())
            throw new Error('Invalid or symlinked input: ' + file);
        hash.update(JSON.stringify(file)).update(createHash('sha256').update(fs.readFileSync(absolute)).digest());
    }
    return hash.digest('hex');
}

function discoverSuite(runner, file, options) {
    return discoverForCommand(file, async () => {
        const selection = await nativeSelection(runner, options);
        selection.id = randomUUID();
        selection.digest = fingerprint(selection);
        return selection;
    });
}

function selectedSuite(file, runner, id) {
    if (!file) throw new Error('Missing browser spec selection');
    const selection = readSelection(file, runner);
    if (!selection.id || (id && id !== selection.id) || (runner === 'playwright' && !selection.projects) || selection.digest !== fingerprint(selection))
        throw new Error('Invalid or stale browser spec selection');
    return selection;
}

function selectionOptions(selection, run, directory = 'coverage') {
    const plan = selection.grepSpecs ? readSelection(planPath(directory), 'playwright') : undefined;
    return {run, plan};
}

function reporter({annotation, publicationError, directory = 'coverage', runId} = {}) {
    return class CoverageReporter {
        run() { return runId ?? read(path.join(directory, 'run.json')).id; }
        onBegin(config, suite) {
            this.tests = suite.allTests();
            // Use project identity and configuration order, since names can repeat.
            // A selected project with no grep matches has no suite in Playwright.
            const files = new Map(suite.suites.map(project => [project.project(), project.suites.map(file =>
                path.relative(process.cwd(), file.location.file).split(path.sep).join('/'))]));
            this.projects = config.projects
                .filter(project => config.filteredProjects.includes(project) || files.has(project))
                .map(project => ({name: project.name, specs: [...new Set(files.get(project))].sort()}));
            if (process.env.CORE_FILTERED === '1') {
                const specs = [...new Set(this.projects.flatMap(project => project.specs))].sort();
                writeSelection(planPath(directory),
                    {schema: 1, runner: 'playwright', run: this.run(), specs, projects: this.projects});
            }
        }
        onEnd(result) {
            const tests = this.tests || [];
            const report = suite.playwrightResults(this.run(), result.status, tests, {annotation, useOutcome: true});
            report.projects = this.projects;
            report.message = publicationError?.(tests);
            if (report.message && report.status === 'passed') report.status = 'failed';
            write(resultPath('playwright', directory), report);
            if (report.message) {
                console.error(report.message);
                return {status: report.status};
            }
        }
    };
}

function requireRun(results, run) {
    if (!run || results.run !== run) throw new Error('Browser test results belong to a different coverage run');
}

function preparedSelection(file, run, results) {
    if (results) requireRun(results, run.id);
    const selection = selectedSuite(file, run.runner);
    if ((run.selectionId && run.selectionId !== selection.id) ||
        (run.selection && JSON.stringify(run.selection) !== JSON.stringify(selection)) ||
        (run.specs && JSON.stringify(run.specs) !== JSON.stringify(selection.specs))) {
        throw new Error('Test inventory changed during the run');
    }
    return selection;
}

function hasPreparedSelection(run) {
    return !!(run?.selectionId || run?.selection);
}

function recordedOutcome(file, run, results) {
    // Archived raw report inputs predate prepared selections. They cannot launch a runner.
    const selection = hasPreparedSelection(run) ? preparedSelection(file, run, results) : readSelection(file, run.runner);
    return selectionOutcome(selection, results, selectionOptions(selection, run.id));
}

function browserReport(run, directory) {
    const runner = run.runner ?? 'cypress';
    checkRunner(runner);
    return {runner, tests: read(resultPath(runner, directory))};
}

function checkCollection(run, php, js, {commands, totals = []} = {}) {
    const assert = require('node:assert/strict');
    const isRecordArray = records => Array.isArray(records) &&
        records.every(record => record && typeof record === 'object' && !Array.isArray(record));
    assert.ok(typeof run.id === 'string' && run.id.trim(), 'Missing coverage run identity');
    assert.equal(php.run, run.id);
    assert.ok(isRecordArray(php.requests) && php.requests.length > 0, 'No current-run PHP requests were collected');
    if (commands !== undefined)
        assert.ok(isRecordArray(php.commands) && php.commands.length === commands, 'Missing or extra current-run CLI PHP coverage');
    if (php.collection === 'manifest') {
        const records = commands === undefined ? php.requests : [...php.requests, ...php.commands];
        assert.ok(records.every(record => record.mode === 'hit-only'), 'Expected validated native hit-only exports');
    }
    for (const {covered, total} of [php, js.total.statements, ...totals]) {
        assert.ok(Number.isFinite(covered) && Number.isFinite(total) && covered >= 0 && covered <= total, 'Invalid coverage totals');
    }
}

// Adapters decide whether a report is publishable and how each SVG is rendered.
function writeResultBadges({runner, tests, metrics, suiteBadge, badge}, directory = 'coverage') {
    checkRunner(runner);
    const root = path.join(directory, 'badges');
    const files = new Map([[runner, suiteBadge(tests, runner)]]);
    for (const [type, metric] of Object.entries(metrics)) {
        if (!/^[a-z][a-z0-9_-]*$/.test(type) || files.has(type)) throw new Error('Invalid badge key');
        files.set(type, badge(type, metric.percent, metric.status));
    }
    fs.mkdirSync(root, {recursive: true});
    for (const [type, svg] of files) fs.writeFileSync(path.join(root, type + '.svg'), svg);
}

function checkResults(selection, results, run, policy, directory) {
    requireRun(results, run);
    const options = selectionOptions(selection, run, directory);
    const name = selection.runner === 'cypress' ? 'Cypress' : 'Playwright';
    if (results.runner !== selection.runner ||
        !suite.suitePassed(results, expectedSpecs(selection, {...options, report: results}), policy))
        throw new Error('The full ' + name + ' suite did not pass. Inspect ' + resultPath(selection.runner, directory));
}

// Playwright applies CLI filters before reporters see the configured grep plan.
// Only forward execution and artifact options that cannot select a smaller suite.
function checkPlaywrightArgs(args = []) {
    const flag = {type: 'boolean'}, value = {type: 'string'};
    try {
        parseArgs({args, options: {
            output: value, workers: {...value, short: 'j'}, retries: value, timeout: value, trace: value,
            'global-timeout': value, 'max-failures': value, headed: flag, quiet: flag,
            'fully-parallel': flag, 'fail-on-flaky-tests': flag, 'forbid-only': flag
        }});
    } catch (error) {
        throw new Error('Invalid Playwright argument for a saved suite: ' + error.message);
    }
}

function playwright(file, selection, {env, native, directory = 'coverage', args = [], load = loadRunner}) {
    const cli = load.resolve('@playwright/test/cli');
    const result = spawnSync(process.execPath, [cli, 'test', '--config', require.resolve('./playwright.config.cjs'), ...args], {
        stdio: 'inherit',
        env: {...process.env, ...env, CORE_SELECTION: path.resolve(file), CORE_SELECTION_ID: selection.id, CORE_FILTERED: selection.grepSpecs ? '1' : '0',
            CORE_NATIVE_RESULTS: native ? path.resolve(directory) : ''}
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('Playwright failed. Inspect ' + resultPath('playwright', directory));
}

async function executeSuite(runner, file, options = {}) {
    const {native, directory = 'coverage', policy, cypress = {}, run} = options;
    if (!native && !hasPreparedSelection(run)) throw new Error('Missing prepared selection');
    const selection = native ? selectedSuite(file, runner) : preparedSelection(file, {...run, runner});
    const id = native ? selection.id : run.id;
    if (!id || (run?.runner && run.runner !== runner))
        throw new Error('Unexpected browser run');
    if (runner === 'playwright') checkPlaywrightArgs(options.args);
    const output = resultPath(runner, directory);
    fs.rmSync(output, {force: true});
    if (runner === 'playwright') {
        if (selection.grepSpecs) fs.rmSync(planPath(directory), {force: true});
        playwright(file, selection, options);
    } else {
        loadRunner('@magelens/core/browser-runner/v1').verifyInstalled();
        process.env.CORE_PROJECT_ROOT = process.cwd();
        process.env.CORE_SELECTION_ID = selection.id;
        process.env.CORE_SELECTION = path.resolve(file);
        const results = await loadRunner('cypress').run({...cypress, configFile: require.resolve('./cypress.config.cjs'),
            browser: 'chrome-for-testing', headed: true});
        write(output, suite.cypressResults(id, results));
    }
    checkResults(selection, read(output), id, policy, directory);
}

async function run(runner, {argv = process.argv.slice(2), warmup, policy, env, runnerUi, load = loadRunner} = {}) {
    const run = runner === 'playwright' && argv.includes('--warmup') ? undefined : read('coverage/run.json');
    const projectFixtures = argv.includes('--warmup') || runner === 'cypress' ? read('coverage/project-fixtures.json') : undefined;
    const cypress = runnerUi ? {runnerUi: runnerUi(run)} : {};
    if (argv.includes('--warmup')) {
        const output = 'coverage/warmup-results.json';
        if (runner === 'playwright') {
            const report = await suite.warmupPlaywright({chromium: load('@playwright/test').chromium,
                baseURL: process.env.PLAYWRIGHT_BASE_URL || process.env.CYPRESS_BASE_URL, projectFixtures, ...warmup});
            write(output, {...report, ...warmup?.evidence?.()});
            return;
        }
        loadRunner('@magelens/core/browser-runner/v1').verifyInstalled();
        const specPattern = ['cypress/warmup/storefront.cy.js'];
        const options = suite.cypressWarmupOptions({projectFixtures, specPattern,
            supportFile: 'cypress/support/warmup.js', screenshotsFolder: 'coverage/warmup-screenshots'});
        const results = await loadRunner('cypress').run({...cypress, browser: 'chrome-for-testing', headed: true, ...options});
        const report = suite.cypressResults(run.id, results);
        write(output, report);
        if (!suite.suitePassed(report, specPattern)) throw new Error('Browser warm-up did not pass. Inspect ' + output);
        return;
    }
    const [option, file] = argv;
    if (option !== '--selection' || argv.length !== 2) throw new Error('Expected --selection FILE');
    cypress.expose = {warmup: false, coverageRun: run.id, projectFixtures};
    await executeSuite(runner, file, {run, policy, cypress, env, load});
}

function runBrowser(runner, options) {
    return run(runner, options).catch(error => {
        console.error(error);
        process.exitCode = 1;
    });
}

module.exports = {nativeSelection, selectedSuite, discoverSuite, executeSuite, runBrowser, reporter, selectionOptions,
    checkResults, checkCollection, browserReport, writeResultBadges, preparedSelection, recordedOutcome, cypressExcludes};
