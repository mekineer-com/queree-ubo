/*******************************************************************************

    Quer.ee bounded document capture
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

(( ) => {
    const titleLimit = 512;
    const bodyLimit = 32768;
    const normalizeLine = text => text.replace(/[\t\f\v ]+/g, ' ').trim();
    const title = normalizeLine(document.title || '').slice(0, titleLimit);
    let rawBody = String(document.body?.innerText || '')
        .replace(/\r\n?/g, '\n');
    const protectedText = Array.from(document.querySelectorAll(
        'form, textarea, select, [contenteditable]:not([contenteditable="false"])'
    ), element => String(element.innerText || '').replace(/\r\n?/g, '\n'))
        .filter(text => text.trim() !== '')
        .sort((a, b) => b.length - a.length);
    const removed = [];
    for ( const text of protectedText ) {
        if ( removed.some(previous => previous.includes(text)) ) { continue; }
        if ( rawBody.includes(text) === false ) { return; }
        rawBody = rawBody.replaceAll(text, '');
        removed.push(text);
    }
    const normalizedBody = rawBody
        .split('\n')
        .map(normalizeLine)
        .filter(Boolean)
        .join('\n');
    const metaRobots = Array.from(document.querySelectorAll(
        'meta[name="robots" i]'
    ), element => String(element.content || '').trim()).filter(Boolean);
    return {
        schema: 1,
        url: location.href,
        title,
        body: normalizedBody.slice(0, bodyLimit),
        extraction_version: 'rendered-text-v2',
        truncated: normalizedBody.length > bodyLimit,
        indexing_directives: {
            complete: metaRobots.length <= 8 &&
                metaRobots.every(value => value.length <= 512),
            meta_robots: metaRobots.slice(0, 8).map(value => value.slice(0, 512)),
            x_robots_tag: [],
        },
    };
})()
