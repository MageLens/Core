// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.
const {execFileSync} = require('node:child_process');
const path = require('node:path');

// Synchronization can run before npm installation. Share the host's schema
// rules without loading any dependency from the project being synchronized.
function npmPins({CORE_VERSION: version, CORE_SHA512: digest, CORE_REVISION: revision}, packages) {
    const url = execFileSync('bash', ['-ec', `
        source "$1"
        core_select_package "$2" "$3" "$4" curl
        shift 4
        while (( $# )); do
            core_validate_pin version "$1" "$2" || { echo "Missing or invalid configured version for $1" >&2; exit 1; }
            shift 2
        done
        printf '%s' "$CORE_ARCHIVE_URL"
    `, 'pins', path.join(__dirname, 'index.sh'), version ?? '', digest ?? '', revision ?? '',
        ...Object.entries(packages).flat().map(value => value ?? '')], {encoding: 'utf8', stdio: ['ignore','pipe','pipe']});
    return {url, version, integrity: 'sha512-' + Buffer.from(digest, 'hex').toString('base64')};
}
module.exports = {npmPins};
