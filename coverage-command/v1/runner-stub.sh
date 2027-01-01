# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Shell integration fixture. Preserve the actual discovery transport and
# intercept only its Docker invocation in the isolated test process.
dc_probe() (
    docker() { [[ $1 == compose && $5 == - ]] || return 1; shift 5; dc "$@"; }
    core_compose_runner_probe : : "$PWD" modules '' "$@"
)

core_test_browser() {
    case "$1" in
        *run-browser.cjs\ --warmup|*run-playwright.cjs\ --warmup)
            [[ ${TEST_FAILURE:-} != warmup ]] || return 124 ;;
        *run-browser.cjs\ --selection\ *|*run-playwright.cjs\ --selection\ *)
            adapter_test_selection ;;
    esac
}
