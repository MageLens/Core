// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Also serialized into observed scripts. Resolve built-ins in the page realm
// even when application modules declare local crypto or Array bindings.
function newCoverageId() {
    const {Array, crypto, Uint8Array} = globalThis;
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

// Also runs inside serialized document observers, without a module loader.
function isCoverageId(value) {
    return typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
}

// Playwright serializes this function for each new document. Keep it self-contained.
function disablePageTransitions(win = window) {
    const sheet = new win.CSSStyleSheet();
    sheet.replaceSync('@view-transition { navigation: none; }');
    win.document.adoptedStyleSheets = [...win.document.adoptedStyleSheets, sheet];
}

function pendingModules(win) {
    const modules = [];
    for (const [contextName, context] of Object.entries(win?.requirejs?.s?.contexts || {})) {
        for (const [id, module] of Object.entries(context.registry)) {
            if (module.enabled && !module.defined) {
                modules.push({context: contextName, id, url: module.map?.url, error: module.error?.message});
            }
        }
    }
    return modules;
}

function visitWarmupPages() {
    for (const path of Cypress.expose('warmupPaths')) {
        cy.visit(path);
        cy.warmupReady();
    }
}

function registerCypressWarmup(options = {}) {
    describe('Storefront warm-up', options, () => {
        it('loads the homepage and fixture pages with their dynamic assets', visitWarmupPages);
    });
}

// Install only in the dedicated warm-up support file. Leave application exceptions fatal.
function installCypressWarmup({initialize, inspect, checkReady, onReady, requireModules = false} = {}) {
    let win, lastActivity, requests, failedRequests;

    function snapshot() {
        const now = Date.now();
        return {
            page: win?.location.href,
            pendingRequests: [...requests].map(request => ({...request, elapsedMs: now - request.startedAt})),
            failedRequests, quietForMs: now - lastActivity,
            ...(requireModules ? {pendingModules: pendingModules(win)} : {}),
            ...inspect?.(win)
        };
    }

    beforeEach(() => {
        win = undefined;
        lastActivity = Date.now();
        requests = new Set();
        failedRequests = [];
        cy.intercept({url: '**', middleware: true}, request => {
            lastActivity = Date.now();
            const entry = {method: request.method, url: request.url, startedAt: lastActivity};
            requests.add(entry);
            request.on('after:response', response => {
                requests.delete(entry);
                lastActivity = Date.now();
                if (response.statusCode >= 400) {
                    failedRequests.push({method: request.method, url: request.url, status: response.statusCode});
                }
            });
        });
    });

    Cypress.on('window:before:load', current => {
        win = current;
        disablePageTransitions(current);
        initialize?.(current);
    });
    Cypress.on('fail', error => {
        if (requests) error.message += '\nWarm-up state: ' + JSON.stringify(snapshot(), null, 2);
        throw error;
    });

    Cypress.Commands.add('warmupReady', () => {
        const ready = cy.window().should(current => {
            win = current;
            const state = snapshot();
            expect(current.document.readyState, 'document loaded').to.equal('complete');
            if (requireModules) expect(state.pendingModules, 'RequireJS components and templates resolved').to.deep.equal([]);
            checkReady?.(state, current);
            expect(state.pendingRequests, 'browser requests completed').to.deep.equal([]);
            expect(state.quietForMs, 'no new requests for one second').to.be.at.least(1000);
        });
        return onReady ? ready.then(onReady) : ready;
    });

    afterEach(function () {
        cy.task('warmup:diagnostics', {
            spec: Cypress.spec.relative, test: this.currentTest.fullTitle(),
            failed: this.currentTest.state === 'failed', ...snapshot()
        }, {log: false});
    });
}

function coverageCookies(baseURL, run, attempt, policy) {
    const scope = {domain: new URL(baseURL).hostname, path: '/', httpOnly: true, ...policy};
    const cookies = [{name: 'application_coverage', value: run, ...scope}];
    if (attempt) cookies.push({name: 'application_coverage_attempt', value: attempt, ...scope});
    return cookies;
}

function setCoverageCookies(attempt) {
    const run = Cypress.expose('coverageRun');
    expect(isCoverageId(run), 'current PHP collection token').to.equal(true);
    // Avoid intercepting multipart bodies: header mutation can corrupt binary uploads.
    let result;
    for (const {name, value, ...options} of coverageCookies(Cypress.config('baseUrl'), run, attempt, {sameSite: 'lax'})) {
        result = cy.setCookie(name, value, options);
    }
    return result;
}

// Keep maps by identity. Scripts can execute after load and page libraries can
// replace Array#toJSON. Clone into the runner's realm before serializing.
function installCypressCoverage({attempt, onSnapshot} = {}) {
    let pages = new Set();
    before(() => cy.task('resetCoverage', {isInteractive: Cypress.config('isInteractive')}, {log: false}));
    beforeEach(() => { pages = new Set(); });
    Cypress.on('window:before:load', win => {
        win.__coverage__ = {};
        pages.add(win.__coverage__);
    });
    afterEach(() => {
        const id = attempt?.();
        for (const coverage of pages) {
            if (!Object.keys(coverage).length) continue;
            const snapshot = structuredClone(coverage);
            cy.task('combineCoverage', JSON.stringify(snapshot), {log: false});
            if (id) onSnapshot?.(id, snapshot);
        }
    });
    after(() => cy.task('coverageReport', null, {log: false, timeout: 180000}));
}

module.exports = {newCoverageId, isCoverageId, coverageCookies, installCypressCoverage, setCoverageCookies, disablePageTransitions, pendingModules, installCypressWarmup, registerCypressWarmup, visitWarmupPages};
