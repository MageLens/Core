# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

ARG RUNNER_IMAGE
ARG PLAYWRIGHT_RUNNER_IMAGE
FROM node:24.24.0-bookworm AS cypress-source
COPY --chmod=0644 .runtime/core/package.json /core/
COPY --chmod=0644 .runtime/core/istanbul-coverage/v1/artifacts.cjs /core/istanbul-coverage/v1/
COPY --chmod=0755 .runtime/core/browser-runner/cypress-source/ /core/browser-runner/cypress-source/
RUN bash /core/browser-runner/cypress-source/build.sh

FROM ${PLAYWRIGHT_RUNNER_IMAGE} AS playwright
ARG CHROME_VERSION
ARG CHROME_LINUX_X64_SHA256
ARG CHROME_LINUX_ARM64_SHA256
ARG RUNNER_BRAND
ENV DISPLAY=:99 MAGELENS_RUNNER=playwright RUNNER_BRAND=$RUNNER_BRAND CHROME_VERSION=$CHROME_VERSION
WORKDIR /workspace
COPY --chmod=0644 package.json package-lock.json ./
COPY .runtime/template-package/ .runtime/
RUN chmod -R a+rX .runtime \
    && npm ci --ignore-scripts --no-audit --no-fund \
    && bash node_modules/@magelens/core/browser-runner/install-runner.sh
ENV PATH=/workspace/node_modules/.bin:$PATH
HEALTHCHECK --interval=3s --timeout=3s --start-period=10s --retries=20 \
    CMD xdpyinfo -display "$DISPLAY" >/dev/null 2>&1 && node /opt/magelens/healthcheck.cjs
CMD ["bash", "/opt/magelens/desktop.sh"]

FROM ${RUNNER_IMAGE} AS cypress
ARG CHROME_VERSION
ARG CHROME_LINUX_X64_SHA256
ARG CHROME_LINUX_ARM64_SHA256
ARG RUNNER_BRAND
ENV DISPLAY=:99 MAGELENS_RUNNER=cypress RUNNER_BRAND=$RUNNER_BRAND CHROME_VERSION=$CHROME_VERSION CYPRESS_CACHE_FOLDER=/opt/cypress
WORKDIR /workspace
COPY --chmod=0644 package.json package-lock.json ./
COPY .runtime/template-package/ .runtime/
RUN chmod -R a+rX .runtime && CYPRESS_INSTALL_BINARY=0 npm ci --no-audit --no-fund
COPY --from=cypress-source /output/ /opt/cypress/
RUN bash node_modules/@magelens/core/browser-runner/install-runner.sh
ENV PATH=/workspace/node_modules/.bin:$PATH
HEALTHCHECK --interval=3s --timeout=3s --start-period=10s --retries=20 \
    CMD xdpyinfo -display "$DISPLAY" >/dev/null 2>&1 && node /opt/magelens/healthcheck.cjs
CMD ["bash", "/opt/magelens/desktop.sh"]
