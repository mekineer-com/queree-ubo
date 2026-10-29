/*******************************************************************************

    Quer.ee platform contribution probe
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

(( ) => {
    const hostname = location.hostname.replace(/^www\./, '');
    if ( hostname === 'youtube.com' || hostname.endsWith('.youtube.com') ) {
        const contribution = /^\/(?:watch|shorts\/)/.test(location.pathname) &&
            document.querySelector(
                '[itemtype="http://schema.org/VideoObject"]'
            ) !== null &&
            document.querySelector(
                '[itemprop="author"] [itemprop="url"]'
            ) !== null;
        if ( contribution === false ) {
            return { url: location.href, recognized: false };
        }
        const paid = Array.from(document.scripts).some(script =>
            script.textContent.includes(
                '"paidContentOverlay":{"paidContentOverlayRenderer"'
            )
        );
        return {
            url: location.href,
            recognized: true,
            commercialDisclosure: paid ? 'youtube_paid_content' : undefined,
        };
    }
    if ( hostname === 'reddit.com' || hostname.endsWith('.reddit.com') ) {
        const contribution = /^\/r\/[^/]+\/comments\/[a-z0-9]+(?:\/|$)/i
            .test(location.pathname);
        const post = contribution && document.querySelector(
            'shreddit-post[post-id],article[data-post-id]'
        );
        if ( post === false || post === null ) {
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
                'shreddit-brand-affiliate-tag,[is-post-commercial-communication]'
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
