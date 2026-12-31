// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawnSync, execFileSync} = require('node:child_process');

// Match the computation itself, independent of how a small helper is named,
// wrapped or exported. An expression-bodied arrow and a return statement
// have the same signature. Blocks also cover procedures with side effects.
function computation(tokens, start, block) {
    // Limit lookahead at each candidate in untrusted, possibly malformed files.
    let depth = 0, end = start;
    for (; end < tokens.length; end++) {
        const token = tokens[end];
        if (token === '}') break;
        if (!block && !depth && ([';', ',', ')', ']'].includes(token) ||
            (tokens[end - 1] === ')' && /^\w/.test(token)))) break;
        if (end - start >= 96 || token === '{' || /^(if|for|while|switch|case|catch|trap|exit)$/.test(token)) return;
        if (token === '(' || token === '[') depth++;
        if (token === ')' || token === ']') depth--;
    }
    if (depth) return;
    if (tokens[end - 1] === ';') end--;
    if (block && !tokens.slice(start, end).includes(';')) return;
    // A helper returning a single intermediate value has the same body.
    if (block && /^(const|let|var)$/.test(tokens[start]) && tokens[start + 2] === '=' &&
        tokens[end - 3] === ';' && tokens[end - 2] === 'return' && tokens[end - 1] === tokens[start + 1]) {
        start += 3;
        end -= 3;
    }
    while (tokens[start] === '(' && tokens[end - 1] === ')') {
        let close = start;
        do {
            if (tokens[close] === '(') depth++;
            if (tokens[close] === ')') depth--;
        } while (++close < end && depth);
        if (close !== end || depth) break;
        start++;
        end--;
    }

    // Retain API names and literal values. The same API may be imported
    // directly or called on a module object.
    if (tokens[start + 1] === '.' && tokens[start + 3] === '(') start += 2;
    const names = new Map(), expression = [];
    let calls = 0, arithmetic = 0;
    for (let j = start; j < end; j++) {
        const token = tokens[j];
        if (token === '(' || token === '[') depth++;
        if (token === ')' || token === ']') depth--;
        if (/^[+*/%-]$/.test(token) && /^[\w)\]]/.test(tokens[j - 1]) && /^[\w(]/.test(tokens[j + 1])) arithmetic++;
        if (/^['"]/.test(token)) expression.push(JSON.stringify(token.slice(1, -1)));
        else if (!/^[a-zA-Z_]\w*$/.test(token)) expression.push(token);
        else if (tokens[j + 1] === '(') {
            expression.push(token);
            if (!depth) calls++;
        } else if (tokens[j - 1] === '.') expression.push(token);
        else {
            if (!names.has(token)) names.set(token, names.size);
            expression.push('#' + names.get(token));
        }
    }
    // A single call with nested arguments is ordinary delegation.
    if (calls >= 2 || arithmetic >= 2) return 'expression ' + expression.join(' ');
}

// Shell steps can be folded into one Docker RUN instruction, separated
// with && or written as successive commands in a script.
function commandPairs(source, result) {
    let previous;
    for (const step of source.replace(/\\\r?\n/g, ' ').split(/\n|&&/)) {
        const command = step.trim().replace(/^RUN\s+/, '').replace(/\s+/g, ' ');
        if (!command || command.startsWith('#')) continue;
        if (previous && /^[\w./-]+ /.test(command) && /^[\w./-]+ /.test(previous)) {
            const pair = previous + ' && ' + command;
            // Require concrete options or paths, beyond the repeated two-command shape.
            if ((pair.match(/ (?:--?[a-zA-Z]|\/\w)/g) || []).length >= 3) result.add('steps ' + pair);
        }
        previous = command;
    }
}

// Compare token sequences across production files, independent of comments,
// formatting, variable renames and literal diagnostics. Keep language control
// flow and API operations so ordinary imports and delegation are not clones.
function windows(source, file = '') {
    // Tokenize strings before removing comments, so quoted URLs and shell
    // parameter expansion do not eat the following implementation.
    const all = source.match(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\/\*[^]*?\*\/|\/\/[^\n]*|(?:^|[ \t])#[^\n]*|[a-zA-Z_]\w*|&&|\|\||=>|==|!=|[^\s]/gm) || [];
    const tokens = all.filter(t => !/^(?:\/[/*]|\s*#.)/.test(t));
    const result = new Set();
    for (let i = 0; i + 48 <= tokens.length; i++) {
        const chunk = tokens.slice(i, i + 48);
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
    for (let i = 0; i < tokens.length; i++) {
        const block = tokens[i] === '{' && [')', '=>'].includes(tokens[i - 1]);
        if (!block && tokens[i] !== 'return' && tokens[i] !== '=>') continue;
        const key = computation(tokens, i + 1, block);
        if (key) result.add(key);
    }
    if (/\.(?:ba)?sh$/.test(file) || /^#!.*sh|^\s*RUN\s|^\w+\s*\(\s*\)\s*\{/m.test(source)) commandPairs(source, result);
    return result;
}

function productionScript(file, source) {
    if (source.includes('\0')) return false;
    return /(?:\.(?:[cm]?[jt]sx?|php|phtml|sh|bash|py)|(?:^|\/)Dockerfile)$/.test(file)
        || /^#!|^\s*(?:function\s+|\w+\s*\(\s*\)\s*\{)|\b(?:function\s*\w*\([^)]*\)\s*\{|require\(|module\.exports|RUN\s+)|=>/m.test(source);
}

const core = path.resolve(__dirname, '../..');
function coreSources() {
    // Walk the tool trees without descending into live fixture directories.
    function walk(directory) {
        return fs.readdirSync(path.join(core, directory), {withFileTypes: true}).flatMap(entry => {
            const file = path.join(directory, entry.name);
            if (!entry.isDirectory()) return entry.isFile() ? [file] : [];
            return ['tests', 'node_modules'].includes(entry.name) ? [] : walk(file);
        });
    }
    const directories = new Set(require('../../package.json').files.map(entry => entry.split('/')[0]));
    return [...directories].flatMap(walk);
}

function checkArchitecture(...roots) {
    const owners = new Map();
    const exact = new Map();
    function scan(root, files) {
        const current = new Map();
        for (const file of files) {
            const absolute = path.join(root, file);
            if (!file || !fs.lstatSync(absolute).isFile()) continue;
            const source = fs.readFileSync(absolute, 'utf8');
            if (!productionScript(file, source)) continue;
            // Tooling and test fixtures must not carry a production copy in
            // either direction. Do not compare test scaffolds to one another.
            const scaffold = /\.(?:test|spec)\./.test(file) ||
                (/(?:^|\/)(?:tests?|__tests__)(?:\/|$)/.test(file) && !source.includes('@magelens/core/'));
            const body = source.replace(/^\s*(?:\/\*[^]*?\*\/|\/\/[^\n]*|#[^\n]*)/gm, '').trim();
            // Identical calls are the intended replacement for identical implementations.
            const delegates = /^<\?php\s+(?:declare\(strict_types=1\);\s+)?require(?:_once)?\s+['"][^'"]+['"];?$/.test(body) ||
                /^require\(['"]@magelens\/core\/[^'"]+['"]\)\.\w+\(\);?$/.test(body) ||
                /^source "\$\(dirname "\$0"\)\/common"\s+dc "\$@"$/.test(body);
            const copy = exact.get(body);
            if (!delegates && body && copy && copy.root !== root && !(scaffold && copy.scaffold))
                throw new Error('Duplicate implementation in ' + absolute + ' and ' + exact.get(body).absolute);
            if (body && (!copy || !scaffold)) exact.set(body, {root, absolute, scaffold});
            if (root !== core && !scaffold) {
                if (/\.collectFilesForProject\s*\(|\bcypress\.run\s*\(|\b(?:warmupPlaywright|cypressResults|playwrightResults|playwrightBrowser)\s*\(/.test(source))
                    throw new Error('Local runner implementation in ' + file);
                if (['bin/run-coverage', 'bin/install', 'install.sh'].includes(file.replace(/^compose\//, '')) &&
                    !(file === 'install.sh' && files.includes('compose/install.sh')) &&
                    !(file.endsWith('install.sh') && files.includes(path.join(path.dirname(file), 'bin/install')))) {
                    assert.match(source, /core_(?:coverage|installation)_command\b/, file);
                    assert.doesNotMatch(source, /\b(?:for\s+\w+\s+in\s+"\$@"|while\s+.*\$#)/, file);
                }
            }
            for (const key of windows(source, file)) {
                const previous = owners.get(key);
                if (previous && !(scaffold && previous.scaffold)) {
                    const kind = key.startsWith('expression ') ? 'computation' :
                        key.startsWith('steps ') ? 'command sequence' : 'control flow';
                    throw new Error('Shared ' + kind + ' in ' + absolute + ' and ' + previous.absolute);
                }
                if (!scaffold || !current.has(key)) current.set(key, {absolute, scaffold});
            }
        }
        for (const [key, owner] of current) if (!owner.scaffold || !owners.has(key)) owners.set(key, owner);
    }
    scan(core, coreSources());
    for (const root of roots) {
        const files = execFileSync('git', ['ls-files', '-z'], {cwd: root, encoding: 'utf8'}).split('\0');
        scan(root, files);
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

module.exports = {assertSourcePaths, seedLoader, checkAdapter, checkArchitecture, windows, registerWarmupTests};
if (require.main === module) checkArchitecture(...process.argv.slice(2));
