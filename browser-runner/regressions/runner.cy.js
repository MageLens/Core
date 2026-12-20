// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const titles = require('./titles');

it(titles.clearedMessage, () => {
  cy.visit('/set');
  cy.getCookie('message').its('value').should('equal', '');
  cy.get('button').click();
  cy.get('#received').should('have.text', 'message=');
});
it(titles.clearedAfterNavigation, () => {
  cy.visit('/start');
  cy.get('button').click();
  cy.getCookie('message').its('value').should('equal', '');
  cy.get('button').click();
  cy.get('#received').should('have.text', 'message=');
});
it(titles.updatedCookie, () => {
  cy.visit('/set-update');
  cy.getCookie('message').its('value').should('equal', 'updated');
  cy.get('button').click();
  cy.get('#received').should('have.text', 'message=updated');
});
it(titles.deletedCookie, () => {
  cy.visit('/set-delete');
  cy.getCookie('message').should('equal', null);
  cy.get('button').click();
  cy.get('#received').should('have.text', 'absent');
});
it(titles.authorization, () => {
  cy.visit('/oauth-login');
  cy.get('a').click();
  cy.origin(Cypress.expose('authorizationOrigin'), () => {
    cy.get('button').click();
  });
  cy.get('#received').should('have.text', 'oauth_state=csrf-token');
});
it(titles.crossSiteRedirect, () => {
  cy.visit('/oauth-fast-login');
  cy.get('a').click();
  cy.get('#received').should('have.text', 'oauth_state=csrf-token');
});
it(titles.redirectCleared, () => {
  cy.visit('/start-redirect-set');
  cy.get('button').click();
  cy.getCookie('message').its('value').should('equal', '');
  cy.get('button').click();
  cy.get('#received').should('have.text', 'message=');
});
it(titles.laterRedirect, () => {
  cy.visit('/set-redirect-next');
  cy.getCookie('message').its('value').should('equal', '');
  cy.get('button').click();
  cy.get('#received').should('have.text', 'message=');
});
it(titles.redirectChain, () => {
  cy.visit('/oauth-multi-login');
  cy.get('a').click();
  cy.get('#received').should('have.text', 'oauth_state=csrf-token');
});
it(titles.initialization, () => {
  cy.on('window:before:load', win => { win.fixtureBeforeLoad = true; });
  cy.visit('/bootstrap-start');
  cy.window().then(win => {
    // Reproduce the missing internal marker observed on real Mage-OS redirects.
    // This changes only the failing test condition, never application cookies.
    win.addEventListener('beforeunload', () => {
      win.document.cookie = '__cypress.initial=false; Path=/';
    });
  });
  cy.get('button').click();
  cy.get('h1').should('have.text', 'Initialized');
  cy.window().its('fixtureInitialization').should('deep.equal', {
    bootstrap: true, beforeLoad: true, receivedInitial: false
  });
});
it(titles.responseTimeout, {
  pageLoadTimeout: 60000, responseTimeout: 60000
}, () => {
  const completed = [];
  cy.intercept({url: '**/slow.svg', middleware: true}, request => {
    request.on('after:response', response => completed.push(response.statusCode));
  });
  cy.visit('/slow-image');
  cy.get('#icon').should(image => {
    expect(image[0].complete).to.equal(true);
    expect(image[0].naturalWidth).to.equal(12);
  });
  cy.then(() => {
    expect(completed, 'after:response for decoded image').to.deep.equal([200]);
  });
});
