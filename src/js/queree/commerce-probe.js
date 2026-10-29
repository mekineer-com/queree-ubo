/*******************************************************************************

    Quer.ee deterministic commerce evidence collector
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

(( ) => {
    const signals = globalThis.__quereeCommerceSignals;
    if ( signals === undefined ) { return; }

    const domSelectors = [];
    for ( const selector of signals.dom ) {
        try {
            if ( document.querySelector(selector) ) { domSelectors.push(selector); }
        } catch {
        }
    }

    const jsGlobals = {};
    for ( const path of signals.js ) {
        let value = globalThis;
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
            : String(value);
    }

    const metas = {};
    for ( const meta of document.querySelectorAll('meta[name],meta[property]') ) {
        const name = meta.getAttribute('name') || meta.getAttribute('property');
        if ( name ) { metas[name.toLowerCase()] = meta.content || ''; }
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
    for ( const script of document.querySelectorAll('script[type="application/ld+json"]') ) {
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

    return {
        url: location.href,
        html: document.documentElement.outerHTML,
        scriptSrcs: Array.from(
            document.scripts,
            script => script.src
        ).filter(Boolean),
        scriptContents: Array.from(
            document.scripts,
            script => script.src ? '' : script.textContent
        ).filter(Boolean),
        stylesheetSrcs: Array.from(
            document.querySelectorAll('link[rel~="stylesheet"][href]'),
            link => link.href
        ),
        metas,
        jsGlobals,
        domSelectors,
        activeCommerce: [ ...new Set(activeCommerce) ],
        sponsoredLinks,
    };
})()
