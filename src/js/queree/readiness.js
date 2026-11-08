/*******************************************************************************

    Quer.ee inspection readiness
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

(( ) => {
    const roots = globalThis.__quereeInspectionRoots();
    const key = '__quereeReadiness';
    let state = globalThis[key];
    if ( state === undefined ) {
        state = globalThis[key] = { changedAt: Date.now(), roots: new Set() };
        state.observer = new MutationObserver(( ) => {
            state.changedAt = Date.now();
        });
    }
    if ( roots.length !== state.roots.size || roots.some(root => !state.roots.has(root)) ) {
        state.observer.disconnect();
        state.roots = new Set(roots);
        state.changedAt = Date.now();
        for ( const root of roots ) {
            state.observer.observe(root, {
                childList: true,
                subtree: true,
                characterData: true,
                attributes: true,
                attributeFilter: [ 'class', 'style', 'hidden', 'aria-busy', 'src', 'href', 'rel' ],
            });
        }
    }

    const visible = element => element.checkVisibility({
        checkOpacity: true,
        checkVisibilityCSS: true,
    });
    const hasContent = root => {
        const doc = root.ownerDocument || root;
        const body = root.host || doc.body;
        if ( !body || visible(body) === false ) { return false; }
        for ( let frame = doc.defaultView.frameElement; frame;
            frame = frame.ownerDocument.defaultView.frameElement ) {
            if ( visible(frame) === false ) { return false; }
        }
        const container = root.host ? root : body;
        const walker = doc.createTreeWalker(container, NodeFilter.SHOW_TEXT);
        while ( walker.nextNode() ) {
            const node = walker.currentNode;
            const parent = node.parentElement || root.host;
            if (
                node.textContent.trim() !== '' &&
                parent.closest('script, style, noscript, template') === null &&
                visible(parent)
            ) {
                return true;
            }
        }
        // A canvas box alone cannot establish that any content has been drawn.
        return Array.from(container.querySelectorAll('img, svg, video')).some(element => {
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
    };
    return {
        url: location.href,
        complete: roots.every(root => root.host || root.readyState === 'complete'),
        content: roots.some(hasContent),
        busy: roots.some(root => Boolean(root.host?.matches('[aria-busy="true"]') ||
            root.querySelector('[aria-busy="true"]'))),
        quietFor: Date.now() - state.changedAt,
    };
})()
