#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Source from Bash 3.2+. No installation, profile or Docker lookup at load time.
_core_command_error() {
    printf '%s\n' "$*" >&2
    return 1
}

_core_valid_runner() {
    [[ $1 == cypress || $1 == playwright ]]
}

core_validate_runner() {
    _core_valid_runner "$1" || _core_command_error "Unknown browser runner: $1"
}

core_install_options() {
    local option kind='' runner='' flags=${CORE_INSTALL_FLAGS-'demo application cypress playwright'}
    CORE_HELP=0 CORE_CONTAINER_ONLY=0 CORE_PROJECT='' CORE_DOMAIN='' CORE_EXPLICIT_RUNNER=0
    while (( $# )); do
        option=$1
        shift
        case "$option" in
            --help|-h)
                if declare -F adapter_usage >/dev/null; then adapter_usage
                else printf '%s\n' 'Install [--demo|--application] [--cypress|--playwright]'; fi
                CORE_HELP=1
                return 0 ;;
            --demo|--application|--cypress|--playwright|--runner=cypress|--runner=playwright|--container-only|--project-name|--project-name=*)
                local key=${option%%=*}
                [[ " $flags " == *" ${key#--} "* ]] || { _core_command_error "Unsupported installer option: $option. Use --help."; return 1; }
                case "$key" in
                    --demo|--application)
                        [[ -z "$kind" || "$kind" == "${option#--}" ]] || { _core_command_error 'Choose either demo or application.'; return 1; }
                        kind=${option#--} ;;
                    --project-name)
                        if [[ $option == *=* ]]; then CORE_PROJECT=${option#*=}
                        else
                            CORE_PROJECT=${1:-}
                            [[ $CORE_PROJECT != -* ]] || CORE_PROJECT=''
                            if (( $# )); then shift; fi
                        fi
                        [[ -n "$CORE_PROJECT" ]] || { _core_command_error '--project-name requires a name, for example: --project-name client-shop.'; return 1; } ;;
                    --container-only) CORE_CONTAINER_ONLY=1 ;;
                    *)
                        option=${option#--}
                        option=${option#runner=}
                        [[ -z "$runner" || "$runner" == "$option" ]] || { _core_command_error 'Choose one browser runner.'; return 1; }
                        runner=$option CORE_EXPLICIT_RUNNER=1 ;;
                esac ;;
            *)
                if [[ $option != -* && " $flags " == *' domain '* && -z $CORE_DOMAIN ]]; then
                    CORE_DOMAIN=$option
                elif declare -F adapter_option >/dev/null && [[ $option == -* ]]; then
                    CORE_CONSUMED=0
                    adapter_option "$option" "$@" || return 1
                    shift "$CORE_CONSUMED"
                else
                    _core_command_error "Unknown installer option: $option. Use --help."
                    return 1
                fi ;;
        esac
    done
    CORE_EXPLICIT_KIND=$kind
    CORE_KIND=${kind:-application}
    CORE_RUNNER=${runner:-${CORE_DEFAULT_RUNNER:-cypress}}
    core_validate_runner "$CORE_RUNNER" || return 1
    CORE_DEMO=0
    if [[ $CORE_KIND == demo ]]; then CORE_DEMO=1; fi
}

core_coverage_options() {
    local option flags=${CORE_COVERAGE_FLAGS-'start refresh-cache refresh-assets restart-php update-readme include-machine-report measure'}
    CORE_HELP=0 CORE_REQUESTED_RUNNER=''
    CORE_START=0 CORE_REFRESH_CACHE=0 CORE_REFRESH_ASSETS=0 CORE_RESTART_PHP=0
    CORE_UPDATE_README=0 CORE_INCLUDE_MACHINE_REPORT=0 CORE_MEASURE=0
    for option in "$@"; do
        case "$option" in
            --help|-h)
                if declare -F adapter_usage >/dev/null; then adapter_usage; CORE_HELP=1; return 0; fi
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
                    _core_command_error 'Choose one browser runner. Use --help.'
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

_core_valid_identity() {
    [[ "$1" == demo || "$1" == application ]] &&
        [[ "$2" == managed || ( "$1" == application && "$2" == external ) ]] &&
        [[ "$3" == /* && "$3" != *$'\n'* && "$3" != *$'\r'* && -d "$3" && "$(cd -- "$3" && pwd -P)" == "$3" ]]
}

_core_valid_profile() {
    _core_valid_runner "$2" && _core_valid_identity "$1" "$3" "$4"
}

_core_write_profile() {
    local file=$1 temporary
    shift
    [[ ! -L "$file" && ( ! -e "$file" || -f "$file" ) ]] || return 1
    temporary=$(mktemp "$file.XXXXXX") || return 1
    if ! printf '%s\n' "$@" > "$temporary" || ! mv "$temporary" "$file"; then
        rm -f "$temporary"
        return 1
    fi
}

# Commit the new selection only after installation succeeds, under the workflow lock.
core_save_profile() {
    local file=$1 kind=$2 runner=$3 session=$4 target=$5
    [[ ${6:-} != *$'\n'* && ${6:-} != *$'\r'* ]] || return 1
    if ! _core_valid_profile "$kind" "$runner" "$session" "$target"; then
        _core_command_error 'Invalid installation profile or target.'
        return 1
    fi
    _core_write_profile "$file" ${6:+"$6"} "1 $kind $runner $session" "$target"
}

# Compatibility fields are a projection of the selected runner, never a choice.
core_project_runner() {
    core_validate_runner "$CORE_RUNNER" || return 1
    _core_write_profile "$1" "${2:+$2 }$CORE_RUNNER${3:+ $3}"
}

_core_profile_error() {
    if [[ ! -e "$1" && ! -L "$1" ]]; then
        _core_command_error "Missing or invalid installation profile: $1. Reinstall with ./install.sh and your original installation options."
    else
        _core_command_error "Missing or invalid installation profile: $1. For a known legacy profile rerun ./install.sh with your original selection. If ownership is unclear, restore a verified backup of this checkout's profile first."
    fi
}

_core_runner_conflict() {
    _core_command_error 'Installation profile conflict. Rerun ./install.sh with --runner=cypress or --runner=playwright and your original installation options.'
}

_core_profile_file() {
    # Bash read skips embedded NULs. Reject them before parsing any field.
    local text
    [[ -f "$1" && ! -L "$1" ]] && ! IFS= read -r -d '' text < "$1"
}

# Read only plain legacy data, never shell assignments or multiple records.
_core_read_projection() {
    local _file=$1 _line _extra
    shift
    if ! _core_profile_file "$_file" || ! {
        { IFS= read -r _line || [[ -n $_line ]]; } && [[ $_line =~ [^[:space:]] ]] &&
        ! IFS= read -r _extra && [[ -z $_extra ]]
    } < "$_file"; then
        return 1
    fi
    read -r "$@" <<< "$_line"
}

core_read_projection() {
    _core_read_projection "$@" || _core_profile_error "$1"
}

core_assert_target() {
    [[ "${1:-$CORE_KIND}" == "$CORE_KIND" && "${2:-$CORE_TARGET}" == "$CORE_TARGET" ]] ||
        _core_command_error 'The requested application or demo conflicts with the installed target. Restore the original checkout or use a separate installation.'
}

# Check identity separately so recovery can replace a damaged runner without
# accepting an unknown format, installation kind, session or physical target.
_core_read_identity() {
    local file=$1 header kind runner session extra target
    local format='^1 ([^ ]+) ([^ ]*) ([^ ]+)$'
    CORE_SETTINGS=''
    if ! _core_profile_file "$file" || ! {
        { [[ ${4:-} != extended ]] || IFS= read -r CORE_SETTINGS; } &&
        IFS= read -r header && [[ $header =~ $format ]] &&
        kind=${BASH_REMATCH[1]} runner=${BASH_REMATCH[2]} session=${BASH_REMATCH[3]} &&
        IFS= read -r target && ! IFS= read -r extra && [[ -z "$extra" ]] &&
        _core_valid_identity "$kind" "$session" "$target"
    } < "$file"; then
        _core_profile_error "$file"
        return 1
    fi
    CORE_KIND=$kind CORE_RUNNER=$runner CORE_SESSION=$session CORE_TARGET=$target
    core_assert_target "${2:-}" "${3:-}"
}

core_read_profile() {
    _core_read_identity "$@" || return 1
    _core_valid_runner "$CORE_RUNNER" ||
        _core_command_error 'Missing or invalid installation profile runner. Reinstall with ./install.sh and an explicit selection for the same target.'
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
    local lock=$1
    [[ "$lock" == /* ]] || lock="$PWD/$lock"
    mkdir "$lock" 2>/dev/null || { _core_command_error "Cannot acquire $lock. Check for an active install or coverage run."; return 1; }
    CORE_LOCK_OWNER=$(mktemp -d "$lock/owner.XXXXXXXX") || { rmdir "$lock"; return 1; }
    trap 'core_release_workflow_lock' EXIT
    if [[ -n ${CORE_INITIAL_STATE:-} && $(core_installation_state) != "$CORE_INITIAL_STATE" ]]; then
        _core_command_error 'Installation changed. Retry the command.'
        return 1
    fi
}

core_release_workflow_lock() {
    [[ -n ${CORE_LOCK_OWNER:-} ]] || return 0
    local lock=${CORE_LOCK_OWNER%/*}
    [[ ! -L "$lock" ]] && rmdir "$CORE_LOCK_OWNER" && rmdir "$lock" || {
        _core_command_error 'Workflow lock ownership changed.'
        return 1
    }
    CORE_LOCK_OWNER=''
}

# Capture all adapter evidence before reading any of it, including legacy fields.
core_installation_state() {
    local file
    [[ ! -L .runtime ]] || { _core_command_error 'Invalid installation directory.'; return 1; }
    for file in .runtime/{installed,coverage-profile,install-profile,runner,coverage-build,compose-project-name}; do
        if [[ -L $file || ( -e $file && ! -f $file ) ]]; then
            _core_command_error "Invalid installation file: $file"
            return 1
        elif [[ -f $file ]]; then
            openssl dgst -sha256 "$file" || return 1
        fi
    done
    printf 'end\n'
}

core_lock_checkout() {
    [[ ! -L $1/.runtime ]] || { _core_command_error 'Invalid installation directory.'; return 1; }
    mkdir -p "$1/.runtime" || return 1
    core_acquire_workflow_lock "$1/.runtime/workflow.lock"
}

core_with_workflow_lock() (
    core_acquire_workflow_lock "$1" || return 1
    shift
    # Keep the caller's cleanup traps and working directory separate from the lock.
    ( "$@" )
)

core_assert_runner() {
    core_validate_runner "$1" || return 1
    if [[ -n "$CORE_REQUESTED_RUNNER" && "$CORE_REQUESTED_RUNNER" != "$1" ]]; then
        _core_command_error "This runner is not installed. ${2:-Select it during installation.}"
        return 1
    fi
}

_core_run_locked() {
    local saved_runner=$CORE_RUNNER saved_session=$CORE_SESSION saved_settings=$CORE_SETTINGS
    core_read_profile "$1" "$CORE_KIND" "$CORE_TARGET" "${CORE_PROFILE_FORMAT:-}" || return 1
    if [[ "$saved_runner" != "$CORE_RUNNER" || "$saved_session" != "$CORE_SESSION" || "$saved_settings" != "$CORE_SETTINGS" ]]; then
        _core_command_error 'Installation changed. Retry the command.'
        return 1
    fi
    if declare -F adapter_profile_settings >/dev/null; then adapter_profile_settings || return 1; fi
    "$2" || return 1
    if [[ "$CORE_SESSION" == managed ]]; then
        "$3"
        local status=$?
        (( status == 0 )) || return "$status"
    fi
    "$4" "$CORE_SESSION"
}

core_coverage_command() {
    core_coverage_options "${@:6}" || return 1
    (( ! CORE_HELP )) || return 0
    if ! core_read_profile "$1" "${CORE_EXPECTED_KIND:-}" "${CORE_EXPECTED_TARGET:-}" "${CORE_PROFILE_FORMAT:-}"; then
        if [[ -n ${CORE_INSTALLED_RUNNER:-} ]]; then core_assert_runner "$CORE_INSTALLED_RUNNER" "${CORE_REMEDY:-}" || return 1; fi
        if [[ ! -e "$1" && ! -L "$1" ]] && declare -F adapter_missing_profile >/dev/null; then adapter_missing_profile; fi
        return 1
    fi
    if [[ ${CORE_INSTALLED_RUNNER:-$CORE_RUNNER} != "$CORE_RUNNER" || ${CORE_EXPECTED_SESSION:-$CORE_SESSION} != "$CORE_SESSION" ]]; then
        _core_command_error "Installation profile conflict. ${CORE_REMEDY:-Rerun ./install.sh.}"
        return 1
    fi
    if declare -F adapter_profile_settings >/dev/null; then adapter_profile_settings || return 1; fi
    core_assert_runner "$CORE_RUNNER" "${CORE_REMEDY:-}" || return 1
    if [[ ${CORE_WORKFLOW_PROCESS:-} == current ]]; then
        # The adapter's EXIT and signal handlers must run in the process owning
        # the lock. Never put execution in an if/|| context (Bash disables -e).
        core_acquire_workflow_lock "$2" || return 1
        _core_run_locked "$1" "$3" "$4" "$5"
    else
        core_with_workflow_lock "$2" _core_run_locked "$1" "$3" "$4" "$5"
    fi
}

# One discovery transport for installed Compose runners. The caller supplies
# only the command prefix and framework-specific probe.
core_discover_managed() {
    local transport=$1 status
    shift
    CORE_SELECTION=.runtime/browser-spec-selection.json
    rm -f -- "$CORE_SELECTION" || return 1
    if "$transport" "$@" "$CORE_SELECTION"; then return 0; else status=$?; fi
    if (( status != 3 && ! CORE_START )); then
        printf '%s\n' 'Cannot discover tests on the browser runner. If services are stopped, use --start.' >&2
    fi
    return "$status"
}

core_runner_probe() {
    if (( CORE_START )); then dc_probe "$@"
    else dc exec -T runner "$@"; fi
}

core_installation_command() {
    if ! core_install_options "$@"; then
        if declare -F adapter_usage >/dev/null; then adapter_usage >&2; fi
        exit 1
    fi
    (( ! CORE_HELP )) || exit 0
}

core_store_options() {
    local usage=$1 option
    shift
    [[ $# -ge 1 && $1 == /* ]] || { _core_command_error "$usage"; return 1; }
    CORE_RUNNER=playwright
    CORE_STORE_ARGS=("$1")
    for option in "${@:2}"; do
        case $option in
            --cypress) [[ $CORE_RUNNER == playwright ]] || { _core_command_error "$usage"; return 1; }; CORE_RUNNER=cypress ;;
            --include-machine-report|--restore)
                (( ${#CORE_STORE_ARGS[@]} == 1 )) || { _core_command_error "$usage"; return 1; }
                CORE_STORE_ARGS+=("$option") ;;
            *) _core_command_error "$usage"; return 1 ;;
        esac
    done
    [[ ${CORE_STORE_ARGS[1]:-} != --restore || $CORE_RUNNER == playwright ]] || _core_command_error "$usage"
}

core_reserve_workflow() {
    local lock=$2/workflow.lock
    [[ "$lock" == /* ]] || lock="$PWD/$lock"
    [[ ! -L $1/.runtime ]] || { _core_command_error 'Invalid installation directory.'; return 1; }
    mkdir -p "$1/.runtime" || return 1
    mkdir "$lock" || return 1
    ln -s "$lock" "$1/.runtime/" || _core_command_error 'Another install or coverage workflow owns this workspace.'
}

core_owns_workflow() {
    [[ -L $1/.runtime/workflow.lock && $1/.runtime/workflow.lock -ef $2/workflow.lock ]]
}

core_release_reservation() {
    if core_owns_workflow "$1" "$2"; then rm -- "$1/.runtime/workflow.lock"; fi
}

_core_check_projection() {
    [[ ${1:-$CORE_RUNNER} == "$CORE_RUNNER" && ${2:-$CORE_RUNNER} == "$CORE_RUNNER" ]] ||
        _core_runner_conflict
}

_core_required_legacy_fields() {
    [[ ${CORE_REQUIRE_LEGACY_RUNNER:-} != 1 || -n $1 ]] ||
        _core_command_error 'Missing saved runner. Restore a verified backup of the installation settings.'
}

# Only installations predating shared profiles select a runner from the
# compatibility projection. For current installations it is an assertion.
core_saved_runner() {
    local legacy=${2:-} requested=${3:-}
    _core_required_legacy_fields "$legacy" || return 1
    if [[ -L $1 ]]; then _core_command_error 'Invalid installation profile.'; return 1; fi
    if [[ -f $1 && -f .runtime/installed ]]; then
        core_read_profile "$1" '' "$(pwd -P)" || return 1
        _core_check_projection "$legacy" "$requested"
    else
        CORE_RUNNER=${requested:-${legacy:-cypress}}
        core_validate_runner "$CORE_RUNNER"
    fi
}

# Defer installer reconciliation until command line choices are available.
core_read_environment() {
    CORE_LEGACY_RUNNER=$2 CORE_PROJECTION_DAMAGED=0
    # A runner-only file has no ownership fields. Delay repair until an
    # explicit selection is known, but never follow a redirected record.
    if [[ -n ${4:-} && ( -e $4 || -L $4 ) ]]; then
        [[ -f $4 && ! -L $4 ]] || { _core_profile_error "$4"; return 1; }
        _core_read_projection "$4" CORE_LEGACY_RUNNER || CORE_PROJECTION_DAMAGED=1
    fi
    if [[ ${CORE_CHECK_STATE:-} == install ]]; then
        _core_required_legacy_fields "$CORE_LEGACY_RUNNER"
    else
        [[ $CORE_PROJECTION_DAMAGED == 0 ]] || { _core_runner_conflict; return 1; }
        core_saved_runner "$1" "$CORE_LEGACY_RUNNER" "${!3:-}" || return 1
        export "$3=$CORE_RUNNER"
    fi
}

# Reconcile only after parsing installer options. A runner argument wins
# over the environment. Never let a choice override a different checkout.
core_select_installation() {
    local file=$1 legacy=${2:-} requested=${3:-} policy=${4:-default}
    local kind=$CORE_KIND fallback=$CORE_RUNNER saved=''
    if (( CORE_EXPLICIT_RUNNER )); then requested=$CORE_RUNNER; fi
    if [[ -z $requested && ${CORE_PROJECTION_DAMAGED:-0} == 1 ]]; then
        _core_runner_conflict
        return 1
    fi
    if [[ -e "$file" || -L "$file" ]]; then
        _core_read_identity "$file" '' "$(pwd -P)" || return 1
        # Enabling a demo on an existing managed application is opt-in. The
        # adapter must still verify database eligibility before applying it.
        # Never combine a change of kind with a profile repair.
        if [[ ${5:-} == allow-demo && ${CORE_PROJECTION_DAMAGED:-0} == 0 &&
            $CORE_EXPLICIT_KIND == demo && $CORE_KIND == application &&
            $CORE_SESSION == managed ]] && _core_valid_runner "$CORE_RUNNER" &&
            [[ -z "$legacy" || "$legacy" == "$CORE_RUNNER" ]]; then
            CORE_KIND=demo
        fi
        if [[ "$CORE_SESSION" != managed || ( "$CORE_KIND" != "$kind" && ! ( $policy == keep && -z $CORE_EXPLICIT_KIND ) ) ]]; then
            _core_command_error 'Installation profile conflict. Keep the installed kind and session or use a separate checkout.'
            return 1
        fi
        saved=$CORE_RUNNER
        if [[ -z $requested ]]; then
            _core_check_projection "$legacy" || return 1
            _core_valid_runner "$saved" || { _core_runner_conflict; return 1; }
        fi
    elif [[ -z $requested && -n $legacy ]] && ! _core_valid_runner "$legacy"; then
        _core_runner_conflict
        return 1
    fi
    if [[ $policy == keep ]]; then fallback=${saved:-${legacy:-$fallback}}; fi
    CORE_RUNNER=${requested:-$fallback}
    core_validate_runner "$CORE_RUNNER"
}

# Session installers can explicitly select a new target. Refuse to replace an
# unrecognized session, or to use a runner repair to change its target.
core_check_session_replacement() (
    local file=$1 line extra
    [[ -e "$file" || -L "$file" ]] || return 0
    if ! _core_profile_file "$file"; then
        _core_profile_error "$file"
        return 1
    fi
    if { IFS= read -r line && ! IFS= read -r extra && [[ -z "$extra" ]]; } < "$file"; then
        # The adapter translates recognized single-line legacy metadata.
        CORE_KIND='' CORE_TARGET='' CORE_SESSION='' CORE_RUNNER=''
        if ! declare -F adapter_legacy_session >/dev/null || ! adapter_legacy_session "$line" ||
            ! _core_valid_identity "$CORE_KIND" "$CORE_SESSION" "$CORE_TARGET"; then
            _core_profile_error "$file"
            return 1
        fi
    else
        _core_read_identity "$file" '' '' extended || return 1
        adapter_session_settings || { _core_profile_error "$file"; return 1; }
    fi
    if [[ "$CORE_SESSION" == managed ]]; then core_assert_target '' "$(pwd -P)" || return 1; fi
    # Callbacks can assign shell variables in this scope. The original arguments stay local to this call.
    if ! _core_valid_runner "$CORE_RUNNER" &&
        [[ "$4" != 1 || "$2" != "$CORE_KIND" || "$3" != "$CORE_TARGET" ]]; then
        _core_command_error 'Installation profile conflict. Reinstall the same target with an explicit selection to repair the runner.'
        return 1
    fi
)

# Installations which must inspect a source environment first may already own
# the lock. The identity check still precedes every change to the destination.
core_begin_install() {
    local root=$1 project=$2
    if [[ ${6:-} != locked ]]; then
        CORE_LOCK_OWNER=''
    elif [[ -z ${CORE_LOCK_OWNER:-} || ( ! -d $CORE_LOCK_OWNER || ${CORE_LOCK_OWNER%/*} != "$root/.runtime/workflow.lock" ) ]]; then
        _core_command_error 'Invalid workflow lock ownership.'
        return 1
    fi
    "$3" "$project" || return 1
    if [[ -z ${CORE_LOCK_OWNER:-} ]]; then "$4" || return 1; fi
    "$5" || return 1
    if [[ -z ${CORE_LOCK_OWNER:-} ]]; then core_lock_checkout "$root" || return 1; fi
    "$3" "$project"
}

core_handoff_coverage() {
    core_release_workflow_lock || return 1
    trap - EXIT
    exec "$1/bin/run-coverage"
}

core_reserved_coverage() {
    local root=$1 session=$2 installed=$3 inspect=$4 execute=$5
    shift 5
    core_coverage_options "$@" || return 1
    (( ! CORE_HELP )) || return 0
    core_assert_runner "$installed" || return 1
    core_owns_workflow "$root" "$session" || { _core_command_error "${CORE_REMEDY:-No workflow reservation.}"; return 1; }
    CORE_RUNNER=$installed CORE_KIND=application CORE_SELECTION=.runtime/browser-spec-selection.json
    "$inspect" || return 1
    "$execute" managed
}

core_runner_name() {
    core_validate_runner "$1" || return 1
    if [[ $1 == cypress ]]; then printf '%s\n' Cypress; else printf '%s\n' Playwright; fi
}

# Adapters own service recovery and traps. Keep the fixture marker until the
# hook reports successful cleanup, including interrupted setup and recovery.
core_fixtures_active() {
    [[ -f .runtime/hooks-active ]]
}

core_cleanup_pending() {
    [[ -f coverage/.active-run ]] || core_fixtures_active
}

core_prepare_fixtures() {
    touch .runtime/hooks-active || return 1
    "$@" before || return $?
    "$@" prepare > coverage/project-fixtures.json
}

core_cleanup_fixtures() {
    if core_fixtures_active; then
        "$@" cleanup || return $?
        rm -f .runtime/hooks-active
    fi
}

core_start_collection() {
    local tools=$1
    shift
    "$@" "$tools/manifest.php" || return $?
    "$@" "$tools/collection.php" start
}

core_stop_collection() {
    if [[ -f coverage/.active-run ]]; then "$@" stop; fi
}

core_run_id() {
    local id
    if ! id=$("$@" node -p "require('@magelens/core/coverage-command/v1').readRunId()") || [[ ! $id =~ ^[a-f0-9]{32}$ ]]; then
        _core_command_error 'Cannot read the current run ID from coverage/run.json.'
        return 1
    fi
    printf '%s\n' "$id"
}

# A signal exit is never a completed suite, even if a reporter already ran.
core_interrupted_exit() {
    (( $1 >= 128 ))
}

core_download_with_retry() {
    local download_attempt download_status
    for download_attempt in 1 2 3 4; do
        if "$@"; then return 0; else download_status=$?; fi
        # An interrupted command must not start another download.
        core_interrupted_exit "$download_status" && return "$download_status"
        (( download_attempt < 4 )) || return "$download_status"
        printf 'Download failed (status %s); retrying in %s seconds (%s/4).\n' "$download_status" "$((download_attempt * 5))" "$((download_attempt + 1))" >&2
        sleep "$((download_attempt * 5))" || return "$?"
    done
}

# Only wrapper exits for passing or failing tests can reach reporting.
# Publication also requires the suite's native evidence to agree.
_core_exit_code() {
    [[ $1 =~ ^(0|[1-9][0-9]{0,2})$ ]] && (( $1 <= 255 ))
}

core_suite_exit() {
    _core_exit_code "${1-}" || return 2
    case "$1" in
        0|1) return 0 ;;
        *) return "$1" ;;
    esac
}

# On a broken relay, a generic transport failure must not look like a test
# failure. Preserve a more specific timeout, launch error or signal.
core_relay_exit() {
    _core_exit_code "${1-}" || return 2
    if (( $1 >= 124 )); then return "$1"; fi
    _core_exit_code "${2-}" || return 2
    case "$2" in
        0) return "$1" ;;
        1) return 2 ;;
        *) return "$2" ;;
    esac
}

core_browser_commands() {
    core_validate_runner "$CORE_RUNNER" || return 1
    CORE_BROWSER_SCRIPT=bin/run-browser.cjs
    if [[ $CORE_RUNNER == playwright ]]; then CORE_BROWSER_SCRIPT=bin/run-playwright.cjs; fi
    CORE_WARMUP=(timeout --signal=TERM --kill-after=10s 600s node "$CORE_BROWSER_SCRIPT" --warmup)
    CORE_BROWSER_ARGS=("$CORE_BROWSER_SCRIPT" --selection "$CORE_SELECTION")
}
