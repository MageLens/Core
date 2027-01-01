// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {Dirent} = require('node:fs');
const {parentPort, workerData} = require('node:worker_threads');
const {projectUtils} = require(workerData.runner);

// Playwright skips links before matching. In this disposable worker only,
// present link names as leaf candidates to its native collector. Never make
// a link traversable or let it supply ignore rules. The parent checks every
// selected path with lstat before reading any specs.
const isFile = Dirent.prototype.isFile;
Dirent.prototype.isFile = function () {
    return isFile.call(this) || (this.isSymbolicLink() && this.name !== '.gitignore');
};

async function collect() {
    const cache = new Map(), files = [];
    for (const project of workerData.projects)
        files.push(await projectUtils.collectFilesForProject(project, cache));
    parentPort.postMessage(files);
}

collect();
