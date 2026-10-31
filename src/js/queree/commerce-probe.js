/*******************************************************************************

    Quer.ee deterministic commerce evidence collector
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

(( ) => {
    const signals = globalThis.__quereeCommerceSignals;
    if ( signals === undefined ) { return; }
    const htmlLimit = 512 * 1024;
    const itemLimit = 256;
    const valueLimit = 2048;
    const affiliateTextLimit = 64 * 1024;
    const anchorLimit = 2048;
    const hostnameLimit = 256;

    const domSelectors = [];
    for ( const selector of signals.dom ) {
        try {
            if ( document.querySelector(selector) ) { domSelectors.push(selector); }
        } catch {
        }
    }

    const jsGlobals = {};
    const page = globalThis.wrappedJSObject;
    if ( page !== undefined ) {
        for ( const path of signals.js ) {
            let value = page;
            try {
                for ( const part of path.split('.') ) {
                    value = value?.[part];
                    if ( value === undefined ) { break; }
                }
            } catch {
                value = undefined;
            }
            if ( value === undefined ) { continue; }
            jsGlobals[path] = typeof value === 'object' || typeof value === 'function'
                ? 'defined'
                : String(value).slice(0, valueLimit);
        }
    }

    const metas = {};
    for ( const meta of Array.from(
        document.querySelectorAll('meta[name],meta[property]')
    ).slice(0, itemLimit) ) {
        const name = meta.getAttribute('name') || meta.getAttribute('property');
        if ( name ) {
            metas[name.toLowerCase().slice(0, valueLimit)] =
                String(meta.content || '').slice(0, valueLimit);
        }
    }

    const activeCommerce = [];
    const activeSelectors = {
        'add-to-cart': [
            '[name="add-to-cart"]',
            '[data-product_id]',
            '.add_to_cart_button',
            '[class*="add-to-cart" i]',
        ].join(','),
        cart: [
            'a[href*="/cart" i]',
            'a[href*="/basket" i]',
            'form[action*="/cart" i]',
            '.woocommerce-cart',
        ].join(','),
        checkout: [
            'a[href*="/checkout" i]',
            'form.checkout',
            '.woocommerce-checkout',
        ].join(','),
    };
    for ( const [ name, selector ] of Object.entries(activeSelectors) ) {
        if ( document.querySelector(selector) ) { activeCommerce.push(name); }
    }
    if ( globalThis.wc_add_to_cart_params !== undefined ) {
        activeCommerce.push('add-to-cart-api');
    }

    const hasMerchantOffer = value => {
        if ( Array.isArray(value) ) { return value.some(hasMerchantOffer); }
        if ( value === null || typeof value !== 'object' ) { return false; }
        const type = Array.isArray(value['@type']) ? value['@type'] : [ value['@type'] ];
        if ( type.includes('Product') ) {
            const offers = Array.isArray(value.offers) ? value.offers : [ value.offers ];
            if ( offers.some(offer => {
                if ( offer === null || typeof offer !== 'object' ) { return false; }
                const offerType = Array.isArray(offer['@type'])
                    ? offer['@type']
                    : [ offer['@type'] ];
                return offerType.includes('Offer') &&
                    (offer.price !== undefined || offer.priceSpecification !== undefined);
            }) ) { return true; }
        }
        return Object.values(value).some(hasMerchantOffer);
    };
    for ( const script of Array.from(
        document.querySelectorAll('script[type="application/ld+json"]')
    ).slice(0, 32) ) {
        if ( script.textContent.length > 256 * 1024 ) { continue; }
        try {
            if ( hasMerchantOffer(JSON.parse(script.textContent)) ) {
                activeCommerce.push('merchant-offer');
                break;
            }
        } catch {
        }
    }

    const sponsoredLinks = Array.from(
        document.querySelectorAll('a[href][rel~="sponsored"],area[href][rel~="sponsored"]'),
        link => link.href
    ).slice(0, 3);

    const visibleText = document.body?.innerText || '';
    const halfTextLimit = affiliateTextLimit / 2;
    const affiliateText = visibleText.length <= affiliateTextLimit
        ? visibleText
        : visibleText.slice(0, halfTextLimit) + '\n' +
            visibleText.slice(-halfTextLimit);
    const affiliateDisclosure =
        globalThis.__quereeAffiliateDisclosure?.(affiliateText);
    const outboundHostnames = new Set();
    let affiliateCommercialCTA;
    const isDisplayed = element => {
        for ( let node = element; node !== null; node = node.parentElement ) {
            const display = getComputedStyle(node);
            if ( display.display === 'none' || display.visibility === 'hidden' ) {
                return false;
            }
        }
        return true;
    };
    let anchorsExamined = 0;
    for ( const link of document.querySelectorAll('a[href],area[href]') ) {
        if ( anchorsExamined++ === anchorLimit ) { break; }
        if (
            affiliateCommercialCTA === undefined && link.localName === 'a' &&
            link.textContent.replace(/\s+/g, ' ').trim().toLowerCase() === 'get pricing' &&
            isDisplayed(link)
        ) {
            affiliateCommercialCTA = 'get pricing';
        }
        let target;
        try { target = new URL(link.href); } catch { continue; }
        if ( target.protocol !== 'http:' && target.protocol !== 'https:' ) {
            continue;
        }
        outboundHostnames.add(target.hostname.toLowerCase().replace(/\.$/, ''));
        if ( outboundHostnames.size === hostnameLimit ) { break; }
    }

    const scriptSrcs = [];
    const scriptContents = [];
    let scriptContentLength = 0;
    for ( const script of Array.from(document.scripts).slice(0, itemLimit) ) {
        if ( script.src ) {
            scriptSrcs.push(script.src.slice(0, valueLimit));
            continue;
        }
        if ( scriptContentLength >= 256 * 1024 ) { continue; }
        const content = script.textContent.slice(
            0,
            Math.min(64 * 1024, 256 * 1024 - scriptContentLength)
        );
        if ( content === '' ) { continue; }
        scriptContents.push(content);
        scriptContentLength += content.length;
    }

    return {
        url: location.href,
        html: document.documentElement.outerHTML.slice(0, htmlLimit),
        scriptSrcs,
        scriptContents,
        stylesheetSrcs: Array.from(
            document.querySelectorAll('link[rel~="stylesheet"][href]'),
            link => link.href.slice(0, valueLimit)
        ).slice(0, itemLimit),
        metas,
        jsGlobals,
        domSelectors,
        activeCommerce: [ ...new Set(activeCommerce) ],
        sponsoredLinks: sponsoredLinks.map(url => url.slice(0, valueLimit)),
        affiliateDisclosure,
        affiliateCommercialCTA,
        outboundHostnames: Array.from(outboundHostnames),
    };
})()
