// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

module.exports = {
    clearedMessage: 'preserves the actual browser cookie when a page clears a server message',
    clearedAfterNavigation: 'preserves a cleared message after an earlier same-origin navigation',
    updatedCookie: 'preserves a cookie updated by application JavaScript',
    deletedCookie: 'does not restore a cookie deleted by application JavaScript',
    authorization: 'preserves login state through a cross-origin authorization page',
    crossSiteRedirect: 'preserves login state through a cross-site server redirect chain',
    redirectCleared: 'preserves a page-cleared cookie after a same-origin server redirect',
    laterRedirect: 'does not replay a cleared cookie on a later same-origin redirect hop',
    redirectChain: 'retains cross-site login state after additional same-origin redirect hops',
    initialization: 'initializes redirected application documents even when the navigation marker is false',
    responseTimeout: 'reports completion for a decoded image within the configured response timeout'
};
