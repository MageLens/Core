// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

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

module.exports = {disablePageTransitions, pendingModules, installCypressWarmup, registerCypressWarmup, visitWarmupPages};
