/*******************************************************************************

    Quer.ee Android inspection navigation
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

const target = new URLSearchParams(window.location.search).get('url');
// Finish the direct load first, so Fennec treats the destination as page-driven.
if ( target !== null && /^https?:\/\//.test(target) ) {
    window.addEventListener('load', () => {
        window.location.replace(target);
    }, { once: true });
}
