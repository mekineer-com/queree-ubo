/*******************************************************************************

    Quer.ee platform contribution probe
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

(( ) => {
    const hostname = location.hostname.replace(/^www\./, '');
    if ( hostname === 'youtube.com' || hostname.endsWith('.youtube.com') ) {
        const videoId = location.pathname === '/watch'
            ? new URL(location.href).searchParams.get('v')
            : /^\/shorts\/([a-zA-Z0-9_-]+)(?:\/|$)/
                .exec(location.pathname)?.[1];
        const contribution = Boolean(videoId) &&
            document.querySelector(
                '[itemtype="http://schema.org/VideoObject"]'
            ) !== null &&
            document.querySelector(
                '[itemprop="author"] [itemprop="url"]'
            ) !== null;
        if ( contribution === false ) {
            return { url: location.href, recognized: false };
        }
        let player;
        for ( const script of document.scripts ) {
            const match = /^\s*(?:var\s+)?ytInitialPlayerResponse\s*=\s*(\{[\s\S]*\})\s*;?\s*$/
                .exec(script.textContent);
            if ( match === null ) { continue; }
            let response;
            try {
                response = JSON.parse(match[1]);
            } catch {
                continue;
            }
            if ( response.videoDetails?.videoId !== videoId ) { continue; }
            player = response;
            break;
        }
        if ( player === undefined ) {
            return { url: location.href, recognized: false };
        }
        const paid = player.paidContentOverlay?.paidContentOverlayRenderer !==
            undefined;
        return {
            url: location.href,
            recognized: true,
            commercialDisclosure: paid ? 'youtube_paid_content' : undefined,
        };
    }
    if ( hostname === 'reddit.com' || hostname.endsWith('.reddit.com') ) {
        const postId = /^\/r\/[^/]+\/comments\/([a-z0-9]+)(?:\/|$)/i
            .exec(location.pathname)?.[1].toLowerCase();
        const post = postId && Array.from(document.querySelectorAll(
            'shreddit-post[id],shreddit-post[post-id],article[data-post-id]'
        )).find(post => (
            post.getAttribute('post-id') ?? post.getAttribute('data-post-id') ?? post.getAttribute('id')
        ).replace(/^t3_/, '') === postId);
        if ( !post ) {
            return {
                url: location.href,
                recognized: false,
                pending: document.querySelector(
                    'form input[name="solution"]'
                ) !== null,
            };
        }
        const commercial = post.matches('[is-post-commercial-communication]') ||
            post.querySelector(
                `shreddit-brand-affiliate-tag[post-id="t3_${postId}"] > .brand-affiliate-tag:not(.hidden)`
            ) !== null;
        return {
            url: location.href,
            recognized: true,
            commercialDisclosure: commercial
                ? 'reddit_commercial_communication'
                : undefined,
        };
    }
    return { url: location.href, recognized: false };
})()
