#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
source "$here/../../v1/warden.sh"
project=$(mktemp -d "${RUNNER_TEMP:?Run on a disposable Warden host}/magelens-warden-XXXXXXXX")
project_name=$(basename "$project" | tr '[:upper:]' '[:lower:]')
export MAGELENS_WARDEN_PROJECT="$project"
mkdir -p "$project/.warden" "$project/web/pub"
cp "$here/warden-env.yml" "$project/.warden/warden-env.yml"
cat > "$project/.env" <<EOF
WARDEN_ENV_NAME=$project_name
WARDEN_ENV_TYPE=magento2
WARDEN_WEB_ROOT=/web
TRAEFIK_DOMAIN=smoke.test
TRAEFIK_SUBDOMAIN=app
PHP_VERSION=8.4
NODE_VERSION=16
WARDEN_DB=0
WARDEN_REDIS=0
WARDEN_ELASTICSEARCH=0
WARDEN_ELASTICHQ=0
WARDEN_OPENSEARCH=0
WARDEN_RABBITMQ=0
WARDEN_VARNISH=0
EOF
printf '%s\n' '<?php echo "Warden ", PHP_SAPI, "\n";' > "$project/web/pub/index.php"

# Use Docker as an independent observer of the selected Compose project.
project_filter="label=com.docker.compose.project=$project_name"
assert_project_empty() {
    local containers networks volumes
    containers=$(docker ps -aq --filter "$project_filter") || return
    networks=$(docker network ls -q --filter "$project_filter") || return
    volumes=$(docker volume ls -q --filter "$project_filter") || return
    [[ -z "$containers$networks$volumes" ]] || { echo 'Unexpected smoke project resources' >&2; return 1; }
}
service_instance() {
    local id
    id=$(docker ps -q --filter "$project_filter" --filter "label=com.docker.compose.service=$1") || return
    docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$id"
}
check_browser() {
    runner_exec node -e '
        const assert = require("node:assert/strict");
        const {chromium} = require("playwright");
        (async () => {
            const browser = await chromium.launch({executablePath: "/opt/google/chrome/chrome"});
            try {
                const page = await browser.newPage();
                const response = await page.goto("http://nginx/index.php");
                assert.equal(response.status(), 200);
                assert.equal((await page.locator("body").innerText()).trim(), "Warden fpm-fcgi");
                console.log("Chrome " + browser.version() + " received the PHP-FPM response through nginx");
            } finally {
                await browser.close();
            }
        })().catch(error => { console.error(error); process.exitCode = 1; });
    '
}
expect_missing_php() {
    if restart_php_process; then
        echo 'A missing PHP service was reported as restarted' >&2
        return 1
    fi
    local ids
    ids=$(docker ps -aq --filter "$project_filter" --filter label=com.docker.compose.service=php-fpm) || return
    [[ -z "$ids" ]] || { echo 'PHP restart created a container' >&2; return 1; }
}
down() (cd "$project" && warden env down --volumes)

assert_project_empty
trap down EXIT
start_environment
php_exec -e 'SMOKE_VALUE=two words' php -r 'exit(getenv("SMOKE_VALUE") === "two words" ? 0 : 1);'
web_exec nginx -t
check_browser

php_before=$(service_instance php-fpm)
nginx_before=$(service_instance nginx)
runner_before=$(service_instance runner)
restart_php_process
php_after=$(service_instance php-fpm)
[[ "${php_after%% *}" == "${php_before%% *}" && "${php_after#* }" != "${php_before#* }" ]]
[[ "$(service_instance nginx)" == "$nginx_before" && "$(service_instance runner)" == "$runner_before" ]]
check_browser
echo 'Only PHP-FPM restarted and the application responds again'

(cd "$project" && warden env rm --stop --force php-fpm)
expect_missing_php
[[ "$(service_instance nginx)" == "$nginx_before" && "$(service_instance runner)" == "$runner_before" ]]
down
assert_project_empty
expect_missing_php
assert_project_empty
trap - EXIT
echo 'PHP restart left the absent container and network absent, and project cleanup passed'
