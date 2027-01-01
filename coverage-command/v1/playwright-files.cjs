// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {registerHooks} = require('node:module');
const {pathToFileURL} = require('node:url');
const {parentPort, workerData} = require('node:worker_threads');

// Only the runner in this worker gets the discovery view of directory entries.
// Leave Node's filesystem and the configuration loader untouched.
const runner = pathToFileURL(workerData.runner).href;
const discoveryFs = require.resolve('./playwright-fs.cjs');
let installed = false;
const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
        if (context.parentURL === runner && (specifier === 'fs' || specifier === 'node:fs')) {
            installed = true;
            return nextResolve(discoveryFs, context);
        }
        return nextResolve(specifier, context);
    }
});
const {projectUtils} = require(workerData.runner);
hooks.deregister();
if (!installed) throw new Error('Playwright discovery could not check linked specs');

async function collect() {
    const cache = new Map(), files = [];
    for (const project of workerData.projects)
        files.push(await projectUtils.collectFilesForProject(project, cache));
    parentPort.postMessage(files);
}

collect();
