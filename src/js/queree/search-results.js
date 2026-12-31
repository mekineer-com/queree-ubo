/*******************************************************************************

    Quer.ee search results integration
    Copyright (C) 2026-present Marcos

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

*/

/* globals browser, content */

((async ( ) => {
    if ( typeof vAPI !== 'object' || browser.extension.inIncognitoContext ) { return; }
    function isSearchPage() {
        return location.protocol === 'https:' &&
            /^(?:www\.google\.com(?:\.pe)?\/search|www\.bing\.com\/(?:news\/)?search|(?:www\.ecosia\.org|search\.brave\.com)\/search)$/.test(`${location.hostname}${location.pathname}`);
    }
    // Native startup reinjection does not apply the manifest's URL matches.
    if ( isSearchPage() === false ) { return; }

    let processed = new WeakMap();
    let shuttingDown = false;
    let enabled = false;
    let settingEnabled = false;
    let requireSingleDomain = false;
    let lenientSingleDomain = false;
    let excludeAdvertisingSignals = true;
    let excludeCrossSiteTracking = true;
    let excludeShoppingSignals = true;
    let keepUnresolvedTabs = false;
    let inspectionTabGeneration = 0;
    let personalCategories;
    let sourceControls;
    let settingsRevision = -1;
    let simultaneousInspections = 6;
    let paginationTarget = 8;
    let paginationAuto = true;
    let paginationComplete = false;
    let paginationRetry = false; // false: no retry, true: retry loading, 'challenge': user verification
    let paginationLoading = false;
    let pageInHistory = false;
    let paginationNext;
    let paginationCancel;
    let paginationButton;
    let paginationSource;
    let generation = 0;
    let batchSequence = 0;
    let settingsGeneration = 0;
    let running = false;
    let rescan = false;
    let restoring;
    let restoreOnly = false;
    let excludedVisible = false;
    let hidingUnavailable = false;
    let stylesheetOperation = Promise.resolve();
    let stylesheetOperationsPending = 0;
    let observer;
    let panel;
    let status;
    let mobileInspection = { mobile: false, ready: false };
    let mobileQ;
    let mobileHelp;
    let backgroundSettingsCopied = false;
    let style;
    let toggle;
    let scanTimer;
    let progressTimer;
    let progressCompleted = 0;
    let progressTotal = 0;
    let progressDots = 0;
    let summaryTimer;
    let emptyTimer;
    let emptyStartedAt;
    let emptyStored = false;
    const activeBatches = new Set();
    const activeItems = new Map();
    const sourceSettleDelay = 5000;
    const unknownSourceDeadline = 120000;
    const maxExcludedSelectors = 256;
    const maxExclusionCSSLength = 64 * 1024;
    const summaryHoldDuration = 2000;
    const backgroundSettingsURL = 'chrome://geckoview/content/config.xhtml?filter=dom.suspend_inactive.enabled';
    const selectorReasons = new Map();
    const exclusionStylesheets = new Map();
    const appliedStylesheets = new Set();
    const recorded = new Map();
    const relayTargets = new Map();

    function isGoogleImages() {
        if ( /(^|\.)google\./.test(location.hostname) === false ) { return false; }
        const params = new URL(location.href).searchParams;
        return params.getAll('udm').some(value => value === '2' || value === 'imgs') ||
            params.getAll('tbm').includes('isch');
    }

    // Use one local revision throughout this document, including Back and redraws.
    let context, restored;
    // Firefox can inject us before the background listens. Arm the retry before
    // sending, in case uBO's startup pass reaches this tab during the request.
    const startup = Promise.withResolvers();
    vAPI.quereeBootstrap = startup.resolve;
    const reconnect = event => {
        if ( event.persisted !== true ) { return; }
        restored = true;
        vAPI.messaging.destroyPort();
        startup.resolve();
    };
    window.addEventListener('pageshow', reconnect);
    do {
        restored = false;
        context = await requestSnapshot('getSearchContext');
        if ( !context && !restored ) {
            await startup.promise;
            context = await requestSnapshot('getSearchContext');
        }
    } while ( !context && restored );
    delete vAPI.quereeBootstrap;
    const { layouts, verificationURL } = context || {};
    window.removeEventListener('pageshow', reconnect);
    if ( !layouts ) { return; }

    function searchEngineAdapter(hostname, pathname) {
        if ( hostname === 'search.brave.com' && pathname === '/search' ) {
            const container = '.snippet[data-type="web"]';
            const title = '.search-snippet-title';
            return {
                name: 'Brave',
                headingSelector: `#mixed-main > ${container} ${title}`,
                panelRoot: '#mixed-main',
                containerSelector: container,
                resultRoot: '#mixed-main',
                ...layouts.brave,
                correctedQuery() {
                    const a = document.querySelector('#altered-query a[href$="source=alteredQuery"]');
                    return a ? new URL(a.getAttribute('href'), location.href).searchParams.get('q') : undefined;
                },
                paginationFooter: ':scope > #pagination-snippet',
                offsetParameter: 'offset',
                searchParameters: [ 'q', 'tf', 'goggles_id', 'country', 'search_lang', 'safesearch', 'show_local' ],
                isRedirectURL: url => /^search\.brave\.com\.?$/.test(url.hostname) &&
                    /^\/go\/v1(?:\/|$)/.test(url.pathname),
                resultAnchor: heading => heading.closest('a[href]'),
                titlePath: link => `a${link} ${title}`,
                exclusionSelectors: paths => paths.map(path => `#mixed-main > ${container}:has(${path})`),
                // Opaque /go/v1 relays resolve in the inspection tab (controller.js).
                resultURL: url => url,
                sourceReasons: () => [],
                noResults: text => /no results found/i.test(text),
            };
        }
        if ( hostname === 'www.ecosia.org' && pathname === '/search' ) {
            const container = '[data-test-id="mainline-result-web"]';
            const title = '[data-test-id="result-title"]';
            return {
                name: 'Ecosia',
                headingSelector: `${container} ${title}`,
                panelRoot: '[data-test-id="mainline-content"]',
                containerSelector: container,
                resultRoot: `[data-test-id="mainline-content"] > div:has(> ${container})`,
                ...layouts.ecosia,
                staticPagination: true,
                revealClass: 'mainline__result-wrapper--visible',
                offsetParameter: 'p',
                searchParameters: [ 'q', 'freshness' ],
                isRedirectURL: () => false,
                resultAnchor: heading => heading.closest('a[data-test-id="result-link"][href]'),
                titlePath: link => `a[data-test-id="result-link"]${link} ${title}`,
                exclusionSelectors: paths => paths.map(path => `${container}:has(${path})`),
                resultURL: url => url,
                sourceReasons: () => [],
                noResults: text => /no results (?:found )?for/i.test(text),
            };
        }
        if ( hostname === 'www.bing.com' ) {
            const news = pathname === '/news/search';
            return {
                name: 'Bing',
                ...layouts.bing,
                ...(news ? {
                    ...layouts.bingNews,
                    containerSelector: `:is(${layouts.bingNews.containerSelector})`,
                    // Mobile Bing can put an empty link over the whole card.
                    displayHeading: link => link.matches('a.cardHitLink')
                        ? link.parentElement.querySelector('.title') : link,
                } : {
                    headingSelector: '#b_results > li.b_algo h2',
                    containerSelector: '#b_results > li.b_algo',
                }),
                requiresResultRoot: news === false,
                hasNativePagination() {
                    if ( news === false ) {
                        return paginationNext === undefined && document.querySelector(this.framePaginationPlaceholder) !== null;
                    }
                    if ( document.querySelector('#infinite-scroll-config') === null ) { return false; }
                    const page = window.wrappedJSObject;
                    return typeof page?.ResponsiveNewsInfiniteScroll?.StartAjax === 'function' ||
                        typeof page?.MobileNewsVerticalInfiniteScrollVNext?.Init === 'function';
                },
                getNativeLoadMore() {
                    if ( news === false || this.hasNativePagination() === false ) { return; }
                    const loader = window.wrappedJSObject?.ResponsiveNewsInfiniteScroll;
                    if ( typeof loader?.StartAjax === 'function' ) {
                        return () => loader.StartAjax(true);
                    }
                },
                framePaginationPlaceholder: news ? undefined : '#progContPlaceHolder.b_fpage',
                offsetParameter: 'first',
                searchParameters: [ 'q', 'filters', 'qft', 'scope', 'cc', 'setlang', 'mkt', 'adlt' ],
                stableLinkParameter: 'u',
                isRedirectURL: url =>
                    url.hostname === 'www.bing.com' && url.pathname === '/ck/a',
                resultAnchor(heading) {
                    if ( news ) { return heading; }
                    const parent = heading.parentElement;
                    return parent?.matches('.b_algoheader > a[href]') ? parent : heading.querySelector('a[href]');
                },
                titlePath: linkSelector => news ? `:is(${layouts.bingNews.headingSelector})${linkSelector}` :
                    `h2 ${linkSelector}, .b_algoheader > a${linkSelector} > h2`,
                exclusionSelectors(titlePaths) {
                    return titlePaths.map(path =>
                        `${this.containerSelector}:has(${path})`
                    );
                },
                resultURL(url) {
                    if ( url.hostname !== 'www.bing.com' || url.pathname !== '/ck/a' ) {
                        return url;
                    }
                    const encoded = url.searchParams.get('u');
                    if (
                        typeof encoded !== 'string' ||
                        encoded.startsWith('a1') === false
                    ) { return url; }
                    let base64 = encoded.slice(2).replace(/-/g, '+').replace(/_/g, '/');
                    base64 += '='.repeat((4 - base64.length % 4) % 4);
                    try {
                        const bytes = Uint8Array.from(atob(base64), char =>
                            char.charCodeAt(0)
                        );
                        const target = new URL(new TextDecoder().decode(bytes));
                        if ( /^https?:$/.test(target.protocol) ) { return target; }
                    } catch {
                    }
                    return url;
                },
                sourceReasons(url) {
                    const source = url.searchParams.get('utm_source')?.toLowerCase();
                    const medium = url.searchParams.get('utm_medium')?.toLowerCase();
                    if (
                        source === 'bing' &&
                        /^(?:cpc|paidsearch|paid_search|ppc)$/.test(medium || '')
                    ) {
                        return [ {
                            kind: 'search_advertising',
                            engine: 'bing',
                            medium,
                        } ];
                    }
                    return [];
                },
                noResults: text => /there are no results for/i.test(text),
            };
        }
        if ( /(^|\.)google\./.test(hostname) ) {
            const isRedirectURL = url =>
                /^(?:www\.)?google\.com(?:\.pe)?\.?$/.test(url.hostname) &&
                /^\/(?:goto|url)$/.test(url.pathname);
            return {
                name: 'Google',
                ...layouts.google,
                offsetParameter: 'start',
                searchParameters: [ 'q', 'tbs', 'tbm', 'udm', 'safe', 'filter', 'nfpr', 'lr', 'cr', 'gl', 'hl',
                    'as_q', 'as_epq', 'as_oq', 'as_eq', 'as_sitesearch', 'as_occt', 'as_filetype', 'as_rights' ],
                stableLinkParameter: 'q',
                isRedirectURL,
                resultAnchor: heading => heading.closest('a[href]'),
                titlePath: linkSelector => `${linkSelector} :is(${layouts.google.headingSelector})`,
                exclusionSelectors(titlePaths) {
                    const container = `:is(${this.containerSelector}, .queree-result)`;
                    return titlePaths.map(path =>
                        `${container}:has(${path}):not(:has(${container} ${path}))`
                    );
                },
                resultURL(url) {
                    if ( isRedirectURL(url) === false ) { return url.hostname !== hostname ? url : undefined; }
                    const target = url.searchParams.get('q') ||
                        url.searchParams.get('url');
                    if ( target === null ) { return; }
                    try {
                        return new URL(target);
                    } catch {
                        // Google's opaque /goto links resolve in the inspection tab.
                        if ( url.pathname === '/goto' ) { return url; }
                    }
                },
                sourceReasons: ( ) => [],
                noResults: text =>
                    /(?:did not match any documents|no results found for)/i.test(text) ||
                    document.querySelector('#topstuff [role="heading"]') !== null,
            };
        }
    }

    let adapter = searchEngineAdapter(location.hostname, location.pathname);
    if ( adapter === undefined ) { return; }
    let sourceSearchIdentity = searchIdentity(location.href, true);

    function resultAnchor(heading) {
        const anchor = adapter.resultAnchor(heading);
        if ( !anchor ) { return; }
        const container = heading.closest(adapter.containerSelector);
        if ( container !== null && anchor.closest(adapter.containerSelector) === container ) {
            return anchor;
        }
    }

    function resultContent(anchor, container) {
        // Count links, not headings: one card can hold several matching elements.
        const containsAnotherLink = node => {
            for ( const heading of node.querySelectorAll(adapter.headingSelector) ) {
                const other = resultAnchor(heading);
                if ( other && other !== anchor ) { return true; }
            }
            return false;
        };
        if ( container === anchor || !containsAnotherLink(container) ) { return container; }
        // Google Videos can put ten independent cards in one result wrapper.
        let content = anchor;
        while ( content.parentElement !== container && !containsAnotherLink(content.parentElement) ) {
            content = content.parentElement;
        }
        return content;
    }

    function hrefAttributeSelectors(anchor) {
        const selectors = new Set();
        const hrefs = new Set([ anchor.getAttribute('href'), anchor.href ]);
        const name = adapter.stableLinkParameter;
        let redirect;
        try {
            const url = new URL(anchor.href);
            if ( adapter.isRedirectURL(url) ) { redirect = url; }
        } catch {
        }
        for ( const href of hrefs ) {
            if ( typeof href !== 'string' || href === '' ) { continue; }
            const queryStart = href.indexOf('?');
            const endpoint = href.slice(0, queryStart);
            // Only broaden unfragmented hrefs whose prefix identifies the redirect endpoint.
            const match = name !== undefined && redirect !== undefined && queryStart !== -1 &&
                !href.includes('#') && [ redirect.pathname, `//${redirect.host}${redirect.pathname}`,
                    redirect.origin + redirect.pathname ].includes(endpoint)
                ? href.slice(queryStart).match(new RegExp(`(?:^\\?|&)${name}=([^&]*)`))
                : null;
            if ( !match?.[1] ) {
                selectors.add(`[href=${CSS.escape(href)}]`);
                continue;
            }
            if ( name === 'q' ) {
                // Keep everything through q: a loose match could select a later, ignored q.
                const prefix = href.slice(0, queryStart + match.index + match[0].length);
                selectors.add(`[href=${CSS.escape(prefix)}]`);
                selectors.add(`[href^=${CSS.escape(prefix + '&')}]:not([href*="#"])`);
                continue;
            }
            const start = endpoint + '?';
            const scope = `[href^=${CSS.escape(start)}]:not([href*="#"])`;
            const parameter = `${name}=${match[1]}`;
            selectors.add(`[href=${CSS.escape(start + parameter)}]`);
            selectors.add(`[href^=${CSS.escape(start + parameter + '&')}]:not([href*="#"])`);
            selectors.add(`${scope}[href*=${CSS.escape('&' + parameter + '&')}]`);
            selectors.add(`${scope}[href$=${CSS.escape('&' + parameter)}]`);
        }
        return Array.from(selectors);
    }

    function selectorsForExcludedResult(anchor) {
        const links = hrefAttributeSelectors(anchor);
        // A compact News card can be the title link itself, not its descendant.
        if ( anchor.matches('.queree-result') ) {
            return links.map(link => `.queree-result${link}`);
        }
        const titlePaths = adapter.name === 'Google' && anchor.matches(adapter.headingSelector)
            ? links.map(link => `a${link}:is(${adapter.headingSelector})`)
            : links.map(adapter.titlePath);
        return adapter.exclusionSelectors(titlePaths);
    }

    function searchIdentity(rawURL, includeOffset = false) {
        const url = new URL(rawURL);
        // Google drops keyboard-added query padding from its next-page links.
        return JSON.stringify([ url.origin, url.pathname,
            ...adapter.searchParameters.map(name => [ name,
                url.searchParams.getAll(name).map(value => name === 'q' ? value.trim() : value),
            ]),
            ...(includeOffset ? [ Number(url.searchParams.get(adapter.offsetParameter)) ] : []),
        ]);
    }

    function nextResultURL(rawURL, baseURL) {
        let url;
        try { url = new URL(rawURL, baseURL); } catch { return null; }
        const base = new URL(baseURL);
        const q = url.searchParams.get('q');
        if ( base.href === location.href && q && q !== base.searchParams.get('q') && q === adapter.correctedQuery?.() ) {
            base.searchParams.set('q', q);
        }
        const offset = Number(url.searchParams.get(adapter.offsetParameter));
        if ( searchIdentity(url) !== searchIdentity(base) ||
            Number.isSafeInteger(offset) === false ||
            offset <= Number(base.searchParams.get(adapter.offsetParameter)) ) { return null; }
        return url.href;
    }

    // Next-link selectors follow Pagetual's maintained Google/Bing rules:
    // github.com/hoothin/UserScripts/blob/master/Pagetual/pagetualRules.json
    function nextResultPage(root = document, baseURL = location.href) {
        for ( const node of root.querySelectorAll(adapter.nextSelector) ) {
            const anchor = node.closest('a[href]');
            if ( anchor === null ) { continue; }
            const url = nextResultURL(anchor.getAttribute('href'), baseURL);
            if ( url !== null ) { return url; }
        }
        return null;
    }

    function isPartialBingPage(doc, next) {
        return !next && adapter.framePaginationPlaceholder !== undefined &&
            doc.querySelector(adapter.framePaginationPlaceholder) !== null;
    }

    function restorePagination() {
        // Open-page DOM survives content-script replacement during an update.
        const source = searchIdentity(location.href, true);
        if ( source === paginationSource ) { return; }
        paginationSource = source;
        paginationNext = undefined;
        paginationTarget = 8;
        paginationAuto = true;
        paginationComplete = false;
        paginationRetry = false;
        let saved;
        try { saved = JSON.parse(document.documentElement.getAttribute('data-queree-pagination')); } catch { }
        if ( saved?.source !== source || typeof saved.auto !== 'boolean' ||
            Number.isSafeInteger(saved.target) === false || saved.target < 8 ) { return; }
        if ( saved.next !== undefined && saved.next !== null &&
            nextResultURL(saved.next, location.href) === null ) { return; }
        paginationNext = saved.next;
        paginationTarget = Math.min(saved.target,
            document.querySelectorAll(adapter.headingSelector).length + 10);
        paginationComplete = saved.complete === true;
        paginationRetry = saved.retry === 'challenge' && typeof paginationNext === 'string'
            ? 'challenge' : saved.retry === true || saved.retry === 'challenge';
        paginationAuto = saved.auto && paginationRetry !== 'challenge';
        return true;
    }

    function externallyHidden(heading) {
        return heading.checkVisibility({ visibilityProperty: true, opacityProperty: true }) === false &&
            getComputedStyle(heading).getPropertyValue('--queree-hidden') === '';
    }

    function resultCounts() {
        const retained = new Set();
        const predictions = new Set();
        const pending = new Set();
        let hasHidden = false;
        for ( const heading of document.querySelectorAll(adapter.headingSelector) ) {
            const anchor = resultAnchor(heading);
            if ( anchor === undefined ) { continue; }
            const url = resultURL(anchor);
            if ( url === undefined ) { continue; }
            const decision = recorded.get(url.href);
            if ( externallyHidden(heading) ) {
                hasHidden = true;
                continue;
            }
            if ( needsInspection(decision) ) {
                pending.add(url.href);
                continue;
            }
            if ( decision.restored || decision.verdict === 'unresolved' || needsCharacteristicMeasurement(decision) ) {
                continue;
            }
            if ( hiddenBySettings(decision) ) { continue; }
            if ( decision.matched_by_title && decision.title_tag ) {
                predictions.add(decision.title_tag);
            } else {
                retained.add(url.href);
            }
        }
        // Count a prediction only when no visible verified result already represents it.
        for ( const url of retained ) { predictions.delete(recorded.get(url).title_tag); }
        return { retained: retained.size + predictions.size, pending: pending.size, hasHidden };
    }

    function loadNativeResultPage(loadMore) {
        return new Promise(resolve => {
            const count = document.querySelectorAll(adapter.headingSelector).length;
            const startedGeneration = generation;
            const deadline = Date.now() + 30000;
            let timer;
            const finish = result => {
                clearTimeout(timer);
                if ( paginationCancel === cancel ) { paginationCancel = undefined; }
                resolve(result);
            };
            // Stop pauses our chaining, not Bing's in-flight request. Keep its slot
            // until it finishes so pressing More again cannot start a duplicate.
            const cancel = () => {
                if ( enabled === false || generation !== startedGeneration ) { finish(undefined); }
            };
            paginationCancel = cancel;
            const check = () => {
                if ( enabled === false || generation !== startedGeneration ) { finish(undefined); return; }
                if ( document.querySelectorAll(adapter.headingSelector).length > count ||
                    adapter.getNativeLoadMore() === undefined ) { finish(document); return; }
                if ( Date.now() >= deadline ) { finish(undefined); return; }
                timer = setTimeout(check, 250);
            };
            try {
                loadMore();
                check();
            } catch {
                finish(undefined);
            }
        });
    }

    function loadNextResultPage(url, scrollNative = false) {
        // Ecosia forbids frames and serves complete result cards in the HTML response.
        if ( adapter.staticPagination ) {
            return new Promise(resolve => {
                const request = new content.XMLHttpRequest();
                request.open('GET', url);
                request.responseType = 'document';
                request.timeout = 30000;
                const cancel = navigating => {
                    resolve(navigating ? null : undefined);
                    request.abort();
                };
                paginationCancel = cancel;
                request.onloadend = () => {
                    if ( paginationCancel === cancel ) { paginationCancel = undefined; }
                    const doc = request.response;
                    resolve(request.getResponseHeader('cf-mitigated') === 'challenge' ? 'challenge' :
                        request.status === 200 && doc?.querySelector(adapter.headingSelector) &&
                        searchIdentity(doc.URL, true) === searchIdentity(url, true) ? doc : undefined);
                };
                request.send();
            });
        }
        return new Promise(resolve => {
            const known = scrollNative ? new Set(Array.from(document.querySelectorAll(adapter.headingSelector),
                heading => resultURL(resultAnchor(heading))?.href)) : undefined;
            const frame = document.createElement('iframe');
            frame.setAttribute('aria-hidden', 'true');
            frame.style.cssText = `position:fixed;left:-10000px;top:0;border:0;
                width:${window.innerWidth}px;height:${window.innerHeight}px;visibility:hidden;`;
            const deadline = Date.now() + 30000;
            let timer;
            const finish = result => {
                clearTimeout(timer);
                frame.remove();
                if ( paginationCancel === cancel ) { paginationCancel = undefined; }
                resolve(result);
            };
            const cancel = (navigating = false) => finish(navigating ? null : undefined);
            paginationCancel = cancel;
            const check = () => {
                let doc;
                try { doc = frame.contentDocument; } catch { }
                // An unreadable frame or a browser error page is not challenge evidence.
                if ( doc && /^https?:/.test(doc.URL) && doc.readyState !== 'loading' ) {
                    const { origin, pathname } = new URL(doc.URL);
                    if ( doc.querySelector('form[action*="/sorry/"], #captcha-form') ||
                        (adapter.name === 'Google' && /^\/sorry(?:\/|$)/.test(pathname)) ||
                        (adapter.name === 'Bing' && pathname.startsWith('/turing/')) ||
                        (adapter.name === 'Brave' && origin === new URL(url).origin &&
                            /^\/captcha(?:\/slider)?\/?$/.test(pathname)) ) {
                        finish('challenge');
                        return;
                    }
                    if ( doc.querySelector(adapter.headingSelector) ) {
                        if ( searchIdentity(doc.URL, true) !== searchIdentity(url, true) ) {
                            finish(undefined); return;
                        }
                        const fresh = Array.from(doc.querySelectorAll(adapter.headingSelector))
                            .some(heading => {
                                const link = resultURL(resultAnchor(heading));
                                return link !== undefined && (known === undefined || known.has(link.href) === false);
                            });
                        const bingNext = adapter.framePaginationPlaceholder && nextResultPage(doc, doc.URL);
                        const awaitingNext = isPartialBingPage(doc, bingNext);
                        // Bing's lazy batch can outlive document load.
                        if ( (fresh || (scrollNative && bingNext)) && !awaitingNext &&
                            (doc.readyState === 'complete' || Date.now() >= deadline) ) {
                            finish(doc);
                            return;
                        }
                        // Mobile Bing exposes no load-more method. Scroll its hidden
                        // page instead, leaving the visible page and old cards intact.
                        if ( (scrollNative || awaitingNext) && doc.readyState === 'complete' && Date.now() < deadline ) {
                            frame.contentWindow.scrollTo(0, doc.documentElement.scrollHeight);
                        }
                    }
                }
                if ( Date.now() >= deadline ) { finish(undefined); return; }
                timer = setTimeout(check, 250);
            };
            frame.src = url;
            document.body.append(frame);
            check();
        });
    }

    function appendResultPage(doc, bingFirstBatch = false) {
        const root = document.querySelector(adapter.resultRoot) ??
            (adapter.requiresResultRoot ? null : document.querySelector(adapter.panelRoot));
        // No insertion root is retryable; zero new cards is a valid page.
        if ( root === null ) { return; }
        const urls = new Set();
        for ( const heading of document.querySelectorAll(adapter.headingSelector) ) {
            const anchor = resultAnchor(heading);
            const url = anchor && resultURL(anchor);
            if ( url !== undefined ) {
                urls.add(url.href);
            }
        }
        // A later settings change can put several Brave pages in one inspection batch.
        const bravePage = adapter.name === 'Brave' ? String(urls.size + 1) : undefined;
        let added = 0;
        for ( const heading of doc.querySelectorAll(adapter.headingSelector) ) {
            const anchor = resultAnchor(heading);
            const url = anchor && resultURL(anchor);
            if ( url === undefined ) { continue; }
            if ( urls.has(url.href) ) { continue; }
            const original = heading.closest(adapter.containerSelector);
            urls.add(url.href);
            // Keep native favicon, address, typography and spacing under the source page's CSS.
            // Import into this page's realm so Firefox recognizes links in native context menus.
            // Registered listeners are not copied; remove inline behavior and widgets too.
            let row;
            const content = resultContent(anchor, original);
            if ( content !== original ) {
                row = document.importNode(original, false);
                row.append(document.importNode(content, true));
            } else {
                row = document.importNode(original, true);
            }
            row.classList.add('queree-appended-result');
            if ( bravePage ) { row.dataset.quereeBravePage = bravePage; }
            if ( bingFirstBatch ) { row.dataset.quereeBingFirst = url.href; }
            // Inert HTML hasn't run the engine's own card reveal.
            if ( adapter.revealClass ) { row.classList.add(adapter.revealClass); }
            for ( const widget of row.querySelectorAll(
                'script, style, link, base, meta, template, animate, set, audio, video, iframe, object, embed, form, button, input, select, textarea, [role="button"]'
            ) ) { widget.remove(); }
            for ( const node of [ row, ...row.querySelectorAll('*') ] ) {
                for ( const attribute of [ ...node.attributes ] ) {
                    if ( /^on/i.test(attribute.name) || /^js(?:action|controller|data|name|model)$/.test(attribute.name) ||
                        [ 'id', 'ping', 'srcdoc' ].includes(attribute.name) ) {
                        node.removeAttribute(attribute.name);
                    }
                    if ( attribute.name === 'href' || attribute.name === 'xlink:href' ) {
                        let url;
                        try { url = new URL(attribute.value, doc.baseURI); } catch { }
                        if ( /^https?:$/.test(url?.protocol) === false ) {
                            node.removeAttribute(attribute.name);
                        } else {
                            node.setAttribute(attribute.name, url.href);
                        }
                    }
                }
            }
            root.insertBefore(row, root.querySelector(adapter.paginationFooter || ':scope > .b_pag'));
            added += 1;
        }
        if ( added !== 0 ) {
            // Later pages can introduce card styles absent from the first page.
            // Scope them to copied results instead of restyling the search page.
            const styles = new Set(Array.from(document.querySelectorAll('style'), node => node.textContent));
            for ( const original of doc.querySelectorAll('style') ) {
                // Use the browser's parsed rules; raw text can close the scope early.
                let sheetRules;
                try { sheetRules = original.sheet?.cssRules; }
                catch (error) {
                    if ( error.name === 'SecurityError' ) { continue; }
                    throw error;
                }
                const rules = Array.from(sheetRules || [], rule => rule.cssText).join('\n');
                if ( rules === '' ) { continue; }
                // Native nesting works on our Firefox 140 minimum; @scope does not.
                const css = `:where(.queree-appended-result) {\n${rules}\n}`;
                if ( styles.has(original.textContent) || styles.has(css) ) { continue; }
                const style = document.createElement('style');
                style.className = 'queree-appended-style';
                style.textContent = css;
                root.append(style);
                styles.add(css);
            }
        }
        return added;
    }

    function renderPagination() {
        if ( panel === undefined ) { return; }
        restorePagination();
        const saved = JSON.stringify({ source:paginationSource, next:paginationNext,
            target:paginationTarget, auto:paginationAuto, complete:paginationComplete,
            retry:paginationRetry });
        if ( document.documentElement.getAttribute('data-queree-pagination') !== saved ) {
            document.documentElement.setAttribute('data-queree-pagination', saved);
        }
        const next = paginationNext === undefined ? nextResultPage() : paginationNext;
        const nativePaging = next === null && adapter.hasNativePagination?.() === true;
        if ( paginationButton === undefined && paginationNext === undefined && next === null && nativePaging === false ) { return; }
        if ( paginationButton === undefined ) {
            paginationButton = document.createElement('button');
            paginationButton.type = 'button';
            paginationButton.className = 'queree-more-results';
            panel.querySelector('.queree-actions').append(paginationButton);
            paginationButton.addEventListener('click', async event => {
                if ( event.isTrusted !== true ) { return; }
                if ( paginationRetry === 'challenge' && paginationNext ) {
                    const url = paginationNext;
                    const opened = await vAPI.messaging.send('queree', { what: 'openVerificationPage',
                        url, sourceURL: location.href, correctedQuery: adapter.correctedQuery?.(), layouts });
                    if ( opened === false && paginationNext === url && paginationRetry === 'challenge' ) {
                        paginationRetry = true;
                        renderPagination();
                    }
                    return;
                }
                if ( !restoreOnly && paginationAuto && paginationComplete === false && (running || paginationLoading) ) {
                    paginationAuto = false;
                    paginationRetry = false;
                    paginationCancel?.();
                } else {
                    restoreOnly = false;
                    if ( paginationRetry === false ) {
                        paginationTarget = resultCounts().retained + 10;
                    }
                    paginationRetry = false;
                    paginationAuto = true;
                    paginationComplete = false;
                    maybeLoadMore();
                }
                renderPagination();
            });
        }
        paginationButton.disabled = next === null && nativePaging === false && paginationLoading === false;
        const text = paginationButton.disabled ? 'No more results'
            : paginationRetry === 'challenge' ? 'Verify to continue'
                : !restoreOnly && paginationAuto && paginationComplete === false && (running || paginationLoading) ? 'Stop loading'
                    : paginationRetry ? (paginationAuto ? 'Resume loading' : 'Next page unavailable. Retry') : 'More results';
        if ( paginationButton.textContent !== text ) {
            paginationButton.textContent = text;
            paginationButton.dataset.needed = String(!paginationButton.disabled && paginationRetry === 'challenge');
        }
    }

    async function maybeLoadMore() {
        if ( pageInHistory ) { return; }
        restorePagination();
        if ( !enabled || restoreOnly || !paginationAuto || paginationComplete ) { renderPagination(); return; }
        const counts = resultCounts();
        if ( recorded.size === 0 ) {
            if ( !counts.hasHidden || counts.pending !== 0 ) { renderPagination(); return; }
            // Nothing on this page needs inspection, but Stop and Retry still belong on it.
            ensurePanel();
        }
        if ( counts.retained >= paginationTarget ) {
            paginationComplete = true;
            paginationRetry = false;
            paginationCancel?.();
            renderPagination();
            return;
        }
        // Refill before the last slow page finishes, without running pages ahead of the queue.
        if ( paginationLoading || counts.pending >= simultaneousInspections ) { renderPagination(); return; }
        // Setup pauses are not page failures or an explicit Stop.
        if ( (mobileInspection.mobile && mobileInspection.tabsReady === false) ||
            Array.from(recorded.values()).some(decision => decision.reasons?.some(reason =>
                reason.kind === 'private_tab_needed' && mobileInspection.tabsReady !== true)) ) {
            renderPagination();
            return;
        }
        const next = paginationNext === undefined ? nextResultPage() : paginationNext;
        const nativePaging = next === null && adapter.hasNativePagination?.() === true;
        if ( next === null && nativePaging === false ) { renderPagination(); return; }
        const nativeMore = nativePaging ? adapter.getNativeLoadMore() : undefined;
        const bingFirstBatch = nativePaging && adapter.framePaginationPlaceholder !== undefined;
        paginationLoading = true;
        paginationRetry = false;
        const currentGeneration = generation;
        const currentSearch = paginationSource;
        renderPagination();
        try {
            const doc = nativeMore !== undefined
                ? await loadNativeResultPage(nativeMore)
                : await loadNextResultPage(next || location.href, nativePaging);
            if ( enabled === false || generation !== currentGeneration ||
                searchIdentity(location.href, true) !== currentSearch ) { return; }
            // Leaving the page is not a failed fetch or an explicit Stop.
            if ( doc === null ) {
                // If navigation stays here (e.g. a download), resume the same target.
                paginationRetry = paginationAuto && !paginationComplete;
                return;
            }
            if ( doc === undefined || doc === 'challenge' || (doc !== document && appendResultPage(doc, bingFirstBatch) === undefined) ) {
                if ( paginationAuto && paginationComplete === false ) {
                    if ( !bingFirstBatch ) { paginationNext = next; }
                    paginationRetry = doc === 'challenge' && next !== null ? 'challenge' : true;
                }
                if ( paginationComplete === false ) { paginationAuto = false; }
                return;
            }
            paginationNext = nextResultPage(doc, doc.URL);
            scheduleScan();
        } finally {
            paginationLoading = false;
            renderPagination();
        }
    }

    function exclusionCSS(selectors) {
        return `
            :is(${selectors.join(',\n')}) {
                --queree-hidden: 1 !important;
                display: none !important;
            }
        `;
    }

    function exclusionMarkerCSS(reasons) {
        const selectors = Array.from(reasons.keys());
        const targets = `:is(${selectors.join(',\n')})`;
        let css = `
            ${targets} {
                background-color: rgba(217, 145, 0, 0.12) !important;
                box-shadow: inset 4px 0 #a65f00 !important;
            }
            ${targets}::before {
                background: #8a4b00 !important;
                color: #fff !important;
                content: "Excluded by Quer.ee" !important;
                display: inline-block !important;
                font: 600 12px/1.4 sans-serif !important;
                margin: 0 0 6px 6px !important;
                padding: 2px 7px !important;
            }
        `;
        const labels = new Set(reasons.values());
        for ( const label of labels ) {
            if ( label === 'Excluded by Quer.ee' ) { continue; }
            const matching = selectors.filter(selector => reasons.get(selector) === label);
            const others = selectors.filter(selector => reasons.get(selector) !== label);
            const unambiguous = others.length === 0 ? '' : `:not(:is(${others.join(',\n')}))`;
            // Personal category names are text, not CSS syntax.
            const content = label.replace(/["\\\x00-\x1f\x7f]/g,
                character => `\\${character.charCodeAt(0).toString(16)} `);
            css += `\n:is(${matching.join(',\n')})${unambiguous}::before { content: "${content}" !important; }\n`;
        }
        return css;
    }

    function changeStylesheets(add, remove = []) {
        if ( add.length === 0 && remove.length === 0 ) {
            return stylesheetOperation;
        }
        if ( enabled === false ) {
            // Stop cleanup must run before native shutdown clears vAPI.
            return new Promise(resolve => {
                for ( const css of remove ) {
                    vAPI.userStylesheet.remove(css);
                    appliedStylesheets.delete(css);
                }
                vAPI.userStylesheet.apply(resolve);
            });
        }
        stylesheetOperationsPending += 1;
        const stylesheetGeneration = generation;
        stylesheetOperation = stylesheetOperation.then(( ) =>
            new Promise(resolve => {
                if ( shuttingDown || generation !== stylesheetGeneration ) {
                    resolve();
                    return;
                }
                for ( const css of remove ) {
                    vAPI.userStylesheet.remove(css);
                    appliedStylesheets.delete(css);
                }
                for ( const css of add ) {
                    vAPI.userStylesheet.add(css);
                    appliedStylesheets.add(css);
                }
                vAPI.userStylesheet.apply(resolve);
            })
        ).finally(( ) => { stylesheetOperationsPending -= 1; });
        return stylesheetOperation;
    }

    async function addExclusionSelectors(selectors, replace = false) {
        const reasons = replace ? new Map() : new Map(selectorReasons);
        let changed = replace;
        for ( const [ selector, label ] of selectors ) {
            const previous = reasons.get(selector);
            const next = previous === undefined || previous === label
                ? label : 'Excluded by Quer.ee';
            if ( previous !== next ) { changed = true; }
            reasons.set(selector, next);
        }
        if ( changed === false ) { return stylesheetOperation; }
        const sheets = new Map();
        const entries = Array.from(reasons);
        for ( let offset = 0; offset < entries.length; ) {
            let count = Math.min(maxExcludedSelectors, entries.length - offset);
            let chunk, hiddenCSS, markerCSS;
            for (;;) {
                chunk = new Map(entries.slice(offset, offset + count));
                hiddenCSS = exclusionCSS(Array.from(chunk.keys()));
                // The batch target must not discard a lossless singleton rule.
                if ( count === 1 || hiddenCSS.length <= maxExclusionCSSLength ) {
                    markerCSS = exclusionMarkerCSS(chunk);
                    if ( count === 1 || markerCSS.length <= maxExclusionCSSLength ) { break; }
                }
                count = Math.floor(count / 2);
            }
            sheets.set(hiddenCSS, markerCSS);
            offset += count;
        }
        const previous = Array.from(excludedVisible
            ? exclusionStylesheets.values() : exclusionStylesheets.keys());
        const next = Array.from(excludedVisible ? sheets.values() : sheets.keys());
        selectorReasons.clear();
        exclusionStylesheets.clear();
        for ( const [ selector, label ] of reasons ) { selectorReasons.set(selector, label); }
        for ( const [ hiddenCSS, markerCSS ] of sheets ) { exclusionStylesheets.set(hiddenCSS, markerCSS); }
        await changeStylesheets(
            next.filter(css => previous.includes(css) === false),
            previous.filter(css => next.includes(css) === false)
        );
    }

    function matchedExcludedContainers() {
        if ( selectorReasons.size === 0 ) { return []; }
        try {
            return Array.from(document.querySelectorAll(
                Array.from(selectorReasons.keys()).join(',')
            ));
        } catch ( reason ) {
            hidingUnavailable = true;
            console.error('Quer.ee could not match excluded results', reason);
            return [];
        }
    }

    function placePanel() {
        const root = document.querySelector(adapter.panelRoot) || document.body;
        // Mobile Bing News measures sticky offsets inside its clipped results area.
        const categories = root.id === 'coreid' && root.querySelector(':scope > #categorybar');
        if ( categories ) { categories.after(panel); }
        else { root.prepend(panel); }
        panel.style.top = categories || adapter.name === 'Brave' ? '0px' : `${panel.offsetHeight * 1.8}px`;
    }

    function ensurePanel() {
        if ( panel !== undefined ) {
            if ( panel.isConnected === false ) { placePanel(); }
            return;
        }
        // Firefox can leave the previous content script's DOM on an open tab.
        const previous = document.querySelectorAll('#queree-results-control');
        for ( const node of previous ) { node.remove(); }
        document.getElementById('queree-results-style')?.remove();
        panel = document.createElement('aside');
        panel.id = 'queree-results-control';
        panel.classList.toggle('queree-show-excluded', excludedVisible);
        panel.innerHTML = '<strong>Quer.ee</strong> <span role="status"></span> <div class="queree-actions"><button type="button">Show excluded</button></div>';
        bindDebugGesture(panel.querySelector('strong'));
        renderInspectionDebugMode();
        status = panel.querySelector('span');
        if ( adapter.name === 'Brave' ) {
            const notice = document.createElement('span');
            notice.className = 'queree-brave-expired';
            notice.textContent = 'Brave links expired, reload page';
            panel.append(notice);
        }
        if ( previous.length !== 0 ) { status.textContent = 'Restoring results'; }
        toggle = panel.querySelector('button');
        if ( excludedVisible ) { toggle.textContent = 'Hide excluded'; }
        toggle.addEventListener('click', async event => {
            if ( event.isTrusted !== true ) { return; }
            const button = toggle;
            button.disabled = true;
            excludedVisible = !excludedVisible;
            const hidden = Array.from(exclusionStylesheets.keys());
            const markers = Array.from(exclusionStylesheets.values());
            await changeStylesheets(
                excludedVisible ? markers : hidden,
                excludedVisible ? hidden : markers
            );
            if ( enabled === false || toggle !== button ) { return; }
            panel.classList.toggle('queree-show-excluded', excludedVisible);
            button.textContent = excludedVisible ? 'Hide excluded' : 'Show excluded';
            button.disabled = false;
            holdStatusSummary();
            if ( excludedVisible ) {
                matchedExcludedContainers()[0]?.scrollIntoView({ block: 'center' });
            }
        });
        renderPagination();
        style = document.createElement('style');
        style.id = 'queree-results-style';
        style.textContent = `
            :is(${adapter.panelRoot}):has(> #queree-results-control) { isolation: isolate; }
            #queree-results-control {
                background: rgb(244 240 229 / 85%); border: 1px solid #8e7e54; color: #282417;
                align-items: center; display: flex; flex-wrap: wrap; font: 13px/1.4 sans-serif;
                gap: 8px; margin: 8px 0 calc(8px + 0.7em); padding: 7px min(3vw, 16px);
                box-sizing: border-box; max-width: 680px; position: sticky;
                width: 100%; z-index: 1;
            }
            #queree-results-control .queree-actions { display: flex; gap: inherit; margin-inline-start: auto; }
            #queree-results-control button:not(.queree-mobile-q) { padding-inline: 4px; }
            #mixed-main > #queree-results-control button:not(.queree-mobile-q) {
                border: revert; background: revert; color: revert; padding-block: revert;
            }
            @media (hover: none) {
                #queree-results-control .queree-actions button:enabled:hover {
                    background-color: ButtonFace !important;
                    outline: 2px solid #754900; outline-offset: 1px;
                }
            }
            #queree-results-control strong { cursor: pointer; user-select: none; touch-action: manipulation; }
            #queree-results-control .queree-mobile-q {
                margin-left: 0; color: #17251b; background: #9ed6ad;
                border: 2px solid #275b36; border-radius: 50%; font-weight: bold;
                min-width: 34px; min-height: 34px; cursor: pointer;
            }
            #queree-results-control .queree-mobile-q[data-needed="true"] {
                background: #ffc04d; border-color: #754900;
            }
            #queree-results-control .queree-more-results[data-needed="true"] {
                --queree-pulse-period: 0.9s;
                box-shadow: 0 0 0 2px #945700;
            }
            #queree-results-control .queree-mobile-help { flex-basis: 100%; }
            #queree-results-control .queree-reduced-motion { display: none; }
            @keyframes queree-action-needed {
                from { box-shadow: 0 0 0 0 rgb(148 87 0 / 75%); }
                80%, to { box-shadow: 0 0 0 8px rgb(148 87 0 / 0%); }
            }
            @media (prefers-reduced-motion: no-preference) {
                #queree-results-control button[data-needed="true"] {
                    animation: queree-action-needed var(--queree-pulse-period, 1.85s) ease-out infinite;
                }
            }
            @media (prefers-reduced-motion: reduce) {
                #queree-results-control .queree-mobile-q[data-needed="true"] .queree-reduced-motion { display: inline; }
            }
            .queree-unresolved, .queree-characteristic, .queree-matched-by-title {
                display: block; color: #704000; background: #fff3d6; font: 12px/1.3 sans-serif;
            }
            .queree-matched-by-title { display: none; }
            :root:not(:has(.queree-unresolved[data-reason="brave_expired"])) .queree-brave-expired,
            .queree-unresolved[data-reason="brave_expired"]:not([role="button"]),
            .queree-unresolved[data-reason="brave_skipped"] { display: none; }
            :root:has(#queree-results-control.queree-show-excluded) .queree-matched-by-title { display: block; }
            :is(${adapter.headingSelector}):has(> .queree-unresolved, > .queree-characteristic),
            :root:has(#queree-results-control.queree-show-excluded) :is(${adapter.headingSelector}):has(> .queree-matched-by-title) {
                -webkit-line-clamp: none;
            }
            .newscard .title:has(> .queree-unresolved, > .queree-characteristic),
            :root:has(#queree-results-control.queree-show-excluded) .newscard .title:has(> .queree-matched-by-title) {
                height: auto;
                -webkit-line-clamp: none;
            }
            :root:has(#queree-results-control.queree-debug) .newscard .title > .queree-unresolved { position: relative; z-index: 2; }
            .queree-unresolved[role="button"] { cursor: pointer; text-decoration: underline; }
        `;
        document.documentElement.append(style);
        placePanel();
        renderMobileInspection();
    }

    function showBackgroundSetup() {
        mobileHelp.textContent = (backgroundSettingsCopied
            ? 'Settings address copied. '
            : (mobileInspection.background === 'paused' ? 'Background pages are not running. ' : '') +
                'Tap Q to copy the settings address. ') +
            'Paste it into the address bar and set dom.suspend_inactive.enabled to false. ' +
            'Then return to your search and tap Q again. This affects all background tabs. ' +
            backgroundSettingsURL;
        mobileHelp.hidden = false;
    }

    function renderMobileInspection() {
        if ( panel === undefined || mobileInspection.mobile !== true ) { return; }
        if ( mobileQ === undefined ) {
            mobileQ = document.createElement('button');
            mobileQ.type = 'button';
            mobileQ.className = 'queree-mobile-q';
            mobileQ.innerHTML = 'Q<span class="queree-reduced-motion"> Setup needed</span>';
            panel.querySelector('strong').after(mobileQ);
            mobileHelp = document.createElement('div');
            mobileHelp.className = 'queree-mobile-help';
            mobileHelp.hidden = true;
            panel.append(mobileHelp);
            mobileQ.addEventListener('click', event => {
                if ( event.isTrusted !== true ) { return; }
                prepareMobileInspection();
            });
        }
        const needsRefill = mobileInspection.needsRefill === true;
        mobileQ.dataset.needed = String(needsRefill || mobileInspection.ready !== true);
        const label = needsRefill ? 'Restore missing inspection tabs' :
            mobileInspection.ready ? 'Background check passed' :
                mobileInspection.tabsReady ? 'Check background inspections' : 'Start private inspection tabs';
        mobileQ.title = label;
        mobileQ.setAttribute('aria-label', label);
        if ( mobileInspection.ready ) { mobileHelp.hidden = true; }
        if ( mobileInspection.background === 'paused' ) { showBackgroundSetup(); }
    }

    async function prepareMobileInspection() {
        if ( mobileQ === undefined || mobileQ.disabled ) { return; }
        const button = mobileQ;
        const help = mobileHelp;
        const copied = navigator.clipboard.writeText(backgroundSettingsURL).then(() => true, () => false);
        button.disabled = true;
        help.textContent = mobileInspection.needsRefill
            ? 'Restoring inspection tabs...' : 'Preparing background inspections...';
        help.hidden = false;
        try {
            const reply = await vAPI.messaging.send('queree', { what: 'prepareMobileInspections' });
            if ( button !== mobileQ ) { return; }
            if ( reply?.mobile ) { setMobileInspection(reply); }
            const didCopy = await copied;
            if ( button !== mobileQ ) { return; }
            backgroundSettingsCopied = didCopy;
            help.hidden = false;
            if ( reply?.problem === 'source_unavailable' ) {
                help.textContent = 'Return to your search and tap Q again.';
            } else if ( reply?.problem === 'private_permission_needed' ) {
                help.textContent = 'Open Extensions, choose uBlock Origin + Quer.ee, and allow it to run in private browsing. Then return here and tap Q again.';
            } else if ( mobileInspection.ready ) {
                help.hidden = true;
            } else if ( mobileInspection.background === 'paused' ) {
                showBackgroundSetup();
            } else if ( mobileInspection.tabsReady ) {
                help.textContent = 'Could not check background execution. Tap Q to retry.';
            } else {
                help.textContent = 'Open a private tab and enter about:blank. Quer.ee will prepare its inspection tabs. ' +
                    'Return to your search and tap Q if it is still amber.';
            }
        } catch {
            help.textContent = 'Could not complete setup. Tap Q to try again.';
        } finally {
            button.disabled = false;
        }
    }

    function renderInspectionDebugMode() {
        panel?.classList.toggle('queree-debug', keepUnresolvedTabs);
        const heading = panel?.querySelector('strong');
        if ( heading ) { heading.textContent = keepUnresolvedTabs ? 'Quer.ee (debug)' : 'Quer.ee'; }
        for ( const label of document.querySelectorAll('.queree-unresolved') ) {
            renderInspectionTabLink(label);
        }
    }

    function setMobileInspection(next) {
        if ( next.revision <= mobileInspection.revision ) { return; }
        const becameReady = mobileInspection.ready !== true && next.ready === true;
        const tabsBecameReady = mobileInspection.tabsReady !== true && next.tabsReady === true;
        mobileInspection = next;
        renderMobileInspection();
        if ( becameReady && mobileHelp ) { mobileHelp.hidden = true; }
        if ( (becameReady || tabsBecameReady) && enabled ) {
            for ( const [ url, decision ] of recorded ) {
                if ( decision.reasons?.some(reason => reason.kind === 'private_tab_needed') ) {
                    recorded.delete(url);
                }
            }
            processed = new WeakMap();
            scheduleScan();
        }
    }

    function updateStatus() {
        if ( status === undefined || emptyStored || toggle?.disabled ) { return; }
        if ( stylesheetOperationsPending !== 0 ) { return; }
        const unresolved = document.querySelectorAll('.queree-unresolved').length;
        const excluded = matchedExcludedContainers();
        const presentationFailed =
            excludedVisible === false &&
            excluded.some(node => getComputedStyle(node).display !== 'none');
        const text = hidingUnavailable || presentationFailed
            ? `Result hiding unavailable, ${unresolved} unresolved`
            : `${excluded.length} excluded, ${unresolved} unresolved`;
        status.ariaBusy = activeBatches.size !== 0 ? 'true' : 'false';
        if ( status.textContent !== text ) { status.textContent = text; }
    }

    function renderProgress() {
        if ( status === undefined || summaryTimer !== undefined ) { return; }
        const text = `${progressCompleted} of ${progressTotal} results inspected`;
        if ( status.firstChild?.textContent !== text ) {
            status.textContent = text;
            const dots = document.createElement('span');
            dots.setAttribute('aria-hidden', 'true');
            status.append(dots);
        }
        status.lastElementChild.textContent = '.'.repeat(progressDots);
    }

    function stopProgress() {
        clearTimeout(progressTimer);
        progressTimer = undefined;
    }

    function animateProgress() {
        progressDots = (progressDots + 1) % 4;
        renderProgress();
        progressTimer = setTimeout(animateProgress, 400);
    }

    function startProgress() {
        stopProgress();
        progressDots = 0;
        // A quick cache reply can finish before the first visible tick.
        progressTimer = setTimeout(animateProgress, 400);
        updateProgress();
    }

    function updateProgress() {
        if ( progressTimer === undefined ) { return; }
        // Batch counters restart for each appended page; saved decisions cover the whole search.
        progressCompleted = recorded.size;
        progressTotal = new Set([ ...recorded.keys(), ...Array.from(activeItems.values(), item => item.url) ]).size;
        for ( const decision of recorded.values() ) {
            const omitted = (decision.restored && !decision.recheck) || decision.reasons?.[0]?.kind === 'brave_skipped';
            if ( omitted || needsInspection(decision) ) { progressCompleted -= 1; }
            if ( omitted ) { progressTotal -= 1; }
        }
    }

    function holdStatusSummary() {
        clearTimeout(summaryTimer);
        updateStatus();
        summaryTimer = setTimeout(( ) => {
            summaryTimer = undefined;
            if ( progressTimer === undefined ) {
                updateStatus();
            } else {
                renderProgress();
            }
        }, summaryHoldDuration);
    }

    function resultTitle(heading) {
        const title = heading.cloneNode(true);
        for ( const label of title.querySelectorAll('.queree-unresolved, .queree-characteristic, .queree-matched-by-title') ) {
            label.remove();
        }
        return title.textContent?.trim() || '';
    }

    function resultHost(anchor) {
        let host;
        for ( const node of anchor.querySelectorAll('cite, span') ) {
            if ( node.closest(adapter.headingSelector) !== null ) { continue; }
            const address = node.textContent.split('\u203a', 1)[0].trim();
            // Mobile Google displays the address in a leaf span, not a cite.
            if ( node.tagName === 'SPAN' && (node.children.length !== 0 || /^https?:\/\//i.test(address) === false) ) {
                continue;
            }
            const match = /^(?:https?:\/\/)?((?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*)(?:\/\S*)?$/i.exec(address);
            if ( match === null ) { continue; }
            const next = match[1].toLowerCase();
            if ( host !== undefined && host !== next ) { return; }
            host = next;
        }
        return host;
    }

    function resultURL(anchor) {
        let url;
        try {
            const href = anchor.href;
            const previous = processed.get(anchor);
            if ( previous && previous.sourceHref === href ) { return relayTargets.get(previous.url.href)?.url ?? previous.url; }
            url = new URL(href);
        } catch {
            return;
        }
        if ( /^https?:$/.test(url.protocol) === false || url.username !== '' || url.password !== '' ) { return; }
        url = adapter.resultURL(url);
        if ( url === undefined || /^https?:$/.test(url.protocol) === false ||
            url.username !== '' || url.password !== '' ) { return; }
        if ( (adapter.name === 'Google' || adapter.name === 'Brave') && adapter.isRedirectURL(url) ) {
            return relayTargets.get(url.href)?.url ?? url;
        }
        if ( url.hash.includes(':~:') ) {
            const hash = url.hash.split(':~:', 1)[0];
            url.hash = hash === '#' ? '' : hash;
        }
        return url;
    }

    function collect() {
        const out = [];
        const seen = new Set();
        // If the reader scrolls later, keep Bing's native cards in the positions of our copies.
        if ( adapter.name === 'Bing' && document.querySelector('.queree-appended-result') ) {
            const copies = new Map();
            const originals = new Map();
            for ( const match of document.querySelectorAll(adapter.headingSelector) ) {
                const anchor = resultAnchor(match);
                const heading = adapter.displayHeading ? adapter.displayHeading(match) : match;
                if ( !anchor || !heading ) { continue; }
                const row = anchor.closest(adapter.containerSelector);
                const url = resultURL(anchor)?.href;
                if ( !url ) { continue; }
                if ( row.matches('.queree-appended-result') ) {
                    // Bing web fills its first page lazily; News can repeat every batch.
                    if ( !adapter.framePaginationPlaceholder || row.dataset.quereeBingFirst === url ) {
                        copies.set(url, { row, anchor, heading });
                    }
                } else { originals.set(url, { row, anchor, heading }); }
            }
            for ( const [ url, copy ] of copies ) {
                const original = originals.get(url);
                if ( !original ) { continue; }
                const label = copy.heading.querySelector('.queree-unresolved');
                if ( label ) { original.heading.append(label); }
                if ( copy.heading.dataset.quereeHidden === copy.anchor.href ) {
                    original.heading.dataset.quereeHidden = original.anchor.href;
                }
                // Progress can arrive long before the batch's final reply.
                for ( const item of activeItems.values() ) {
                    if ( item.anchor !== copy.anchor ) { continue; }
                    item.anchor = original.anchor;
                    item.sourceHref = original.anchor.href;
                    item.heading = original.heading;
                }
                copy.row.replaceWith(original.row);
            }
        }
        for ( const match of document.querySelectorAll(adapter.headingSelector) ) {
            const heading = adapter.displayHeading ? adapter.displayHeading(match) : match;
            if ( !heading ) { continue; }
            const anchor = resultAnchor(match);
            if ( anchor === undefined || seen.has(anchor) ) { continue; }
            seen.add(anchor);
            let sourceHref = anchor.href;
            const previous = processed.get(anchor);
            if ( previous?.sourceHref === sourceHref && relayTargets.has(previous.url.href) === false ) {
                const decision = recorded.get(previous.url.href);
                if ( ((decision?.verdict === 'unresolved' || needsCharacteristicMeasurement(decision, true)) &&
                    heading.querySelector('.queree-unresolved') === null) ||
                    (decision?.matched_by_title === true && heading.querySelector('.queree-matched-by-title') === null) ) {
                    // Repair presentation from the stored decision without queuing the result.
                    apply({ anchor, sourceHref, heading, sourceReasons: adapter.sourceReasons(previous.url) }, decision);
                }
                continue;
            }
            if ( externallyHidden(heading) ) { continue; }
            const url = resultURL(anchor);
            if ( url === undefined ) { continue; }
            if ( url.href !== sourceHref && adapter.isRedirectURL(new URL(sourceHref)) &&
                adapter.resultURL(url) !== undefined &&
                canRestoreLink(relayTargets.get(sourceHref), recorded.get(url.href)) ) {
                anchor.setAttribute('href', url.href);
                sourceHref = anchor.href;
            }
            processed.set(anchor, { sourceHref, url });
            const wrapper = anchor.closest(adapter.containerSelector);
            const container = resultContent(anchor, wrapper);
            if ( container !== wrapper || container === anchor ) { container.classList.add('queree-result'); }
            const title = resultTitle(heading);
            const characters = Array.from(title);
            out.push({
                id: `${Date.now()}-${out.length}`,
                url: url.href,
                anchor,
                sourceHref,
                heading,
                bravePage: adapter.name === 'Brave' ? wrapper.dataset.quereeBravePage : undefined,
                result_title: characters.slice(0, 512).join(''),
                result_host: (adapter.name === 'Google' || adapter.name === 'Brave') &&
                    characters.length > 0 && characters.length <= 512 &&
                    /(?:\u2026|\.{3})$/.test(title) === false ? resultHost(anchor) : undefined,
                result_description: Array.from(container.querySelector(adapter.descriptionSelector)?.textContent?.trim() || '').slice(0, 1024).join(''),
                sourceReasons: adapter.sourceReasons(url),
            });
        }
        return out;
    }

    function reasonApplies(reason) {
        switch ( reason?.kind ) {
        case 'advertising':
        case 'search_advertising':
        case 'affiliate_link':
        case 'affiliate_publisher':
        case 'affiliate_tracked_link':
            return excludeAdvertisingSignals;
        case 'cross_site_tracking':
            return excludeCrossSiteTracking;
        case 'commercial_store':
            return excludeShoppingSignals;
        default:
            return true;
        }
    }

    function hasMalware(decision) {
        return decision?.reasons?.some(reason => reason.kind === 'malware') === true;
    }

    function canRestoreLink(target, decision) {
        if ( target === undefined ) { return hasMalware(decision) === false; }
        // A direct twin still in flight can invalidate a saved pass.
        if ( decision?.cached ) {
            for ( const item of activeItems.values() ) {
                if ( item.batchId === undefined || item.sourceHref !== target.url.href ) { continue; }
                item.deferredLink = true;
                return false;
            }
        }
        // Only verified passes may replace opaque links, even if a duplicate won.
        return target.candidate && (decision === undefined ? !target.hidden :
            decision.verdict === 'candidate' && !decision.inspection_error &&
            !hiddenBySettings(decision) && !needsCharacteristicMeasurement(decision));
    }

    function excludedBySettings(decision) {
        if ( hasMalware(decision) ) { return true; }
        if ( decision?.personal_category !== undefined ) {
            return decision.personal_category.enabled === false;
        }
        if ( decision?.verdict === 'uninspected' ) {
            return excludeAdvertisingSignals && decision.reasons?.some(reason => reason.kind === 'search_advertising') === true;
        }
        if ( decision?.verdict !== 'exclude' ) { return false; }
        const reasons = decision.reasons || [];
        return reasons.length === 0 || reasons.some(reasonApplies);
    }

    function singleDomain(decision) {
        return lenientSingleDomain && decision?.single_domain !== true
            ? decision?.single_domain_lenient : decision?.single_domain;
    }

    function hiddenBySettings(decision) {
        if ( decision?.restored && decision.hidden ) { return true; }
        return excludedBySettings(decision) || (decision !== undefined && decision.personal_category === undefined && (
            (excludeShoppingSignals && decision.shopping_signals === true) ||
            (requireSingleDomain && !decision.restored && decision.domain_only !== true && singleDomain(decision) !== true &&
                !(decision.verdict === 'unresolved' && decision.reasons?.some(reason => reason.kind === 'private_tab_needed')) &&
                !(decision.cached && needsCharacteristicMeasurement(decision)))
        ));
    }

    function exclusionLabel(decision, characteristicMismatch, item, observed = false) {
        if ( decision?.personal_category?.enabled === false ) {
            return `Hidden by setting: ${decision.personal_category.name}`;
        }
        if ( observed === false && excludedBySettings(decision) === false && excludeShoppingSignals &&
            decision?.shopping_signals === true ) {
            return 'Hidden by setting: Shopping signals';
        }
        if ( characteristicMismatch ) {
            return singleDomain(decision) === false
                ? 'Not single-domain' : 'Single-domain unconfirmed';
        }
        const labels = {
            advertising: 'Advertising',
            search_advertising: 'Ad result',
            affiliate_link: 'Affiliate links',
            affiliate_publisher: 'Listed affiliate publisher',
            affiliate_tracked_link: 'Affiliate or tracked link',
            cross_site_tracking: 'Cross-site tracking',
            commercial_store: 'Shopping',
            adult_domain: 'Adult content',
            scam: 'Fake store / scam',
            malware: 'Malware',
        };
        const categories = {
            community_contribution: 'Social platforms',
            public_interest_organization: 'Public-interest organizations',
            government_education: 'Government and education',
            professional_publication: 'Professional publications',
            commercial_corporate: 'Corporations',
        };
        for ( const reason of decision?.reasons || [] ) {
            if ( observed && reason?.kind === 'source_category' ) { continue; }
            if ( observed === false && reasonApplies(reason) === false ) { continue; }
            if ( reason?.kind === 'search_advertising' &&
                item.sourceReasons?.some(source => source.kind === 'search_advertising') !== true ) {
                return 'Excluded by Quer.ee';
            }
            if ( reason?.kind === 'source_category' && Object.hasOwn(categories, reason.category) ) {
                return `Hidden by setting: ${categories[reason.category]}`;
            }
            if ( Object.hasOwn(labels, reason?.kind) ) { return labels[reason.kind]; }
        }
        return observed ? 'Excluded from Quer.ee index' : 'Excluded by Quer.ee';
    }

    function unresolvedLabel(reason) {
        if ( reason?.kind === 'brave_expired' ) { return 'Open expired link in inspection tab'; }
        if ( reason?.kind === 'brave_skipped' ) { return ''; }
        const relay = reason?.relay || (reason?.google_relay && 'Google');
        if ( relay ) {
            return reason.kind === 'http_error' && reason.detail
                ? `${relay} returned HTTP ${reason.detail}` : `${relay} did not forward this result`;
        }
        if ( reason?.kind === 'http_error' && reason.detail === '429' ) {
            return 'Site rate limit reached';
        }
        if ( reason?.challenge_provider === 'cloudflare' ) {
            return 'Cloudflare verification did not finish';
        }
        if ( reason?.challenge_provider === 'aws' ) {
            return 'AWS verification did not finish';
        }
        const labels = {
            challenge_page: 'Site verification did not finish',
            incomplete_load: 'Page inspection timed out',
            navigation_failed: 'Page could not load',
            private_tab_needed: 'Private inspection tab needed',
            firefox_restricted: 'Firefox does not allow inspection',
        };
        if ( Object.hasOwn(labels, reason?.kind) ) { return labels[reason.kind]; }
        if ( reason?.kind === 'http_error' && reason.detail ) {
            return `Site returned HTTP ${reason.detail}`;
        }
        return 'Quer.ee could not inspect this result';
    }

    function renderInspectionTabLink(label) {
        const interactive = label.dataset.inspectionTabId !== undefined && keepUnresolvedTabs &&
            label.dataset.inspectionTabGeneration === String(inspectionTabGeneration);
        if ( interactive ) {
            label.setAttribute('role', 'button');
            label.setAttribute('aria-label', `Open inspection tab: ${label.textContent}`);
        } else {
            label.removeAttribute('role');
            label.removeAttribute('aria-label');
        }
        label.tabIndex = interactive ? 0 : -1;
    }

    async function openInspectionTab(event) {
        if ( event.isTrusted !== true || keepUnresolvedTabs === false ||
            (event.type === 'keydown' && event.key !== 'Enter' && event.key !== ' ') ) { return; }
        const label = event.currentTarget;
        if ( label.className !== 'queree-unresolved' ) { return; }
        event.preventDefault();
        event.stopPropagation();
        if ( label.dataset.inspectionTabGeneration !== String(inspectionTabGeneration) ) { return; }
        const tabId = Number(label.dataset.inspectionTabId);
        if ( Number.isInteger(tabId) === false ) { return; }
        const opened = await vAPI.messaging.send('queree', { what: 'openInspectionTab', tabId });
        if ( opened === false ) {
            delete label.dataset.inspectionTabId;
            renderInspectionTabLink(label);
        }
    }

    function apply(item, decision, pendingSelectors) {
        if ( item.anchor.href !== item.sourceHref ) { return; }
        if ( !decision && restoreOnly ) { return; }
        const titleMatch = item.heading.querySelector('.queree-matched-by-title');
        if ( decision?.matched_by_title === true ) {
            if ( titleMatch === null ) {
                const label = document.createElement('span');
                label.className = 'queree-matched-by-title';
                label.textContent = 'Matched by title';
                item.heading.append(label);
            }
        } else {
            titleMatch?.remove();
        }
        const verdict = decision?.verdict;
        const excluded = excludedBySettings(decision);
        const hidden = hiddenBySettings(decision);
        // Firefox drops user styles on update. Keep only presentation on the card, never a verdict.
        if ( hidden ) { item.heading.dataset.quereeHidden = item.sourceHref; }
        else { delete item.heading.dataset.quereeHidden; }
        const characteristicMismatch = hidden && !decision.restored && !excluded && requireSingleDomain &&
            decision.domain_only !== true && singleDomain(decision) !== true;
        if ( pendingSelectors !== undefined && hidden ) {
            const selectors = selectorsForExcludedResult(item.anchor);
            if ( selectors.length === 0 ) {
                hidingUnavailable = true;
            } else {
                const label = exclusionLabel(decision, characteristicMismatch, item);
                pendingSelectors.push(...selectors.map(selector => [ selector, label ]));
            }
        }
        // Keep status in the title's orientation when result wrappers are transformed.
        const existing = item.heading.querySelector('.queree-unresolved, .queree-characteristic');
        // A native Bing card can replace a restored copy that carried the only label.
        if ( decision?.restored && (hidden || existing?.dataset.quereeRestored) ) { return; }
        const notChecked = decision?.restored && verdict === 'uninspected';
        const missingChecks = needsCharacteristicMeasurement(decision, true);
        const incomplete = notChecked || verdict === 'unresolved' || missingChecks;
        const observedExclusion = excluded === false && (verdict === 'exclude' ||
            (verdict === 'uninspected' && decision.reasons?.some(reason => reason.kind === 'search_advertising') === true));
        if ( incomplete === false && characteristicMismatch === false && observedExclusion === false ) {
            existing?.remove();
            return;
        }
        const label = existing || document.createElement('span');
        label.className = incomplete
            ? 'queree-unresolved' : 'queree-characteristic';
        if ( verdict === 'unresolved' && decision.inspection_tab_id !== undefined ) {
            label.dataset.inspectionTabId = String(decision.inspection_tab_id);
            label.dataset.inspectionTabGeneration = String(decision.inspection_tab_generation);
        } else {
            delete label.dataset.inspectionTabId;
            delete label.dataset.inspectionTabGeneration;
        }
        label.onclick = openInspectionTab;
        label.onkeydown = openInspectionTab;
        const reason = decision?.reasons?.[0];
        const failure = decision?.inspection_error || reason;
        label.dataset.reason = notChecked ? 'not_checked' : reason?.kind || 'unresolved';
        label.title = [ failure?.detail || reason?.detail,
            failure?.retry_after ? `Retry-After: ${failure.retry_after}` : '',
        ].filter(Boolean).join('; ');
        const text = notChecked ? 'Not checked' : missingChecks && verdict === 'exclude'
            ? `${exclusionLabel(decision, false, item, true)}; remaining checks ${decision.cached ? 'pending' : 'incomplete'}`
            : missingChecks || (verdict === 'unresolved' && reason !== undefined) ? unresolvedLabel(failure)
                : observedExclusion ? exclusionLabel(decision, false, item, true)
                    : characteristicMismatch ? exclusionLabel(decision, true, item)
                        : unresolvedLabel(reason);
        if ( label.textContent !== text ) { label.textContent = text; }
        if ( existing === null ) { item.heading.append(label); }
        renderInspectionTabLink(label);
    }

    function mergeDecision(previous, decision) {
        if ( hasMalware(previous) ) { return previous; }
        if ( previous === undefined || hasMalware(decision) ) { return decision; }
        if ( previous.shopping_signals === true && decision.shopping_signals === undefined &&
            (decision.verdict === 'unresolved' || decision.inspection_error) ) {
            decision = { ...decision, shopping_signals: true };
        }
        if ( previous.restored ) { return decision; }
        const relay = previous.publisher_url !== undefined || decision.publisher_url !== undefined;
        if ( (previous.cached === true) !== (decision.cached === true) ) {
            const saved = decision.cached === true ? decision : previous;
            const fresh = saved === decision ? previous : decision;
            const remeasure = fresh.verdict === 'unresolved' && needsCharacteristicMeasurement(saved);
            if ( relay === false && fresh.verdict === 'unresolved' &&
                saved.verdict === 'exclude' && !remeasure && hiddenBySettings(saved) ) { return saved; }
            if ( remeasure && saved.verdict === 'exclude' ) {
                // Leave the failure actionable; the old evidence still applies if its filter returns.
                return { ...fresh, publisher_url: saved.publisher_url, savedExclusion: saved };
            }
            if ( relay === false ) { return decision; }
            if ( fresh.verdict !== 'unresolved' ) {
                return fresh.publisher_url ? fresh : { ...fresh, publisher_url: saved.publisher_url };
            }
            if ( remeasure ) { return fresh; }
            // A transient failure on the duplicate is not a new inspection.
            const missing = fresh.reasons?.some(r =>
                r.kind === 'http_error' && (r.detail === '404' || r.detail === '410'));
            return missing && saved.verdict === 'candidate' ? fresh : saved;
        }
        if ( relay === false ) {
            // Progress and final replies can report the same failed direct recheck.
            return decision.verdict === 'unresolved' && previous.savedExclusion && !decision.savedExclusion
                ? { ...decision, savedExclusion: previous.savedExclusion } : decision;
        }
        if ( decision.verdict === 'unresolved' ) { return previous; }
        if ( previous.verdict === 'unresolved' || previous.verdict === 'uninspected' ||
            decision.verdict === 'uninspected' ) { return decision; }

        // Each check can find evidence the other missed. Replaying the batch adds no new reasons.
        const reasons = new Map();
        for ( const reason of [ ...(previous.reasons || []), ...(decision.reasons || []) ] ) {
            reasons.set(reason.kind, reason);
        }
        const observed = (field, finding) => previous[field] === finding ? finding : decision[field] ?? previous[field];
        return {
            ...(previous.verdict === 'exclude' ? previous : decision),
            publisher_url: previous.publisher_url ?? decision.publisher_url,
            reasons: Array.from(reasons.values()),
            shopping_signals: observed('shopping_signals', true),
            single_domain: observed('single_domain', false),
            single_domain_lenient: observed('single_domain_lenient', false),
            checks_complete: previous.checks_complete === true || decision.checks_complete === true,
        };
    }

    function rememberDecision(item, decision) {
        const reason = decision.reasons?.[0]?.kind;
        if ( (reason === 'brave_expired' || reason === 'brave_skipped') && !recorded.has(item.url) ) {
            paginationAuto = false;
            paginationCancel?.();
        }
        let relayHidden = false;
        let target = relayTargets.get(item.url);
        if ( target === undefined && decision.publisher_url !== undefined && decision.matched_by_title !== true &&
            (decision.verdict === 'candidate' || decision.verdict === 'exclude') ) {
            const relay = new URL(item.url);
            const url = URL.parse(decision.publisher_url);
            if ( adapter.isRedirectURL(relay) && adapter.resultURL(relay) === relay &&
                url !== null && /^https?:$/.test(url.protocol) && !url.username && !url.password &&
                adapter.isRedirectURL(url) === false ) {
                target = { url, candidate: decision.verdict === 'candidate' && adapter.resultURL(url) !== undefined };
                relayTargets.set(item.url, target);
            }
        }
        if ( target !== undefined ) {
            const relayDecision = recorded.get(item.url);
            // Its hiding rule goes with the old address, even if the new one was never hidden.
            relayHidden = hiddenBySettings(relayDecision);
            if ( hasMalware(relayDecision) ) { decision = relayDecision; }
            recorded.delete(item.url);
            item.url = target.url.href;
        }
        // A handoff can lead through publisher A to malware on a separate result B.
        if ( hasMalware(decision) && decision.url && decision.url !== item.url &&
            (recorded.has(decision.url) || Array.from(activeItems.values()).some(other => other.url === decision.url)) ) {
            recorded.set(decision.url, { verdict: 'exclude', reasons: decision.reasons });
        }
        const previous = recorded.get(item.url);
        const merged = mergeDecision(previous, decision);
        // A restart can inspect the publisher while the anchor still points at the relay.
        if ( target === undefined ) {
            target = relayTargets.get(item.sourceHref);
            if ( target && item.publisherRecheckURL === target.url.href && decision.verdict === 'candidate' &&
                !decision.inspection_error && !decision.matched_by_title ) {
                target.candidate = adapter.resultURL(target.url) !== undefined;
            }
        }
        if ( target && item.anchor.href === item.sourceHref ) {
            if ( decision.verdict === 'candidate' && canRestoreLink(target, merged) ) {
                item.anchor.setAttribute('href', item.url);
                item.sourceHref = item.anchor.href;
            }
            processed.set(item.anchor, { sourceHref: item.sourceHref, url: target.url });
        }
        if ( merged === previous ) { return relayHidden || hasMalware(decision); }
        decision = merged;
        if ( mobileInspection.tabsReady && item.inspectionPoolState !== mobileInspection &&
            decision.reasons?.some(reason => reason.kind === 'private_tab_needed') ) {
            processed.delete(item.anchor);
            rescan = true;
            return false;
        }
        if ( needsCharacteristicMeasurement(decision) && (decision.cached === true ||
            (item.inspectionSettingsGeneration !== undefined &&
                item.inspectionSettingsGeneration !== settingsGeneration)) ) {
            decision = { ...decision, cached: true };
            processed.delete(item.anchor);
            rescan = true;
        }
        recorded.set(item.url, decision);
        if ( relayHidden || hasMalware(decision) || (target && hiddenBySettings(decision)) ) { return true; }
        if ( previous === undefined ) { return false; }
        if ( previous.restored ) { return hiddenBySettings(previous); }
        if ( previous.publisher_url || decision.publisher_url ) {
            return previous.verdict !== decision.verdict || hiddenBySettings(previous) !== hiddenBySettings(decision) ||
                needsCharacteristicMeasurement(previous) !== needsCharacteristicMeasurement(decision);
        }
        return (previous.verdict === 'exclude' && decision.verdict !== 'exclude') ||
            (previous.verdict !== 'exclude' && (
                (requireSingleDomain && (decision.verdict === 'exclude' ||
                    singleDomain(previous) !== singleDomain(decision) || previous.domain_only !== decision.domain_only)) ||
                (excludeShoppingSignals &&
                    (previous.shopping_signals === true) !== (decision.shopping_signals === true))
            ));
    }

    function needsCharacteristicMeasurement(decision, unresolvedLabelOnly = false) {
        const missingTracking = decision?.inspection_error?.kind === 'tracking_profile_unavailable';
        const domain = requireSingleDomain ? singleDomain(decision) : undefined;
        if ( (unresolvedLabelOnly && decision?.verdict !== 'exclude' && missingTracking === false) ||
            decision?.domain_only === true || decision?.personal_category !== undefined ||
            (decision?.verdict !== 'candidate' && decision?.verdict !== 'exclude') ||
            excludedBySettings(decision) ||
            (excludeShoppingSignals && decision.shopping_signals === true) ||
            domain === false ) { return false; }
        return (missingTracking && excludeCrossSiteTracking) ||
            (decision.verdict === 'exclude' && (
                (missingTracking === false && decision.checks_complete !== true &&
                    (excludeAdvertisingSignals || excludeCrossSiteTracking)) ||
                (excludeShoppingSignals && typeof decision.shopping_signals !== 'boolean'))) ||
            (requireSingleDomain && typeof domain !== 'boolean');
    }

    function needsInspection(decision) {
        return decision === undefined || decision.recheck === true ||
            (decision.cached === true && needsCharacteristicMeasurement(decision));
    }

    async function refreshCharacteristic(remeasure = true) {
        hidingUnavailable = false;
        for ( const node of document.querySelectorAll('.queree-unresolved, .queree-characteristic') ) {
            if ( node.dataset.quereeRestored ) { continue; }
            node.remove();
        }
        if ( remeasure ) {
            for ( const item of activeItems.values() ) { item.recheck = true; }
            for ( const [ url, decision ] of recorded ) {
                if ( decision.restored ) {
                    // Keep the previous presentation until the requested check answers.
                    recorded.set(url, { ...decision, recheck: true });
                } else if ( decision.savedExclusion && !needsCharacteristicMeasurement(decision.savedExclusion) ) {
                    recorded.set(url, decision.savedExclusion);
                } else if ( needsCharacteristicMeasurement(decision) ) {
                    // Request missing checks without changing the known index exclusion.
                    recorded.set(url, { ...decision, cached: true });
                }
            }
        }
        processed = new WeakMap();
        const pendingSelectors = [];
        for ( const item of collect() ) {
            const decision = recorded.get(item.url);
            if ( needsInspection(decision) ) { processed.delete(item.anchor); }
            apply(item, decision, pendingSelectors);
        }
        // Swap rules together, even while inspection has an unfinished batch.
        await addExclusionSelectors(pendingSelectors, true);
        if ( running === false ) { holdStatusSummary(); }
        scheduleScan();
    }

    function emptySourceStatus() {
        if (
            (adapter.name === 'Ecosia' && /^(?:Ecosia Firewall|Just a moment\.\.\.)$/.test(document.title)) ||
            /\/(?:sorry|turing\/captcha)(?:\/|$)/.test(location.pathname) ||
            document.querySelector(
                'form[action*="/sorry/"], iframe[src*="recaptcha"], #captcha-form'
            ) !== null
        ) {
            return 'challenge';
        }
        if ( adapter.name === 'Brave' && document.querySelector(adapter.headingSelector) !== null ) {
            return 'unreadable_links';
        }
        // Brave embeds its empty-state wording in a script even on pages full of results.
        const text = adapter.name === 'Brave' ? document.querySelector(adapter.resultRoot)?.innerText || ''
            : `${document.title}\n${document.body?.textContent || ''}`;
        if ( adapter.noResults(text) ) {
            return 'no_results';
        }
        return 'unrecognized_markup';
    }

    function hasResultAnchor() {
        return Array.from(document.querySelectorAll(adapter.headingSelector)).some(heading => {
            const anchor = resultAnchor(heading);
            return anchor !== undefined && resultURL(anchor) !== undefined;
        });
    }

    function scheduleEmptyResult(delay = sourceSettleDelay) {
        if ( emptyStored || emptyTimer !== undefined ) { return; }
        emptyStartedAt ??= Date.now();
        const remaining = unknownSourceDeadline - (Date.now() - emptyStartedAt);
        emptyTimer = setTimeout(async ( ) => {
            emptyTimer = undefined;
            if (
                enabled === false || running || document.readyState !== 'complete' ||
                hasResultAnchor()
            ) {
                scan();
                return;
            }
            const sourceStatus = emptySourceStatus();
            if (
                sourceStatus === 'unrecognized_markup' &&
                Date.now() - emptyStartedAt < unknownSourceDeadline
            ) {
                scheduleEmptyResult(unknownSourceDeadline - (Date.now() - emptyStartedAt));
                return;
            }
            emptyStored = true;
            if ( sourceStatus === 'challenge' ) { return; }
            ensurePanel();
            status.textContent = sourceStatus === 'no_results'
                ? `No ${adapter.name} results`
                : sourceStatus === 'unreadable_links' ? 'Quer.ee could not read the Brave result links'
                    : `${adapter.name} results could not be read`;
        }, Math.min(delay, Math.max(sourceSettleDelay, remaining)));
    }

    async function scan() {
        const initialGeneration = generation;
        await restoring;
        if ( initialGeneration !== generation ) { return; }
        if ( enabled === false ) { return; }
        if ( isGoogleImages() ) {
            stop();
            return;
        }
        if ( panel?.isConnected === false ) { ensurePanel(); }
        const sourceURL = location.href;
        const items = collect();
        if ( items.length === 0 ) {
            if ( running === false ) { updateStatus(); }
            maybeLoadMore();
            if ( recorded.size === 0 && hasResultAnchor() === false ) {
                scheduleEmptyResult();
            }
            return;
        }
        clearTimeout(emptyTimer);
        emptyTimer = undefined;
        emptyStartedAt = undefined;
        emptyStored = false;
        running = true;
        const scanGeneration = generation;
        const batchId = `${scanGeneration}-${Date.now()}-${++batchSequence}`;
        activeBatches.add(batchId);
        const freshItems = [];
        try {
            ensurePanel();
            renderPagination();
            const pendingSelectors = [];
            const inspecting = new Set(Array.from(activeItems.values(), item => item.url));
            for ( const item of items ) {
                let decision = recorded.get(item.url);
                const inspect = needsInspection(decision);
                if ( restoreOnly && !decision ) {
                    // Restore the old presentation immediately, but include the card in
                    // local lookups so duplicate titles cannot produce a false match.
                    const hidden = item.heading.dataset.quereeHidden === item.sourceHref;
                    const previousLabel = item.heading.querySelector('.queree-unresolved');
                    const label = previousLabel?.dataset.reason === 'not_checked' ? null : previousLabel;
                    if ( hidden || label ) {
                        if ( label ) {
                            label.dataset.quereeRestored = 'true';
                            delete label.dataset.inspectionTabId;
                            delete label.dataset.inspectionTabGeneration;
                            label.onclick = label.onkeydown = openInspectionTab;
                            renderInspectionTabLink(label);
                        }
                        decision = { verdict: label ? 'unresolved' : 'uninspected', restored: true, hidden };
                        recorded.set(item.url, decision);
                    }
                }
                if ( inspect ) {
                    if ( inspecting.has(item.url) ) {
                        processed.delete(item.anchor);
                        rescan = true;
                    } else {
                        // Capture eligibility before a twin records a decision or a relay changes item.url.
                        if ( decision === undefined ) { item.publisherRecheckURL = item.url; }
                        freshItems.push(item);
                    }
                }
                apply(item, decision, pendingSelectors);
            }
            for ( const item of freshItems ) {
                item.batchId = batchId;
                item.inspectionSettingsGeneration = settingsGeneration;
                item.inspectionPoolState = mobileInspection;
                activeItems.set(item.id, item);
            }
            await addExclusionSelectors(pendingSelectors);
            if ( enabled === false || generation !== scanGeneration ) { return; }
            if ( freshItems.length === 0 ) { return; }
            const lookupOnly = restoreOnly;
            if ( !lookupOnly ) { startProgress(); }
            let decisions;
            let replyError = 'Background returned no decision';
            try {
                const request = {
                    what: 'inspectResults',
                    restoreOnly: lookupOnly,
                    batchId,
                    sourceURL,
                    items: freshItems.map(({ id, url, bravePage, sourceReasons, result_title, result_host, result_description }) => ({
                        id,
                        url,
                        ...(bravePage === undefined ? {} : { bravePage }),
                        sourceReasons,
                        result_title,
                        ...(result_host === undefined ? {} : { result_host }),
                        result_description,
                    })),
                };
                let attempts = 0;
                do {
                    attempts += 1;
                    decisions = await vAPI.messaging.send('queree', request);
                } while (
                    (decisions === undefined || decisions === null) && attempts < 2 &&
                    enabled && generation === scanGeneration
                );
            } catch (reason) {
                replyError = String(reason);
            }
            if ( enabled === false || generation !== scanGeneration ||
                searchIdentity(location.href, true) !== searchIdentity(sourceURL, true) ) { return; }
            pendingSelectors.length = 0;
            let refresh = false;
            const byId = new Map((Array.isArray(decisions) ? decisions : []).map(decision => [ decision.id, decision ]));
            // Settle direct twins and incomplete checks before a handoff can change a link.
            const first = Array.from(byId.values()).some(decision => decision.publisher_url !== undefined)
                ? decision => !decision?.publisher_url || decision.verdict !== 'candidate' ||
                    decision.inspection_error !== undefined || hiddenBySettings(decision)
                : hasMalware;
            freshItems.sort((a, b) => Number(first(byId.get(b.id))) - Number(first(byId.get(a.id))));
            for ( const item of freshItems ) {
                item.batchId = undefined;
                const previous = recorded.get(item.url);
                const local = byId.get(item.id);
                // A filter changed during this lookup. Its check still has to run.
                if ( lookupOnly && item.recheck ) {
                    processed.delete(item.anchor);
                    rescan = true;
                    continue;
                }
                if ( previous?.restored && !previous.recheck ) {
                    if ( (local?.restored || previous.hidden) && !hiddenBySettings(local) ) {
                        apply(item, previous, pendingSelectors);
                        continue;
                    }
                    if ( previous.hidden ) { refresh = true; }
                }
                const decision = local || (previous?.recheck !== true && previous) || {
                    id: item.id, verdict: 'unresolved',
                    reasons: [ { kind: 'inspection_reply_unavailable', detail: replyError } ],
                };
                refresh = rememberDecision(item, decision) || item.deferredLink || refresh;
                apply(item, recorded.get(item.url), pendingSelectors);
            }
            updateProgress();
            if ( refresh ) { await refreshCharacteristic(false); }
            else { await addExclusionSelectors(pendingSelectors); }
        } finally {
            if ( generation === scanGeneration ) {
                activeBatches.delete(batchId);
                for ( const item of freshItems ) { activeItems.delete(item.id); }
                running = activeBatches.size !== 0;
                if ( running === false ) { stopProgress(); }
                if ( freshItems.length !== 0 || running === false ) { holdStatusSummary(); }
                if ( rescan && running === false ) {
                    rescan = false;
                    scheduleScan();
                }
                maybeLoadMore();
            }
        }
    }

    function scheduleScan() {
        if ( enabled === false ) { return; }
        clearTimeout(scanTimer);
        scanTimer = setTimeout(( ) => {
            scanTimer = undefined;
            scan();
        }, 250);
    }

    function stop() {
        restoreOnly = false;
        excludedVisible = false;
        if ( enabled === false ) { return; }
        enabled = false;
        generation += 1;
        paginationCancel?.();
        clearTimeout(emptyTimer);
        clearTimeout(scanTimer);
        clearTimeout(summaryTimer);
        stopProgress();
        emptyTimer = undefined;
        scanTimer = undefined;
        summaryTimer = undefined;
        emptyStartedAt = undefined;
        emptyStored = false;
        observer?.disconnect();
        observer = undefined;
        changeStylesheets([], Array.from(appliedStylesheets));
        for ( const node of document.querySelectorAll('.queree-unresolved, .queree-characteristic, .queree-matched-by-title') ) {
            node.remove();
        }
        selectorReasons.clear();
        exclusionStylesheets.clear();
        for ( const [ relay, target ] of relayTargets ) {
            const decision = recorded.get(target.url.href);
            if ( hasMalware(decision) || (decision?.verdict === 'unresolved' && !decision.savedExclusion) ) {
                relayTargets.delete(relay);
            } else if ( decision ) {
                target.hidden = !canRestoreLink(target, decision);
            }
        }
        recorded.clear();
        activeItems.clear();
        activeBatches.clear();
        panel?.remove();
        style?.remove();
        panel = status = style = toggle = undefined;
        paginationButton = undefined;
        mobileQ = mobileHelp = undefined;
        backgroundSettingsCopied = false;
        processed = new WeakMap();
        running = false;
        rescan = false;
        hidingUnavailable = false;
    }

    function start() {
        if ( enabled ) { return; }
        enabled = true;
        generation += 1;
        const startGeneration = generation;
        const sourceURL = location.href;
        restoring = vAPI.messaging.send('queree', { what: 'takeRestoredInspectionDecisions', sourceURL })
            .then(decisions => {
                if ( enabled === false || generation !== startGeneration ||
                    searchIdentity(location.href, true) !== searchIdentity(sourceURL, true) ) { return; }
                for ( const decision of decisions || [] ) { recorded.set(decision.url, decision); }
            }).catch(() => {});
        observer = new MutationObserver(records => {
            if ( records.every(record => panel?.contains(record.target)) ) { return; }
            // Allow a redraw to settle, but never postpone a pending check beyond its deadline.
            if ( emptyTimer !== undefined && Date.now() + sourceSettleDelay < emptyStartedAt + unknownSourceDeadline ) {
                clearTimeout(emptyTimer);
                emptyTimer = undefined;
                scheduleEmptyResult();
            }
            scheduleScan();
        });
        observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: [ 'href' ],
        });
        scan();
    }

    function syncSearchMode() {
        if ( shuttingDown ) { return; }
        if ( settingEnabled && isSearchPage() && isGoogleImages() === false ) {
            start();
        } else {
            stop();
        }
    }

    // A disconnected Firefox port resolves outstanding requests without a reply.
    async function requestSnapshot(what) {
        for ( let attempt = 0; attempt < 2 && !shuttingDown; attempt++ ) {
            try {
                const reply = await vAPI.messaging.send('queree', { what });
                if ( reply !== undefined && reply !== null ) { return reply; }
            } catch {
            }
        }
    }

    async function refreshSettings() {
        const requestGeneration = ++settingsGeneration;
        const currentSettings = await requestSnapshot('getSettings');
        if ( shuttingDown || requestGeneration !== settingsGeneration || !currentSettings ) { return; }
        onMessage({ ...currentSettings, what: 'quereeSettingsChanged' });
    }

    function bindDebugGesture(heading) {
        let clicks = 0;
        let previous = -Infinity;
        heading.addEventListener('click', event => {
            if ( event.isTrusted !== true ) { return; }
            clicks = event.timeStamp - previous <= 3000 ? clicks + 1 : 1;
            previous = event.timeStamp;
            if ( clicks !== 5 ) { return; }
            clicks = 0;
            vAPI.messaging.send('queree', { what: 'toggleKeepUnresolvedTabs' });
        });
    }

    function onResultClick(event) {
        if ( paginationCancel === undefined || event.isTrusted !== true || event.defaultPrevented ||
            event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ) { return; }
        const anchor = event.target.closest?.('a[href]');
        if ( anchor === null || anchor === undefined || anchor.hasAttribute('download') ||
            anchor.closest(adapter.containerSelector) === null || resultURL(anchor) === undefined ) { return; }
        const target = (anchor.getAttribute('target') ??
            document.querySelector('base[target]')?.getAttribute('target') ?? '').toLowerCase();
        if ( target !== '' && target !== '_self' && target !== '_top' && target !== '_parent' ) { return; }
        const url = new URL(anchor.href);
        if ( url.origin === location.origin && url.pathname === location.pathname &&
            url.search === location.search ) { return; }
        // Cancelling the frame can let Firefox keep this page for Back. Do not
        // latch a pause: downloads or cancelled navigation can leave it alive.
        paginationCancel(true);
    }

    function onPageHide(event) {
        // Firefox fires visibilitychange after pagehide, while new frames cannot load.
        pageInHistory = event.isTrusted && event.persisted;
    }

    async function onPageShow(event) {
        if ( event.persisted !== true ) { return; }
        pageInHistory = false;
        // Cached pages can retain a port whose background reply was lost.
        vAPI.messaging.destroyPort();
        await refreshSettings();
        scheduleScan();
    }

    function acceptVerifiedPage({ url, html, next, baseURI }) {
        if ( !enabled || paginationRetry !== 'challenge' || url !== paginationNext ||
            nextResultURL(url, location.href) === null ) { return false; }
        if ( html === null ) {
            paginationRetry = true;
            renderPagination();
            return false;
        }
        if ( html ) {
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const base = doc.createElement('base');
            base.href = baseURI;
            doc.head.prepend(base);
            if ( !doc.querySelector(adapter.headingSelector) || appendResultPage(doc) === undefined ) { return false; }
        } else {
            paginationComplete = true;
        }
        paginationNext = next && nextResultURL(next, url);
        restoreOnly = false;
        paginationRetry = false;
        paginationAuto = true;
        renderPagination();
        scheduleScan();
        return true;
    }

    function onMessage(message) {
        if ( shuttingDown ) { return; }
        if ( message?.what === 'quereeVerifiedSearchPage' ) {
            return Promise.resolve(acceptVerifiedPage(message));
        }
        if ( message?.what === 'quereeMobileInspectionState' ) {
            setMobileInspection(message);
            return;
        }
        if ( message?.what === 'quereeInspectionProgress' ) {
            if ( running && activeBatches.has(message.batchId) &&
                searchIdentity(location.href, true) === sourceSearchIdentity ) {
                const decision = message.decision;
                const item = activeItems.get(decision?.id);
                if (
                    item?.batchId === message.batchId &&
                    /^(?:candidate|exclude|unresolved|uninspected)$/.test(decision.verdict)
                ) {
                    if ( rememberDecision(item, decision) ) {
                        refreshCharacteristic(false);
                        updateProgress();
                        maybeLoadMore();
                        return;
                    }
                    const pendingSelectors = [];
                    apply(item, recorded.get(item.url), pendingSelectors);
                    addExclusionSelectors(pendingSelectors).catch(( ) => { });
                }
                updateProgress();
                maybeLoadMore();
            }
            return;
        }
        if ( message?.what === 'quereeSettingsChanged' ) {
            if ( message.revision < settingsRevision ) { return; }
            settingsRevision = message.revision;
            settingsGeneration += 1;
            const wasEnabled = enabled;
            const nextCategories = JSON.stringify(message.personalCategories);
            const categoriesChanged = personalCategories !== undefined && nextCategories !== personalCategories;
            personalCategories = nextCategories;
            const nextSources = JSON.stringify(message.sourceControls);
            const sourcesChanged = sourceControls !== undefined && sourceControls !== nextSources;
            sourceControls = nextSources;
            simultaneousInspections = message.simultaneousInspections ?? simultaneousInspections;
            settingEnabled = message.enabled === true;
            keepUnresolvedTabs = message.keepUnresolvedTabs === true;
            inspectionTabGeneration = message.inspectionTabGeneration;
            renderInspectionDebugMode();
            if ( message.mobileInspection ) { setMobileInspection(message.mobileInspection); }
            const requireDomain = message.requireSingleDomain === true;
            const lenient = requireDomain && message.lenientSingleDomain === true;
            const changed = requireSingleDomain !== requireDomain || lenientSingleDomain !== lenient ||
                excludeAdvertisingSignals !== (message.excludeAdvertisingSignals !== false) ||
                excludeCrossSiteTracking !== (message.excludeCrossSiteTracking !== false) ||
                excludeShoppingSignals !== (message.excludeShoppingSignals !== false);
            requireSingleDomain = requireDomain;
            lenientSingleDomain = lenient;
            excludeAdvertisingSignals = message.excludeAdvertisingSignals !== false;
            excludeCrossSiteTracking = message.excludeCrossSiteTracking !== false;
            excludeShoppingSignals = message.excludeShoppingSignals !== false;
            if ( changed || categoriesChanged || sourcesChanged ) {
                paginationComplete = false;
            }
            const restart = categoriesChanged || sourcesChanged;
            if ( restart && wasEnabled ) { stop(); }
            syncSearchMode();
            if ( changed && !restart && wasEnabled && enabled ) {
                restoreOnly = false;
                refreshCharacteristic();
            }
            maybeLoadMore();
            return;
        }
        if ( message?.what === 'quereeSearchURLChanged' ) {
            const identity = searchIdentity(location.href, true);
            if ( identity === sourceSearchIdentity ) { return; }
            sourceSearchIdentity = identity;
            stop();
            relayTargets.clear();
            adapter = searchEngineAdapter(location.hostname, location.pathname);
            paginationSource = undefined;
            paginationNext = undefined;
            paginationTarget = 8;
            paginationAuto = true;
            paginationComplete = false;
            paginationRetry = false;
            document.documentElement.removeAttribute('data-queree-pagination');
            for ( const row of document.querySelectorAll('.queree-appended-result, .queree-appended-style') ) { row.remove(); }
            syncSearchMode();
        }
    }

    // A foreground verification tab supplies results to its opener instead of inspecting them twice.
    async function handBackVerificationPage(url) {
        const html = await new Promise(resolve => {
            let timer;
            const stop = () => {
                observer.disconnect();
                clearTimeout(timer);
            };
            const finish = value => {
                stop();
                resolve(value);
            };
            const check = () => {
                if ( searchIdentity(location.href, true) !== searchIdentity(url, true) ) { finish(); return; }
                if ( !hasResultAnchor() ) {
                    const status = emptySourceStatus();
                    if ( status === 'challenge' ) {
                        clearTimeout(timer);
                        timer = undefined;
                        return;
                    }
                    if ( status === 'no_results' ) { finish(''); return; }
                } else if ( isPartialBingPage(document, nextResultPage()) ) {
                    window.scrollTo(0, document.documentElement.scrollHeight);
                } else {
                    finish(document.documentElement.outerHTML);
                    return;
                }
                // Only time a recognizable results page. Verification itself is up to the reader.
                if ( document.querySelector(adapter.resultRoot) && timer === undefined ) {
                    timer = setTimeout(() => finish(null), 30000);
                }
            };
            const observer = new MutationObserver(check);
            observer.observe(document.documentElement, { childList: true, subtree: true });
            vAPI.shutdown.add(stop);
            check();
        });
        return html !== undefined && vAPI.messaging.send('queree', {
            what: 'verifiedSearchPage', html, next: html ? nextResultPage() : null,
            baseURI: document.baseURI,
        });
    }

    if ( verificationURL && await handBackVerificationPage(verificationURL) ) { return; }

    restoreOnly = restorePagination() === true || (globalThis.quereeStartup === true && hasResultAnchor());
    excludedVisible = restoreOnly && document.querySelector('#queree-results-control.queree-show-excluded') !== null;
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('click', onResultClick);
    document.addEventListener('visibilitychange', maybeLoadMore);
    browser.runtime.onMessage.addListener(onMessage);
    vAPI.shutdown.add(( ) => {
        shuttingDown = true;
        stop();
        window.removeEventListener('pageshow', onPageShow);
        window.removeEventListener('pagehide', onPageHide);
        window.removeEventListener('click', onResultClick);
        document.removeEventListener('visibilitychange', maybeLoadMore);
        browser.runtime.onMessage.removeListener(onMessage);
    });

    await refreshSettings();
})());
