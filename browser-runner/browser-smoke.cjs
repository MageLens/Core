// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {serializeCheck, runSpec, verifyExecution} = require('./cypress-spec.cjs');
const {verifyChrome, verifyPlaywright, verifyInstalled, verifyCypress} = require('./index.cjs');

async function main() {
    const runnerRequire = require('node:module').createRequire(path.resolve('package.json'));
    if (process.env.MAGELENS_RUNNER === 'playwright') {
        verifyPlaywright();
        const browser = await runnerRequire('@playwright/test').chromium.launch({channel: 'chrome', headless: false});
        try {
            verifyChrome(browser.version());
            const page = await browser.newPage();
            await page.setContent('<title>Desktop check</title><h1>Chrome recovered</h1>');
            assert.equal(await page.title(), 'Desktop check');
            assert.equal(await page.locator('h1').innerText(), 'Chrome recovered');
            console.log(`Recovered Chrome ${browser.version()}`);
        } finally { await browser.close(); }
        return;
    }
    assert.equal(process.env.MAGELENS_RUNNER, 'cypress');
    verifyInstalled();
    const spec = 'recovery.cy.js';
    const title = 'recovers the visible Chrome browser';
    const project = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-browser-recovery-'));
    try {
        fs.writeFileSync(path.join(project, 'cypress.config.cjs'), `module.exports = ${JSON.stringify({
            video: false, retries: 0, e2e: {supportFile: false, specPattern: spec}
        })};`);
        fs.writeFileSync(path.join(project, 'index.html'), '<title>Desktop check</title><h1>Chrome recovered</h1>');
        fs.writeFileSync(path.join(project, spec), `it(${JSON.stringify(title)}, () => {
            cy.visit('index.html'); cy.title().should('equal', 'Desktop check'); cy.contains('h1', 'Chrome recovered');
        });`);
        // Compose supplies the storefront's CYPRESS_BASE_URL. This standalone
        // desktop check serves its own local page, before storefront setup.
        const results = await runSpec(runnerRequire('cypress'), {project, spec, config: {baseUrl: null}});
        verifyExecution(results, project, spec, [title]);
        assert.equal(results.browserName, 'chrome-for-testing');
        verifyChrome(results.browserVersion);
        verifyCypress(results.cypressVersion);
        assert.equal(results.totalTests, 1);
        assert.equal(results.totalPassed, 1);
        for (const count of ['totalFailed', 'totalPending', 'totalSkipped']) assert.equal(results[count], 0);
        console.log(`Recovered Chrome for Testing ${results.browserVersion}`);
    } finally { fs.rmSync(project, {recursive: true, force: true}); }
}
module.exports = serializeCheck(main);
if (require.main === module) module.exports().catch(error => {console.error(error); process.exitCode = 1;});
