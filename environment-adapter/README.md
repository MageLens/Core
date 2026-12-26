<!--
Copyright (c)  MageLens
SPDX-License-Identifier: Elastic-2.0
License: see LICENSE in the repository root.
-->

# Environment adapter

An environment adapter is a Bash file that gives MageLens host commands access to the application containers. Coverage runs reach the containers only through the functions below, so a project can run in another development environment by providing the same functions.

Adapters run on the host before any container is reachable, so they need neither Node nor `node_modules`. A consumer bundles a byte-identical copy of one adapter from the stable Core tag it pins; the package ships the adapters so the consumer can compare its copy with them.

## Contract v1

For build-time bundling, `require('@magelens/core/environment-adapter/v1')` returns the absolute script paths keyed by `ddev`, `markshust` and `warden`. Resolve individual scripts through `@magelens/core/environment-adapter/v1/<name>.sh`. The previous `environmentAdapter` package paths remain available for existing consumers.

Source the adapter from a Bash script. Each function returns the status of the command it ran.

| Function | Purpose |
| --- | --- |
| `php_exec [-e NAME=VALUE]... COMMAND [ARG]...` | Runs a command in the PHP-FPM service, which also runs the Magento CLI. |
| `web_exec [-e NAME=VALUE]... COMMAND [ARG]...` | Runs a command in the web server that serves the shop and the published report. |
| `runner_exec [-e NAME=VALUE]... COMMAND [ARG]...` | Runs a command in the browser runner. |
| `start_environment` | Starts every service a coverage run needs and waits until they are healthy. On failure it prints recent service logs to stderr and returns 1. |
| `restart_php_process` | Gives PHP a fresh process, for example after a PHP setting changed, and waits until PHP-FPM is healthy. |

The exec functions run commands without a TTY. Only leading `-e` pairs are passed as environment variables; every later argument belongs to the command.

The adapter only reaches the containers. The environment must also provide what MageLens modes require:

- Debug mode needs Magento in developer mode. See [CI and Debug Modes](https://github.com/MageLens/MageLens/wiki/CI-and-Debug-Modes).
- CI mode needs `pm.max_children = 1` in PHP-FPM to bound memory on a standard GitHub runner.

## Implementations

- [`v1/markshust.sh`](v1/markshust.sh) drives a Compose project built from [Mark Shust's Docker Magento](https://github.com/markshust/docker-magento) with the services `db`, `redis`, `opensearch`, `phpfpm`, `app` and `runner`. Every service needs a Compose health check, because the adapter waits until the services are healthy. Define `dc`, the Docker Compose command for the project, before sourcing it.
- [`v1/warden.sh`](v1/warden.sh) drives a prepared [Warden](https://docs.warden.dev/) project through `warden env`. Set `MAGELENS_WARDEN_PROJECT` to the absolute directory containing its Warden `.env` before using the adapter. Commands can then run from any working directory.

- [`v1/ddev.sh`](v1/ddev.sh) drives a prepared [DDEV](https://ddev.com/) project through the `ddev` CLI. Set `MAGELENS_DDEV_PROJECT` to the absolute directory containing its `.ddev/config.yaml` before using the adapter. Commands can then run from any working directory.

Run the adapter tests with `npm test` from the Core repository root. They run each implementation with `/bin/bash`, the system Bash 3.2 on macOS, and with the Bash found on `PATH`.

### Using Warden

Select the actual Warden project root. If its `.env` is a symlink, each link must point to a file in that same directory.

The consuming project supplies the MageLens browser service named `runner`, PHP instrumentation, source and report mounts, and readiness checks in its Warden configuration. `php_exec` uses `php-fpm` and `web_exec` uses `nginx`. Add the runner and service health checks through the project's [Warden override](https://docs.warden.dev/environments/customizing.html). Run Warden global services first and use Docker Compose with `up --wait-timeout`.

```bash
MAGELENS_WARDEN_PROJECT=/absolute/path/to/shop
source /path/to/bundled/warden.sh
start_environment && php_exec php -v
```

`start_environment` starts the project's enabled services, including its configured cache and search backends. It checks that PHP-FPM, nginx and the runner all report healthy. `restart_php_process` restarts the existing PHP-FPM service and polls its health for up to 60 seconds. A missing PHP-FPM container fails the restart. The Warden adapter operates on an existing project. Installation and coverage setup belong to the consumer.

To run the live Ubuntu smoke test on a PR, apply the `run-warden-smoke` label. Remove and reapply the label to test a new commit. The **Live Warden smoke** workflow also supports manual dispatch. It uses Warden's Magento 2 services and the MageLens Playwright image to serve a PHP page through nginx, verify a PHP-only restart, and check cleanup when PHP or the entire project is absent.

### Using DDEV

Select the DDEV project root directly; a directory without `.ddev/config.yaml` is rejected instead of falling through to a parent project.

DDEV runs PHP-FPM and nginx in one `web` container, so `php_exec` and `web_exec` both use `web`. The consuming project supplies the MageLens browser service named `runner` with a health check, PHP instrumentation and source mounts through the project's `.ddev/docker-compose.*.yaml` and `.ddev/web-build/` files.

```bash
MAGELENS_DDEV_PROJECT=/absolute/path/to/shop
source /path/to/bundled/ddev.sh
start_environment && php_exec php -v
```

Each exec runs through `ddev exec` without `--raw`, because `--raw` does not pass stdin. DDEV runs that command string with `bash -c` in `web` and with `sh -c` in other services, where `sh` may be dash. The adapter quotes every argument for POSIX `sh` and passes it through `env --`, so argument boundaries, newlines, a leading `~` or `-`, and stdin are kept and the command's status is returned. An `-e` value must have the form `NAME=VALUE`. `start_environment` runs `ddev start`, which waits for every service health check, then checks that `web` and `runner` accept commands. `restart_php_process` restarts PHP-FPM through supervisord and polls DDEV's `/phpstatus` page for up to 60 seconds.
