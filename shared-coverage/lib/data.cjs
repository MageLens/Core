// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');

// Evidence may change between stages. Never reuse the module cache.
function readJson(file) {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function jsonReader(directory) {
    return file => readJson(path.join(directory, file));
}

// The directory renderer escapes literal '<' inside its JSON payload.
function directoryData(html, missing = 'Missing directory report data') {
    const match = html.match(/<script type="application\/json" id="coverage-data">([^<]*)<\/script>/);
    if (!match) throw new Error(missing);
    return JSON.parse(match[1]);
}

const reportSchemaVersion = 1;

function versionReportData(data) {
    return {...data, schemaVersion: reportSchemaVersion};
}

module.exports = {readJson, jsonReader, directoryData, reportSchemaVersion, versionReportData};
