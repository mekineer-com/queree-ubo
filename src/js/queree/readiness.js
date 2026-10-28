/*******************************************************************************

    Quer.ee inspection readiness
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

(( ) => {
    const key = '__quereeReadiness';
    let state = globalThis[key];
    if ( state === undefined ) {
        state = globalThis[key] = { changedAt: Date.now() };
        const observer = new MutationObserver(( ) => {
            state.changedAt = Date.now();
        });
        observer.observe(document, {
            childList: true,
            subtree: true,
            characterData: true,
            attributes: true,
            attributeFilter: [ 'class', 'style', 'hidden', 'aria-busy', 'src' ],
        });
    }

    const visible = element => element.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
    });
    const body = document.body;
    let content = false;
    if ( body && visible(body) ) {
        const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
        while ( walker.nextNode() ) {
            const node = walker.currentNode;
            const parent = node.parentElement;
            if (
                node.textContent.trim() !== '' &&
                parent.closest('script, style, noscript, template') === null &&
                visible(parent)
            ) {
                content = true;
                break;
            }
        }
        if ( content === false ) {
            // A canvas box alone cannot establish that any content has been drawn.
            content = Array.from(body.querySelectorAll('img, svg, video')).some(element => {
                if ( visible(element) === false ) { return false; }
                if ( element.localName === 'img' ) {
                    return element.complete && element.naturalWidth > 0;
                }
                if ( element.localName === 'video' ) {
                    return element.readyState >= 2 && element.videoWidth > 0;
                }
                return Array.from(element.querySelectorAll(
                    'path,rect,circle,ellipse,line,polyline,polygon,text,use,image,foreignObject'
                )).some(visible);
            });
        }
    }
    return {
        url: location.href,
        complete: document.readyState === 'complete',
        content,
        busy: Boolean(body?.matches('[aria-busy="true"]') ||
            body?.querySelector('[aria-busy="true"]')),
        quietFor: Date.now() - state.changedAt,
    };
})()
