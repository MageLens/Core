// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const path = require('node:path');

function checkRequired(files) {
    if (!Array.isArray(files) || new Set(files).size !== files.length ||
        files.some(file => typeof file !== 'string' || !file)) {
        throw new Error('JavaScript requiredExecuted must be an array of unique source paths');
    }
}

function assetPath(root, file) {
    if (typeof file !== 'string' || path.isAbsolute(file) || /[\\:\x00-\x1f]/.test(file) ||
        file.split('/').some(part => !part || part === '.' || part === '..')) {
        throw new Error(`Invalid JavaScript scope mapping: ${file}`);
    }
    return path.resolve(root, file);
}

// Validate configuration before a source inventory or Istanbul installation is available.
function validateScopeConfig(config) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Expected a JavaScript scope object');
    const {libraries = [], exclude = [], requiredExecuted = []} = config;
    if (!Array.isArray(libraries) || !Array.isArray(exclude)) throw new Error('JavaScript libraries and exclude must be arrays');
    if (config.metric !== undefined && config.metric !== 'statements') throw new Error('JavaScript reporting uses statements so minified lines do not distort coverage');
    if (config.inline !== undefined) throw new Error('Remove javascript.inline: JavaScript coverage measures standalone files.');
    checkRequired(requiredExecuted);
    const exclusions = new Map();
    for (const entry of exclude) {
        if (typeof entry?.reason !== 'string' || !entry.reason.trim() || exclusions.has(entry.path)) {
            throw new Error(`Invalid JS exclusion: ${entry?.path}`);
        }
        exclusions.set(entry.path, entry);
        if (entry.replacement !== undefined) assetPath('.', entry.replacement);
    }
    for (const file of [...exclusions.keys(), ...libraries, ...requiredExecuted]) assetPath('.', file);
    return {libraries: new Set(libraries), exclusions, requiredExecuted};
}

module.exports = {checkRequired, assetPath, validateScopeConfig};
