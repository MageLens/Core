// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const cypressExcludes = ['*.hot-update.js'];

function registerWarmupTasks(on, trackPages) {
    const pages = [];
    const tasks = {
        'warmup:diagnostics'(diagnostics) {
            const record = trackPages ? {...diagnostics, pages} : diagnostics;
            fs.writeFileSync('coverage/warmup-diagnostics.json', JSON.stringify(record, null, 2));
            if (diagnostics.failed) console.error('Warm-up diagnostics:', JSON.stringify(diagnostics, null, 2));
            return null;
        }
    };
    if (trackPages) tasks['warmup:page'] = page => { pages.push(page); return null; };
    on('task', tasks);
}

function cypressConfig({origin, specPattern, expose, exclude = [], setup, onCoverage, trackPages, load = require}) {
    return {
        video: false,
        modifyObstructiveCode: false,
        experimentalCspAllowList: ['default-src', 'script-src', 'script-src-elem'],
        viewportWidth: 1100,
        viewportHeight: 900,
        defaultCommandTimeout: 15000,
        requestTimeout: 15000,
        expose: {...expose, coverageRun: process.env.COVERAGE_RUN, codeCoverage: {expectFrontendCoverageOnly: true}},
        e2e: {
            baseUrl: process.env.CYPRESS_BASE_URL || origin,
            specPattern,
            ...(exclude.length ? {excludeSpecPattern: [...cypressExcludes, ...exclude]} : {}),
            supportFile: 'cypress/support/e2e.js',
            setupNodeEvents(on, config) {
                setup?.(on, config);
                if (config.expose.warmup) registerWarmupTasks(on, trackPages);
                else {
                    load('@cypress/code-coverage/task')(on, config);
                    onCoverage?.(on, config);
                }
                return config;
            }
        }
    };
}

function playwrightBaseURL(origin) {
    return process.env.PLAYWRIGHT_BASE_URL || process.env.CYPRESS_BASE_URL || origin;
}

function playwrightConfig({origin, testMatch, checkout = process.cwd(), exclude = []}) {
    return {
        testDir: '.',
        testMatch,
        testIgnore: ['**/node_modules/**', '**/.runtime/**', ...exclude.map(pattern => checkout + '/' + pattern)],
        workers: 1,
        retries: 0,
        forbidOnly: true,
        timeout: 90000,
        expect: {timeout: 15000},
        reporter: [['list'], ['./playwright/reporter.cjs']],
        outputDir: 'coverage/playwright-artifacts',
        use: {
            browserName: 'chromium',
            channel: 'chrome',
            baseURL: playwrightBaseURL(origin),
            ignoreHTTPSErrors: true,
            viewport: {width: 1100, height: 900},
            screenshot: 'only-on-failure',
            trace: 'retain-on-failure',
            headless: false
        }
    };
}

module.exports = {cypressConfig, playwrightConfig, playwrightBaseURL, cypressExcludes};
