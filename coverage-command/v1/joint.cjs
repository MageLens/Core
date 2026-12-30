// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {checkArchitecture} = require('./contract.cjs');

const commit = /^[0-9a-f]{40}$/;
function checkout(cwd, repository, ref) {
    // No token, credentials, submodules, package install or consumer execution.
    const git = (...args) => execFileSync('git', ['-c', 'credential.helper=', '-c', 'core.hooksPath=/dev/null', ...args],
        {cwd, encoding: 'utf8', env: {...process.env, GIT_TERMINAL_PROMPT: '0'}}).trim();
    git('init', '-q');
    git('fetch', '-q', '--depth=1', '--no-tags', 'https://github.com/' + repository + '.git', ref);
    git('checkout', '-q', '--detach', 'FETCH_HEAD');
    return git('rev-parse', 'HEAD');
}

function joint({CANDIDATES, CORE_REVISION, GITHUB_REPOSITORY, TRIGGER_REVISION, GITHUB_STEP_SUMMARY}, fetch = checkout) {
    assert.match(CORE_REVISION, commit, 'Pin the action to a full commit');
    assert.match(TRIGGER_REVISION, commit, 'Missing triggering commit');
    const entries = CANDIDATES.trim().split(/\r?\n/).map(line => line.trim().split(/\s+/));
    assert.equal(entries.length, 3, 'Expected three candidates');
    assert.equal(new Set(entries.map(([name]) => name.toLowerCase())).size, 3, 'Duplicate candidate');
    assert.ok(entries.some(([name]) => name === GITHUB_REPOSITORY), 'Missing triggering repository');
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'joint-'));
    const record = (repository, revision) => {
        const line = repository + ' ' + revision;
        console.log(line);
        if (GITHUB_STEP_SUMMARY) fs.appendFileSync(GITHUB_STEP_SUMMARY, '- ' + line + '\n');
    };
    try {
        record('@magelens/core', CORE_REVISION);
        const roots = entries.map(([name, requested, ...extra], index) => {
            assert.match(name, /^[\w-]+\/[\w.-]+$/);
            assert.equal(extra.length, 0);
            assert.match(requested, /^(?:[a-f0-9]{40}|refs\/pull\/[1-9]\d*\/head|refs\/heads\/[\w.-]+(?:\/[\w.-]+)*)$/);
            const ref = name === GITHUB_REPOSITORY ? TRIGGER_REVISION : requested;
            const cwd = path.join(work, String(index));
            fs.mkdirSync(cwd);
            const revision = fetch(cwd, name, ref);
            assert.match(revision, commit);
            if (commit.test(ref)) assert.equal(revision, ref);
            record(name, revision);
            const files = execFileSync('git', ['ls-files', '-z'], {cwd, encoding: 'utf8'}).split('\0');
            assert.ok(files.some(file => /^(?:compose\/)?bin\/run-coverage$/.test(file)
                && fs.lstatSync(path.join(cwd,file)).isFile()), 'Missing coverage entry in ' + name);
            return cwd;
        });
        checkArchitecture(...roots);
    } finally {
        fs.rmSync(work, {recursive: true, force: true});
    }
}
module.exports = {joint};
if (require.main === module) joint(process.env);
