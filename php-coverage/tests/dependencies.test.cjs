// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

test('Core ships one exact PCOV and report toolchain', () => {
    const tools = '@magelens/core/php-coverage/v1';
    const manifest = require(`${tools}/composer.json`);
    const lock = JSON.parse(fs.readFileSync(require.resolve(`${tools}/composer.lock`), 'utf8'));
    const pcov = manifest.require['ext-pcov'];
    const coverage = manifest.require['phpunit/php-code-coverage'];
    for (const version of [pcov, coverage]) assert.match(version, /^\d+\.\d+\.\d+$/);
    assert.match(manifest.extra['pcov-source-sha256'], /^[a-f0-9]{64}$/);
    assert.equal(lock.platform['ext-pcov'], pcov);
    assert.equal(lock.packages.find(pkg => pkg.name === 'phpunit/php-code-coverage').version, coverage);
    for (const file of ['build-pcov.sh', 'verify.php']) {
        assert.ok(fs.statSync(require.resolve(`${tools}/${file}`)).isFile());
    }
});
