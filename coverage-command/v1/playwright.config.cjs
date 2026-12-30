// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {selectedSuite} = require('./index.cjs');
const original = require(path.resolve('playwright.config.cjs'));
const {projects, skippedProjects = [], rootDir, tags} =
    selectedSuite(process.env.CORE_SELECTION, 'playwright', process.env.CORE_SELECTION_ID);
const resolve = file => path.resolve(file);
const absolute = value => typeof value === 'string' && value.startsWith('.') ? resolve(value) : value;

function resolveScript(id) {
    const local = resolve(id);
    return fs.existsSync(local) ? local : require.resolve(id, {paths: [process.cwd()]});
}

function snapshotTemplate(template) {
    // Playwright expands directory tokens to absolute paths before normalizing '..'.
    if (path.isAbsolute(template) || /^\{(?:testDir|snapshotDir)\}/.test(template)) return template;
    return process.cwd() + path.sep + template;
}

// Keep opt-in slots in the configuration so project identities stay stable.
let selectedIndex = 0;
function restrict(config, index) {
    if (skippedProjects.includes(index)) {
        if (config.default !== false) throw new Error('Playwright projects changed');
        return {...config, testMatch: []};
    }
    const project = projects[selectedIndex++];
    if (project?.name !== (config.name ?? original.name ?? '')) throw new Error('Playwright projects changed');
    if (project.filtered && (!rootDir || !project.testDir || !tags || (!project.grep && !project.grepInvert)))
        throw new Error('Missing saved Playwright filters, tags or directories. Run discovery again.');
    for (const key of ['grep', 'grepInvert']) {
        const value = config[key] ?? original[key];
        const patterns = value === undefined ? undefined : [].concat(value).map(String);
        if (!isDeepStrictEqual(project[key], patterns)) throw new Error('Playwright filters changed: ' + key);
    }
    const testMatch = project.specs.map(file => new RegExp('^' + resolve(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$'));
    // Discovery already applied all filesystem exclusions. Only the exact saved files can match.
    return {...config, testMatch, testDir: resolve(project.testDir ?? '.'), testIgnore: [], respectGitIgnore: false,
        outputDir: resolve(config.outputDir ?? original.outputDir ?? 'test-results')};
}

if (projects.length + skippedProjects.length !== (original.projects?.length ?? 1)) throw new Error('Playwright projects changed');
const config = original.projects ? {...original, testDir: resolve(rootDir ?? '.'), projects: original.projects.map(restrict)}
    : restrict(original, 0);
if (tags && !isDeepStrictEqual(tags, [].concat(config.tag || []))) throw new Error('Playwright filters changed: tag');
config.forbidOnly = true;
if (config.shard?.total > 1) throw new Error('Cannot shard a saved Playwright suite');
const server = options => ({...options, cwd: resolve(options.cwd ?? '.')});
for (const scope of [config, ...(config.projects ?? [])]) {
    if (scope.snapshotDir) scope.snapshotDir = resolve(scope.snapshotDir);
    if (scope.snapshotPathTemplate) scope.snapshotPathTemplate = snapshotTemplate(scope.snapshotPathTemplate);
    for (const key of ['toHaveScreenshot', 'toMatchAriaSnapshot']) {
        const options = scope.expect?.[key];
        if (!options) continue;
        const matcher = {...options};
        if (matcher.pathTemplate) matcher.pathTemplate = snapshotTemplate(matcher.pathTemplate);
        if (matcher.stylePath) {
            matcher.stylePath = Array.isArray(matcher.stylePath) ? matcher.stylePath.map(resolve) : resolve(matcher.stylePath);
        }
        scope.expect = {...scope.expect, [key]: matcher};
    }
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
for (const key of ['globalSetup', 'globalTeardown']) {
    if (config[key]) config[key] = Array.isArray(config[key]) ? config[key].map(resolveScript) : resolveScript(config[key]);
}
if (config.tsconfig) config.tsconfig = resolve(config.tsconfig);
module.exports = config;
