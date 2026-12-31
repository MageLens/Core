// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {digest} = require('../../istanbul-coverage/v1/artifacts.cjs');
const {execFileSync} = require('node:child_process');
const {createRequire} = require('node:module');
const assert = require('node:assert/strict');
const {cypress: version} = require('../../package.json').peerDependencies;
const source = {version, commit: 'c76d1081b5fc4993942df5a92c2e83f49ad057ad', buildNode: 'v24.24.0'};
function provenance(architecture = process.arch) {
    return {...source, distribution: 'MageLens source build', repository: 'https://github.com/cypress-io/cypress', architecture,
        patchSha256: digest(fs.readFileSync(path.join(__dirname, 'runner-fixes.patch')))};
}
function verifyCypress(version) {
    assert.equal(version, source.version, 'Cypress must match the pinned Core source build');
}

function selectedExecutable() {
    // The runner loads Cypress from the project, even when Core lives under /opt.
    const project = createRequire(path.resolve('package.json'));
    const cli = project('cypress/package.json');
    verifyCypress(cli.version);
    // Cypress accepts this override directly and via npm, ahead of the cache.
    const override = process.env.CYPRESS_RUN_BINARY ?? process.env.npm_config_CYPRESS_RUN_BINARY ??
        process.env.npm_config_cypress_run_binary ?? process.env.npm_package_config_CYPRESS_RUN_BINARY;
    if (override) return path.resolve(override);
    const bin = path.resolve(path.dirname(project.resolve('cypress/package.json')), cli.bin.cypress);
    const cache = execFileSync(process.execPath, [bin, 'cache', 'path'], {encoding: 'utf8'}).trim();
    assert.ok(path.isAbsolute(cache), 'Unable to resolve the Cypress cache');
    return path.join(cache, cli.version, 'Cypress', 'Cypress');
}

function verifyInstalled() {
    try {
        const executable = fs.realpathSync(selectedExecutable());
        assert.equal(path.basename(executable), 'Cypress');
        assert.ok(fs.statSync(executable).isFile());
        fs.accessSync(executable, fs.constants.X_OK);
        const file = path.join(path.dirname(executable), 'magelens-build.json');
        assert.ok(fs.lstatSync(file).isFile(), 'Expected build metadata beside the selected executable');
        const actual = require('../../shared-coverage/lib/data.cjs').readJson(file);
        assert.deepEqual(actual, provenance());
        return actual;
    } catch (cause) {
        throw new Error('The Cypress runner is missing or stale. Rerun ./install.sh with your saved options.', {cause});
    }
}
module.exports = {source, provenance, verifyCypress, verifyInstalled};
if (require.main === module) {
    if (process.argv[2]) {
        if (!(process.argv[2] in source)) throw new Error('Unknown Cypress source input');
        console.log(source[process.argv[2]]);
    } else console.log(JSON.stringify(provenance(), null, 2));
}
