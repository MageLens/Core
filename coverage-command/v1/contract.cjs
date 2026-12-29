// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync, execFileSync} = require('node:child_process');

// Compare token sequences across production files, independent of comments,
// formatting, variable renames and literal diagnostics. Keep language control
// flow and API operations so ordinary imports and delegation are not clones.
function windows(source) {
    const tokens = source.replace(/\/\*[^]*?\*\//g, '').replace(/^\s*(?:#|\/\/).*$/gm, '')
        .match(/"[^"\n]*"|'[^'\n]*'|[a-zA-Z_]\w*|&&|\|\||=>|==|!=|[^\s]/g) || [];
    const result = new Set();
    for (let i = 0; i + 72 <= tokens.length; i++) {
        const chunk = tokens.slice(i, i + 72);
        if (!chunk.some(token => /^(if|elif|case|for|while|throw|catch|switch|trap|exit|return)$/.test(token))) continue;
        const names = new Map();
        const key = chunk.map(token => {
            if (/^["']/.test(token)) return 'string';
            if (!/^\w/.test(token) || /^(if|then|fi|else|elif|case|esac|for|while|do|done|return|throw|switch|catch|exit|trap|const|let|function|local|in|of|await|async)$/.test(token)) return token;
            if (!names.has(token)) names.set(token, names.size);
            return '#' + names.get(token);
        }).join(' ');
        if (names.size >= 7) result.add(key);
    }
    return result;
}

function productionScript(file) {
    if (/(?:^|\/)(?:node_modules|tests?|__tests__)(?:\/|$)|\.(?:test|spec)\./.test(file)) return false;
    return /\.(?:[cm]?[jt]sx?|sh|bash)$/.test(file) || !path.extname(file);
}

function checkArchitecture(...roots) {
    const owners = new Map();
    const exact = new Map();
    function scan(root, files) {
        const current = new Map();
        for (const file of files) {
            const absolute = path.join(root, file);
            if (!file || !productionScript(file) || !fs.lstatSync(absolute).isFile()) continue;
            const source = fs.readFileSync(absolute, 'utf8');
            if (!path.extname(file) && !file.startsWith('bin/') && !/^#!|^\s*(?:function\s+|\w+\s*\(\s*\)\s*\{)/m.test(source)) continue;
            const body = source.replace(/^\s*(?:\/\*[^]*?\*\/|\/\/[^\n]*|#[^\n]*)/gm, '').trim();
            // Identical calls are the intended replacement for identical implementations.
            const delegates = /^require\(['"]@magelens\/core\/[^'"]+['"]\)\.\w+\(\);?$/.test(body) ||
                /^source "\$\(dirname "\$0"\)\/common"\s+dc "\$@"$/.test(body);
            if (!delegates && body && exact.has(body) && exact.get(body).root !== root)
                throw new Error('Duplicate implementation in ' + absolute + ' and ' + exact.get(body).absolute);
            if (body) exact.set(body, {root, absolute});
            if (root !== __dirname) {
                if (/\.collectFilesForProject\s*\(|\bcypress\.run\s*\(|\b(?:warmupPlaywright|cypressResults|playwrightResults|playwrightBrowser)\s*\(/.test(source))
                    throw new Error('Local runner implementation in ' + file);
                if (['bin/run-coverage', 'bin/install', 'install.sh'].includes(file) &&
                    !(file === 'install.sh' && files.includes('bin/install'))) {
                    assert.match(source, /core_(?:coverage|installation)_command\b/, file);
                    assert.doesNotMatch(source, /\b(?:for\s+\w+\s+in\s+"\$@"|while\s+.*\$#)/, file);
                }
            }
            // Limit cross-adapter exceptions to the flat dependency mapping
            // and SVG layout itself. Still compare every window against Core.
            const region = file === 'bin/dependencies' ? source.match(/load_dependencies\(\)\s*\{[^]*?case "\$key" in\s+\w+/)
                : file === 'bin/badges.cjs' ? source.match(/function renderBadge\([^]*?\n\}\s*function \w+\([^)]*\)\s*\{\s*if\s*\(/)
                : null;
            const separate = windows(region?.[0] ?? '');
            for (const key of windows(source)) {
                const previous = owners.get(key);
                const exception = separate.has(key) && root !== __dirname;
                if (previous && !(exception && previous.exception && previous.file === file))
                    throw new Error('Shared control flow in ' + absolute + ' and ' + previous.absolute);
                if (!current.has(key) || !exception) current.set(key, {file, absolute, exception});
            }
        }
        for (const [key, owner] of current) owners.set(key, owner);
    }
    const sources = ['.', '../../browser-suite/v1'].flatMap(directory =>
        fs.readdirSync(path.join(__dirname, directory), {recursive: true}).map(file => path.join(directory, file)));
    scan(__dirname, sources);
    for (const root of roots) {
        const files = execFileSync('git', ['ls-files', '-z'], {cwd: root, encoding: 'utf8'}).split('\0');
        scan(root, files);
    }
}

// Exercise a disposable exported checkout with no installation or daemon.
function checkAdapter(root) {
    checkArchitecture(root);
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'command contract '));
    try {
        for (const name of ['bin', 'install.sh', 'dependencies.yaml']) {
            const file = path.join(root, name);
            if (fs.existsSync(file)) fs.cpSync(file, path.join(cwd, name), {recursive: true});
        }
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

module.exports = {checkAdapter, checkArchitecture, windows};
if (require.main === module) checkArchitecture(...process.argv.slice(2));
