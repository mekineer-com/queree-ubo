/*******************************************************************************

    Quer.ee search results integration
    Copyright (C) 2026-present Marcos

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

*/

/* globals browser */

((async ( ) => {
    if ( typeof vAPI !== 'object' ) { return; }

    let processed = new WeakSet();
    let enabled = false;
    let generation = 0;
    let running = false;
    let rescan = false;
    let excludedVisible = false;
    let observer;
    let panel;
    let status;
    let style;
    let toggle;
    let scanTimer;
    let emptyTimer;
    let emptyStartedAt;
    let emptyStored = false;
    let activeBatchId;
    const sourceSettleDelay = 5000;
    const unknownSourceDeadline = 120000;
    const excluded = new Set();
    const unresolved = new Set();
    const recorded = new Map();

    function searchEngineAdapter(hostname) {
        if ( hostname === 'www.bing.com' ) {
            return {
                headingSelector: '#b_results > li.b_algo h2',
                panelRoot: '#b_content',
                resultAnchor: heading => heading.querySelector('a[href]'),
                resultContainer: anchor => anchor.closest('li.b_algo'),
                resultURL(url) {
                    if ( url.hostname !== 'www.bing.com' || url.pathname !== '/ck/a' ) {
                        return url;
                    }
                    const encoded = url.searchParams.get('u');
                    if ( encoded?.startsWith('a1') === false ) { return url; }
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
            return {
                headingSelector: 'h3',
                panelRoot: '#search',
                resultAnchor(heading) {
                    const anchor = heading.closest('a[href]');
                    if ( anchor?.closest('.MjjYud, [data-snhf]') === null ) { return; }
                    return anchor || undefined;
                },
                resultContainer: anchor =>
                    anchor.closest('.MjjYud, [data-snhf]') || anchor.parentElement,
                resultURL(url) {
                    if ( /(^|\.)google\./.test(url.hostname) === false ) { return url; }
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

    const adapter = searchEngineAdapter(location.hostname);
    if ( adapter === undefined ) { return; }

    function resultContainer(anchor) {
        return adapter.resultContainer(anchor);
    }

    function resultAnchor(heading) {
        return adapter.resultAnchor(heading) || undefined;
    }

    function ensurePanel() {
        if ( panel !== undefined ) { return; }
        panel = document.createElement('aside');
        panel.id = 'queree-results-control';
        panel.innerHTML = '<strong>Quer.ee</strong> <span></span> <button type="button">Show excluded</button>';
        status = panel.querySelector('span');
        toggle = panel.querySelector('button');
        toggle.addEventListener('click', ( ) => {
            pruneDetachedResults();
            excludedVisible = !excludedVisible;
            for ( const node of excluded ) {
                node.hidden = !excludedVisible;
            }
            toggle.textContent = excludedVisible ? 'Hide excluded' : 'Show excluded';
        });
        style = document.createElement('style');
        style.textContent = `
            #queree-results-control {
                background: #f4f0e5; border: 1px solid #8e7e54; color: #282417;
                font: 13px/1.4 sans-serif; margin: 8px 0; padding: 7px 10px;
                position: sticky; top: 0; z-index: 2147483647;
            }
            #queree-results-control strong { margin-right: 8px; }
            #queree-results-control button { margin-left: 8px; }
            .queree-unresolved { color: #8a4b00; font: 12px/1.3 sans-serif; }
        `;
        document.documentElement.append(style);
        (document.querySelector(adapter.panelRoot) || document.body).prepend(panel);
    }

    function pruneDetachedResults() {
        for ( const results of [ excluded, unresolved ] ) {
            for ( const node of results ) {
                if ( node.isConnected === false ) { results.delete(node); }
            }
        }
    }

    function updateStatus() {
        if ( status === undefined ) { return; }
        pruneDetachedResults();
        status.textContent = `${excluded.size} excluded, ${unresolved.size} unresolved`;
    }

    function collect() {
        const out = [];
        for ( const heading of document.querySelectorAll(adapter.headingSelector) ) {
            const anchor = resultAnchor(heading);
            if ( anchor === undefined ) { continue; }
            let url;
            try {
                url = new URL(anchor.href);
            } catch {
                processed.add(anchor);
                continue;
            }
            if ( /^https?:$/.test(url.protocol) === false ) { continue; }
            url = adapter.resultURL(url);
            if ( url === undefined ) { continue; }
            if ( /^https?:$/.test(url.protocol) === false ) { continue; }
            const item = {
                id: `${Date.now()}-${out.length}`,
                url: url.href,
                anchor,
                heading,
                sourceReasons: adapter.sourceReasons(url),
            };
            const previous = recorded.get(item.url);
            if ( previous !== undefined ) {
                processed.add(anchor);
                apply(item, previous);
                continue;
            }
            if ( processed.has(anchor) ) { continue; }
            processed.add(anchor);
            out.push(item);
        }
        return out;
    }

    function apply(item, decision) {
        const container = resultContainer(item.anchor);
        if ( decision.verdict === 'exclude' ) {
            excluded.add(container);
            container.hidden = !excludedVisible;
            return;
        }
        if ( decision.verdict !== 'unresolved' ) { return; }
        if ( unresolved.has(container) ) { return; }
        unresolved.add(container);
        const label = document.createElement('div');
        label.className = 'queree-unresolved';
        const reason = decision.reasons?.[0];
        label.dataset.reason = reason?.kind || 'unresolved';
        label.title = reason?.detail || '';
        label.textContent = 'Quer.ee could not inspect this result';
        item.heading.after(label);
    }

    function emptySourceStatus() {
        const text = `${document.title}\n${document.body?.textContent || ''}`;
        if (
            /\/(?:sorry|turing\/captcha)(?:\/|$)/.test(location.pathname) ||
            /(?:unusual traffic|verify you are human|not a robot|captcha)/i.test(text) ||
            document.querySelector(
                'form[action*="/sorry/"], iframe[src*="recaptcha"], #captcha-form'
            ) !== null
        ) {
            return 'challenge';
        }
        if ( adapter.noResults(text) ) {
            return 'no_results';
        }
        return 'unrecognized_markup';
    }

    function hasResultAnchor() {
        return Array.from(document.querySelectorAll(adapter.headingSelector)).some(heading =>
            resultAnchor(heading) !== undefined
        );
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
            ensurePanel();
            status.textContent = sourceStatus === 'challenge'
                ? 'Google blocked this automated search'
                : sourceStatus === 'no_results'
                    ? 'No Google results'
                    : 'Google results could not be read';
        }, Math.min(delay, Math.max(0, remaining)));
    }

    async function scan() {
        if ( enabled === false ) { return; }
        if ( running ) {
            rescan = true;
            return;
        }
        const items = collect();
        if ( items.length === 0 ) {
            updateStatus();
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
        const batchId = `${scanGeneration}-${Date.now()}`;
        activeBatchId = batchId;
        ensurePanel();
        status.textContent = `Inspecting 0 of ${items.length} results...`;
        const decisions = await vAPI.messaging.send('queree', {
            what: 'inspectResults',
            batchId,
            items: items.map(({ id, url, sourceReasons }) => ({
                id,
                url,
                sourceReasons,
            })),
        });
        if ( enabled === false || generation !== scanGeneration ) {
            running = false;
            return;
        }
        if ( Array.isArray(decisions) ) {
            const byId = new Map(decisions.map(decision => [ decision.id, decision ]));
            for ( const item of items ) {
                const decision = byId.get(item.id);
                if ( decision === undefined ) { continue; }
                recorded.set(item.url, decision);
                apply(item, decision);
            }
        }
        updateStatus();
        running = false;
        if ( rescan ) {
            rescan = false;
            scheduleScan();
        }
    }

    function scheduleScan() {
        clearTimeout(scanTimer);
        scanTimer = setTimeout(( ) => {
            scanTimer = undefined;
            scan();
        }, 250);
    }

    function stop() {
        if ( enabled === false ) { return; }
        enabled = false;
        generation += 1;
        clearTimeout(emptyTimer);
        clearTimeout(scanTimer);
        emptyTimer = undefined;
        scanTimer = undefined;
        emptyStartedAt = undefined;
        emptyStored = false;
        observer?.disconnect();
        observer = undefined;
        for ( const node of excluded ) { node.hidden = false; }
        for ( const node of document.querySelectorAll('.queree-unresolved') ) {
            node.remove();
        }
        excluded.clear();
        unresolved.clear();
        recorded.clear();
        activeBatchId = undefined;
        panel?.remove();
        style?.remove();
        panel = status = style = toggle = undefined;
        processed = new WeakSet();
        running = false;
        rescan = false;
        excludedVisible = false;
    }

    function start() {
        if ( enabled ) { return; }
        enabled = true;
        generation += 1;
        observer = new MutationObserver(( ) => {
            if ( emptyStored === false && recorded.size === 0 ) {
                clearTimeout(emptyTimer);
                emptyTimer = undefined;
            }
            scheduleScan();
        });
        observer.observe(document.documentElement, {
            childList: true,
            subtree: true,
        });
        scan();
    }

    browser.runtime.onMessage.addListener(message => {
        if ( message?.what === 'quereeInspectionProgress' ) {
            if ( running && message.batchId === activeBatchId ) {
                status.textContent =
                    `Inspecting ${message.completed} of ${message.total} results...`;
            }
            return;
        }
        if ( message?.what === 'quereeSettingsChanged' ) {
            if ( message.enabled ) {
                start();
            } else {
                stop();
            }
        }
    });

    const currentSettings = await vAPI.messaging.send('queree', {
        what: 'getSettings',
    });
    if ( currentSettings?.enabled === true ) { start(); }
})());
