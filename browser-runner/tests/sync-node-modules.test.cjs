/*
 * Copyright (c)  MageLens
 * SPDX-License-Identifier: Elastic-2.0
 * License: see LICENSE in the repository root.
 */

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {synchronize} = require('../v1/sync-node-modules.cjs');
function temporary(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'node-modules-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    return directory;
}
function dependencyFixture(t) {
    const directory = temporary(t);
    for (const name of ['project', 'bundled']) {
        const target = path.join(directory, name);
        fs.mkdirSync(target);
        fs.writeFileSync(path.join(target, 'package.json'), '{"name":"fixture"}');
        fs.writeFileSync(path.join(target, 'package-lock.json'), '{"lockfileVersion":3}');
        fs.mkdirSync(path.join(target, 'node_modules'));
        fs.writeFileSync(path.join(target, 'node_modules/module'), name);
    }
    const project = path.join(directory, 'project'), bundled = path.join(directory, 'bundled');
    fs.symlinkSync('module', path.join(bundled, 'node_modules/link'));
    execFileSync('tar', ['czf', path.join(bundled, 'node_modules.tar.gz'), '-C', bundled, 'node_modules']);
    return {project, bundled};
}
test('bundled dependencies replace stale volume entries and are reused on reinstall', t => {
    const {project, bundled} = dependencyFixture(t);
    const execute = (command, args, options) => {
        assert.equal(command, 'tar', 'Matching locks must not run npm ci');
        return execFileSync(command, args, options);
    };
    assert.equal(synchronize(project, bundled, execute), 'bundled');
    assert.equal(fs.readFileSync(path.join(project, 'node_modules/module'), 'utf8'), 'bundled');
    assert.equal(fs.readlinkSync(path.join(project, 'node_modules/link')), 'module');
    assert.equal(synchronize(project, bundled, () => assert.fail('No reinstall needed')), 'unchanged');
});
test('custom locks install once; failures never mark an incomplete dependency volume as current', t => {
    const {project, bundled} = dependencyFixture(t);
    fs.appendFileSync(path.join(project, 'package-lock.json'), '\n');
    let calls = 0;
    const execute = (command, args, options) => {
        assert.equal(command, 'npm'); assert.equal(args[0], 'ci'); assert.ok(args.includes('--ignore-scripts'));
        assert.equal(options.cwd, project); calls++;
        if (calls === 1) throw new Error('Registry unavailable');
        fs.writeFileSync(path.join(project, 'node_modules/custom'), 'installed');
    };
    assert.throws(() => synchronize(project, bundled, execute), /Registry unavailable/);
    assert.equal(fs.existsSync(path.join(project, 'node_modules/.magelens-dependencies')), false);
    assert.equal(synchronize(project, bundled, execute), 'installed');
    assert.equal(synchronize(project, bundled, execute), 'unchanged');
    assert.equal(calls, 2);
});
