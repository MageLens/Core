// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync, execFileSync} = require('node:child_process');

const core = path.resolve(__dirname, '../..');

// Read and edit expected pins independently of the loader under test.
// Inputs here are the committed double-quoted fixture values.
function dependencyFixture(root) {
    const yaml = fs.readFileSync(path.join(root, 'dependencies.yaml'), 'utf8');
    const keys = [...yaml.matchAll(/^([A-Z][A-Z0-9_]*):/gm)].map(match => match[1]);
    const configured = key => yaml.match(new RegExp(`^${key}: "([^"]+)"`, 'm'))[1];
    const select = (content, values) => Object.entries(values).reduce((text, [key, value]) =>
        text.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: "${value}"`), content);
    return {yaml, keys, configured, select};
}

function temporaryCheckout(t, prefix) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    return root;
}

// Preserve paths in a disposable checkout, including any nested fixture directories.
function copyFixtureFiles(source, destination, entries) {
    for (const entry of entries) {
        fs.cpSync(path.join(source, entry), path.join(destination, entry), {recursive: true});
    }
}

// Isolate archive failure tests without allowing network access to the first stage.
function seedLoader(cache) {
    const loader = fs.readFileSync(path.join(core, 'dependency-config/v1/index.sh'));
    const digest = require('node:crypto').createHash('sha512').update(loader).digest('hex');
    const directory = path.join(cache, 'magelens/bootstrap');
    fs.mkdirSync(directory, {recursive: true});
    fs.writeFileSync(path.join(directory, digest), loader);
}

// Exercise archive-only host tools against this package without npm or network.
// Bind the temporary archive to its own checksum, never to a release checksum.
function seedHostTools(cache, revision) {
    assert.match(revision, /^(?:[a-f0-9]{40}|\d+\.\d+\.\d+)$/);
    seedLoader(cache);
    const stage = fs.mkdtempSync(path.join(cache, 'stage-'));
    const name = 'Core-' + revision;
    try {
        copyFixtureFiles(core, path.join(stage, name), ['package.json', 'dependency-config/v1/host.cjs',
            'shared-coverage/lib/data.cjs',
            'istanbul-coverage/v1/artifacts.cjs', 'coverage-command/v1/cli.cjs', 'browser-suite/v1/browser.cjs',
            'browser-suite/v1/results.cjs']);
        const archive = execFileSync('tar', ['czf', '-', name], {cwd: stage});
        const digest = require('node:crypto').createHash('sha512').update(archive).digest('hex');
        const directory = path.join(cache, 'magelens/core');
        fs.mkdirSync(directory, {recursive: true});
        const file = path.join(directory, digest + '.tar.gz');
        fs.writeFileSync(file, archive);
        return {file, digest};
    } finally { fs.rmSync(stage, {recursive: true, force: true}); }
}

// Exercise a disposable exported checkout with no installation or daemon.
function checkAdapter(root) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'command contract '));
    try {
        copyFixtureFiles(root, cwd, ['bin', 'install.sh', 'dependencies.yaml'].filter(name =>
            fs.existsSync(path.join(root, name))));
        const env = {...process.env, PATH: cwd + path.delimiter + process.env.PATH};
        for (const command of ['docker', 'node', 'curl', 'wget']) {
            fs.writeFileSync(path.join(cwd, command), '#!/bin/sh\ntouch invoked\nexit 91\n', {mode: 0o755});
        }
        for (const entry of ['install.sh', 'bin/run-coverage']) {
            for (const args of [['--help'], ['-h'], ['--help', '--invalid']]) {
                const help = spawnSync('bash', [entry, ...args], {cwd, encoding: 'utf8', env: {...env, HOME: cwd, XDG_CACHE_HOME: cwd}});
                assert.equal(help.status, 0, help.stderr);
                assert.match(help.stdout, /Usage/);
            }
            assert.equal(fs.existsSync(path.join(cwd, 'invoked')), false);
        }
        // A successful HTTP response alone must never authorize shell execution.
        for (const command of ['curl', 'wget']) fs.writeFileSync(path.join(cwd, command), '#!/bin/sh\necho "touch executed"\n');
        const offline = {...env, HOME: cwd, XDG_CACHE_HOME: cwd};
        function refused() {
            const result = spawnSync('bash', ['bin/run-coverage', '--start'], {cwd, encoding: 'utf8', env: offline});
            assert.notEqual(result.status, 0);
            for (const file of ['executed', 'invoked', '.runtime']) assert.equal(fs.existsSync(path.join(cwd, file)), false);
        }
        refused();
        seedLoader(cwd);
        const bootstrap = path.join(cwd, 'magelens/bootstrap');
        fs.writeFileSync(path.join(bootstrap, fs.readdirSync(bootstrap)[0]), 'touch executed');
        refused();
        seedLoader(cwd);
        for (const command of ['curl', 'wget']) fs.writeFileSync(path.join(cwd, command), '#!/bin/sh\nexit 7\n');
        refused();
        const archives = path.join(cwd, 'magelens/core');
        assert.deepEqual(fs.readdirSync(archives), []);
        const lock = JSON.parse(fs.readFileSync(path.join(root, fs.existsSync(path.join(root, 'report/package-lock.json'))
            ? 'report/package-lock.json' : 'package-lock.json')));
        const pin = lock.packages['node_modules/@magelens/core'];
        const digest = Buffer.from(pin.integrity.slice('sha512-'.length), 'base64').toString('hex');
        fs.writeFileSync(path.join(archives, digest + '.tar.gz'), 'invalid');
        refused();
        assert.deepEqual(fs.readdirSync(archives), []);
        for (const command of ['curl', 'wget']) fs.unlinkSync(path.join(cwd, command));
        // Use the verified bootstrap for parsing, with Docker unavailable.
        for (const args of [['--invalid', '--help'], ['--demo', '--cypress', '--playwright']]) {
            const result = spawnSync('bash', ['install.sh', ...args], {cwd, encoding: 'utf8', env});
            assert.equal(result.status, 1, result.stderr);
            assert.match(result.stderr, /Usage|Unsupported installer option|Choose one/);
            assert.equal(fs.existsSync(path.join(cwd, 'invoked')), false);
        }
        for (const args of [['--invalid', '--help'], ['--runner=playwright', '--runner=cypress'], ['--demo'], ['--measure']]) {
            const result = spawnSync('bash', ['bin/run-coverage', ...args], {cwd, encoding: 'utf8', env});
            assert.equal(result.status, 1, result.stderr);
            assert.match(result.stderr, /Unknown option|Unsupported option|Choose one|requires --include-machine-report/);
            assert.equal(fs.existsSync(path.join(cwd, '.runtime')), false);
            assert.equal(fs.existsSync(path.join(cwd, 'invoked')), false);
        }
    } finally { fs.rmSync(cwd, {force: true, recursive: true}); }
}

function registerWarmupTests() {
    const {test} = require('node:test');
    const {warmupPaths} = require('@magelens/core/browser-suite/v1');
    test('warm-up visits the homepage and each fixture page once, without assuming a dashboard path', () => {
        assert.deepEqual(warmupPaths({}), ['/']);
        assert.deepEqual(warmupPaths({First: {warmupPaths: ['/custom-admin/', '/']},
            Second: {warmupPaths: ['/custom-admin/', '/catalog/']}, Other: {id: 1}}),
        ['/', '/custom-admin/', '/catalog/']);
    });

    test('warm-up rejects malformed lists and paths outside the application origin', () => {
        for (const paths of ['/admin/', [null], [42], ['https://outside.test/'], ['//outside.test/'],
            ['/\\outside.test/'], ['/admin/\n'], ['admin/']]) {
            assert.throws(() => warmupPaths({First: {warmupPaths: paths}}), /warmupPaths/);
        }
    });
}

function assertSourcePaths(exclude, {excluded, included}) {
    for (const file of excluded) assert.equal(exclude(file), true, file);
    for (const file of included) assert.equal(exclude(file), false, file);
}

module.exports = {dependencyFixture, temporaryCheckout, copyFixtureFiles, assertSourcePaths, seedLoader, seedHostTools, checkAdapter, registerWarmupTests};
