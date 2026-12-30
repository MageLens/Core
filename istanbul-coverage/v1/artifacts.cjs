// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {createHash} = require('node:crypto');

function digest(bytes) {
    return createHash('sha256').update(bytes).digest('hex');
}

module.exports = {digest};
