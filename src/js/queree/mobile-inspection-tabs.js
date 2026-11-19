/*******************************************************************************

    Quer.ee reusable Android inspection tabs
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

export function createMobileInspectionTabs({
    browser, enabled, limit, changed, wake = () => {},
    takenOver = () => {}, beforeDiscover = () => {},
}) {
    const idleURL = browser.runtime.getURL('queree-inspection.html');
    const tabs = new Map();
    let android = false;
    let initialized, listenersRegistered = false, discovered = false;
    let preparing, checking, refilling, settingsReturn, pendingTopUp = false;
    let waitingForVisibility = false;
    let activeTabId, activationGeneration = 0, navigationGeneration = 0, revision = 0, published;
    let background = 'unchecked';
    let failureWrites = Promise.resolve();

    function recordFailure(reason, details = {}) {
        const failure = { time: Date.now(), reason, activeTabId: activeTabId ?? null,
            activationGeneration, poolSize: size(), available: available(),
            disposable: tabs.size - size(), background, ...details };
        // Diagnostic I/O must never delay or change tab setup, including on storage failure.
        failureWrites = failureWrites.then(async () => {
            const key = 'quereeMobileInspectionFailures';
            const saved = await browser.storage.local.get(key);
            const recent = Array.isArray(saved[key]) ? saved[key].slice(-19) : [];
            await browser.storage.local.set({ [key]: [ ...recent, failure ] });
        }).catch(() => {});
    }

    function errorDetails(reason) {
        return { name: String(reason?.name ?? '').slice(0, 80),
            message: String(reason?.message ?? reason).slice(0, 240) };
    }

    function state() {
        const tabsReady = size() !== 0;
        return { mobile: android, tabsReady, background,
            replenishing: preparing !== undefined || refilling !== undefined,
            ready: tabsReady && background === 'running', revision };
    }

    function publish() {
        const snapshot = state();
        delete snapshot.revision;
        const current = JSON.stringify(snapshot);
        if ( current === published ) { return; }
        published = current;
        revision += 1;
        changed(state());
    }

    async function refresh() {
        const queryGeneration = navigationGeneration;
        const knownTabs = new Map(tabs);
        const current = await browser.tabs.query({});
        // Entry identity changes on every loan/return, even idle -> busy -> idle.
        for ( const [ id, entry ] of knownTabs ) {
            if ( tabs.get(id) !== entry ) { continue; }
            const tab = current.find(tab => tab.id === id && tab.incognito);
            if ( tab === undefined || (entry.busy === false && tab.url !== idleURL) ) { tabs.delete(id); }
        }
        if ( queryGeneration === navigationGeneration ) {
            activeTabId = current.find(tab => tab.active)?.id;
            // Recover waiting pages once at startup, not after keep() or a user's Back.
            // Running inspection pages are not recovered after a background restart.
            if ( discovered === false ) {
                for ( const tab of current ) {
                    if ( tab.incognito && tab.url === idleURL && tabs.has(tab.id) === false ) {
                        tabs.set(tab.id, { busy: false });
                    }
                }
                discovered = true;
            }
        }
        publish();
        wake();
        return current;
    }

    async function refillVisible(id) {
        waitingForVisibility = true;
        const result = await bounded(browser.tabs.executeScript(id, {
            code: `(() => {
                const key = '__quereeRefillVisibility';
                globalThis[key]?.();
                if (document.hidden === false) { return true; }
                const cleanup = () => {
                    document.removeEventListener('visibilitychange', visible);
                    window.removeEventListener('pagehide', cleanup);
                    delete globalThis[key];
                };
                const visible = () => {
                    if (document.hidden) { return; }
                    cleanup();
                    browser.runtime.sendMessage({ what: 'quereeRefillVisible' }).catch(() => {});
                };
                globalThis[key] = cleanup;
                document.addEventListener('visibilitychange', visible);
                window.addEventListener('pagehide', cleanup, { once: true });
                return false;
            })()`,
            // Native executeScript otherwise waits for document_idle, even on a loading page.
            runAt: 'document_start',
        }), 7000).catch(() => []);
        if ( result[0] !== true ) { return false; }
        waitingForVisibility = false;
        return true;
    }

    async function prepare(sourceId, refillRun = false) {
        await initialize();
        if ( refillRun === false ) { waitingForVisibility = false; }
        if ( android === false || enabled() === false ) {
            if ( android ) { recordFailure('disabled', { phase: 'entry', refillRun }); }
            return state();
        }
        const checkBackground = sourceId !== undefined;
        if ( checkBackground && checking !== undefined ) { return checking; }
        if ( preparing !== undefined ) {
            if ( checkBackground === false && refillRun === false ) { return preparing; }
            await preparing.catch(() => {});
            return prepare(sourceId, refillRun);
        }
        let source, activeId, shownTabId, problem;
        const timing = {};
        const failed = (reason, details = {}) => recordFailure(reason, {
            sourceId: source?.id ?? sourceId ?? null, expectedActiveId: activeId ?? null,
            shownTabId: shownTabId ?? null, refillRun, checkBackground,
            timing: { ...timing }, ...details,
        });
        const stillActive = async (phase = 'setup') => {
            const generation = activationGeneration;
            const active = await browser.tabs.query({ active: true });
            const same = generation === activationGeneration && active.some(tab => tab.id === activeId);
            if ( same === false ) {
                failed(generation === activationGeneration ? 'focus_lost' : 'activation_changed', {
                    phase, queryGeneration: generation,
                    activeTabs: active.map(tab => ({ id: tab.id, incognito: tab.incognito })),
                });
            }
            return same;
        };
        const restoreSource = async () => {
            if ( source === undefined || activeId === source.id ) { return; }
            const generation = activationGeneration;
            const active = await browser.tabs.query({ active: true });
            if ( generation !== activationGeneration ) { return; }
            if ( active.length !== 0 ) {
                if ( active.some(tab => tab.id === activeId) === false ) { return; }
                if ( shownTabId === activeId && tabs.has(activeId) === false ) { return; }
            }
            await browser.tabs.update(source.id, { active: true }).catch(() => {});
            activeId = source.id;
        };
        const operation = (async () => {
            if ( await browser.extension.isAllowedIncognitoAccess() === false ) {
                problem = 'private_permission_needed';
                failed(problem);
                return;
            }
            const sourceGeneration = activationGeneration;
            const current = await refresh();
            source = sourceId === undefined ? current.find(tab => tab.active) :
                await browser.tabs.get(sourceId).catch(() => undefined);
            if ( source?.active !== true || (checkBackground && source.incognito) ) {
                problem = 'source_unavailable';
                failed(problem, { sourceActive: source?.active ?? null,
                    sourceIncognito: source?.incognito ?? null });
                return;
            }
            activeId = source.id;
            if ( checkBackground ) {
                const visible = await bounded(browser.tabs.executeScript(source.id, {
                    code: 'document.hidden === false',
                }), 7000).catch(() => []);
                if ( visible[0] !== true ) {
                    problem = 'source_unavailable';
                    failed('source_not_visible');
                    return;
                }
                settingsReturn = undefined;
            }
            if ( size() < limit() ) {
                if ( refillRun && await refillVisible(source.id) === false ) {
                    // The new active page may have arrived before the waiter was armed.
                    if ( sourceGeneration !== activationGeneration ) { pendingTopUp = true; }
                    return;
                }
                const target = current.find(tab => tab.incognito && tab.active) ||
                    current.find(tab => tab.incognito);
                if ( target === undefined ) {
                    problem = 'private_tab_needed';
                    failed('private_seed_missing');
                    return;
                }
                if ( await stillActive('seed') === false ) { problem = 'source_unavailable'; return; }
                if ( target.id !== activeId ) {
                    timing.switchRequestedAt = Date.now();
                    await browser.tabs.update(target.id, { active: true });
                    timing.switchResolvedAt = Date.now();
                    activeId = target.id;
                }
                // Fennec resolves tabs.update before its visible browsing mode changes.
                timing.waitStartedAt = Date.now();
                await delay(1000);
                timing.waitFinishedAt = Date.now();
                let attempts = limit();
                let creationEnabled;
                while ( (creationEnabled = enabled()) && size() < limit() && attempts-- > 0 && await stillActive('creation') ) {
                    // Briefly show each new blank tab to initialize Android's viewport.
                    timing.createRequestedAt = Date.now();
                    delete timing.createResolvedAt;
                    const tab = await browser.tabs.create({ active: true, url: 'about:blank' });
                    timing.createResolvedAt = Date.now();
                    if ( tab.active === false ) {
                        failed('created_tab_not_active', { tabId: tab.id,
                            createdIncognito: tab.incognito ?? null });
                    }
                    if ( tab.incognito !== true || enabled() === false ) {
                        failed(tab.incognito !== true ? 'created_tab_not_private' : 'disabled', {
                            phase: 'creation', tabId: tab.id, createdActive: tab.active ?? null,
                            createdIncognito: tab.incognito ?? null,
                        });
                        await browser.tabs.remove(tab.id);
                        break;
                    }
                    activeId = tab.id;
                    // A failed initialization must not schedule its own retry.
                    tabs.set(tab.id, { busy: true, initializing: true });
                    shownTabId = tab.id;
                    await delay(500);
                    if ( tabs.has(tab.id) === false ) {
                        failed('new_tab_lost', { tabId: tab.id, createdActive: tab.active ?? null });
                        break;
                    }
                    await release(tab.id);
                }
                if ( creationEnabled === false ) { failed('disabled', { phase: 'creation' }); }
                else if ( attempts < 0 ) { failed('attempts_exhausted'); }
            }
            await restoreSource();
            wake();
            if ( checkBackground && enabled() && size() !== 0 ) {
                if ( await stillActive() === false || activeId !== source.id ) {
                    problem = 'source_unavailable';
                    failed(problem, { phase: 'background_check_return' });
                    return;
                }
                // Diagnostics own a temporary tab, never an inspection slot or the refill lock.
                if ( preparing === operation ) { preparing = undefined; }
                runPendingTopUp();
                background = 'checking';
                publish();
                let probeId, probeTimer;
                try {
                    if ( await stillActive() === false ) { throw new Error('Source no longer active'); }
                    const probeTabs = await refresh();
                    const target = probeTabs.find(tab => tab.incognito && tab.active) ||
                        probeTabs.find(tab => tab.incognito);
                    if ( target === undefined ) { throw new Error('No private tab'); }
                    await browser.tabs.update(target.id, { active: true });
                    activeId = target.id;
                    await delay(1000);
                    if ( await stillActive() === false ) { throw new Error('Source no longer active'); }
                    const tab = await browser.tabs.create({ active: true, url: 'about:blank' });
                    if ( tab.incognito !== true || enabled() === false ) {
                        await browser.tabs.remove(tab.id);
                        throw new Error('Private probe unavailable');
                    }
                    probeId = tab.id;
                    tabs.set(probeId, { busy: true, disposable: true });
                    activeId = probeId;
                    shownTabId = probeId;
                    await navigate(probeId, 'https://quer.ee/favicon.svg', 15000);
                    await delay(500);
                    await restoreSource();
                    await delay(1000);
                    // Return as soon as the timer fires; only a suspended timer needs the deadline.
                    const timer = browser.tabs.executeScript(probeId, {
                        code: `new Promise(resolve => {
                            const check = window.__quereeBackgroundTimer = { hidden: document.hidden, fired: false };
                            const visible = () => { if (!document.hidden) check.hidden = false; };
                            document.addEventListener('visibilitychange', visible);
                            setTimeout(() => { check.fired = true;
                                document.removeEventListener('visibilitychange', visible);
                                resolve({ ...check, hidden: check.hidden && document.hidden }); }, 1000);
                        })`,
                        runAt: 'document_end',
                    });
                    const timeout = new Promise(resolve => {
                        probeTimer = setTimeout(resolve, 7000);
                    });
                    const completed = await Promise.race([ timer, timeout ]);
                    const result = completed ?? await bounded(browser.tabs.executeScript(probeId, {
                        code: '({ ...window.__quereeBackgroundTimer, hidden: window.__quereeBackgroundTimer.hidden && document.hidden })',
                        runAt: 'document_end',
                    }), 7000);
                    if ( result[0]?.hidden !== true || tabs.has(probeId) === false ) {
                        throw new Error('Probe visibility changed');
                    }
                    background = result[0].fired === true ? 'running' : 'paused';
                } catch (reason) {
                    background = 'unavailable';
                    problem = 'background_check_failed';
                    failed(problem, { error: errorDetails(reason) });
                } finally {
                    clearTimeout(probeTimer);
                    await restoreSource();
                    await release(probeId);
                }
            }
        })().catch(reason => {
            failed('setup_exception', { error: errorDetails(reason) });
            throw reason;
        }).finally(async () => {
            try {
                await restoreSource();
            } finally {
                if ( preparing === operation ) { preparing = undefined; }
                if ( checking === operation ) { checking = undefined; }
                if ( checkBackground && source !== undefined ) {
                    settingsReturn = background === 'paused' ? { id: source.id, visited: false } : undefined;
                }
                runPendingTopUp();
                publish();
                wake();
            }
        }).then(() => {
            if ( problem !== undefined ) { return { ...state(), problem }; }
            return size() === 0 ? { ...state(), problem: 'private_tab_needed' } : state();
        });
        preparing = operation;
        if ( checkBackground ) { checking = operation; }
        publish();
        return operation;
    }

    function initialize() {
        if ( initialized !== undefined ) { return initialized; }
        initialized = browser.runtime.getPlatformInfo().then(async ({ os }) => {
            android = os === 'android';
            if ( android === false ) { return; }
            if ( listenersRegistered === false ) {
                listenersRegistered = true;
                const setup = id => prepare(id).catch(reason => {
                    console.error('Quer.ee inspection tab setup failed', reason);
                });
                const check = async (id, activated = false) => {
                    if ( enabled() === false ) { return; }
                    const tab = await browser.tabs.get(id).catch(() => undefined);
                    if ( tab?.active !== true ) { return; }
                    if ( size() >= limit() ) { waitingForVisibility = false; }
                    if ( preparing !== undefined || checking !== undefined ) {
                        if ( waitingForVisibility ) { topUp(true); }
                        return;
                    }
                    if ( settingsReturn !== undefined ) {
                        if ( tab.url?.startsWith('about:config') ||
                            tab.url?.startsWith('chrome://geckoview/content/config.xhtml') ) {
                            settingsReturn.visited = true;
                        } else if ( settingsReturn.visited && id === settingsReturn.id ) {
                            settingsReturn = undefined;
                            return setup(id);
                        }
                    }
                    if ( waitingForVisibility ) { return topUp(true); }
                    if ( activated && size() === 0 && tab.incognito ) { return setup(); }
                };
                browser.runtime.onMessage.addListener((message, sender) => {
                    if ( message?.what !== 'quereeRefillVisible' || sender.frameId !== 0 ||
                        waitingForVisibility === false ) { return; }
                    // Keep the request if visibility changes before the current attempt settles.
                    topUp(true);
                });
                browser.tabs.onActivated.addListener(({ tabId }) => {
                    activeTabId = tabId;
                    activationGeneration += 1;
                    navigationGeneration += 1;
                    wake();
                    return check(tabId, true);
                });
                browser.tabs.onUpdated.addListener((id, changes) => {
                    if ( typeof changes.url === 'string' ) {
                        navigationGeneration += 1;
                        if ( tabs.get(id)?.busy === false && changes.url !== idleURL ) {
                            tabs.delete(id);
                            publish();
                            topUp(true);
                            wake();
                        }
                    }
                    if ( changes.status === 'complete' ) { return check(id); }
                });
                browser.tabs.onRemoved.addListener(id => {
                    navigationGeneration += 1;
                    if ( settingsReturn?.id === id ) { settingsReturn = undefined; }
                    const entry = tabs.get(id);
                    if ( tabs.delete(id) ) {
                        publish();
                        if ( entry.disposable !== true && entry.initializing !== true ) { topUp(true); }
                        wake();
                    }
                });
                browser.webNavigation.onCommitted.addListener(details => {
                    // Activation is observation. Only explicit address-bar/bookmark navigation
                    // is distinguishable here; links and redirects are ambiguous on Android.
                    if ( details.frameId !== 0 ||
                        [ 'typed', 'auto_bookmark', 'keyword' ].includes(details.transitionType) === false ) { return; }
                    const entry = tabs.get(details.tabId);
                    if ( entry === undefined ) { return; }
                    tabs.delete(details.tabId);
                    navigationGeneration += 1;
                    publish();
                    if ( entry.disposable !== true && entry.initializing !== true ) { topUp(true); }
                    takenOver(details.tabId);
                    wake();
                });
            }
            await beforeDiscover();
            await refresh();
        }).catch(reason => { initialized = undefined; throw reason; });
        initialized.then(() => topUp()).catch(() => {});
        return initialized;
    }

    function acquire() {
        for ( const [ id, entry ] of tabs ) {
            if ( entry.busy || entry.disposable || id === activeTabId ) { continue; }
            tabs.set(id, { busy: true });
            return id;
        }
    }

    function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

    async function bounded(promise, timeout) {
        let timer;
        try {
            return await Promise.race([ promise, new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Inspection tab operation timed out')), timeout);
            }) ]);
        } finally { clearTimeout(timer); }
    }

    async function navigate(id, url, timeout = 5000) {
        const entry = tabs.get(id);
        let finish, observed;
        const settled = new Promise(resolve => { finish = resolve; });
        const check = async tabId => {
            if ( tabId !== id ) { return; }
            const tab = await browser.tabs.get(id).catch(() => undefined);
            observed = { exists: tab !== undefined, status: tab?.status ?? null,
                active: tab?.active ?? null, incognito: tab?.incognito ?? null,
                targetMatched: tab?.url === url };
            if ( tabs.get(id) !== entry ) { finish(false); return; }
            if ( tab?.url === url && tab.status === 'complete' ) { finish(true); }
        };
        const removed = tabId => { if ( tabId === id ) { finish(false); } };
        browser.tabs.onUpdated.addListener(check);
        browser.tabs.onRemoved.addListener(removed);
        try {
            await bounded((async () => {
                await browser.tabs.update(id, { url });
                await check(id);
                if ( await settled === false ) { throw new Error('Inspection tab did not finish navigation'); }
            })(), timeout);
        } catch (reason) {
            if ( entry?.initializing === true ) {
                recordFailure('waiting_page_initialization_failed', { tabId: id,
                    observed: observed ?? null, owned: tabs.get(id) === entry,
                    timedOut: reason?.message === 'Inspection tab operation timed out',
                    error: errorDetails(reason) });
            }
            throw reason;
        } finally {
            browser.tabs.onUpdated.removeListener(check);
            browser.tabs.onRemoved.removeListener(removed);
        }
    }

    function refill() {
        const refill = (refilling || Promise.resolve()).then(async () => {
            await checking?.catch(() => {});
            return prepare(undefined, true);
        })
            .catch(reason => { console.error('Quer.ee inspection tab refill failed', reason); })
            .finally(() => {
                if ( refilling === refill ) { refilling = undefined; }
                runPendingTopUp();
                publish();
                wake();
            });
        refilling = refill;
        publish();
        wake();
        return refill;
    }

    function topUp(allowEmpty = false) {
        if ( size() >= limit() ) { waitingForVisibility = false; return; }
        if ( android === false || enabled() === false || (size() === 0 && allowEmpty === false) ) { return; }
        if ( preparing !== undefined || refilling !== undefined ) {
            pendingTopUp = true;
            return;
        }
        return refill();
    }

    function runPendingTopUp() {
        if ( pendingTopUp === false || preparing !== undefined || refilling !== undefined ) { return; }
        pendingTopUp = false;
        topUp(true);
    }

    function keep(id) {
        const entry = tabs.get(id);
        if ( entry === undefined || entry.disposable ) { return; }
        tabs.set(id, { busy: true, disposable: true });
        // Only a live replacement attempt counts as replenishing; failure needs a later trigger.
        return refill();
    }

    function adopt(id) {
        tabs.set(id, { busy: true, disposable: true });
    }

    function forget(id) {
        tabs.delete(id);
    }

    async function release(id) {
        const entry = tabs.get(id);
        if ( entry === undefined ) { return true; }
        if ( entry.disposable !== true ) {
            try {
                await navigate(id, idleURL);
                if ( tabs.get(id) === entry ) { tabs.set(id, { busy: false }); }
                wake();
                publish();
                return true;
            } catch {
                // Never close a tab relinquished during cleanup or a diagnostic.
                if ( tabs.get(id) !== entry ) { return true; }
            }
        }
        for ( let attempt = 0; attempt < 2; attempt++ ) {
            try {
                await browser.tabs.remove(id);
                tabs.delete(id);
                publish();
                wake();
                return true;
            } catch {
                if ( tabs.get(id) !== entry ) { return true; }
                const current = await browser.tabs.query({}).catch(() => undefined);
                if ( tabs.get(id) !== entry ) { return true; }
                if ( current?.some(tab => tab.id === id) === false ) {
                    tabs.delete(id);
                    publish();
                    wake();
                    return true;
                }
            }
        }
        tabs.delete(id);
        publish();
        wake();
        return false;
    }

    function size() {
        return Array.from(tabs.values()).filter(entry => entry.disposable !== true).length;
    }

    function available() {
        return Array.from(tabs).filter(([ id, entry ]) =>
            entry.disposable !== true && entry.busy === false && id !== activeTabId).length;
    }

    return {
        initialize, prepare, topUp, acquire, keep, adopt, forget, release,
        async status() { await initialize(); if ( android ) { await refresh(); } return state(); },
        // Restored cards and Back can show the waiting page outside the pool.
        async owns(id) {
            await initialize();
            return tabs.has(id);
        },
        get android() { return android; },
        get replenishing() { return state().replenishing; },
        get size() { return size(); },
        get available() { return available(); },
    };
}
