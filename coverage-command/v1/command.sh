#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Source from Bash 3.2+. No installation, profile or Docker lookup at load time.
_core_command_error() {
    printf '%s\n' "$*" >&2
    return 1
}

core_install_options() {
    local option kind='' runner=''
    CORE_HELP=0
    for option in "$@"; do
        case "$option" in
            --help|-h)
                printf '%s\n' 'Install [--demo|--application] [--cypress|--playwright]'
                CORE_HELP=1
                return 0 ;;
            --demo|--application)
                [[ -z "$kind" || "$kind" == "${option#--}" ]] || { _core_command_error 'Choose either demo or application.'; return 1; }
                kind=${option#--} ;;
            --cypress|--playwright)
                [[ -z "$runner" || "$runner" == "${option#--}" ]] || { _core_command_error 'Choose one browser runner.'; return 1; }
                runner=${option#--} ;;
            *) _core_command_error "Unknown installer option: $option. Use --help."; return 1 ;;
        esac
    done
    CORE_KIND=${kind:-application}
    CORE_RUNNER=${runner:-cypress}
}

core_coverage_options() {
    local option flags=${CORE_COVERAGE_FLAGS-'start refresh-cache refresh-assets restart-php update-readme include-machine-report measure'}
    CORE_HELP=0 CORE_REQUESTED_RUNNER=''
    CORE_START=0 CORE_REFRESH_CACHE=0 CORE_REFRESH_ASSETS=0 CORE_RESTART_PHP=0
    CORE_UPDATE_README=0 CORE_INCLUDE_MACHINE_REPORT=0 CORE_MEASURE=0
    for option in "$@"; do
        case "$option" in
            --help|-h)
                printf '%s\n' 'Usage: run-coverage [options]' '  --runner=cypress|playwright  Assert the installed browser runner'
                [[ " $flags " != *' start '* ]] || printf '%s\n' '  --start           Start stopped services'
                [[ " $flags " != *' refresh-cache '* ]] || printf '%s\n' '  --refresh-cache   Refresh application caches'
                [[ " $flags " != *' refresh-assets '* ]] || printf '%s\n' '  --refresh-assets  Refresh assets and caches'
                [[ " $flags " != *' restart-php '* ]] || printf '%s\n' '  --restart-php     Restart PHP'
                [[ " $flags " != *' update-readme '* ]] || printf '%s\n' '  --update-readme   Update README badges'
                [[ " $flags " != *' include-machine-report '* ]] || printf '%s\n' '  --include-machine-report  Write the coverage database'
                [[ " $flags " != *' measure '* ]] || printf '%s\n' '  --measure         Also record stage durations (requires --include-machine-report)'
                printf '%s\n' '  --help, -h        Show this help'
                CORE_HELP=1
                return 0 ;;
            --runner=cypress|--runner=playwright)
                if [[ -n "$CORE_REQUESTED_RUNNER" && "$CORE_REQUESTED_RUNNER" != "${option#*=}" ]]; then
                    _core_command_error 'Choose one browser runner.'
                    return 1
                fi
                CORE_REQUESTED_RUNNER=${option#*=}
                continue ;;
            --start) CORE_START=1 ;;
            --refresh-cache) CORE_REFRESH_CACHE=1 ;;
            --refresh-assets) CORE_REFRESH_ASSETS=1 ;;
            --restart-php) CORE_RESTART_PHP=1 ;;
            --update-readme) CORE_UPDATE_README=1 ;;
            --include-machine-report) CORE_INCLUDE_MACHINE_REPORT=1 ;;
            --measure) CORE_MEASURE=1 ;;
            *) _core_command_error "Unknown option: $option. Use --help."; return 1 ;;
        esac
        [[ " $flags " == *" ${option#--} "* ]] || { _core_command_error "Unsupported option: $option. Use --help."; return 1; }
    done
    (( ! CORE_MEASURE || CORE_INCLUDE_MACHINE_REPORT )) || _core_command_error '--measure requires --include-machine-report.'
}

core_check_record_storage() {
    case "${1:-}" in
        ''|compressed|raw) return 0 ;;
        *) _core_command_error "${2:-Record storage} must be raw or compressed." ;;
    esac
}

_core_valid_profile() {
    [[ "$1" == demo || "$1" == application ]] &&
        [[ "$2" == playwright || "$2" == cypress ]] &&
        [[ "$3" == managed || ( "$1" == application && "$3" == external ) ]] &&
        [[ "$4" == /* && "$4" != *$'\n'* && "$4" != *$'\r'* && -d "$4" && "$(cd -- "$4" && pwd -P)" == "$4" ]]
}

# Commit the new selection only after installation succeeds, under the workflow lock.
core_save_profile() {
    local file=$1 kind=$2 runner=$3 session=$4 target=$5 temporary
    if ! _core_valid_profile "$kind" "$runner" "$session" "$target" || [[ -L "$file" || -d "$file" ]]; then
        _core_command_error 'Invalid installation profile or target.'
        return 1
    fi
    temporary=$(mktemp "$file.XXXXXX") || return 1
    if ! printf '1 %s %s %s\n%s\n' "$kind" "$runner" "$session" "$target" > "$temporary" || ! mv "$temporary" "$file"; then
        rm -f "$temporary"
        return 1
    fi
}

core_read_profile() {
    local file=$1 version kind runner session extra target
    # Bash read skips embedded NULs. Reject them before parsing either field.
    if [[ ! -f "$file" || -L "$file" ]] || IFS= read -r -d '' extra < "$file" || ! {
        IFS=' ' read -r version kind runner session extra &&
        [[ "$version" == 1 && -z "$extra" ]] &&
        IFS= read -r target && ! IFS= read -r extra && [[ -z "$extra" ]] &&
        _core_valid_profile "$kind" "$runner" "$session" "$target"
    } < "$file"; then
        _core_command_error 'Missing or invalid installation profile. Reinstall with an explicit target and runner.'
        return 1
    fi
    if [[ "${2:-$kind}" != "$kind" || "${3:-$target}" != "$target" ]]; then
        _core_command_error 'The requested application or demo conflicts with the installed target. Reinstall first.'
        return 1
    fi
    CORE_KIND=$kind CORE_RUNNER=$runner CORE_SESSION=$session CORE_TARGET=$target
}

core_docker_preflight() {
    local version
    docker info >/dev/null 2>&1 || { _core_command_error 'Docker is unavailable. Check docker info.'; return 1; }
    if ! version=$(docker compose version --short) || [[ ! "$version" =~ ^v?([0-9]+)\.([0-9]+)\.([0-9]+) ]]; then
        _core_command_error 'Cannot determine Docker Compose version.'
        return 1
    fi
    (( BASH_REMATCH[1] > 2 || (BASH_REMATCH[1] == 2 && (BASH_REMATCH[2] > 24 ||
        (BASH_REMATCH[2] == 24 && BASH_REMATCH[3] >= 4))) )) || _core_command_error 'Docker Compose v2.24.4+ is required.'
}

# For entry points which must handle signals and cleanup in the original process.
core_acquire_workflow_lock() {
    local _core_lock=$1 _core_cleanup
    [[ "$_core_lock" == /* ]] || _core_lock="$PWD/$_core_lock"
    mkdir "$_core_lock" 2>/dev/null || { _core_command_error "Cannot acquire $_core_lock. Check for an active install or coverage run."; return 1; }
    # Bash 3.2 drops function locals before the subshell's EXIT trap runs.
    printf -v _core_cleanup 'rmdir %q' "$_core_lock"
    trap "$_core_cleanup" EXIT
}

core_with_workflow_lock() (
    core_acquire_workflow_lock "$1" || return 1
    shift
    # Keep the caller's cleanup traps and working directory separate from the lock.
    ( "$@" )
)

_core_run_locked() {
    # Positional parameters stay private when callbacks assign shell variables.
    local _core_runner=$CORE_RUNNER _core_session=$CORE_SESSION
    # Installation may have finished between the initial read and mkdir.
    core_read_profile "$1" "$CORE_KIND" "$CORE_TARGET" || return 1
    if [[ "$_core_runner" != "$CORE_RUNNER" || "$_core_session" != "$CORE_SESSION" ]]; then
        _core_command_error 'Installation changed. Retry the command.'
        return 1
    fi
    "$2" || return 1
    if [[ "$CORE_SESSION" == managed ]]; then
        "$3" || return $?
    fi
    "$4" "$CORE_SESSION"
}

core_coverage_command() {
    core_coverage_options "${@:6}" || return 1
    (( ! CORE_HELP )) || return 0
    core_read_profile "$1" "${CORE_EXPECTED_KIND:-}" "${CORE_EXPECTED_TARGET:-}" || return 1
    if [[ -n "$CORE_REQUESTED_RUNNER" && "$CORE_REQUESTED_RUNNER" != "$CORE_RUNNER" ]]; then
        _core_command_error 'This runner is not installed. Select it during installation.'
        return 1
    fi
    core_with_workflow_lock "$2" _core_run_locked "$1" "$3" "$4" "$5"
}
