// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {disablePageTransitions} = require('./browser.cjs');
const timeout = 180000;

function warmupPaths(fixtures) {
    const paths = new Set(['/']);
    for (const fixture of Object.values(fixtures)) {
        const extra = fixture?.warmupPaths;
        if (extra === undefined) continue;
        if (!Array.isArray(extra)) throw new Error('Fixture warmupPaths must be an array of application paths');
        for (const value of extra) {
            if (typeof value !== 'string' || !/^\/(?!\/)[^\\\s\x00-\x1f\x7f]*$/.test(value)) {
                throw new Error('Fixture warmupPaths must contain paths on the application origin');
            }
            paths.add(value);
        }
    }
    return [...paths];
}

function cypressWarmupOptions({projectFixtures, specPattern, supportFile, screenshotsFolder}) {
    if (!supportFile || !specPattern?.length) throw new Error('Expected a dedicated warm-up spec and support file');
    return {
        expose: {warmup: true, coverageRun: null, projectFixtures, warmupPaths: warmupPaths(projectFixtures)},
        config: {
            specPattern, supportFile, screenshotsFolder, retries: 0,
            pageLoadTimeout: timeout, defaultCommandTimeout: timeout, responseTimeout: timeout
        }
    };
}

// Query the running browser. A configured channel alone cannot identify the executable.
async function playwrightBrowser(browser) {
    const type = browser.browserType().name();
    if (type !== 'chromium') return {name: type, version: browser.version()};
    const session = await browser.newBrowserCDPSession();
    try {
        const {product} = await session.send('Browser.getVersion');
        const [name, version] = product.split('/');
        return {name: name.toLowerCase(), version};
    } finally {
        await session.detach();
    }
}

async function warmupPlaywright({chromium, baseURL, projectFixtures, initialize, onReady}) {
    const paths = warmupPaths(projectFixtures);
    const browser = await chromium.launch({channel: 'chrome', headless: false});
    const errors = [];
    let identity;
    try {
        identity = await playwrightBrowser(browser);
        const page = await browser.newPage({ignoreHTTPSErrors: true});
        const context = page.context();
        context.on('weberror', event => errors.push(event.error().message));
        await context.addInitScript(disablePageTransitions);
        const finish = await initialize?.(context);
        for (const path of paths) {
            const response = await page.goto(new URL(path, baseURL).href, {timeout});
            // Same-document navigation (for example, a hash route) has no HTTP response.
            if (response !== null && !response.ok()) throw new Error(`Warm-up ${path} HTTP ${response.status()}`);
            await page.waitForLoadState('networkidle', {timeout});
            if (errors.length) break;
            await onReady?.(page);
        }
        await finish?.();
    } finally {
        await browser.close();
    }
    if (errors.length) throw new Error(`Uncaught warm-up application errors: ${errors.join('; ')}`);
    return {schema: 1, runner: 'playwright', status: 'passed', browser: identity};
}

module.exports = {warmupPaths, cypressWarmupOptions, playwrightBrowser, warmupPlaywright, ...require('./results.cjs')};
