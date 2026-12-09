#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Source from a host command with MAGELENS_WARDEN_PROJECT set to the project root.
warden_env() (
    if [[ ${MAGELENS_WARDEN_PROJECT:-} != /* ]]; then
        printf '%s\n' 'Set MAGELENS_WARDEN_PROJECT to the absolute Warden project root.' >&2
        return 1
    fi
    cd -- "$MAGELENS_WARDEN_PROJECT" || return
    # Warden searches parent directories. Never fall through to a different project.
    if [[ ! -f .env ]] || ! grep -q '^WARDEN_ENV_NAME=' .env || ! grep -q '^WARDEN_ENV_TYPE=' .env; then
        printf '%s\n' 'The selected directory needs a Warden project .env.' >&2
        return 1
    fi
    warden env "$@"
)

warden_exec() {
    local service=$1 options=()
    shift
    while [[ ${1-} == -e ]]; do
        if (( $# < 2 )); then
            printf '%s\n' 'Expected a variable after -e.' >&2
            return 2
        fi
        options+=(-e "$2")
        shift 2
    done
    warden_env exec -T ${options[@]+"${options[@]}"} "$service" "$@"
}

php_exec() { warden_exec php-fpm "$@"; }
web_exec() { warden_exec nginx "$@"; }
runner_exec() { warden_exec runner "$@"; }

# Compose --wait accepts running containers without a health check, including stock Warden services.
warden_require_healthy() {
    local service states state
    for service in "$@"; do
        states=$(warden_env ps --format '{{.State}} {{.Health}}' "$service") || return
        while IFS= read -r state; do
            if [[ "$state" != 'running healthy' ]]; then
                printf 'MageLens requires a running %s service with a passing health check.\n' "$service" >&2
                return 1
            fi
        done <<< "$states"
    done
}

start_environment() {
    local services service
    services=$(warden_env config --services) || return 1
    for service in php-fpm nginx runner; do
        if ! grep -Fxq "$service" <<< "$services"; then
            printf 'Enable the %s service in the selected Warden project before starting coverage.\n' "$service" >&2
            return 1
        fi
    done

    # Start the configured stack, including the project's chosen cache and search services.
    if warden_env up -d --wait --wait-timeout 180 && warden_require_healthy php-fpm nginx runner; then
        return 0
    fi
    warden_env logs --tail 80 php-fpm nginx runner >&2 || true
    return 1
}

restart_php_process() {
    warden_env restart --no-deps -t 60 php-fpm || return
    warden_env up -d --no-deps --wait --wait-timeout 60 php-fpm || return
    warden_require_healthy php-fpm
}
