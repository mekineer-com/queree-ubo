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
    const relinquished = new Set();
    let android = false;
    let initialized, listenersRegistered = false, discovered = false, bootstrapped = false;
    let configuredLimit;
    let preparing, checking, refilling, settingsReturn, pendingTopUp = 0;
    let waitingForVisibility = 0;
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
        const count = size();
        const tabsReady = count !== 0;
        return { mobile: android, tabsReady, background, needsRefill: tabsReady && count < limit(),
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
        if ( queryGeneration === navigationGeneration ) {
            // Entry identity changes on every loan/return, even idle -> busy -> idle.
            for ( const [ id, entry ] of knownTabs ) {
                if ( tabs.get(id) !== entry ) { continue; }
                const tab = current.find(tab => tab.id === id && tab.incognito);
                if ( tab === undefined ) {
                    tabs.delete(id);
                } else if ( entry.busy === false && tab.url !== idleURL ) {
                    forget(id);
                }
            }
            activeTabId = current.find(tab => tab.active)?.id;
            // Restore only waiting pages, not known evidence or pages the user took over.
            let room = limit() - size();
            for ( const tab of current ) {
                if ( room <= 0 ) { break; }
                if ( tab.incognito && tab.url === idleURL &&
                    tabs.has(tab.id) === false && relinquished.has(tab.id) === false ) {
                    tabs.set(tab.id, { busy: false });
                    bootstrapped = true;
                    room -= 1;
                }
            }
        }
        publish();
        wake();
        return current;
    }

    async function refillVisible(id, target) {
        waitingForVisibility = target;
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
        waitingForVisibility = 0;
        return true;
    }

    async function prepare(sourceId, refillRequested = true, refillTarget) {
        await initialize();
        const refillRun = refillTarget !== undefined;
        const capacity = () => Math.min(refillTarget ?? Infinity, limit());
        if ( refillRequested && refillRun === false ) { waitingForVisibility = 0; }
        if ( android === false || enabled() === false ) {
            if ( android ) { recordFailure('disabled', { phase: 'entry', refillRun }); }
            return state();
        }
        const checkBackground = sourceId !== undefined;
        if ( checkBackground && checking !== undefined ) {
            if ( checking.refillRequested || refillRequested === false || size() >= limit() ) {
                return checking.operation;
            }
            await checking.operation.catch(() => {});
            return prepare(sourceId, refillRequested, refillTarget);
        }
        if ( preparing !== undefined ) {
            if ( checkBackground === false && refillRun === false ) { return preparing; }
            await preparing.catch(() => {});
            return prepare(sourceId, refillRequested, refillTarget);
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
        const selectPrivateSeed = async current => {
            while ( true ) {
                const target = current.find(tab => tab.incognito && tab.active) ||
                    current.find(tab => tab.incognito);
                if ( target === undefined ) { return 'private_tab_needed'; }
                if ( await stillActive('seed') === false ) { return 'source_unavailable'; }
                if ( target.id === activeId ) { return; }
                timing.switchRequestedAt = Date.now();
                delete timing.switchResolvedAt;
                try {
                    await browser.tabs.update(target.id, { active: true });
                } catch (reason) {
                    current = await refresh();
                    if ( current.some(tab => tab.id === target.id) ) { throw reason; }
                    continue;
                }
                timing.switchResolvedAt = Date.now();
                activeId = target.id;
                return;
            }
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
            if ( refillRequested && size() < capacity() ) {
                if ( refillRun && await refillVisible(source.id, refillTarget) === false ) {
                    // The new active page may have arrived before the waiter was armed.
                    if ( sourceGeneration !== activationGeneration ) {
                        pendingTopUp = Math.max(pendingTopUp, refillTarget);
                    }
                    return;
                }
                problem = await selectPrivateSeed(current);
                if ( problem !== undefined ) {
                    if ( problem === 'private_tab_needed' ) {
                        if ( checkBackground && size() === 0 ) { bootstrapped = false; }
                        failed('private_seed_missing');
                    }
                    return;
                }
                // Fennec resolves tabs.update before its visible browsing mode changes.
                timing.waitStartedAt = Date.now();
                await delay(1000);
                timing.waitFinishedAt = Date.now();
                let attempts = limit();
                let creationEnabled;
                while ( (creationEnabled = enabled()) && size() < capacity() && attempts-- > 0 && await stillActive('creation') ) {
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
                    bootstrapped = true;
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
                    const seedProblem = await selectPrivateSeed(await refresh());
                    if ( seedProblem !== undefined ) { throw new Error(seedProblem); }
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
                if ( checking?.operation === operation ) { checking = undefined; }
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
        if ( checkBackground ) { checking = { operation, refillRequested }; }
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
                    if ( discovered === false || enabled() === false ) { return; }
                    const tab = await browser.tabs.get(id).catch(() => undefined);
                    if ( tab?.active !== true ) { return; }
                    if ( activated && tab.incognito &&
                        (bootstrapped === false || (tab.url === idleURL && tabs.has(id) === false)) ) {
                        await refresh();
                        if ( activeTabId !== id ) { return; }
                    }
                    if ( size() >= Math.min(waitingForVisibility, limit()) ) { waitingForVisibility = 0; }
                    if ( preparing !== undefined || checking !== undefined ) {
                        if ( waitingForVisibility ) { requestTopUp(waitingForVisibility); }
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
                    if ( waitingForVisibility ) { return requestTopUp(waitingForVisibility); }
                    if ( activated && bootstrapped === false && tab.incognito && tab.url !== idleURL ) {
                        return setup();
                    }
                };
                browser.runtime.onMessage.addListener((message, sender) => {
                    if ( message?.what !== 'quereeRefillVisible' || sender.frameId !== 0 ||
                        waitingForVisibility === 0 ) { return; }
                    // Keep the request if visibility changes before the current attempt settles.
                    requestTopUp(waitingForVisibility);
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
                            forget(id);
                            publish();
                            wake();
                        } else if ( discovered && changes.url === idleURL &&
                            tabs.has(id) === false && relinquished.has(id) === false ) {
                            return refresh().then(() => check(id));
                        }
                    }
                    if ( changes.status === 'complete' ) { return check(id); }
                });
                browser.tabs.onRemoved.addListener(id => {
                    navigationGeneration += 1;
                    relinquished.delete(id);
                    if ( settingsReturn?.id === id ) { settingsReturn = undefined; }
                    if ( tabs.delete(id) ) {
                        publish();
                        wake();
                    }
                });
                browser.webNavigation.onCommitted.addListener(details => {
                    // Activation is observation. Only explicit address-bar/bookmark navigation
                    // is distinguishable here; links and redirects are ambiguous on Android.
                    if ( details.frameId !== 0 ||
                        [ 'typed', 'auto_bookmark', 'keyword' ].includes(details.transitionType) === false ) { return; }
                    if ( tabs.has(details.tabId) === false ) { return; }
                    forget(details.tabId);
                    navigationGeneration += 1;
                    publish();
                    takenOver(details.tabId);
                    wake();
                });
            }
            await beforeDiscover();
            await refresh();
            configuredLimit = limit();
            discovered = true;
        }).catch(reason => { initialized = undefined; throw reason; });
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

    function refill(target) {
        target = Math.max(target, refilling?.target ?? 0, waitingForVisibility);
        const operation = { target };
        operation.done = (refilling?.done || Promise.resolve()).then(async () => {
            await checking?.operation.catch(() => {});
            return prepare(undefined, true, target);
        })
            .catch(reason => { console.error('Quer.ee inspection tab refill failed', reason); })
            .finally(() => {
                if ( refilling === operation ) { refilling = undefined; }
                runPendingTopUp();
                publish();
                wake();
            });
        refilling = operation;
        publish();
        wake();
        return operation.done;
    }

    function topUp() {
        if ( android === false ) { return; }
        const target = limit();
        const increased = target > configuredLimit;
        configuredLimit = target;
        // A limit decrease can change Q without creating or closing any tabs.
        publish();
        if ( increased && size() !== 0 ) { return requestTopUp(target); }
    }

    function requestTopUp(target) {
        if ( size() >= Math.min(waitingForVisibility, limit()) ) { waitingForVisibility = 0; }
        if ( size() >= Math.min(target, limit()) || android === false || enabled() === false ) { return; }
        if ( preparing !== undefined || refilling !== undefined ) {
            pendingTopUp = Math.max(pendingTopUp, target);
            return;
        }
        return refill(target);
    }

    function runPendingTopUp() {
        if ( pendingTopUp === 0 || preparing !== undefined || refilling !== undefined ) { return; }
        const target = pendingTopUp;
        pendingTopUp = 0;
        requestTopUp(target);
    }

    function keep(id) {
        const entry = tabs.get(id);
        if ( entry === undefined || entry.disposable ) { return; }
        const target = size();
        adopt(id);
        // Replace the retained slot, not capacity that was already missing.
        return refill(target);
    }

    function adopt(id) {
        tabs.set(id, { busy: true, disposable: true });
        relinquished.add(id);
        bootstrapped = true;
    }

    function forget(id) {
        if ( tabs.delete(id) ) { relinquished.add(id); }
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
        forget(id);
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
        get android() { return android; },
        get replenishing() { return state().replenishing; },
        get size() { return size(); },
        get available() { return available(); },
    };
}
