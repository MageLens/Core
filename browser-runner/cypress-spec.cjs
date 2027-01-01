// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const path = require('node:path');

// Cypress reads process.env while it runs. Queue complete checks so a second
// caller cannot inherit a fixture URL or clear the first caller's evidence.
let pending = Promise.resolve();
function serializeCheck(check) {
    return (...args) => {
        const result = pending.then(() => check(...args));
        pending = result.catch(() => {}); // A failure only rejects its own caller.
        return result;
    };
}

function launchCypress(cypress, options) {
    return cypress.run({...options, browser: 'chrome-for-testing', headed: true});
}

async function runSpec(cypress, {project, spec, baseUrl, ...options}) {
    const previous = {CYPRESS_BASE_URL: process.env.CYPRESS_BASE_URL, CYPRESS_SPEC_PATTERN: process.env.CYPRESS_SPEC_PATTERN};
    try {
        // Cypress applies the environment pattern even to explicitly selected specs.
        process.env.CYPRESS_SPEC_PATTERN = spec;
        if (baseUrl == null) delete process.env.CYPRESS_BASE_URL;
        else process.env.CYPRESS_BASE_URL = baseUrl;
        return await launchCypress(cypress, {...options, project, spec: path.join(project, spec)});
    } finally {
        for (const [key, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[key];
            else process.env[key] = value;
        }
    }
}

function verifyExecution(result, project, spec, titles) {
    assert.ok(!result.failures, result.message || 'Cypress failed to run');
    assert.equal(result.runs?.length, 1, 'Expected exactly one Cypress spec');
    const [run] = result.runs;
    assert.equal(run.spec.absolute, path.join(project, spec), 'Unexpected Cypress spec');
    assert.equal(run.spec.relative, spec, 'Unexpected Cypress spec');
    assert.ok(!run.error, 'Cypress reported a spec error');
    assert.deepEqual(run.tests.map(({title, state}) => ({title, state})),
        titles.map(title => ({title: [title], state: 'passed'})), 'Unexpected Cypress tests or outcomes');
}

module.exports = {launchCypress, serializeCheck, runSpec, verifyExecution};
