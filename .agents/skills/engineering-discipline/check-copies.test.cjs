// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function fixture(t, tool) {
    // Use local trees so a shallow checkout needs no release history.
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'core-check-'));
    t.after(() => fs.rmSync(cwd, {recursive: true, force: true}));
    const git = (args, input) => execFileSync('git', args, {cwd, input, encoding: 'utf8'}).trim();
    git(['init', '-q']);
    const script = path.join(cwd, '.agents/skills/engineering-discipline/check-copies.cjs');
    fs.mkdirSync(path.dirname(script), {recursive: true});
    fs.copyFileSync(path.join(__dirname, 'check-copies.cjs'), script);
    const file = tool + '/v1/example.sh';
    fs.mkdirSync(path.join(cwd, tool, 'v1'), {recursive: true});
    fs.writeFileSync(path.join(cwd, file), 'echo example\n');
    git(['add', file]);
    git(['tag', 'v0.1.0', git(['write-tree'])]);
    const copy = git(['rev-parse', 'v0.1.0:' + file]);
    const other = git(['hash-object', '-w', '--stdin'], 'unrelated');
    const check = (entries, tag = 'v0.1.0') => {
        const tree = git(['mktree', '-z'], entries);
        return spawnSync(process.execPath, [script, cwd, tree, tag], {encoding: 'utf8'});
    };
    return {copy, other, check};
}

test('detects a renamed adapter from a legacy Core tag', t => {
    const {copy, check} = fixture(t, 'environmentAdapter');
    const result = check(`100755 blob ${copy}\trenamed.sh\0`);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /renamed.sh duplicates environmentAdapter\/v1\/example.sh/);
});

test('scans clean and duplicated files past 1 MiB of Git output', t => {
    const {copy, other, check} = fixture(t, 'example-tool');
    const files = Array.from({length: 12000}, (_, i) =>
        `100644 blob ${other}\tapplication-source-file-number-${i}.js\0`).join('');
    assert.ok(files.length > 1024 * 1024);
    const clean = check(files);
    assert.equal(clean.status, 0, clean.stderr);
    const duplicate = check(files + `100644 blob ${copy}\tz-last.sh\0`);
    assert.equal(duplicate.status, 1);
    assert.match(duplicate.stderr, /z-last.sh duplicates example-tool\/v1\/example.sh/);
});

test('fails when the pinned Core tag cannot be read', t => {
    const {check} = fixture(t, 'example-tool');
    const result = check('', 'missing-tag');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /missing-tag/);
});
