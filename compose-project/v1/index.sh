#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Bundled from @magelens/core/compose-project/v1. Source with Bash 3.2+.

# Read only the requested literal assignment. Never source an application .env.
_core_compose_setting() {
    local file=$1 key=$2
    [[ -e "$file" ]] || return 0
    awk -v key="$key" '
        BEGIN { assignment = "^[[:space:]]*" key "[[:space:]]*=[[:space:]]*" }
        sub(assignment, "") { value = $0 }
        END {
            sub(/[[:space:]]+#.*$/, "", value)
            sub(/[[:space:]]+$/, "", value)
            if (value ~ /^".*"$/ || value ~ /^\047.*\047$/)
                value = substr(value, 2, length(value) - 2)
            print value
        }
    ' "$file"
}

core_compose_setting() {
    local value
    [[ "$2" =~ ^[A-Z_][A-Z_0-9]*$ ]] || return 1
    value=${!2:-}
    if [[ -z "$value" ]]; then value=$(_core_compose_setting "$1" "$2") || return 1; fi
    printf '%s\n' "${value:-$3}"
}

core_valid_port() {
    local LC_ALL=C
    [[ $1 =~ ^[1-9][0-9]{0,4}$ ]] && (( $1 <= 65535 ))
}

# Template consumers may normalize padded decimal input. Compose values
# persisted unchanged in dotenv must already be in canonical form.
core_compose_ports() {
    local key value LC_ALL=C
    APPLICATION_PORT=${APPLICATION_PORT:-80}
    APPLICATION_HTTPS_PORT=${APPLICATION_HTTPS_PORT:-443}
    RUNNER_VIEW_PORT=${RUNNER_VIEW_PORT:-6080}
    for key in APPLICATION_PORT APPLICATION_HTTPS_PORT RUNNER_VIEW_PORT; do
        value=${!key}
        if [[ ${1:-} == normalize ]]; then value=${value#"${value%%[!0]*}"}; fi
        if ! core_valid_port "$value"; then
            printf 'Invalid %s. Expected a port between 1 and 65535.\n' "$key" >&2
            return 1
        fi
        printf -v "$key" '%s' "$value"
    done
    if [[ $APPLICATION_PORT == "$APPLICATION_HTTPS_PORT" || $RUNNER_VIEW_PORT == "$APPLICATION_PORT" ||
        $RUNNER_VIEW_PORT == "$APPLICATION_HTTPS_PORT" ]]; then
        printf 'Application and viewer ports must be different.\n' >&2
        return 1
    fi
}

_core_compose_write_setting() {
    local file=$1 key=$2 value=$3 temporary
    temporary=$(mktemp "$file.XXXXXX") || return 1
    if ! cp -p "$file" "$temporary" || ! awk -v key="$key" -v value="$value" '
        $0 !~ ("^[[:space:]]*" key "[[:space:]]*=") { print }
        END { print key "=" value }
    ' "$file" > "$temporary" || ! mv "$temporary" "$file"; then
        rm -f "$temporary"
        return 1
    fi
}

core_configure_application_domain() {
    local file=$1 fallback=$2 requested=${3:-} saved domain LC_ALL=C
    saved=$(core_compose_setting "$file" APPLICATION_DOMAIN '') || return 1
    domain=${requested:-$saved}
    if [[ -z "$domain" && -t 0 ]]; then
        read -r -p "Test domain [$fallback]: " domain || return 1
    fi
    domain=${domain:-$fallback}
    if [[ ${#domain} -gt 253 || ! "$domain" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]]; then
        printf 'Enter a domain name such as %s, without a scheme, port, or path.\n' "$fallback" >&2
        return 1
    fi
    domain=$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]') || return 1
    _core_compose_write_setting "$file" APPLICATION_DOMAIN "$domain" || return 1
    export APPLICATION_DOMAIN="$domain"
}

core_valid_compose_project() {
    local LC_ALL=C
    [[ "$1" =~ ^[a-z0-9][a-z0-9_-]*$ ]]
}

# For adapters whose project name is determined by Compose's own defaults.
core_compose_environment_project() (
    local name
    set -o pipefail
    name=$("$@" config --environment | awk '
        sub(/^COMPOSE_PROJECT_NAME=/, "") { count++; value=$0 }
        END { if (count == 1) print value }
    ') || return 1
    if ! core_valid_compose_project "$name"; then
        printf 'Cannot determine the Compose project. Set COMPOSE_PROJECT_NAME and retry.\n' >&2
        return 1
    fi
    printf '%s\n' "$name"
)

_core_check_compose_name() {
    local selected=$1 pin=$2 recorded='' LC_ALL=C
    if ! core_valid_compose_project "$selected"; then
        printf 'Invalid Compose project name. Use lowercase letters, digits, hyphens or underscores, starting with a lowercase letter or digit.\n' >&2
        return 1
    fi
    if [[ -e "$pin" || -L "$pin" ]]; then
        if [[ ! -f "$pin" ]] || ! recorded=$(cat "$pin") || ! core_valid_compose_project "$recorded"; then
            printf 'Cannot read the recorded Compose project name from %s.\n' "$pin" >&2
            return 1
        fi
    fi
    if [[ -z "$recorded" && -n "${3:-}" ]]; then
        local marker
        for marker in "${@:4}"; do
            if [[ -f "$marker" ]]; then recorded=$3; break; fi
        done
    fi
    if [[ -n "$recorded" && "$selected" != "$recorded" ]]; then
        printf 'This installation uses Compose project "%s" and is refusing to switch to "%s" and different database volumes. Keep COMPOSE_PROJECT_NAME=%s in .env and unset conflicting environment overrides. To use another project name, install in a separate directory with its own domain and ports.\n' "$recorded" "$selected" "$recorded" >&2
        return 1
    fi
}

core_resolve_compose_project() {
    local file=$1 pin=$2 fallback=$3 requested=${4:-} saved selected
    saved=$(_core_compose_setting "$file" COMPOSE_PROJECT_NAME) || return 1
    selected=${requested:-${COMPOSE_PROJECT_NAME:-${saved:-$fallback}}}
    # Before a project pin exists, use a literal saved name only if the
    # adapter has evidence of a prior installation.
    _core_check_compose_name "$selected" "$pin" "$saved" "${@:5}" || return 1
    export COMPOSE_PROJECT_NAME="$selected"
}

# Call under the installer's workflow lock, before creating volumes.
core_save_compose_project() {
    local file=$1 pin=$2 temporary
    _core_check_compose_name "${COMPOSE_PROJECT_NAME:-}" "$pin" || return 1
    _core_compose_write_setting "$file" COMPOSE_PROJECT_NAME "$COMPOSE_PROJECT_NAME" || return 1
    if [[ -f "$pin" ]]; then return 0; fi
    temporary=$(mktemp "$pin.XXXXXX") || return 1
    if ! printf '%s\n' "$COMPOSE_PROJECT_NAME" > "$temporary" || ! mv "$temporary" "$pin"; then
        rm -f "$temporary"
        return 1
    fi
}

# Compose parses global flags before the verb. With run, flags end at
# SERVICE. In particular -p means project before the verb and publish after it.
_core_compose_takes_value() {
    case "$1:$2" in
        :-p|:--project-name|:--ansi|:--env-file|:-f|:--file|:--parallel|:--profile|:--progress|:--project-directory) return 0 ;;
        up:--attach|up:--no-attach|up:--exit-code-from|up:-t|up:--timeout|up:--wait-timeout) return 0 ;;
        create:--scale|up:--scale|*:--pull) return 0 ;;
        run:--cap-add|run:--cap-drop|run:--entrypoint|run:-e|run:--env|run:--env-from-file|run:-l|run:--label|run:--name|run:-p|run:--publish|run:-u|run:--user|run:-v|run:--volume|run:-w|run:--workdir) return 0 ;;
        *) return 1 ;;
    esac
}

core_check_compose_command() {
    local resolve=$1 verify=$2 requested='' command='' option value rest
    local help=false dry_run=false
    shift 2
    while (( $# )); do
        option=$1
        shift
        case "$option" in
            --) break ;;
            --*) ;;
            -?*)
                # Split bundled switches only until a value-taking flag.
                # For up, -wh enables help. For run, -wh sets workdir to h.
                while [[ "$option" == -[a-zA-Z]?* && "${option:2:1}" != = ]]; do
                    rest=${option:2}
                    if _core_compose_takes_value "$command" "${option:0:2}"; then
                        option="${option:0:2}=$rest"
                        break
                    fi
                    case "${option:1:1}" in
                        h) help=true ;;
                        d|V|i|T|P|q|w|y) ;;
                        *) break ;;
                    esac
                    option="-$rest"
                done ;;
            *)
                if [[ -z "$command" ]]; then
                    command=$option
                    case "$command" in
                        up|run|create) continue ;;
                        *) break ;;
                    esac
                fi
                [[ "$command" != run ]] || break
                continue ;;
        esac
        case "$option" in
            --dry-run) dry_run=true ;;
            --help|-h) help=true ;;
            --help=*|-h=*|--dry-run=*)
                case "${option#*=}" in
                    1|t|T|true|True|TRUE) value=true ;;
                    0|f|F|false|False|FALSE) value=false ;;
                    *) printf 'Compose %s requires a boolean value.\n' "${option%%=*}" >&2; return 1 ;;
                esac
                if [[ "$option" == --dry-run=* ]]; then dry_run=$value; else help=$value; fi ;;
            *)
                if _core_compose_takes_value "$command" "${option%%=*}"; then
                    if [[ "$option" == *=* ]]; then value=${option#*=}
                    elif (( $# )); then value=$1; shift
                    elif [[ -z "$command" && ( "$option" == -p || "$option" == --project-name ) ]]; then value=''
                    else printf 'Compose %s requires a value.\n' "$option" >&2; return 1; fi
                    case "$command:${option%%=*}" in
                        :-p|:--project-name)
                            if [[ -z "$value" || "$value" == -* ]]; then
                                printf 'Compose --project-name requires a name.\n' >&2
                                return 1
                            fi
                            requested=$value ;;
                    esac
                fi ;;
        esac
    done
    "$resolve" "$requested" || return 1
    case "$command" in config|version) return 0 ;; esac
    if [[ "$help" == true || "$dry_run" == true ]]; then command=''; fi
    "$verify" "$command"
}

# Command-line helpers allow interactive terminals. In a pipeline either
# endpoint can be redirected, so disable the Compose exec pseudo-TTY.
core_compose_terminal() {
    local dispatch=$1
    shift
    if [[ ${1:-} == exec && ( ! -t 0 || ! -t 1 ) ]]; then
        shift
        set -- exec -T "$@"
    fi
    "$dispatch" "$@"
}

core_dispatch_compose() {
    core_check_compose_command "$1" "$2" "${@:4}" || return 1
    "$3" "${@:4}"
}

# Compose v2 can create every named volume in the input model even for
# run --no-deps. Extend only the installed runner. Its dependencies must
# already exist and no application volume is part of this model.
core_compose_runner_probe() {
    local root=$3 modules=$4 images=$5
    local files=(-f -)
    "$1" '' || return 1
    "$2" '' || return 1
    [[ "$modules" =~ ^[a-z][a-z0-9_-]*$ ]] || return 1
    if [[ -n "$images" && -f "$images" ]]; then files+=(-f "$images"); fi
    docker compose --project-directory "$root" "${files[@]}" run --rm --no-deps -T runner "${@:6}" <<YAML
services:
  runner:
    extends: {file: compose.yaml, service: runner}
    network_mode: none
    read_only: true
    tmpfs:
      - /tmp:mode=1777
    volumes:
      - ./:/workspace:ro
      - ./.runtime:/workspace/.runtime
      - $modules:/workspace/node_modules:ro
volumes:
  $modules: {external: true, name: "\${COMPOSE_PROJECT_NAME}_$modules"}
YAML
}

core_verify_compose_containers() {
    local checkout containers service directory
    checkout=$(cd -- "$1" && pwd -P) || return 1
    # Standalone containers can inherit the project and service labels.
    containers=$(docker ps -a --filter label=com.docker.compose.config-hash \
        --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
        --format '{{.Label "com.docker.compose.service"}}\t{{.Label "com.docker.compose.project.working_dir"}}') || return 1
    while IFS=$'\t' read -r service directory; do
        [[ -n "$service" ]] || continue
        if [[ -d "$directory" ]]; then
            directory=$(cd -- "$directory" && pwd -P) || return 1
        fi
        if [[ "$directory" != "$checkout" ]]; then
            printf 'Compose project "%s" has %s containers from another checkout: %s\nCurrent checkout: %s\nRun commands from the owning checkout. Use a separate Docker project, domain and ports for a separate installation. Do not change the project name of an existing database.\n' \
                "$COMPOSE_PROJECT_NAME" "$service" "${directory:-unknown directory}" "$checkout" >&2
            return 1
        fi
    done <<< "$containers"
}

core_compose_volume() {
    docker volume ls --format '{{.Name}}' --filter "name=^${COMPOSE_PROJECT_NAME}_${1}$"
}

_core_reserve_compose_volume() {
    local key=$1 label=$2 checkout=$3
    # Docker atomically creates the volume or returns the existing one.
    # The caller always inspects the winning label before allowing attachment.
    docker volume create --label "$label=$checkout" \
        --label "com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
        --label "com.docker.compose.volume=$key" "${COMPOSE_PROJECT_NAME}_$key" >/dev/null
}

core_verify_compose_checkout() {
    local root=$1 key=$2 label=$3 command=${4:-} checkout volume owner
    checkout=$(cd -- "$root" && pwd -P) || return 1
    core_verify_compose_containers "$checkout" || return 1

    # A volume survives 'down' and can outlive every container in the project.
    volume=$(core_compose_volume "$key") || return 1
    if [[ -z "$volume" ]]; then
        case "$command" in
            up|run|create) _core_reserve_compose_volume "$key" "$label" "$checkout" || return 1 ;;
            *) return 0 ;;
        esac
        volume="${COMPOSE_PROJECT_NAME}_$key"
    fi
    owner=$(docker volume inspect -f "{{index .Labels \"$label\"}}" "$volume") || return 1
    if [[ -z "$owner" ]]; then
        printf 'Database volume %s has no checkout label. Verify its origin and back up the data before restoring it into a separate project.\n' "$volume" >&2
        return 1
    fi
    if [[ "$owner" != "$checkout" ]]; then
        printf 'Database volume %s belongs to another checkout. Run commands from the owning checkout or choose a separate project name.\n' "$volume" >&2
        return 1
    fi
}
