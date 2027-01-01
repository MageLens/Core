#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Run after npm ci in the image. /workspace and node_modules are mounted over at startup.
set -euo pipefail
runner=$(cd "$(dirname "$0")" && pwd)
core=$(cd "$runner/.." && pwd)
mkdir -p /opt/core/browser-runner /opt/core/istanbul-coverage/v1 /opt/core/shared-coverage/lib
cp "$core/shared-coverage/lib/data.cjs" /opt/core/shared-coverage/lib/
cp "$core/package.json" /opt/core/
cp "$core/istanbul-coverage/v1/artifacts.cjs" /opt/core/istanbul-coverage/v1/
cp -R "$runner"/{*.cjs,*.sh,cypress-source,regressions} /opt/core/browser-runner/
ln -s /opt/core/browser-runner /opt/magelens
case "$MAGELENS_RUNNER" in
    cypress)
        node -e 'require("@magelens/core/browser-runner/v1").verifyCypress(require("cypress/package.json").version)'
        bash "$runner/install-desktop.sh" curl unzip ca-certificates libgtk-3-0 libgbm1 libasound2 \
            libnss3 libatk-bridge2.0-0 libxss1 libxtst6 libnotify4 fonts-liberation xauth
        bash "$runner/install-cypress-dictionary.sh"
        chmod -R a+rwX /opt/cypress
        node -e 'require("@magelens/core/browser-runner/v1").verifyInstalled()'
        ;;
    playwright)
        node -e 'require("@magelens/core/browser-runner/v1").verifyPlaywright()'
        bash "$runner/install-desktop.sh" curl unzip ca-certificates
        node_modules/.bin/playwright install-deps chromium
        rm -rf /var/lib/apt/lists/*
        ;;
    *) echo "Unsupported runner: $MAGELENS_RUNNER" >&2; exit 1 ;;
esac
bash "$runner/install-chrome.sh"
chmod -R a+rX /opt/core
mkdir -p .runtime /opt/magelens-dependencies
cp package.json package-lock.json /opt/magelens-dependencies/
cp -a .runtime /opt/magelens-dependencies/
chmod -R a+rX /opt/magelens-dependencies
tar czf /opt/magelens-dependencies/node_modules.tar.gz node_modules
