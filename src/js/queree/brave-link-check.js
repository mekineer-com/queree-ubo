/*******************************************************************************

    Quer.ee Brave link check
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

/* globals browser */

// Brave's result relay stops private tabs at "Check this link before
// continuing"; follow its "Continue to this site" destination. Normal tabs
// keep Brave's warning.
(( ) => {
    // Startup reinjection does not apply the manifest's URL restrictions.
    if ( location.origin !== 'https://search.brave.com' || location.pathname !== '/go/v1' ||
        browser.extension.inIncognitoContext !== true ) { return; }
    const follow = ( ) => {
        const link = document.querySelector('main a.destination[href]');
        if ( link === null || /^https?:$/.test(link.protocol) === false ) { return false; }
        observer.disconnect();
        location.replace(link.href);
        return true;
    };
    const observer = new MutationObserver(follow);
    if ( follow() === false ) { observer.observe(document, { childList: true, subtree: true }); }
})();
