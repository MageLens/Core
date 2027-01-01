// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const {readJson} = require('../../shared-coverage/lib/data.cjs');
const path = require('node:path');
const {validateScopeConfig} = require('../../istanbul-coverage/v1/config.cjs');

const roots = {
    cypress: 'cypress/e2e/**/*.cy.js',
    playwright: 'playwright/e2e/**/*.spec.{js,ts}'
};

function checkRunner(runner) {
    if (typeof runner !== 'string' || !Object.hasOwn(roots, runner)) throw new Error('Unknown browser runner: ' + runner);
}

function checkObject(value, label) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' must be an object');
}

function validRelativePath(name) {
    return typeof name === 'string' && !/[\\:\x00-\x1f]/.test(name) &&
        !name.split('/').some(part => !part || part === '.' || part === '..');
}

function checkPattern(pattern) {
    if (!validRelativePath(pattern) || !pattern.trim() || pattern.startsWith('!') ||
        /(?:^|[/{,(|])\.\.(?:[/},)|]|$)/.test(pattern)) {
        throw new Error('Invalid checkout-relative test pattern: ' + pattern);
    }
    const stack = [];
    for (const character of pattern) {
        if ('[{('.includes(character)) stack.push(character);
        if (']})'.includes(character) && stack.pop() !== ({']': '[', '}': '{', ')': '('})[character]) {
            throw new Error('Invalid test glob: ' + pattern);
        }
    }
    if (stack.length) throw new Error('Invalid test glob: ' + pattern);
}

// Package lists select whole Composer packages. Explicit filesystem roots can
// also name mixed-case directories and subdirectories within a package.
function composerPackageRoots(value = '') {
    if (typeof value !== 'string') throw new Error('Expected comma-separated Composer package names');
    const packages = new Set(value.split(',').filter(Boolean));
    return [...packages].map(name => {
        // Composer permits a double hyphen only in the package component.
        if (!/^[a-z0-9]+(?:[_.-][a-z0-9]+)*\/[a-z0-9]+(?:(?:[_.]|-{1,2})[a-z0-9]+)*$/.test(name)) {
            throw new Error('Invalid Composer package name: ' + name);
        }
        return 'vendor/' + name;
    });
}

function validateConfig(config) {
    checkObject(config, 'Coverage configuration');
    const {tests = {}, vendorRoots = [], javascript = {}} = config;
    checkObject(tests, 'tests');
    for (const [runner, patterns] of Object.entries(tests)) {
        checkRunner(runner);
        if (!Array.isArray(patterns) || !patterns.length) throw new Error('Expected nonempty tests.' + runner);
        patterns.forEach(checkPattern);
    }
    if (!Array.isArray(vendorRoots)) throw new Error('vendorRoots must be an array');
    const seen = [];
    for (const root of vendorRoots) {
        if (!validRelativePath(root) || !/^vendor\/[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(root)
            || seen.some(other => other === root || other.startsWith(root + '/') || root.startsWith(other + '/'))) {
            throw new Error('Invalid or overlapping vendor coverage root: ' + root);
        }
        seen.push(root);
    }
    validateScopeConfig(javascript);
    return config;
}

function readConfig(file = 'coverage.config.json') {
    return validateConfig(fs.existsSync(file) ? readJson(file) : {});
}

function vendorRoots(source, config, {required = false} = {}) {
    const base = path.resolve(source);
    return (validateConfig(config).vendorRoots ?? []).filter(root => {
        let current = base;
        for (const part of root.split('/')) {
            current = path.join(current, part);
            const stat = fs.lstatSync(current, {throwIfNoEntry: false});
            if (!stat && required) throw new Error('Missing vendor coverage root: ' + root);
            if (!stat) return false;
            if (!stat.isDirectory()) throw new Error('Symlinked or invalid vendor directory: ' + current);
        }
        if (fs.realpathSync(current) !== current) throw new Error('Symlinked source: ' + current);
        return true;
    });
}

function specPatterns(runner, {config = {}, defaults = []} = {}) {
    checkRunner(runner);
    const explicit = validateConfig(config).tests?.[runner];
    if (explicit) return [...new Set(explicit)];
    if (!Array.isArray(defaults)) throw new Error('Expected default test patterns');
    defaults.forEach(checkPattern);
    return [...new Set([roots[runner], ...defaults])];
}

// Source coverage and native spec discovery have different inventories.
// Helpers may be inventoried for explicit exclusions without being measured.
function sourceExclusion({directories = [], script = /\.[cm]?[jt]s$/, testSuffix = false, supportTrees = false, exclude} = {}) {
    const ignored = new Set(directories);
    const suffixes = testSuffix ? ['cy', 'spec', 'test'] : ['cy', 'spec'];
    return (file, options = {}) => {
        const name = file.replaceAll('\\', '/');
        const parts = name.split('/');
        const basename = parts.pop();
        if (parts.some(part => ignored.has(part)) || exclude?.(name, options)) return true;
        const code = script.test(basename);
        if (!options.includeSupport && (supportTrees || code) && parts.some(part => Object.hasOwn(roots, part))) return true;
        return code && suffixes.some(suffix => basename.slice(0, basename.lastIndexOf('.')).endsWith('.' + suffix));
    };
}

module.exports = {validRelativePath, sourceExclusion, readConfig, validateConfig, composerPackageRoots, vendorRoots,
    specPatterns, checkPattern, checkRunner};
