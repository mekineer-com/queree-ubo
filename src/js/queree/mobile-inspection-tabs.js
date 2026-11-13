/*******************************************************************************

    Quer.ee reusable Android inspection tabs
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

export function createMobileInspectionTabs({ browser, enabled, limit, changed }) {
    const idleURL = browser.runtime.getURL('queree-inspection.html');
    const tabs = new Map();
    const retained = new Set();
    let android = false;
    let initialized;
    let preparing;
    let checkingBackground = false;
    let waitingSource;
    let refillRequested = false;
    let published;
    let background = 'unchecked';
    let settingsReturn;
    let navigationGeneration = 0;

    function state() {
        const tabsReady = tabs.size !== 0;
        return { mobile: android, tabsReady, background,
            replenishing: preparing !== undefined || refillRequested,
            ready: tabsReady && background === 'running' };
    }

    function publish() {
        const current = JSON.stringify(state());
        if ( current === published ) { return; }
        published = current;
        changed(state());
    }

    async function refresh() {
        const queryGeneration = navigationGeneration;
        const knownTabs = new Map(tabs);
        const knownRetained = new Set(retained);
        const current = await browser.tabs.query({});
        const privateTabs = new Map(current.filter(tab => tab.incognito).map(tab => [ tab.id, tab ]));
        // A snapshot cannot retire tabs created or reassigned while its query was pending.
        for ( const [ id, busy ] of knownTabs ) {
            if ( tabs.get(id) !== busy ) { continue; }
            const tab = privateTabs.get(id);
            if ( tab === undefined || (busy === false && tab.url !== idleURL) ) { tabs.delete(id); }
        }
        for ( const id of knownRetained ) {
            if ( privateTabs.has(id) === false ) { retained.delete(id); }
        }
        for ( const tab of current ) {
            // Navigation/close events invalidate discovery from an older query.
            if ( queryGeneration === navigationGeneration && tab.incognito && tab.url === idleURL &&
                tabs.has(tab.id) === false && retained.has(tab.id) === false ) {
                tabs.set(tab.id, false);
            }
        }
        if ( tabs.size === 0 && retained.size === 0 && preparing === undefined && refillRequested === false ) {
            background = 'unchecked';
        }
        publish();
        return current;
    }

    async function prepare(sourceId, checkBackground = true) {
        await initialize();
        if ( android === false || enabled() === false ) { return state(); }
        if ( preparing !== undefined ) {
            if ( sourceId === undefined || checkBackground === false || checkingBackground ) { return preparing; }
            background = 'unchecked';
            publish();
            await preparing;
            const source = await browser.tabs.get(sourceId).catch(() => undefined);
            if ( source?.active !== true || source.incognito ) {
                return { ...state(), problem: 'source_unavailable' };
            }
            return prepare(sourceId, checkBackground);
        }
        let source;
        let filled = false;
        checkingBackground = checkBackground && sourceId !== undefined;
        preparing = (async ( ) => {
            if ( await browser.extension.isAllowedIncognitoAccess() === false ) {
                return { ...state(), problem: 'private_permission_needed' };
            }
            if ( sourceId !== undefined ) {
                source = await browser.tabs.get(sourceId);
                if ( checkBackground ) {
                    waitingSource = undefined;
                    background = 'unchecked';
                    publish();
                }
            }
            const current = await refresh();
            filled = tabs.size >= limit();
            if ( filled ) { refillRequested = false; }
            if ( filled && sourceId === undefined ) { return state(); }
            if ( checkBackground === false ) { source = current.find(tab => tab.active); }
            let probeId, probeTimer;
            let activeId;
            const activatePrivateTab = async () => {
                while ( enabled() ) {
                    const current = await refresh();
                    const target = current.find(tab => tab.incognito && tab.active) ||
                        current.find(tab => tab.incognito);
                    if ( target === undefined ) { return false; }
                    activeId = target.id;
                    try {
                        if ( target.active === false ) {
                            await browser.tabs.update(activeId, { active: true });
                        }
                    } catch (reason) {
                        if ( await browser.tabs.get(activeId).catch(() => undefined) !== undefined ) {
                            throw reason;
                        }
                        continue;
                    }
                    // Fennec resolves tabs.update before its visible browsing mode changes.
                    await new Promise(resolve => setTimeout(resolve, 1000));
                    if ( await browser.tabs.get(activeId).catch(() => undefined) !== undefined ) { return true; }
                }
                return false;
            };
            const restoreSource = async () => {
                if ( source === undefined ) { return; }
                const active = await browser.tabs.query({ active: true });
                if ( active.length === 0 || active.some(tab => tab.id === activeId) ) {
                    await browser.tabs.update(source.id, { active: true }).catch(() => {});
                }
            };
            try {
                if ( tabs.size < limit() ) {
                    if ( await activatePrivateTab() === false ) {
                        return { ...state(), problem: 'private_tab_needed' };
                    }
                }
                let attempts = limit();
                while ( enabled() && tabs.size < limit() && attempts > 0 ) {
                    const active = await browser.tabs.query({ active: true });
                    if ( active.some(tab => tab.id === activeId && tab.incognito) === false ) {
                        if ( await browser.tabs.get(activeId).catch(() => undefined) !== undefined ||
                            await activatePrivateTab() === false ) { break; }
                        continue;
                    }
                    // Never-displayed Android tabs have a zero-sized viewport, breaking scrolling.
                    // Initialize each blank tab visibly once; later inspections stay in the background.
                    attempts -= 1;
                    const tab = await browser.tabs.create({ active: true, url: 'about:blank' });
                    activeId = tab.id;
                    // Android ignores windowId for creation; never load a result in a normal tab.
                    if ( tab.incognito !== true || enabled() === false ) {
                        await browser.tabs.remove(tab.id);
                        break;
                    }
                    tabs.set(tab.id, true);
                    await new Promise(resolve => setTimeout(resolve, 500));
                    await release(tab.id);
                }
                filled = tabs.size >= limit();
                if ( filled ) { refillRequested = false; }
                if ( enabled() && checkBackground && sourceId !== undefined ) {
                    probeId = acquire();
                    background = probeId === undefined ? 'waiting' : 'checking';
                    if ( probeId === undefined ) { waitingSource = { id: source.id, url: source.url }; }
                    if ( probeId !== undefined ) {
                        // Reuse a private slot; a normal web document is needed, not an extension page.
                        await browser.tabs.update(probeId, { active: true });
                        activeId = probeId;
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
            if ( checkBackground && source !== undefined ) {
                settingsReturn = background === 'paused'
                    ? { id: source.id, url: source.url, visited: false } : undefined;
            }
            // A setup slot can be freed without a readiness change; wake waiting inspections.
            resumeBackgroundCheck();
            changed(state());
            // Retirements during the probe or source restoration can arrive after the fill loop.
            // Interrupted refills wait for private activation or Q instead of stealing focus again.
            if ( refillRequested && filled ) {
                if ( enabled() && tabs.size < limit() ) { return prepare(undefined, false); }
                refillRequested = false;
            }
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
                if ( tab?.incognito && tab.active && (refillRequested || tabs.has(id) === false) ) {
                    return prepare(undefined, refillRequested === false && retained.size === 0).catch(reason => {
                        console.error('Quer.ee inspection tab refill failed', reason);
                    });
                }
            };
            browser.tabs.onActivated.addListener(({ tabId }) => check(tabId));
            browser.tabs.onUpdated.addListener((id, changes) => {
                if ( typeof changes.url === 'string' ) { navigationGeneration += 1; }
                if ( tabs.get(id) === false && typeof changes.url === 'string' && changes.url !== idleURL ) {
                    tabs.delete(id);
                    publish();
                    return;
                }
                if ( changes.status === 'complete' ) { return check(id); }
            });
            browser.tabs.onRemoved.addListener(id => {
                navigationGeneration += 1;
                if ( settingsReturn?.id === id ) { settingsReturn = undefined; }
                retained.delete(id);
                if ( tabs.delete(id) ) {
                    if ( tabs.size === 0 && retained.size === 0 && preparing === undefined && refillRequested === false ) {
                        background = 'unchecked';
                    }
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

    function keep(id) {
        if ( tabs.delete(id) === false ) { return; }
        const pending = refillRequested;
        retained.add(id);
        refillRequested = true;
        publish();
        if ( pending && preparing === undefined ) { return; }
        return prepare(undefined, false).catch(reason => {
            console.error('Quer.ee inspection tab refill failed', reason);
        });
    }

    async function release(id) {
        if ( retained.has(id) === false ) {
            try {
                await navigate(id, idleURL);
                if ( tabs.has(id) ) { tabs.set(id, false); }
                resumeBackgroundCheck();
                publish();
                return true;
            } catch {
                tabs.delete(id);
            }
        }
        for ( let attempt = 0; attempt < 2; attempt++ ) {
            try {
                await browser.tabs.remove(id);
                break;
            } catch {
                const current = await browser.tabs.query({}).catch(() => undefined);
                if ( current?.some(tab => tab.id === id) === false ) { break; }
                if ( attempt === 0 ) { continue; }
                publish();
                return false;
            }
        }
        retained.delete(id);
        publish();
        return true;
    }

    function resumeBackgroundCheck() {
        if ( waitingSource === undefined || preparing !== undefined ||
            Array.from(tabs.values()).includes(false) === false ) { return; }
        const source = waitingSource;
        waitingSource = undefined;
        browser.tabs.get(source.id).catch(() => undefined).then(tab => {
            if ( tab?.active && tab.url === source.url ) { return prepare(source.id); }
        }).catch(reason => {
            console.error('Quer.ee background check failed', reason);
        });
    }

    return {
        initialize, prepare, acquire, keep, release,
        async status() { await initialize(); if ( android ) { await refresh(); } return state(); },
        get android() { return android; },
        get replenishing() { return preparing !== undefined || refillRequested; },
        get size() { return tabs.size; },
        get available() { return Array.from(tabs.values()).filter(busy => busy === false).length; },
    };
}
