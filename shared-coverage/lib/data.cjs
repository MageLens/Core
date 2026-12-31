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

const reportSchemaVersion = 1;

function versionReportData(data) {
    return {...data, schemaVersion: reportSchemaVersion};
}

module.exports = {readJson, jsonReader, reportSchemaVersion, versionReportData};
