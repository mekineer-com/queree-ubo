/*******************************************************************************

    Quer.ee alternative search links
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

    Adapted from Alternative Search Engines 2.2 by Marcos, with Nova.
    https://greasyfork.org/scripts/557168

*/

/* globals browser */

(( ) => {
    if ( typeof vAPI !== 'object' || browser.extension.inIncognitoContext ) { return; }

    const engines = {
        Google: { url: 'https://www.google.com/search', param: 'q' },
        Bing: { url: 'https://www.bing.com/search', param: 'q' },
        Brave: { url: 'https://search.brave.com/search', param: 'q' },
        Kagi: { url: 'https://kagi.com/search', param: 'q' },
        Yandex: { url: 'https://yandex.com/search/', param: 'text' },
        Mojeek: { url: 'https://www.mojeek.com/search', param: 'q' },
        'Quer.ee': { url: 'https://quer.ee/', param: 'q' },
    };

    function currentEngine() {
        const host = location.hostname;
        if ( /^www\.google\.(?:com|[a-z]{2}|(?:com|co)\.[a-z]{2})$/.test(host) ) { return 'Google'; }
        if ( host === 'www.bing.com' ) { return 'Bing'; }
        if ( host === 'www.ecosia.org' && location.pathname === '/search' ) { return 'Ecosia'; }
        if ( host === 'duckduckgo.com' ) { return 'DuckGo'; }
        if ( host === 'search.brave.com' && location.pathname === '/search' ) { return 'Brave'; }
        if ( host === 'kagi.com' && location.pathname === '/search' ) { return 'Kagi'; }
        if ( /^yandex\.(?:com|ru|by|kz|uz|com\.tr)$/.test(host) ) { return 'Yandex'; }
        if ( host === 'www.mojeek.com' ) { return 'Mojeek'; }
        if ( host === 'quer.ee' && location.pathname === '/' ) { return 'Quer.ee'; }
    }

    // Startup reinjection does not apply the manifest's URL restrictions.
    const current = currentEngine();
    if ( current === undefined ) { return; }
    const boxID = 'alt-search-engines-overlay';
    document.getElementById(boxID)?.remove();
    const box = document.createElement('nav');
    box.id = boxID;
    box.setAttribute('aria-label', 'Alternative search engines');
    Object.assign(box.style, {
        position: 'fixed', top: '0', zIndex: '2147483647',
        font: '11px/1.4 Verdana, sans-serif', color: '#555',
        padding: '0 6px 3px', width: 'max-content', maxWidth: 'calc(100vw - 20px)', background: 'transparent',
        pointerEvents: 'none',
    });
    const label = document.createElement('span');
    label.textContent = 'Search also: ';
    box.append(label);
    const alternatives = Object.keys(engines).filter(name => name !== current);
    const links = [];
    alternatives.forEach((name, index) => {
        if ( index !== 0 ) {
            const separator = document.createElement('span');
            separator.textContent = '\u00b7\u200b';
            separator.setAttribute('aria-hidden', 'true');
            box.append(separator);
        }
        const link = document.createElement('a');
        link.textContent = name;
        Object.assign(link.style, {
            margin: '0 2px', textDecoration: 'underline', color: '#1a73e8',
            pointerEvents: 'auto',
        });
        box.append(link);
        links.push([ name, link ]);
    });

    function refreshLinks() {
        const source = new URL(location.href);
        let params = current === 'Quer.ee'
            ? new URLSearchParams(source.hash.slice(1)) : source.searchParams;
        if ( current === 'Google' && /^\/sorry(?:\/|$)/.test(source.pathname) ) {
            // The outer q is a verification token, not a search query.
            const continuation = params.get('continue');
            params = undefined;
            if ( continuation && URL.canParse(continuation, source) ) {
                const target = new URL(continuation, source);
                if ( target.origin === source.origin && target.pathname === '/search' ) {
                    params = target.searchParams;
                }
            }
        }
        const query = params?.get(engines[current]?.param ?? 'q') || '';
        for ( const [ name, link ] of links ) {
            const destination = new URL(engines[name].url);
            if ( query !== '' ) {
                const params = new URLSearchParams({ [engines[name].param]: query });
                if ( name === 'Quer.ee' ) { destination.hash = params.toString(); }
                else { destination.search = params.toString(); }
            }
            link.href = destination.href;
        }
    }

    refreshLinks();
    // Preserve native links and long-press menus after same-page query changes.
    for ( const type of [ 'pointerdown', 'focusin', 'click' ] ) {
        box.addEventListener(type, refreshLinks);
    }
    document.body.append(box);
    function fitLabel() {
        label.hidden = false;
        const center = box.offsetWidth >= window.innerWidth * 2 / 3;
        label.hidden = box.lastElementChild.offsetTop >= label.offsetTop + label.offsetHeight;
        box.style.right = center ? '50%' : '10px';
        box.style.translate = center ? '50%' : '';
        box.style.textAlign = center ? 'center' : '';
    }
    fitLabel();
    window.addEventListener('resize', fitLabel);
    vAPI.shutdown.add(( ) => {
        window.removeEventListener('resize', fitLabel);
        box.remove();
    });
})();
