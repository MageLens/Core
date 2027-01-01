// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');

// Present links as leaf names for Playwright's own ignore and project filters.
// Never open a linked .gitignore. The parent rejects selected links with lstat.
function candidate(entry) {
    if (!entry.isSymbolicLink() || entry.name === '.gitignore') return entry;
    return {name: entry.name, isFile: () => true, isDirectory: () => false};
}

function readdir(directory, options, callback) {
    if (!options?.withFileTypes) return fs.readdir(directory, options, callback);
    fs.readdir(directory, options, (error, entries) => {
        if (error) return callback(error);
        callback(null, entries.map(candidate));
    });
}

module.exports = {...fs, readdir};
