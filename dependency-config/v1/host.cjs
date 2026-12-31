// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Resolve Core exports from this verified archive even when an older installation
// is closer to the host script. Leave all other imports with their original caller.
const {registerHooks} = require('node:module');
const {pathToFileURL} = require('node:url');
const path = require('node:path');
const manifest = require('../../package.json');
const prefix = manifest.name + '/';
registerHooks({
    resolve(name, context, next) {
        if (!name.startsWith(prefix)) return next(name, context);
        const file = manifest.exports['./' + name.slice(prefix.length)];
        if (!file) throw new Error('Unknown Core export ' + name);
        const url = pathToFileURL(path.resolve(__dirname, '../..', file)).href;
        return {url, shortCircuit: true};
    }
});
