/*******************************************************************************

    Quer.ee decision cache
    Copyright (C) 2026-present Marcos

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

*/

const trackingParameter = /^(?:utm_.+|gclid|dclid|gbraid|wbraid|fbclid|msclkid|mc_cid|mc_eid|srsltid|_ga|_gl)$/i;

export function canonicalPageURL(rawURL) {
    let url;
    try {
        url = new URL(rawURL);
    } catch {
        return;
    }
    if ( /^https?:$/.test(url.protocol) === false ) { return; }
    url.hash = '';
    for ( const name of new Set(url.searchParams.keys()) ) {
        if ( trackingParameter.test(name) ) {
            url.searchParams.delete(name);
        }
    }
    return url.href;
}
