// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {writeResultBadges} = require('../../shared-coverage/lib/badges.cjs');
const {checkTotals} = require('../../shared-coverage/lib/format.cjs');
const path = require('node:path');
const {createHash, randomUUID} = require('node:crypto');
const {constants} = require('node:os');
const {spawnSync} = require('node:child_process');
const {parseArgs} = require('node:util');
const loadRunner = require('node:module').createRequire(path.resolve('package.json'));
const {launchCypress} = require('../../browser-runner/cypress-spec.cjs');
const {verifyChrome} = require('../../browser-runner/chrome.cjs');
const suite = require('../../browser-suite/v1/index.cjs');
const {readConfig, checkRunner, discoverSpecs, playwrightSelection, discoverForCommand, readSelection,
    writeSelection, expectedSpecs, selectionOutcome} = require('./index.cjs');

const configPath = runner => path.resolve(runner + '.config.cjs');
const {readJson: read} = require('../../shared-coverage/lib/data.cjs');
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2));
const resultPath = (runner, directory = 'coverage') => path.join(directory, runner + '-results.json');
const planPath = (directory = 'coverage') => path.join(directory, 'playwright-selection.json');
const runnerConfig = require('./runner-config.cjs');

function nativeSelection(runner, {config = readConfig(), exclude = [], load = require} = {}) {
    if (runner === 'playwright') return playwrightSelection({config, exclude, load, snapshot: true});
    if (runner !== 'cypress') throw new Error('Unknown browser runner: ' + runner);
    const {e2e = {}} = load(configPath(runner));
    return discoverSpecs(runner, {config, patterns: e2e.specPattern ?? 'cypress/e2e/**/*.cy.{js,jsx,ts,tsx}',
        exclude: [...exclude, ...[].concat(e2e.excludeSpecPattern ?? runnerConfig.cypressExcludes)]});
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
        onError(error) {
            // Global setup, teardown and worker failures do not necessarily
            // belong to a test. Keep their diagnostics out of public results.
            this.infrastructureError = 'Uncaught Playwright runner error';
            console.error(error.stack || error.message);
        }
        onEnd(result) {
            const tests = this.tests || [];
            const report = suite.playwrightResults(this.run(), result.status, tests, {annotation, useOutcome: true});
            report.projects = this.projects;
            report.message = publicationError?.(tests);
            if (this.infrastructureError || report.message)
                report.infrastructureError = this.infrastructureError || 'Incomplete test collection';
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

function hasPreparedSelection(run) {
    if (Object.hasOwn(run, 'executionSchema') && run.executionSchema !== 1)
        throw new Error('Unsupported execution schema');
    return Object.hasOwn(run, 'selectionId') || Object.hasOwn(run, 'selection');
}

function preparedSelection(file, run, results, {requireSpecs = false} = {}) {
    if (results) requireRun(results, run.id);
    if (!hasPreparedSelection(run) || (requireSpecs && !Object.hasOwn(run, 'selection')))
        throw new Error('Missing prepared selection');
    const selection = selectedSuite(file, run.runner);
    if ((Object.hasOwn(run, 'selectionId') && run.selectionId !== selection.id) ||
        (Object.hasOwn(run, 'selection') && JSON.stringify(run.selection) !== JSON.stringify(selection)) ||
        ((requireSpecs || Object.hasOwn(run, 'specs')) && JSON.stringify(run.specs) !== JSON.stringify(selection.specs))) {
        throw new Error('Test inventory changed during the run');
    }
    return selection;
}

function recordedOutcome(file, run, results) {
    // Archived raw report inputs predate prepared selections. They cannot launch a runner.
    const bound = hasPreparedSelection(run);
    if (!bound && Object.hasOwn(run, 'executionSchema')) throw new Error('Missing prepared selection');
    const selection = bound ? preparedSelection(file, run, results) : readSelection(file, run.runner);
    if (!bound && ('id' in selection || 'digest' in selection)) throw new Error('Missing prepared selection');
    return selectionOutcome(selection, results, selectionOptions(selection, run.id));
}

// A report may include failing tests. An interrupted or inconsistent suite cannot be published.
function reportOutcome(run, runner, results, exits, {file, executionCount} = {}) {
    const name = runner === 'cli' ? 'CLI' : runner === 'playwright' ? 'Playwright' : 'Cypress';
    if (!run.id || results.run !== run.id || exits.run !== run.id) throw new Error('Suite results belong to another run');
    if (runner !== 'cli' && Object.hasOwn(run, 'runner') && run.runner !== runner)
        throw new Error('Unexpected browser runner for the current run');
    const outcome = runner === 'cli' ? suite.testOutcome(results, {requireDetails: true})
        : recordedOutcome(file, {...run, runner}, results);
    const code = exits[runner];
    const legacy = !hasPreparedSelection(run) && !Object.hasOwn(run, 'executionSchema');
    const status = suite.completionStatus(runner, results, code, {legacy});
    if (status !== outcome.status) {
        throw new Error(`The ${name} suite ended with exit status ${code} and run status ${results.status ?? 'none'} but reported ${outcome.failed} failed tests (${status})`);
    }
    if (runner !== 'cli') {
        const executed = executionCount();
        if (!Number.isSafeInteger(executed) || executed <= 0 || !suite.executedTests(outcome))
            throw new Error(`No ${name} test was executed`);
    }
    return outcome;
}

// Verify the wrapper and native result before starting expensive exports.
// Finalizers repeat this at the publication boundary with the saved evidence.
function cliOutcome(run = read('coverage/run.json'), exits = read('coverage/suite-status.json')) {
    const results = read(resultPath('cli'));
    return {results, outcome: reportOutcome(run, 'cli', results, exits)};
}

function checkBrowserIdentity(results, pin) {
    assert.ok(['chrome', 'chrome-for-testing'].includes(results.browser?.name), 'Expected Chrome for Testing');
    verifyChrome(results.browser.version, pin?.version ?? null);
}

function readRunId() {
    const {id} = read('coverage/run.json');
    if (!suite.isCoverageId(id)) throw new Error('Invalid coverage run ID');
    return id;
}

function reportRunner(run) {
    const runner = run.runner ?? 'cypress';
    checkRunner(runner);
    return runner;
}

function browserReport(run, directory) {
    const runner = reportRunner(run);
    return {runner, tests: read(resultPath(runner, directory))};
}

function isRecordArray(records) {
    return Array.isArray(records) && records.every(record => record && typeof record === 'object' && !Array.isArray(record));
}

function commandRecords(id, records, {cli, cliResults, commandTools}) {
    if (cli === 'unsupported') {
        assert.ok(cliResults === undefined && (records === undefined || (Array.isArray(records) && !records.length)),
            'Unexpected CLI evidence for an unsupported collector');
        return [];
    }
    assert.equal(cli, 'required', 'Expected an explicit CLI collector policy');
    assert.equal(cliResults?.run, id, 'Missing or stale CLI results');
    const {commands} = cliResults;
    assert.ok(Number.isSafeInteger(commands) && commands >= 0, 'Invalid CLI command count');
    assert.ok(isRecordArray(records) && records.length === commands, 'Missing or extra current-run CLI PHP coverage');
    const seen = new Set();
    for (const record of records) {
        const {commandId, tool, attempt} = record;
        assert.ok(record.run === id && suite.isCoverageId(commandId) && !seen.has(commandId) &&
            (attempt == null || suite.isCoverageId(attempt)) && !('uri' in record || 'method' in record) &&
            typeof tool === 'string' && tool.trim() && (!commandTools || commandTools.includes(tool)),
            'Invalid, duplicate or stale CLI PHP record');
        seen.add(commandId);
    }
    return records;
}

function checkCollection(run, php, js, options = {}) {
    assert.ok(typeof run.id === 'string' && run.id.trim(), 'Missing coverage run identity');
    assert.equal(php.run, run.id);
    assert.ok(isRecordArray(php.requests) && php.requests.length > 0 && php.requests.every(record =>
        !('commandId' in record || 'tool' in record) && record.run === run.id),
        'No valid current-run PHP requests were collected');
    const commands = commandRecords(run.id, php.commands, options);
    assert.ok(['manifest', 'full-discovery'].includes(php.collection), 'Invalid PHP collection mode');
    const mode = php.collection === 'manifest' ? 'hit-only' : 'full';
    assert.ok([...php.requests, ...commands].every(record => record.mode === mode),
        `Expected validated native ${mode} exports`);
    for (const metric of [php, js.total.statements, ...(options.totals ?? [])]) checkTotals(metric);
}

function checkReportDirectories(directories, directory) {
    checkReportPages(directories.map(name => path.join(name, 'index.html')), directory);
}

function checkReportPages(files, directory = 'coverage') {
    for (const file of files) {
        const html = fs.readFileSync(path.join(directory, file), 'utf8');
        assert.ok(/<html/i.test(html), 'Missing HTML entry point: ' + file);
    }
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

// Node reports a null status for a signalled child. Never let a signal
// (including one already encoded by a wrapper) look like a failed test.
function childExitCode(status, signal) {
    if (signal) return 128 + (constants.signals[signal] ?? 0);
    return Number.isInteger(status) && status >= 0 && status <= 255 ? status : 2;
}

class RunnerExit extends Error {
    constructor(runner, {status, signal}, directory) {
        const exitCode = childExitCode(status, signal);
        super(`${runner} failed (${signal || exitCode}). Inspect ${resultPath(runner.toLowerCase(), directory)}`);
        this.exitCode = exitCode;
        this.signal = signal;
    }
}

function playwright(file, selection, {env, native, directory = 'coverage', args = [], load = loadRunner}) {
    const cli = load.resolve('@playwright/test/cli');
    const result = spawnSync(process.execPath, [cli, 'test', '--config', require.resolve('./playwright.config.cjs'), ...args], {
        stdio: 'inherit',
        env: {...process.env, ...env, CORE_SELECTION: path.resolve(file), CORE_SELECTION_ID: selection.id, CORE_FILTERED: selection.grepSpecs ? '1' : '0',
            CORE_NATIVE_RESULTS: native ? path.resolve(directory) : ''}
    });
    if (result.error && !result.signal) throw result.error;
    const failure = result.status === 0 ? null : new RunnerExit('Playwright', result, directory);
    // Keep the native status independent of later validation. A successful
    // CLI with a failed report must not turn into a publishable failed suite
    // when checkResults makes the wrapper exit 1.
    const output = resultPath('playwright', directory);
    try {
        const report = read(output);
        report.nativeExitCode = failure?.exitCode ?? 0;
        write(output, report);
        if (!failure) return report;
    } catch (error) {
        if (!failure) throw error;
        // A killed reporter may leave partial JSON or no output at all.
        failure.cause = error;
    }
    throw failure;
}

async function runCypress(id, options, output, load) {
    load('@magelens/core/browser-runner/v1').verifyInstalled();
    let results;
    try {
        results = await launchCypress(load('cypress'), options);
    } catch (error) {
        // A rejecting module never completed, even if a plugin wrote output.
        fs.rmSync(output, {force: true});
        const code = error?.exitCode ?? error?.status ?? error?.code;
        const failure = new RunnerExit('Cypress', {signal: error?.signal, status: code || 2}, path.dirname(output));
        failure.cause = error;
        throw failure;
    }
    const report = suite.cypressResults(id, results);
    write(output, report);
    if (report.signal != null || ![0, 1].includes(report.nativeExitCode))
        throw new RunnerExit('Cypress', {status: report.nativeExitCode, signal: report.signal}, path.dirname(output));
    return report;
}

async function executeSuite(runner, file, options = {}) {
    const {native, directory = 'coverage', policy, cypress = {}, run} = options;
    const selection = native ? selectedSuite(file, runner) : preparedSelection(file, {...run, runner}, undefined, policy);
    const id = native ? selection.id : run.id;
    if (!id || (run?.runner && run.runner !== runner))
        throw new Error('Unexpected browser run');
    if (runner === 'playwright') checkPlaywrightArgs(options.args);
    const output = resultPath(runner, directory);
    fs.rmSync(output, {force: true});
    let report;
    if (runner === 'playwright') {
        if (selection.grepSpecs) fs.rmSync(planPath(directory), {force: true});
        report = playwright(file, selection, options);
    } else {
        process.env.CORE_PROJECT_ROOT = process.cwd();
        process.env.CORE_SELECTION_ID = selection.id;
        process.env.CORE_SELECTION = path.resolve(file);
        report = await runCypress(id, {...cypress, configFile: require.resolve('./cypress.config.cjs')},
            output, options.load ?? loadRunner);
    }
    checkResults(selection, report, id, policy, directory);
}

async function run(runner, {argv = process.argv.slice(2), warmup, policy, env, runnerUi, load = loadRunner} = {}) {
    const run = runner === 'playwright' && argv.includes('--warmup') ? undefined : read('coverage/run.json');
    const projectFixtures = argv.includes('--warmup') || runner === 'cypress' ? read('coverage/project-fixtures.json') : undefined;
    const cypress = runnerUi ? {runnerUi: runnerUi(run)} : {};
    if (argv.includes('--warmup')) {
        const output = 'coverage/warmup-results.json';
        if (runner === 'playwright') {
            const report = await suite.warmupPlaywright({chromium: load('@playwright/test').chromium,
                baseURL: runnerConfig.playwrightBaseURL(), projectFixtures, ...warmup});
            write(output, {...report, ...warmup?.evidence?.()});
            return;
        }
        const specPattern = ['cypress/warmup/storefront.cy.js'];
        const options = suite.cypressWarmupOptions({projectFixtures, specPattern,
            supportFile: 'cypress/support/warmup.js', screenshotsFolder: 'coverage/warmup-screenshots'});
        const report = await runCypress(run.id, {...cypress, ...options}, output, load);
        if (!suite.suitePassed(report, specPattern)) throw new Error('Browser warm-up did not pass. Inspect ' + output);
        return;
    }
    const [option, file] = argv;
    if (option !== '--selection' || argv.length !== 2) throw new Error('Expected --selection FILE');
    cypress.expose = {warmup: false, coverageRun: run.id, projectFixtures};
    await executeSuite(runner, file, {run, policy, cypress, env, load});
}

function runBrowser(runner, options) {
    const execution = options?.native ? executeSuite(runner, options.selection, options) : run(runner, options);
    return execution.catch(error => {
        console.error(error);
        process.exitCode = error instanceof RunnerExit ? error.exitCode : 1;
    });
}

module.exports = {nativeSelection, selectedSuite, discoverSuite, executeSuite, runBrowser, childExitCode, interruptedExit: suite.interruptedExit, reporter, selectionOptions,
    checkResults, checkCollection, checkReportDirectories, checkReportPages, checkBrowserIdentity, reportOutcome, cliOutcome, readRunId, reportRunner, browserReport, writeResultBadges, preparedSelection, recordedOutcome, ...runnerConfig};
