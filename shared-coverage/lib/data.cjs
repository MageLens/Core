// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const reportSchemaVersion = 1;

function versionReportData(data) {
    return {...data, schemaVersion: reportSchemaVersion};
}

module.exports = {reportSchemaVersion, versionReportData};
