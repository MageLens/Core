// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {isMainThread} = require('node:worker_threads');

// Test preload. Simulate DT_UNKNOWN in the real discovery worker with type
// methods supplied by lstat instead of fs.Dirent's prototype.
if (!isMainThread) {
    const readdir = fs.readdir;
    fs.readdir = (directory, options, callback) => {
        if (!options?.withFileTypes) return readdir(directory, options, callback);
        readdir(directory, options, (error, entries) => {
            if (error) return callback(error);
            const stats = entries.map(({name}) => Object.assign(fs.lstatSync(path.join(directory, name)), {name}));
            fs.writeFileSync('worker-ran', '');
            callback(null, stats);
        });
    };
}
