/*******************************************************************************

    Quer.ee Android inspection navigation
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

const target = new URLSearchParams(window.location.search).get('url');
// Page-driven navigation avoids Fennec's app handoff for direct tab loads.
if ( target !== null && /^https?:\/\//.test(target) ) {
    window.location.replace(target);
} else {
    // pageshow also covers Back from the history cache, which does not rerun scripts.
    window.addEventListener('pageshow', async ( ) => {
        const owned = await vAPI.messaging.send('queree', { what: 'inspectionTabOwned' });
        if ( owned !== false ) { return; }
        document.title = 'Unused Quer.ee tab — close';
        document.querySelector('p').textContent = 'Quer.ee no longer uses this tab. You can close it.';
    });
}
