// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {reporter, selectedSuite} = require('./index.cjs');
module.exports = reporter({directory: process.env.CORE_NATIVE_RESULTS,
    runId: selectedSuite(process.env.CORE_SELECTION, 'playwright', process.env.CORE_SELECTION_ID).id});
