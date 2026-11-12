/*******************************************************************************

    Quer.ee reusable Android inspection tabs
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

export function createMobileInspectionTabs({ browser, enabled, limit, changed }) {
    const idleURL = browser.runtime.getURL('queree-inspection.html');
    const tabs = new Map();
    let android = false;
    let initialized;
    let preparing;
    let published;
    let background = 'unchecked';
    let settingsReturn;

    function state() {
        const tabsReady = tabs.size !== 0;
        return { mobile: android, tabsReady, background,
            ready: tabsReady && background === 'running' };
    }

    function publish() {
        const current = JSON.stringify(state());
        if ( current === published ) { return; }
        published = current;
        changed(state());
    }

    async function refresh() {
        const current = await browser.tabs.query({});
        const privateIds = new Set(current.filter(tab => tab.incognito).map(tab => tab.id));
        for ( const id of tabs.keys() ) {
            if ( privateIds.has(id) === false ) { tabs.delete(id); }
        }
        for ( const tab of current ) {
            if ( tab.incognito && tab.url === idleURL && tabs.has(tab.id) === false ) {
                tabs.set(tab.id, false);
            }
        }
        if ( tabs.size === 0 ) { background = 'unchecked'; }
        publish();
        return current;
    }

    async function prepare(sourceId) {
        await initialize();
        if ( android === false || enabled() === false ) { return state(); }
        if ( preparing !== undefined ) { return preparing; }
        let source;
        preparing = (async ( ) => {
            if ( await browser.extension.isAllowedIncognitoAccess() === false ) {
                return { ...state(), problem: 'private_permission_needed' };
            }
            if ( sourceId !== undefined ) {
                source = await browser.tabs.get(sourceId);
                background = 'unchecked';
            }
            const current = await refresh();
            if ( tabs.size >= limit() && sourceId === undefined ) { return state(); }
            const target = current.find(tab => tab.incognito && tab.active) ||
                current.find(tab => tab.incognito);
            if ( target === undefined ) { return { ...state(), problem: 'private_tab_needed' }; }
            let probeId, probeTimer;
            const restoreSource = async () => {
                if ( sourceId === undefined ) { return; }
                const active = await browser.tabs.query({ active: true });
                if ( active.some(tab => tab.id === target.id || tabs.has(tab.id)) ) {
                    await browser.tabs.update(sourceId, { active: true }).catch(() => {});
                }
            };
            try {
                if ( tabs.size < limit() ) {
                    if ( target.active === false ) {
                        await browser.tabs.update(target.id, { active: true });
                    }
                    // Fennec resolves tabs.update before its visible browsing mode changes.
                    await new Promise(resolve => setTimeout(resolve, 1000));
                }
                while ( enabled() && tabs.size < limit() ) {
                    const active = await browser.tabs.query({ active: true });
                    if ( active.some(tab => tab.incognito) === false ) { break; }
                    // Never-displayed Android tabs have a zero-sized viewport, breaking scrolling.
                    // Initialize each blank tab visibly once; later inspections stay in the background.
                    const tab = await browser.tabs.create({ active: true, url: 'about:blank' });
                    // Android ignores windowId for creation; never load a result in a normal tab.
                    if ( tab.incognito !== true || enabled() === false ) {
                        await browser.tabs.remove(tab.id);
                        break;
                    }
                    tabs.set(tab.id, true);
                    await new Promise(resolve => setTimeout(resolve, 500));
                    await release(tab.id);
                }
                if ( enabled() && sourceId !== undefined ) {
                    probeId = acquire();
                    background = probeId === undefined ? 'waiting' : 'checking';
                    if ( probeId !== undefined ) {
                        // Reuse a private slot; a normal web document is needed, not an extension page.
                        await browser.tabs.update(probeId, { active: true });
                        await navigate(probeId, 'https://quer.ee/favicon.svg', 15000);
                        await new Promise(resolve => setTimeout(resolve, 500));
                        await restoreSource();
                        await new Promise(resolve => setTimeout(resolve, 1000));
                        const timer = browser.tabs.executeScript(probeId, {
                            code: 'new Promise(resolve => setTimeout(() => resolve(document.hidden), 1000))',
                            runAt: 'document_end',
                        }).then(result => result[0] === true, () => false);
                        const timeout = new Promise(resolve => {
                            probeTimer = setTimeout(() => resolve(false), 7000);
                        });
                        background = await Promise.race([ timer, timeout ]) ? 'running' : 'paused';
                    }
                }
            } finally {
                try {
                    await restoreSource();
                } finally {
                    clearTimeout(probeTimer);
                    if ( probeId !== undefined ) { await release(probeId); }
                }
                publish();
            }
            return tabs.size === 0 ? { ...state(), problem: 'private_tab_needed' } : state();
        })().finally(( ) => {
            preparing = undefined;
            if ( source !== undefined ) {
                settingsReturn = background === 'paused'
                    ? { id: source.id, url: source.url, visited: false } : undefined;
            }
            // A setup slot can be freed without a readiness change; wake waiting inspections.
            changed(state());
        });
        return preparing;
    }

    function initialize() {
        if ( initialized !== undefined ) { return initialized; }
        initialized = browser.runtime.getPlatformInfo().then(async ({ os }) => {
            android = os === 'android';
            if ( android === false ) { return; }
            const check = async id => {
                if ( enabled() === false || preparing !== undefined ||
                    (settingsReturn === undefined && tabs.size >= limit()) ) { return; }
                const tab = await browser.tabs.get(id).catch(( ) => undefined);
                // Ordinary tab switches must not repeat the check.
                if ( settingsReturn !== undefined ) {
                    if ( tab?.url?.startsWith('about:config') ||
                        tab?.url?.startsWith('chrome://geckoview/content/config.xhtml') ) {
                        settingsReturn.visited = true;
                    } else if ( settingsReturn.visited && tab?.active &&
                        id === settingsReturn.id && tab.url === settingsReturn.url ) {
                        settingsReturn = undefined;
                        return prepare(id).catch(() => {});
                    }
                }
                if ( tabs.size >= limit() ) { return; }
                if ( tab?.incognito && tab.active && tabs.has(id) === false ) {
                    prepare().catch(( ) => {});
                }
            };
            browser.tabs.onActivated.addListener(({ tabId }) => check(tabId));
            browser.tabs.onUpdated.addListener((id, changes) => {
                if ( changes.status === 'complete' ) { return check(id); }
            });
            browser.tabs.onRemoved.addListener(id => {
                if ( settingsReturn?.id === id ) { settingsReturn = undefined; }
                if ( tabs.delete(id) ) {
                    if ( tabs.size === 0 ) { background = 'unchecked'; }
                    publish();
                }
            });
            await refresh();
        });
        return initialized;
    }

    function acquire() {
        for ( const [ id, busy ] of tabs ) {
            if ( busy ) { continue; }
            tabs.set(id, true);
            return id;
        }
    }

    async function navigate(id, url, timeout = 5000) {
        let finish;
        const settled = new Promise(resolve => { finish = resolve; });
        const check = async tabId => {
            if ( tabId !== id ) { return; }
            const tab = await browser.tabs.get(id).catch(() => undefined);
            if ( tab?.url === url && tab.status === 'complete' ) { finish(true); }
        };
        const removed = tabId => { if ( tabId === id ) { finish(false); } };
        const timer = setTimeout(() => finish(false), timeout);
        browser.tabs.onUpdated.addListener(check);
        browser.tabs.onRemoved.addListener(removed);
        try {
            await browser.tabs.update(id, { url });
            await check(id);
            if ( await settled === false ) { throw new Error('Inspection tab did not finish navigation'); }
        } finally {
            clearTimeout(timer);
            browser.tabs.onUpdated.removeListener(check);
            browser.tabs.onRemoved.removeListener(removed);
        }
    }

    async function release(id, keepPage = false) {
        try {
            if ( keepPage === false ) { await navigate(id, idleURL); }
            if ( tabs.has(id) ) { tabs.set(id, false); }
            publish();
            return true;
        } catch {
            tabs.delete(id);
            try {
                await browser.tabs.remove(id);
            } catch {
                if ( (await browser.tabs.query({})).some(tab => tab.id === id) ) {
                    publish();
                    return false;
                }
            }
            publish();
            return true;
        }
    }

    return {
        initialize, prepare, acquire, release,
        async status() { await initialize(); if ( android ) { await refresh(); } return state(); },
        get android() { return android; },
        get size() { return tabs.size; },
        get available() { return Array.from(tabs.values()).filter(busy => busy === false).length; },
    };
}
