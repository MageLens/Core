#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Exercise Docker's real atomic volume creation without running a container.
set -euo pipefail
source "$(dirname "$0")/../v1/index.sh"
scratch=$(mktemp -d)
scratch=$(cd "$scratch" && pwd -P)
mkdir "$scratch/first" "$scratch/second"
export COMPOSE_PROJECT_NAME="isolation-$(basename "$scratch" | tr '[:upper:].' '[:lower:]-')"
volume="${COMPOSE_PROJECT_NAME}_store"
owner() { docker volume inspect -f '{{index .Labels "org.example.checkout"}}' "$volume"; }
cleanup() {
    case "$(owner)" in
        "$scratch/first"|"$scratch/second") docker volume rm "$volume" >/dev/null ;;
    esac
    rm -rf "$scratch"
}
[[ -z "$(core_compose_volume store)" ]]
trap cleanup EXIT

# Check the actual Docker daemon before either checkout owns the project.
verify_first() { core_verify_compose_checkout "$scratch/first" store org.example.checkout "$1"; }
core_dispatch_compose : verify_first : up --help
core_dispatch_compose : verify_first : --dry-run run --rm runner true
core_compose_runner_probe : verify_first : node discover.cjs
[[ -z "$(core_compose_volume store)" ]]

claim() {
    if core_verify_compose_checkout "$scratch/$1" store org.example.checkout up 2>"$scratch/$1/log"; then
        echo claimed > "$scratch/$1/result"
    else
        grep -q 'belongs to another checkout' "$scratch/$1/log" || { cat "$scratch/$1/log" >&2; return 1; }
        echo refused > "$scratch/$1/result"
    fi
}
claim first & first=$!
claim second & second=$!
wait "$first"
wait "$second"
winner=$(owner)
case "$winner" in
    "$scratch/first") loser="$scratch/second" ;;
    "$scratch/second") loser="$scratch/first" ;;
    *) exit 1 ;;
esac
[[ $(cat "$winner/result") == claimed && $(cat "$loser/result") == refused ]]
core_verify_compose_checkout "$winner" store org.example.checkout up
verify_loser() { core_verify_compose_checkout "$loser" store org.example.checkout "$1"; }
if core_compose_runner_probe : verify_loser : node discover.cjs 2>"$loser/log"; then exit 1; fi
grep -q 'belongs to another checkout' "$loser/log"
if core_verify_compose_checkout "$loser" store org.example.checkout down 2>"$loser/log"; then exit 1; fi
grep -q 'belongs to another checkout' "$loser/log"
printf 'PASS: only the winning checkout can reuse the database volume.\n'
