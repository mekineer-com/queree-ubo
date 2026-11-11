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
        preparing = (async ( ) => {
            if ( await browser.extension.isAllowedIncognitoAccess() === false ) {
                return { ...state(), problem: 'private_permission_needed' };
            }
            const current = await refresh();
            if ( tabs.size >= limit() ) { return state(); }
            const target = current.find(tab => tab.incognito && tab.active) ||
                current.find(tab => tab.incognito);
            if ( target === undefined ) { return { ...state(), problem: 'private_tab_needed' }; }
            try {
                if ( target.active === false ) {
                    await browser.tabs.update(target.id, { active: true });
                }
                // Fennec resolves tabs.update before its visible browsing mode changes.
                await new Promise(resolve => setTimeout(resolve, 1000));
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
            } finally {
                if ( sourceId !== undefined ) {
                    const active = await browser.tabs.query({ active: true });
                    if ( active.some(tab => tab.id === target.id || tabs.has(tab.id)) ) {
                        await browser.tabs.update(sourceId, { active: true }).catch(( ) => {});
                    }
                }
                publish();
            }
            return tabs.size === 0 ? { ...state(), problem: 'private_tab_needed' } : state();
        })().finally(( ) => { preparing = undefined; });
        return preparing;
    }

    function initialize() {
        if ( initialized !== undefined ) { return initialized; }
        initialized = browser.runtime.getPlatformInfo().then(async ({ os }) => {
            android = os === 'android';
            if ( android === false ) { return; }
            const check = async id => {
                if ( enabled() === false || preparing !== undefined || tabs.size >= limit() ) { return; }
                const tab = await browser.tabs.get(id).catch(( ) => undefined);
                if ( tab?.incognito && tab.active && tabs.has(id) === false ) {
                    prepare().catch(( ) => {});
                }
            };
            browser.tabs.onActivated.addListener(({ tabId }) => { check(tabId); });
            browser.tabs.onUpdated.addListener((id, changes) => {
                if ( changes.status === 'complete' ) { check(id); }
            });
            browser.tabs.onRemoved.addListener(id => {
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

    async function checkBackgroundExecution(id) {
        if ( android === false || background === 'running' || tabs.has(id) === false ) { return; }
        try {
            const [probe] = await browser.tabs.executeScript(id, {
                code: `(${backgroundExecutionProbe.toString()})()`,
                runAt: 'document_end',
            });
            if ( tabs.has(id) === false || probe === undefined ) { return; }
            if ( probe.ran ) { background = 'running'; }
            else if ( probe.elapsed >= 7000 ) { background = 'paused'; }
            else if ( background !== 'paused' ) { background = 'checking'; }
            publish();
        } catch {
            // This is setup advice, not a new inspection failure condition.
        }
    }

    async function release(id) {
        let finish;
        const settled = new Promise(resolve => { finish = resolve; });
        const check = async tabId => {
            if ( tabId !== id ) { return; }
            const tab = await browser.tabs.get(id).catch(() => undefined);
            if ( tab?.url === idleURL && tab.status === 'complete' ) { finish(true); }
        };
        const removed = tabId => { if ( tabId === id ) { finish(false); } };
        const timer = setTimeout(() => finish(false), 5000);
        browser.tabs.onUpdated.addListener(check);
        browser.tabs.onRemoved.addListener(removed);
        try {
            await browser.tabs.update(id, { url: idleURL });
            await check(id);
            if ( await settled === false ) { throw new Error('Inspection tab did not become idle'); }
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
        } finally {
            clearTimeout(timer);
            browser.tabs.onUpdated.removeListener(check);
            browser.tabs.onRemoved.removeListener(removed);
        }
    }

    return {
        initialize, prepare, acquire, release, checkBackgroundExecution,
        async status() { await initialize(); if ( android ) { await refresh(); } return state(); },
        get android() { return android; },
        get size() { return tabs.size; },
        get available() { return Array.from(tabs.values()).filter(busy => busy === false).length; },
    };
}

function backgroundExecutionProbe() {
    if ( /^https?:$/.test(location.protocol) === false || document.hidden !== true ) { return; }
    let probe = globalThis.__quereeBackgroundExecution;
    if ( probe === undefined || (probe.finished && probe.ran === false) ) {
        probe = globalThis.__quereeBackgroundExecution = {
            started: Date.now(), ran: false, finished: false,
        };
        setTimeout(() => {
            probe.ran = document.hidden === true;
            probe.finished = true;
        }, 1000);
    }
    return { ran: probe.ran, elapsed: Date.now() - probe.started };
}
