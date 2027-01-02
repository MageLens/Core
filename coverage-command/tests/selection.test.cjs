// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {readConfig, validateConfig, composerPackageRoots, vendorRoots, specPatterns, discoverSpecs, playwrightSpecMatch, playwrightSelection,
    NoSpecsError, readSelection, writeSelection, selectionOutcome} = require('@magelens/core/coverage-command/v1');

function workspace(t) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'spec project-')));
    t.after(() => fs.rmSync(root, {force: true, recursive: true}));
    function write(file, text = 'throw new Error("Spec evaluated before preparation")') {
        fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
        fs.writeFileSync(path.join(root, file), text);
    }
    return {root, write};
}

test('configuration checks all runner keys and shares JavaScript scope validation with inventory creation', t => {
    const {root, write} = workspace(t);
    const file = path.join(root, 'config.json');
    assert.deepEqual(readConfig(file), {});
    const config = {javascript: {metric: 'statements', libraries: ['lib.js'], requiredExecuted: ['main.js'],
        exclude: [{path: 'copy.js', reason: 'duplicate', replacement: 'main.js'}]}};
    write('config.json', JSON.stringify(config));
    assert.deepEqual(readConfig(file), config);
    for (const bad of [null, [], {tests: null}, {tests: {other: []}}, {tests: {playwright: []}}, {vendorRoots: 'x'}]) {
        assert.throws(() => validateConfig(bad));
    }
    for (const javascript of [null, [], {inline: false}, {metric: 'lines'}, {libraries: 'lib.js'},
        {exclude: [null]}, {exclude: [{path: 'x'}]}, {requiredExecuted: ['a', 'a']}, {libraries: ['../x']}]) {
        assert.throws(() => validateConfig({javascript}));
    }
});

test('package lists and explicit roots select the same physical directories', t => {
    const {root, write} = workspace(t);
    const paths = ['vendor/shop.example/cart', 'vendor/org_2/module-one.js'];
    for (const dir of paths) write(dir + '/src/main.js');
    write('config.json', JSON.stringify({vendorRoots: paths}));
    const configured = readConfig(path.join(root, 'config.json'));
    const packages = composerPackageRoots('shop.example/cart,,org_2/module-one.js,shop.example/cart,');
    assert.deepEqual(composerPackageRoots(), []);
    assert.deepEqual(packages, paths);
    assert.deepEqual(vendorRoots(root, {vendorRoots: packages}, {required: true}), vendorRoots(root, configured));
    const nested = paths[0] + '/src';
    assert.deepEqual(vendorRoots(root, {vendorRoots: [nested]}), [nested]);
    assert.throws(() => vendorRoots(root, {vendorRoots: [...packages, nested]}), /overlapping/);
    const missing = {vendorRoots: composerPackageRoots('shop.example/missing')};
    assert.deepEqual(vendorRoots(root, missing), []);
    assert.throws(() => vendorRoots(root, missing, {required: true}), /Missing vendor/);
    fs.symlinkSync('shop.example', path.join(root, 'vendor/link.example'));
    fs.symlinkSync('cart', path.join(root, 'vendor/shop.example/linked'));
    for (const name of ['link.example/cart', 'shop.example/linked']) {
        assert.throws(() => vendorRoots(root, {vendorRoots: composerPackageRoots(name)}), /Symlinked/);
    }
});

test('Composer separators differ between vendor and package names only for double hyphens', () => {
    const name = 'shop.example-2_org/cart--api.v2_test';
    assert.deepEqual(composerPackageRoots(',' + name + ',,' + name + ','), ['vendor/' + name]);
    const invalid = ['shop..example/cart', 'org/cart.', 'org/bad__name', 'shop--example/cart',
        'org/cart---api', 'org/bad.-name', 'org_/cart', 'org/cart-'];
    for (const value of invalid) assert.throws(() => composerPackageRoots(value), /Invalid Composer package/, value);
    validateConfig({vendorRoots: invalid.map(value => 'vendor/' + value + '/Src')});
});

test('package lists cannot select paths, malformed names or package subdirectories', () => {
    for (const name of [null, [], 1, 'cart', 'org/', '/cart', 'org/cart/src', 'org//cart', 'Org/cart',
        'org/Cart', '.org/cart', 'org/-cart', 'org/cart, bad/name', 'shop.example/..', '../cart',
        'org/cart\n', 'org/c:art', 'org/ca\\rt', 'org/cart,../outside']) {
        assert.throws(() => composerPackageRoots(name), /Composer package/);
    }
    for (const root of ['vendor/./cart', 'vendor/../cart', 'vendor/.hidden/cart', 'vendor/shop.example/../cart',
        'vendor/shop.example/cart/..', 'vendor/shop.example/cart\\src', 'vendor/shop.example/cart:src']) {
        assert.throws(() => validateConfig({vendorRoots: [root]}), /Invalid or overlapping/);
    }
});

test('only existing, disjoint, physical vendor directories are included', t => {
    const {root, write} = workspace(t);
    write('vendor/org/one/src/main.js');
    const config = {vendorRoots: ['vendor/org/one/src', 'vendor/org/missing']};
    assert.throws(() => vendorRoots(root, config, {required: true}), /Missing vendor coverage root/);
    assert.deepEqual(vendorRoots(root, config), ['vendor/org/one/src']);
    for (const roots of [['vendor/org/../other'], ['vendor/org/one', 'vendor/org/one/src'],
        ['vendor/org/one/src', 'vendor/org/one'], ['vendor/org/one', 'vendor/org/one'], ['src/org/one']]) {
        assert.throws(() => vendorRoots(root, {vendorRoots: roots}), /Invalid or overlapping/);
    }
    fs.symlinkSync('one', path.join(root, 'vendor/org/link'));
    assert.throws(() => vendorRoots(root, {vendorRoots: ['vendor/org/link/src']}), /Symlinked/);
});

for (const runner of ['cypress', 'playwright']) {
    const suffix = runner === 'cypress' ? 'cy.js' : 'spec.ts';
    const other = runner === 'cypress' ? 'playwright' : 'cypress';
    const local = runner + '/e2e/root.' + suffix;
    const defaults = ['src/**/test.' + suffix, 'src/plugin/*.' + suffix];
    const custom = 'custom/demo.' + suffix;

    test(runner + ' adds defaults, deduplicates overlaps and replaces only the selected runner', t => {
        const {root, write} = workspace(t);
        const config = {tests: {[other]: ['other/**']}};
        const options = {root, defaults, config, exclude: ['src/fixtures/**']};
        for (const file of [local, 'src/plugin/test.' + suffix, 'src/test.' + suffix, custom,
            'src/fixtures/test.' + suffix, 'src/node_modules/test.' + suffix, 'copy/' + local]) write(file);
        assert.deepEqual(discoverSpecs(runner, options).specs, [local, 'src/plugin/test.' + suffix, 'src/test.' + suffix]);
        config.tests[runner] = ['custom/*.' + suffix, custom];
        assert.deepEqual(discoverSpecs(runner, {...options, patterns: local}).specs, [custom]);
        assert.deepEqual(specPatterns(other, {config}), ['other/**']);
        assert.throws(() => discoverSpecs(runner, {...options, exclude: 'custom/**'}),
            error => error instanceof NoSpecsError && error.exitCode === 3 && error.message.includes(custom));
    });

    test(runner + ' snapshots once and checks actual files and detailed outcomes including failures', t => {
        const {root, write} = workspace(t);
        write(local);
        const file = path.join(root, 'selection.json');
        writeSelection(file, discoverSpecs(runner, {root}));
        write(runner + '/e2e/later.' + suffix);
        const saved = readSelection(file, runner);
        assert.deepEqual(saved.specs, [local]);
        assert.throws(() => writeSelection(file, saved), /EEXIST/);
        assert.throws(() => readSelection(file, other));
        const report = {schema: 1, runner, run: 'new', status: 'failed',
            specs: runner === 'cypress' ? [{path: local, tests: 1}] : [path.join(root, local)],
            totalTests: 1, totalPassed: 0, totalFailed: 1, totalPending: 0, totalSkipped: 0,
            tests: [{title: 'checkout', status: 'failed'}]};
        const check = changes => selectionOutcome(saved, {...report, ...changes}, {root, run: 'new'});
        assert.deepEqual(check({}), {status: 'failed', failed: 1, passed: 0, failedTests: ['checkout']});
        for (const change of [{runner: other}, {run: 'old'}, {specs: []}, {specs: [...report.specs, ...report.specs]},
            {specs: runner === 'cypress' ? [{path: custom, tests: 1}] : [custom]}, {tests: []}]) assert.throws(() => check(change));
        for (const change of [{schema: 2}, {specs: []}, {specs: [local, local]}, {specs: ['../x.js']}, {specs: [null]},
            {tags: '@single'}, {tags: ['missing-prefix']}, {tags: [null]}]) {
            write('selection.json', JSON.stringify({...saved, ...change}));
            assert.throws(() => readSelection(file, runner));
        }
    });
}

test('native Cypress patterns keep ordered negations and checkout-relative exclusions', t => {
    const {root, write} = workspace(t);
    for (const file of ['one.cy.js', 'two.cy.js', 'ignored.cy.js']) write(file);
    const patterns = [path.join(root, '*.cy.js'), '!two.cy.js'];
    const options = {root, patterns, exclude: ['ignored.cy.js']};
    assert.deepEqual(discoverSpecs('cypress', options).specs, ['one.cy.js']);
    patterns.push('two.cy.js');
    assert.deepEqual(discoverSpecs('cypress', options).specs, ['one.cy.js', 'two.cy.js']);
});

test('directory exclusions apply even when discovery starts inside the omitted directory', t => {
    const {root, write} = workspace(t);
    write('specs/omit/hidden.cy.js');
    write('specs/keep.cy.js');
    const inside = 'specs/omit/*.cy.js';
    for (const options of [{patterns: [inside], exclude: ['specs/omit']}, {patterns: [inside, '!specs/omit']}]) {
        assert.throws(() => discoverSpecs('cypress', {root, ...options}),
            error => error instanceof NoSpecsError && error.exitCode === 3);
    }
    assert.deepEqual(discoverSpecs('cypress', {root, patterns: ['specs', '!specs/omit']}).specs, ['specs/keep.cy.js']);
});

test('Cypress extglobs and negated character classes preserve native matching', t => {
    const {root, write} = workspace(t);
    for (const name of ['keep', 'skip', 'suite']) write('specs/' + name + '.cy.js');
    for (const [pattern, expected] of [
        ['specs/**/!(skip).cy.js', ['specs/keep.cy.js', 'specs/suite.cy.js']],
        ['specs/**/[!s]*.cy.js', ['specs/keep.cy.js']]
    ]) {
        assert.deepEqual(discoverSpecs('cypress', {root, patterns: [pattern]}).specs, expected);
        assert.deepEqual(discoverSpecs('cypress', {root, config: {tests: {cypress: [pattern]}}}).specs, expected);
    }
    for (const pattern of ['!../outside', 'specs/!(..|skip)/x', 'specs/!(skip)/../x']) {
        assert.throws(() => discoverSpecs('cypress', {root, patterns: [pattern]}), /Invalid checkout-relative/);
    }
});

test('rejects unsafe and malformed globs, symlinks and non-spec files', t => {
    const {root, write} = workspace(t);
    for (const pattern of ['../test.js', './test.js', '/abs/*', 'C:/tests', 'src\\x', 'src//x', '{src,../x}/a',
        'test\0', 'unclosed[', 'bad{glob]', '', 1, '!ignored']) {
        assert.throws(() => specPatterns('playwright', {config: {tests: {cypress: [pattern]}}}));
    }
    write('tests/a.js');
    write('tests/a.txt');
    fs.symlinkSync('tests', path.join(root, 'alias'));
    fs.symlinkSync('a.js', path.join(root, 'tests/link.js'));
    for (const patterns of ['alias/*.js', 'tests/link.js', 'tests/a.txt']) {
        assert.throws(() => discoverSpecs('cypress', {root, patterns}), /Symlinked|Invalid browser spec/);
    }
});

test('saved Playwright directories must stay inside the checkout and contain their project files', t => {
    const {root} = workspace(t);
    const specs = ['specs/one.spec.js'];
    const save = (rootDir, testDir) => writeSelection(path.join(root, 'selection'), {
        schema: 1, runner: 'playwright', rootDir, specs, projects: [{name: 'one', testDir, specs}]
    });
    assert.throws(() => save('../outside', 'specs'), /Invalid Playwright test directory/);
    assert.throws(() => save('.', '/specs'), /Invalid Playwright test directory/);
    assert.throws(() => save('.', 'spec'), /outside saved test directory/);
    save('.', 'specs');
});

test('Playwright validates shared files in each project against both discovery and the filtered plan', t => {
    const {root} = workspace(t);
    const shared = 'shared.spec.js';
    const a = {name: 'a', specs: [shared]}, b = {name: 'b', specs: [shared]};
    const selection = {schema: 1, runner: 'playwright', specs: [shared], grepSpecs: [], projects: [a, {...b, filtered: true}]};
    const plan = {schema: 1, runner: 'playwright', run: 'new', specs: [shared], projects: [a, {...b, specs: []}]};
    const report = {...plan, status: 'passed', totalTests: 1, totalPassed: 1, totalFailed: 0,
        totalPending: 0, totalSkipped: 0, tests: [{status: 'passed'}]};
    const check = (projects, planned = plan.projects) => selectionOutcome(selection, {...report, projects},
        {root, run: 'new', plan: {...plan, projects: planned}});
    assert.equal(check(plan.projects).status, 'passed');
    assert.throws(() => check(undefined), /Playwright project/);
    assert.throws(() => check([a, b]), /Playwright project/);
    const swapped = [{...a, specs: []}, b];
    assert.throws(() => check(swapped, swapped), /Playwright project/);
    assert.throws(() => check([a, b], [a, b]), /project counts/);
});

test('Playwright only permits a current plan to omit files subject to grep in every project', async t => {
    const {root, write} = workspace(t);
    const shared = 'shared.spec.ts', other = '.hidden/other.spec.js';
    write(shared);
    write(other);
    write('playwright.config.cjs', `module.exports = {projects: [
        {testMatch:'**/shared.spec.ts'}, {grep:/tag/}, {default:false, testMatch:'**/other.spec.js'}
    ]};`);
    const selection = await playwrightSelection({root});
    assert.deepEqual(selection.grepSpecs, [other]);
    const report = {schema: 1, runner: 'playwright', run: 'new', specs: [shared], status: 'passed',
        totalTests: 1, totalPassed: 1, totalFailed: 0, totalPending: 0, totalSkipped: 0, tests: [{status: 'passed'}]};
    const check = plan => selectionOutcome(selection, report, {root, run: 'new', plan});
    const plan = {schema: 1, runner: 'playwright', run: 'new', specs: [shared]};
    assert.equal(check(plan).status, 'passed');
    for (const change of [{run: 'old'}, {specs: [other]}, {specs: [shared, 'extra.js']}, {schema: 2}]) {
        assert.throws(() => check({...plan, ...change}));
    }
    fs.unlinkSync(path.join(root, other));
    assert.throws(() => check(plan));
});

for (const [pattern, expected, omitted] of [
    ['specs/**/[!s]*.spec.ts', ['specs/keep.spec.ts'], ['specs/nested/skip.spec.ts']],
    ['ranges/{01..03}.spec.ts', ['ranges/01.spec.ts', 'ranges/02.spec.ts', 'ranges/03.spec.ts'],
        ['ranges/01XX03.spec.ts', 'ranges/1.spec.ts', 'ranges/04.spec.ts']],
    ['specs', ['specs/login.spec.ts', 'specs/nested/other.spec.mjs'], ['specs/README.md', 'specs/nested/data.json']]
]) {
    test('Playwright matchers agree with discovery for ' + pattern, t => {
        const {root, write} = workspace(t);
        const files = [...expected, ...omitted, 'copy/' + expected[0]];
        for (const file of files) write(file);
        const options = {root, config: {tests: {playwright: [pattern]}}};
        assert.deepEqual(discoverSpecs('playwright', options).specs, expected);
        const matchers = playwrightSpecMatch(options);
        assert.deepEqual(files.filter(file => matchers.some(re => re.test(path.join(root, file)))), expected);
    });
}

test('a directory with only assets is an empty suite, but an explicit asset is invalid', t => {
    const {root, write} = workspace(t);
    write('specs/README.md');
    for (const runner of ['cypress', 'playwright']) {
        assert.throws(() => discoverSpecs(runner, {root, patterns: 'specs'}),
            error => error instanceof NoSpecsError && error.exitCode === 3);
        assert.throws(() => discoverSpecs(runner, {root, patterns: 'specs/README.md'}), /Invalid browser spec path/);
    }
});

test('Playwright matchers anchor root and adapter globs and honor configured replacements', t => {
    const {root} = workspace(t);
    const matches = (file, config) => playwrightSpecMatch({root, config, defaults: ['src/**/*.spec.ts']})
        .some(pattern => pattern.test(path.join(root, file)));
    assert.ok(matches('playwright/e2e/.hidden/cart.spec.js'));
    assert.ok(matches('src/cart.spec.ts'));
    assert.ok(!matches('fixtures/playwright/e2e/cart.spec.ts'));
    const config = {tests: {playwright: ['checks/*.check.js']}};
    assert.ok(matches('checks/one.check.js', config));
    assert.ok(!matches('playwright/e2e/cart.spec.ts', config));
});

test('source exclusions separate runner code from framework folders and unrelated names', () => {
    const {sourceExclusion} = require('@magelens/core/coverage-command/v1/config');
    const excluded = sourceExclusion({directories: ['Build']});
    for (const file of ['Build/x.php', 'a/Build/x.js', 'src\\playwright\\helper.mjs', 'cypress/hooks.cts', 'f.cy.js', 'f.spec.ts'])
        assert.ok(excluded(file), file);
    for (const file of ['Build.php', 'src/build/x.js', 'cypress/a.php', 'demo.test.js', 'spec.js', 'f.cy.jsx', 'playwrightHelpers/a.js'])
        assert.equal(excluded(file), false, file);
    const tests = sourceExclusion({script: /\.[cm]?[jt]sx?$/, testSuffix: true, exclude: file => file.startsWith('tmp/')});
    assert.ok(tests('tmp\\index.html'));
    assert.ok(tests('a.test.jsx'));
    assert.equal(tests('cypress/a.js', {includeSupport: true}), false);
    assert.ok(tests('cypress/a.cy.js', {includeSupport: true}));
    assert.ok(sourceExclusion({supportTrees: true})('playwright/data.json'));
});
