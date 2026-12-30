#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Exercise Docker's real first-install race and Compose discovery in one isolated project.
set -euo pipefail
source "$(dirname "$0")/../v1/index.sh"
scratch=$(mktemp -d)
scratch=$(cd "$scratch" && pwd -P)
mkdir "$scratch/first" "$scratch/second" "$scratch/first/.runtime" "$scratch/first/node_modules"
export COMPOSE_PROJECT_NAME="isolation-$(basename "$scratch" | tr '[:upper:].' '[:lower:]-')"
volume="${COMPOSE_PROJECT_NAME}_store"
owner() { docker volume inspect -f '{{index .Labels "org.example.checkout"}}' "$volume"; }
modules="${COMPOSE_PROJECT_NAME}_modules"
cleanup() {
    docker compose -f "$scratch/first/compose.yaml" down >/dev/null
    if [[ $(docker volume inspect -f '{{index .Labels "org.example.checkout"}}' "$modules") == "$scratch/first" ]]; then
        docker volume rm "$modules" >/dev/null
    fi
    if [[ -n $(core_compose_volume store) ]]; then
        case "$(owner)" in
            "$scratch/first"|"$scratch/second") docker volume rm "$volume" >/dev/null ;;
        esac
    fi
    rm -rf "$scratch"
}
[[ -z "$(core_compose_volume store)" && -z "$(core_compose_volume modules)" ]]
cat > "$scratch/first/compose.yaml" <<'YAML'
services:
  db:
    image: alpine@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2
    volumes: [store:/data]
  runner:
    image: alpine@sha256:469c9ea410b9215eaee7976ba6c0639039b444be8e5d638f7abbada189971eb2
    profiles: [coverage]
    volumes: [.:/workspace, modules:/workspace/node_modules]
volumes:
  store:
  modules:
YAML
docker volume create --label "org.example.checkout=$scratch/first" "$modules" >/dev/null
trap cleanup EXIT

# Check the actual Docker daemon before either checkout owns the project.
verify_first() { core_verify_compose_checkout "$scratch/first" store org.example.checkout "$1"; }
core_dispatch_compose : verify_first : up --help
core_dispatch_compose : verify_first : --dry-run run --rm runner true
# Compose v2 can create *all* declared volumes even with --no-deps.
# Exercise an actual container so a no-op transport cannot mask this.
probe_status=0
core_compose_runner_probe : verify_first "$scratch/first" modules '' sh -ec '
    for mount in / /workspace /workspace/node_modules; do
        test -d "$mount"
        grep -Eq "^[^ ]+ $mount [^ ]+ ro," /proc/mounts
    done
    touch /tmp/probe /workspace/.runtime/selection
    exit 3' || probe_status=$?
[[ -f "$scratch/first/.runtime/selection" ]]
[[ $probe_status == 3 ]]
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
if core_compose_runner_probe : verify_loser "$loser" modules '' node discover.cjs 2>"$loser/log"; then exit 1; fi
grep -q 'belongs to another checkout' "$loser/log"
if core_verify_compose_checkout "$loser" store org.example.checkout down 2>"$loser/log"; then exit 1; fi
grep -q 'belongs to another checkout' "$loser/log"
printf 'PASS: only the winning checkout can reuse the database volume.\n'
