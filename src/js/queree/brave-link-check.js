/*******************************************************************************

    Quer.ee Brave link check
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

/* globals browser */

// Injected into inspection tabs only (controller.js). Outside the search's own
// session, Brave's result relay stops at "Check this link before continuing";
// follow its "Continue to this site" destination.
(( ) => {
    // The tab may have moved on before injection.
    if ( location.origin !== 'https://search.brave.com' || !/^\/go\/v1(?:\/|$)/.test(location.pathname) ) { return; }
    const follow = ( ) => {
        // Both outcomes start hidden, including on links that will work.
        if ( document.querySelector('main#cloak-failed:not([hidden])') ) {
            observer.disconnect();
            browser.runtime.sendMessage({ what: 'quereeBraveFailed' });
            return true;
        }
        const link = document.querySelector('main a.destination[href]');
        if ( link === null || /^https?:$/.test(link.protocol) === false ) { return false; }
        // Brave replaces this placeholder's href when the destination is ready.
        if ( link.href === 'https://cloak.invalid/' ) { return false; }
        observer.disconnect();
        const url = link.href;
        browser.runtime.sendMessage({ what: 'quereeBraveDestination', url }).then(active => {
            if ( active === true ) { location.replace(url); }
        });
        return true;
    };
    const observer = new MutationObserver(follow);
    if ( follow() === false ) { observer.observe(document, { attributeFilter: [ 'href', 'hidden' ], childList: true, subtree: true }); }
})();
