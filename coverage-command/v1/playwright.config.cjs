// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const path = require('node:path');
const {selectedSuite} = require('./index.cjs');
const original = require(path.resolve('playwright.config.cjs'));
const {projects} = selectedSuite(process.env.CORE_SELECTION, 'playwright', process.env.CORE_SELECTION_ID);
const resolve = file => path.resolve(file);
const absolute = value => typeof value === 'string' && value.startsWith('.') ? resolve(value) : value;

function restrict(config, index) {
    const project = projects[index];
    if (project?.name !== (config.name ?? original.name ?? '')) throw new Error('Playwright projects changed');
    const testMatch = project.specs.map(file => new RegExp('^' + resolve(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));
    return {...config, testMatch, testDir: resolve(config.testDir ?? original.testDir ?? '.'),
        outputDir: resolve(config.outputDir ?? original.outputDir ?? 'test-results')};
}

if (projects.length !== (original.projects?.length ?? 1)) throw new Error('Playwright projects changed');
const config = original.projects ? {...original, testDir: resolve(original.testDir ?? '.'), projects: original.projects.map(restrict)}
    : restrict(original, 0);
config.forbidOnly = true;
if (config.shard?.total > 1) throw new Error('Cannot shard a saved Playwright suite');
const server = options => ({...options, cwd: resolve(options.cwd ?? '.')});
for (const scope of [config, ...(config.projects ?? [])]) {
    if (!scope.webServer) continue;
    scope.webServer = Array.isArray(scope.webServer) ? scope.webServer.map(server) : server(scope.webServer);
}
if (process.env.CORE_NATIVE_RESULTS) {
    config.reporter = [['list'], ['junit'], [require.resolve('./native-reporter.cjs')]];
} else if (Array.isArray(config.reporter)) {
    config.reporter = config.reporter.map(([name, options]) => {
        if (!options) return [absolute(name)];
        const scoped = {...options};
        for (const key of ['outputFile', 'outputDir', 'outputFolder']) {
            if (typeof scoped[key] === 'string') scoped[key] = resolve(scoped[key]);
        }
        return [absolute(name), scoped];
    });
}
for (const key of ['globalSetup', 'globalTeardown', 'tsconfig']) {
    if (config[key]) config[key] = Array.isArray(config[key]) ? config[key].map(absolute) : absolute(config[key]);
}
module.exports = config;
