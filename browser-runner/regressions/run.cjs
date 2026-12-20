// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {startFixture} = require('./server.cjs');
const {verifyInstalled, source, provenance} = require('../cypress-source/provenance.cjs');
const {verifyChrome} = require('../chrome.cjs');
const titles = Object.values(require('./titles'));
const spec = 'runner.cy.js';
// The evidence format is versioned independently of Cypress and Core.
const schema = 1;
function verifyRegressions(report, {chromeVersion, architecture = process.arch} = {}) {
    assert.equal(report.schema, schema, 'Unsupported Cypress runner regressions schema');
    verifyChrome(report.browserVersion, chromeVersion);
    assert.deepEqual(report, {
        schema, browserName: 'chrome-for-testing', browserVersion: report.browserVersion,
        cypressVersion: source.version, totalTests: 11, totalPassed: 11,
        totalFailed: 0, totalPending: 0, totalSkipped: 0, build: provenance(architecture)
    }, 'Incomplete runner regressions or stale source build');
}

async function runAgainstFixture(cypress, fixture, project) {
    const previous = {CYPRESS_BASE_URL: process.env.CYPRESS_BASE_URL, CYPRESS_SPEC_PATTERN: process.env.CYPRESS_SPEC_PATTERN};
    try {
        // Cypress applies the environment pattern even to explicitly selected specs.
        // Isolate both the shop URL and spec selection for this project.
        process.env.CYPRESS_BASE_URL = fixture.baseUrl;
        process.env.CYPRESS_SPEC_PATTERN = spec;
        return await cypress.run({
            project, spec: path.join(project, spec), browser: 'chrome-for-testing', headed: true,
            runnerUi: process.env.MAGELENS_CYPRESS_RUNNER_UI !== 'false'
        });
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}
function verifyExecution(result, project) {
    assert.ok(!result.failures, result.message || 'Cypress failed to run');
    assert.equal(result.runs?.length, 1, 'Expected exactly one regression spec');
    const [run] = result.runs;
    assert.equal(run.spec.absolute, path.join(project, spec), 'Unexpected regression spec');
    assert.equal(run.spec.relative, spec, 'Unexpected regression spec');
    assert.ok(!run.error, 'Cypress reported a spec error');
    assert.deepEqual(run.tests.map(({title, state}) => ({title, state})),
        titles.map(title => ({title: [title], state: 'passed'})), 'Unexpected regression tests or outcomes');
}
async function runRegressions(directory = 'coverage') {
    const output = path.resolve(directory, 'cypress-runner-results.json');
    fs.mkdirSync(path.dirname(output), {recursive: true});
    fs.rmSync(output, {force: true});
    const build = verifyInstalled();
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-cypress-regressions-'));
    let fixture;
    try {
        fixture = await startFixture();
        for (const file of [spec, 'titles.js']) fs.copyFileSync(path.join(__dirname, file), path.join(project, file));
        fs.writeFileSync(path.join(project, 'cypress.config.cjs'), 'module.exports = ' + JSON.stringify({
            video: false, retries: 0, pageLoadTimeout: 20000,
            screenshotsFolder: path.resolve(directory, 'cypress-runner-screenshots'),
            expose: {authorizationOrigin: fixture.authorizationOrigin},
            e2e: {supportFile: false, specPattern: spec}
        }));
        const runnerRequire = require('node:module').createRequire(path.resolve('package.json'));
        const result = await runAgainstFixture(runnerRequire('cypress'), fixture, project);
        verifyExecution(result, project);
        const report = {schema, ...Object.fromEntries(['browserName', 'browserVersion', 'cypressVersion',
            'totalTests', 'totalPassed', 'totalFailed', 'totalPending', 'totalSkipped'].map(key => [key, result[key]])), build};
        verifyRegressions(report);
        fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
        console.log(`PASS: 11/11 native cookie, authorization, document initialization and response-timeout regressions: ${output}`);
    } finally {
        await fixture?.close();
        fs.rmSync(project, {recursive: true, force: true});
    }
}
if (require.main === module) runRegressions(process.argv[2]).catch(error => {console.error(error); process.exitCode = 1;});
module.exports = {runAgainstFixture, runRegressions, verifyRegressions};
