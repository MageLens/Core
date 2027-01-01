// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {newCoverageId} = require('../../browser-suite/v1/browser.cjs');
const {digest} = require('../../istanbul-coverage/v1/artifacts.cjs');
const {checkRunner} = require('./config.cjs');
const {viewerPort} = require('../../compose-project/v1/ports.cjs');

function pcovScopeIni(roots, {exclude, includeDirectory = false, directory = '/var/www/html'}) {
    const escape = value => value.replace(/[.*+?^${}()|[\]\\~]/g, '\\$&');
    const allowed = roots.map(root => escape(`${directory}/${root}/`)).join('|') || '(?!)';
    const prefix = includeDirectory ? `pcov.directory=${directory}\n` : '';
    return prefix + `pcov.exclude="~^(?!(?:${allowed}))|/(?:${exclude})/~"\n`;
}

function cleanOutputs(retain) {
    if (fs.lstatSync('cypress', {throwIfNoEntry: false})?.isSymbolicLink())
        throw new Error('Symlinked Cypress output root');
    for (const directory of ['coverage', '.nyc_output', 'cypress/screenshots', 'cypress/videos']) {
        if (retain.includes(directory) && fs.lstatSync(directory, {throwIfNoEntry: false})?.isDirectory()) {
            for (const name of fs.readdirSync(directory)) fs.rmSync(path.join(directory, name), {recursive: true, force: true});
        } else {
            fs.rmSync(directory, {recursive: true, force: true});
        }
    }
}

function prepareRun({runner = 'cypress', scope, javascriptBaselineHash, metadata = {}, retain = [], extraCollectors = [], rawMode}) {
    checkRunner(runner);
    if (!scope || Object.hasOwn(scope, 'run') || !Array.isArray(scope.included) || !/^[a-f0-9]{64}$/.test(javascriptBaselineHash))
        throw new Error('Invalid prepared JavaScript scope or baseline');
    const collectors = ['php', ...extraCollectors];
    if (collectors.some(name => !/^[a-z][a-z0-9_-]*$/.test(name))) throw new Error('Invalid raw collector');
    const run = {...metadata, executionSchema: 1, id: newCoverageId(), runner, startedAt: new Date().toISOString(), javascriptBaselineHash};
    const scopeBytes = JSON.stringify({run: run.id, ...scope}, null, 2);
    run.javascriptScopeHash = digest(scopeBytes);
    const descriptor = JSON.stringify(run, null, 2);

    cleanOutputs(retain);
    for (const collector of collectors) {
        const directory = path.join('coverage/raw', collector, run.id);
        fs.mkdirSync(directory, {recursive: true});
        if (rawMode !== undefined) fs.chmodSync(directory, rawMode);
    }
    fs.writeFileSync('coverage/javascript-scope.json', scopeBytes);
    fs.writeFileSync('coverage/run.json', descriptor);
    return run;
}

function viewerURL(environment, defaultPort) {
    const port = viewerPort(environment) || defaultPort;
    if (environment.APPLICATION_DOMAIN && port) return `https://${environment.APPLICATION_DOMAIN}:${port}/`;
}

function announceViewer(defaultPort) {
    const url = viewerURL(process.env, defaultPort);
    if (url) console.log('Watch tests at ' + url);
}

module.exports = {pcovScopeIni, prepareRun, viewerURL, announceViewer};
