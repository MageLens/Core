// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {execFileSync} = require('node:child_process');

function viewerPort(environment) {
    return environment.RUNNER_VIEW_PORT || environment.CYPRESS_VIEW_PORT;
}

function composePorts(environment) {
    const settings = {...environment, RUNNER_VIEW_PORT: viewerPort(environment)};
    const keys = ['APPLICATION_PORT', 'APPLICATION_HTTPS_PORT', 'RUNNER_VIEW_PORT'];
    const values = execFileSync('bash', ['-ec', `
        source ./index.sh
        APPLICATION_PORT=$1 APPLICATION_HTTPS_PORT=$2 RUNNER_VIEW_PORT=$3
        core_compose_ports normalize
        echo "$APPLICATION_PORT $APPLICATION_HTTPS_PORT $RUNNER_VIEW_PORT"
    `, 'ports', ...keys.map(key => settings[key] || '')],
    {cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']}).trim().split(' ');
    return Object.fromEntries(keys.map((key, index) => [key, values[index]]));
}

module.exports = {composePorts, viewerPort};
