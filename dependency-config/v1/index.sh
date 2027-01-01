#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

core_say() { printf '\n==> %s\n' "$*"; }
core_fail() { printf '\nError: %s\n' "$*" >&2; exit 1; }

# The caller has pinned and verified this file independently of the archive.
# Store only the exact text that was checked, with its single final newline.
core_cache_loader() {
    CORE_LOADER_FILE=$1
    _core_write_loader "$@"
}

_core_write_loader() (
    local target=$1 temporary
    [[ -f $target ]] && return 0
    mkdir -p "${target%/*}" || return 1
    temporary=$(mktemp "$target.XXXXXXXX") || return 1
    trap "$(printf 'rm -f -- %q' "$temporary")" EXIT
    printf '%s\n' "$2" > "$temporary" && mv -f "$temporary" "$target"
)

core_validate_pin() {
    local expected
    case "$1" in
        version) [[ $3 =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-zA-Z0-9.]+)?$ ]] && return 0; expected='an exact release version' ;;
        release) [[ $3 =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && return 0; expected='an exact numeric version' ;;
        browser) [[ $3 =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] && return 0; expected='an exact four-part release version' ;;
        image) [[ $3 =~ ^[a-zA-Z0-9][a-zA-Z0-9./:_-]*:[a-zA-Z0-9_][a-zA-Z0-9_.-]*$ ]] && return 0; expected='an image:tag' ;;
        digest) [[ $3 =~ ^[a-zA-Z0-9][a-zA-Z0-9./:_-]*@sha256:[a-f0-9]{64}$ ]] && return 0; expected='a digest-pinned image' ;;
        sha256) [[ $3 =~ ^[a-f0-9]{64}$ ]] && return 0; expected='a SHA-256 checksum' ;;
        sha512) [[ $3 =~ ^[a-f0-9]{128}$ ]] && return 0; expected='a SHA-512 checksum' ;;
        revision) [[ $3 =~ ^[a-f0-9]{40}$ ]] && return 0; expected='an immutable commit' ;;
        custom) adapter_dependency "$2" "$3"; return $? ;;
        *) printf 'Unknown dependency type: %s\n' "$1" >&2; return 1 ;;
    esac
    printf '%s must be %s.\n' "$2" "$expected" >&2
    return 1
}

# A schema consists of required type:NAME fields. Do not export any variables
# or emit measurement data until the entire mapping has been checked.
core_read_dependencies() {
    local file=$1 print=$2 line key value field number=0 seen=' ' type assignment
    local -a assignments=()
    local double='^([A-Z][A-Z0-9_]*):[[:space:]]+"([a-zA-Z0-9_./:@+-]+)"[[:space:]]*(#.*)?$'
    local single="^([A-Z][A-Z0-9_]*):[[:space:]]+'([a-zA-Z0-9_./:@+-]+)'[[:space:]]*(#.*)?$"
    shift 2
    [[ -f "$file" && -r "$file" ]] || { printf 'Missing dependency configuration: %s\n' "$file" >&2; return 1; }
    if IFS= read -r -d '' line < "$file"; then printf 'Invalid dependency configuration: %s\n' "$file" >&2; return 1; fi
    while IFS= read -r line || [[ -n "$line" ]]; do
        number=$((number+1))
        line=${line%$'\r'}
        [[ "$line" =~ ^[[:space:]]*(#.*)?$ ]] && continue
        if [[ "$line" =~ $double || "$line" =~ $single ]]; then
            key=${BASH_REMATCH[1]} value=${BASH_REMATCH[2]}
        else
            printf '%s:%s: expected KEY: "value" (a flat YAML string mapping).\n' "$file" "$number" >&2
            return 1
        fi
        type=''
        for field in "$@"; do
            if [[ ${field#*:} == "$key" ]]; then type=${field%%:*}; break; fi
        done
        [[ -n $type ]] || { printf '%s: unknown dependency key %s.\n' "$file" "$key" >&2; return 1; }
        [[ "$seen" != *" $key "* ]] || { printf '%s: duplicate key %s.\n' "$file" "$key" >&2; return 1; }
        core_validate_pin "$type" "$key" "$value" || {
            printf 'Invalid dependency in %s:%s.\n' "$file" "$number" >&2
            return 1
        }
        seen+="$key "
        assignments+=("$key=$value")
    done < "$file"
    for field in "$@"; do
        key=${field#*:}
        [[ "$seen" == *" $key "* ]] || { printf '%s: missing dependency %s.\n' "$file" "$key" >&2; return 1; }
    done
    for assignment in "${assignments[@]}"; do
        export "$assignment"
        if [[ "$print" == --print-all ]] || [[ "$print" == --print-pins && ${assignment%%=*} != *_SHA256 && ${assignment%%=*} != *_SHA512 && ${assignment%%=*} != CORE_REVISION ]]; then
            printf '%s\n' "$assignment"
        fi
    done
}

core_select_package() {
    core_validate_pin version CORE_VERSION "$1" && core_validate_pin sha512 CORE_SHA512 "$2" || return 1
    if [[ -n $3 ]]; then core_validate_pin revision CORE_REVISION "$3" || return 1; fi
    _core_archive_location "$@"
}

_core_archive_location() {
    CORE_ARCHIVE_ROOT=Core-${3:-$1}
    CORE_ARCHIVE_URL=https://codeload.github.com/MageLens/Core/tar.gz/${3:-refs/tags/v$1}
    CORE_ARCHIVE_DIGEST=$2 CORE_DOWNLOAD_TOOL=$4
    export CORE_ARCHIVE_URL
}

core_configure_dependencies() {
    local transport=$1 file=$2 print=$3
    shift 3
    local revision=''
    core_read_dependencies "$file" "$print" release:CORE_VERSION sha512:CORE_SHA512 "$@" || return 1
    if [[ " $* " == *' revision:CORE_REVISION '* ]]; then revision=$CORE_REVISION; fi
    _core_archive_location "$CORE_VERSION" "$CORE_SHA512" "$revision" "$transport"
}

verified_core_archive() (
    local cache="${XDG_CACHE_HOME:-$HOME/.cache}/magelens/core" archive temporary='' digest
    archive="$cache/$CORE_ARCHIVE_DIGEST.tar.gz"
    if [[ ! -f $archive ]]; then
        mkdir -p "$cache" || return 1
        temporary=$(mktemp "$cache/download.XXXXXXXX") || return 1
        trap "$(printf 'rm -f -- %q' "$temporary")" EXIT
        if [[ $CORE_DOWNLOAD_TOOL == wget ]]; then
            wget -q --timeout=30 --tries=3 -O "$temporary" "$CORE_ARCHIVE_URL"
        else
            curl -fsSL --retry 2 --max-time 60 "$CORE_ARCHIVE_URL" -o "$temporary"
        fi || { printf 'Could not download Core from %s.\n' "$CORE_ARCHIVE_URL" >&2; return 1; }
    fi
    digest=$(openssl dgst -sha512 < "${temporary:-$archive}") || return 1
    if [[ "${digest##* }" != "$CORE_ARCHIVE_DIGEST" ]]; then
        [[ -n $temporary ]] || rm -f -- "$archive"
        printf 'Core archive checksum mismatch. Retry to download it again.\n' >&2
        return 1
    fi
    if [[ -n $temporary ]]; then mv "$temporary" "$archive" || return 1; fi
    printf '%s\n' "$archive"
)

# Populate a disposable offline cache from the verified host inputs.
core_stage_cache() (
    local target=$1 archive
    archive=$(verified_core_archive) || return 1
    mkdir -p "$target/magelens/core" "$target/magelens/bootstrap" &&
        cp "$archive" "$target/magelens/core/" &&
        cp "$CORE_LOADER_FILE" "$target/magelens/bootstrap/"
)

# Host-side CommonJS tools can use built-in-only Core modules before npm ci.
# Keep the package out of the application and verify it on every invocation.
core_host_node() (
    local archive modules
    archive=$(verified_core_archive) || return 1
    modules=$(mktemp -d "${TMPDIR:-/tmp}/core-node.XXXXXXXX") || return 1
    # Bash 3.2 can unwind function locals before a subshell's EXIT trap.
    # Capture the shell-quoted path now, including spaces or metacharacters.
    trap "$(printf 'rm -rf -- %q' "$modules")" EXIT
    mkdir -p "$modules/@magelens/core" &&
        tar -xzf "$archive" -C "$modules/@magelens/core" --strip-components=1 "$CORE_ARCHIVE_ROOT" &&
        node --require "$modules/@magelens/core/dependency-config/v1/host.cjs" "$@"
)

source_core() {
    local archive script file
    local -a members=()
    archive=$(verified_core_archive) || return 1
    for file in "$@"; do members+=("$CORE_ARCHIVE_ROOT/$file"); done
    script=$(tar -xOzf "$archive" "${members[@]}") || return 1
    source /dev/stdin <<< "$script"
}

load_compose() {
    declare -F core_resolve_compose_project >/dev/null && declare -F core_install_options >/dev/null && return 0
    source_core compose-project/v1/index.sh coverage-command/v1/command.sh
}
