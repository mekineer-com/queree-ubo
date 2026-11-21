/*******************************************************************************

    Quer.ee Brave link check
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

// Injected into inspection tabs only (controller.js). Outside the search's own
// session, Brave's result relay stops at "Check this link before continuing";
// follow its "Continue to this site" destination.
(( ) => {
    // The tab may have moved on before injection.
    if ( location.origin !== 'https://search.brave.com' || location.pathname !== '/go/v1' ) { return; }
    const follow = ( ) => {
        const link = document.querySelector('main a.destination[href]');
        if ( link === null || /^https?:$/.test(link.protocol) === false ) { return false; }
        observer.disconnect();
        location.replace(link.href);
        return true;
    };
    const observer = new MutationObserver(follow);
    if ( follow() === false ) { observer.observe(document, { attributeFilter: [ 'href' ], childList: true, subtree: true }); }
})();
