/*******************************************************************************

    Quer.ee reusable Android inspection tabs
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

export function createMobileInspectionTabs({
    browser, enabled, limit, changed, wake = () => {},
    beforeDiscover = () => {},
}) {
    const idleURL = browser.runtime.getURL('queree-inspection.html');
    const tabs = new Map();
    const relinquished = new Set();
    let android = false;
    let backgroundSettingsURL;
    let initialized, listenersRegistered = false, discovered = false, bootstrapped = false;
    let configuredLimit;
    let preparing, checking, refilling, visibilityWait;
    let pendingTopUp = 0, replacements = 0;
    let creating = false;
    let activeTabId, activationGeneration = 0, navigationGeneration = 0, revision = 0, published;
    let explicitNavigationGeneration = 0;
    let background = 'unchecked';
    const backgroundKey = 'quereeMobileInspectionBackground';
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
        return { mobile: android, tabsReady, background, backgroundSettingsURL, needsRefill: tabsReady && count < limit(),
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
                const tab = current.find(tab => tab.id === id);
                if ( tab === undefined ) {
                    // A partial Android query does not end a loan or release evidence.
                    if ( entry.busy === false ) { tabs.delete(id); }
                } else if ( !tab.incognito ) {
                    tabs.delete(id);
                } else if ( entry.busy === false && !entry.resetUnconfirmed && tab.url !== idleURL ) {
                    forget(id);
                }
            }
            activeTabId = current.find(tab => tab.active)?.id;
            // Restore only waiting pages, not known evidence or pages the user took over.
            // Discovery cannot claim the slot already promised to an in-flight create.
            let room = limit() - size() - Number(creating);
            for ( const tab of current ) {
                if ( room <= 0 ) { break; }
                if ( tab.incognito && tab.url === idleURL &&
                    tabs.has(tab.id) === false && relinquished.has(tab.id) === false ) {
                    tabs.set(tab.id, { busy: false });
                    suppliedSlot();
                    bootstrapped = true;
                    room -= 1;
                }
            }
        }
        if ( visibilityWait && needsRefill(visibilityWait.target) === false ) { visibilityWait = undefined; }
        publish();
        wake();
        return current;
    }

    async function refillVisible(id, target, modeRetry, onlyVisibility = false) {
        const wait = visibilityWait = { id, target, modeRetry, onlyVisibility };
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
        if ( visibilityWait === wait && result[0] === true ) {
            visibilityWait = undefined;
        }
        return result[0] === true;
    }

    async function createBlank() {
        const generation = explicitNavigationGeneration;
        const tab = await browser.tabs.create({ active: true, url: 'about:blank' });
        return { tab, generation };
    }

    function isOwnedBlank({ tab, generation }, current, allowMissingURL = false) {
        // Before create replies we don't know the ID, so an explicit navigation makes ownership uncertain.
        return generation === explicitNavigationGeneration && !relinquished.has(tab.id) && !tabs.has(tab.id) &&
            current?.id === tab.id && (current.url === 'about:blank' || (allowMissingURL && !current.url)) &&
            (!current.pendingUrl || current.pendingUrl === 'about:blank');
    }

    async function removeBlank(blank, inactiveOnly = false) {
        const { id } = blank.tab;
        let error;
        for ( let attempt = 0; attempt < 2 && isOwnedBlank(blank, blank.tab, true); attempt++ ) {
            const generation = navigationGeneration;
            const current = await browser.tabs.get(id).catch(() => undefined);
            if ( generation !== navigationGeneration ) { continue; }
            if ( !isOwnedBlank(blank, current) ||
                (inactiveOnly && current.active !== false) ) { break; }
            try {
                await browser.tabs.remove(id);
                return;
            } catch (reason) { error = reason; }
        }
        if ( error !== undefined ) { throw error; }
    }

    async function prepare(sourceId, refillTarget, modeRetry = false) {
        await initialize();
        const checkBackground = sourceId !== undefined;
        const refillRun = refillTarget !== undefined;
        if ( android === false || enabled() === false ) {
            if ( android ) { recordFailure('disabled', { phase: 'entry', refillRun }); }
            return state();
        }
        if ( checkBackground && checking !== undefined ) { return checking; }
        if ( preparing !== undefined ) {
            if ( checkBackground === false && refillRun === false ) { return preparing; }
            await preparing.catch(() => {});
            return prepare(sourceId, refillTarget, modeRetry);
        }
        let source, activeId, shownTabId, problem;
        const timing = {};
        const failed = (reason, details = {}) => recordFailure(reason, {
            sourceId: source?.id ?? sourceId ?? null, expectedActiveId: activeId ?? null,
            shownTabId: shownTabId ?? null, refillRun, checkBackground,
            timing: { ...timing }, ...details,
        });
        const verifyCreatedFocus = tab => {
            if ( tab.active !== false ) { return tab; }
            failed('created_tab_not_active', { tabId: tab.id, createdIncognito: tab.incognito ?? null });
            return browser.tabs.get(tab.id).catch(() => undefined);
        };
        const shownBlank = (blank, current) =>
            isOwnedBlank(blank, current, blank.tab.active === true) &&
            current.active === true && current.incognito === true;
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
            try {
                const generation = activationGeneration;
                const active = await browser.tabs.query({ active: true });
                if ( generation !== activationGeneration ) { return; }
                if ( shownTabId === activeId && (tabs.has(activeId) === false || active.length === 0) ) { return; }
                if ( active.length !== 0 && active.some(tab => tab.id === activeId) === false ) { return; }
                await browser.tabs.update(source.id, { active: true });
                activeId = source.id;
            } catch (reason) {
                failed('source_restore_failed', { error: errorDetails(reason) });
                return false;
            }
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
                if ( refillRun && needsRefill(refillTarget) ) {
                    visibilityWait = { target: refillTarget, modeRetry, woken: sourceGeneration !== activationGeneration };
                }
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
            }
            const deferredTarget = refillTarget ?? visibilityWait?.target;
            const hadRoom = needsRefill(refillTarget);
            if ( refillRun === false || hadRoom === false ) { visibilityWait = undefined; }
            let wrongMode = false;
            if ( hadRoom ) {
                if ( refillRun && await refillVisible(source.id, refillTarget, modeRetry) === false ) {
                    // The new active page may have arrived before the waiter was armed.
                    if ( visibilityWait && sourceGeneration !== activationGeneration ) { visibilityWait.woken = true; }
                    return;
                }
                if ( needsRefill(refillTarget) === false ) { return; }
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
                while ( (creationEnabled = enabled()) && needsRefill(refillTarget) && attempts-- > 0 && await stillActive('creation') ) {
                    if ( needsRefill(refillTarget) === false ) { break; }
                    // Briefly show each new blank tab to initialize Android's viewport.
                    timing.createRequestedAt = Date.now();
                    delete timing.createResolvedAt;
                    let blank, live;
                    creating = true;
                    try {
                        blank = await createBlank();
                        timing.createResolvedAt = Date.now();
                        live = await verifyCreatedFocus(blank.tab);
                    } finally {
                        creating = false;
                    }
                    const { tab } = blank;
                    if ( tab.incognito !== true || enabled() === false ) {
                        wrongMode = tab.incognito !== true;
                        failed(tab.incognito !== true ? 'created_tab_not_private' : 'disabled', {
                            phase: 'creation', tabId: tab.id, createdActive: tab.active ?? null,
                            createdIncognito: tab.incognito ?? null,
                        });
                        await removeBlank(blank);
                        break;
                    }
                    if ( !shownBlank(blank, live) ) {
                        if ( live?.active === false ) { await removeBlank(blank, true); }
                        problem = 'source_unavailable';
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
                    await release(tab.id, restoreSource);
                    // A failed initialization may have already returned us to the search.
                    if ( activeId === source.id || tabs.has(tab.id) === false ) { break; }
                }
                if ( creationEnabled === false ) { failed('disabled', { phase: 'creation' }); }
                else if ( attempts < 0 ) { failed('attempts_exhausted'); }
            }
            const probeFromNewTab = checkBackground && !wrongMode &&
                activeId === shownTabId && tabs.has(activeId);
            if ( !probeFromNewTab && await restoreSource() === false ) {
                problem = 'source_unavailable';
                return;
            }
            if ( problem !== undefined ) { return; }
            if ( wrongMode && modeRetry === false && enabled() && deferredTarget !== undefined &&
                activeId === source.id && needsRefill(deferredTarget) ) {
                const visible = await refillVisible(source.id, deferredTarget, true, true);
                if ( checkBackground && visible === false ) {
                    problem = 'source_unavailable';
                    return;
                }
            }
            wake();
            if ( checkBackground && enabled() && size() !== 0 ) {
                if ( await stillActive() === false || (!probeFromNewTab && activeId !== source.id) ) {
                    problem = 'source_unavailable';
                    failed(problem, { phase: 'background_check_return' });
                    return;
                }
                // Diagnostics own a temporary tab, never an inspection slot or the refill lock.
                if ( preparing === operation ) { preparing = undefined; }
                runPendingRefills();
                background = 'checking';
                publish();
                let probeId, probeTimer;
                try {
                    if ( await stillActive() === false ) { throw new Error('Source no longer active'); }
                    if ( !probeFromNewTab ) {
                        const seedProblem = await selectPrivateSeed(await refresh());
                        if ( seedProblem !== undefined ) { throw new Error(seedProblem); }
                        await delay(1000);
                    }
                    if ( await stillActive() === false ) { throw new Error('Source no longer active'); }
                    const blank = await createBlank();
                    const { tab } = blank;
                    const live = await verifyCreatedFocus(tab);
                    if ( tab.incognito !== true || enabled() === false ) {
                        await removeBlank(blank);
                        throw new Error('Private probe unavailable');
                    }
                    if ( !shownBlank(blank, live) ) {
                        if ( live?.active === false ) { await removeBlank(blank, true); }
                        throw new Error('Private probe was not shown');
                    }
                    probeId = tab.id;
                    tabs.set(probeId, { busy: true, disposable: true });
                    activeId = probeId;
                    shownTabId = probeId;
                    await navigate(probeId, 'https://quer.ee/favicon.svg', 15000);
                    await delay(500);
                    if ( await restoreSource() === false ) { throw new Error('Source could not be restored'); }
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
                    const sample = result?.[0];
                    if ( sample?.hidden !== true || tabs.has(probeId) === false ) {
                        throw new Error('Probe visibility changed');
                    }
                    if ( typeof sample.fired !== 'boolean' ) {
                        throw new Error('Probe did not report a timer result');
                    }
                    background = sample.fired ? 'running' : 'paused';
                    try {
                        await bounded(browser.storage.local.set({ [backgroundKey]: background }), 5000);
                    } catch {
                        // A storage failure does not invalidate the measured result in this session.
                    }
                } catch (reason) {
                    background = 'unavailable';
                    problem = 'background_check_failed';
                    failed(problem, { error: errorDetails(reason) });
                } finally {
                    clearTimeout(probeTimer);
                    await release(probeId, restoreSource);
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
                runPendingRefills();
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
            backgroundSettingsURL = (await browser.runtime.getBrowserInfo()).name === 'Waterfox'
                ? 'about:config?filter=suspend_inactive%7Cxpinstall.signatures.required'
                : 'chrome://geckoview/content/config.xhtml?filter=dom.suspend_inactive.enabled';
            if ( listenersRegistered === false ) {
                listenersRegistered = true;
                const check = async (id, activated = false) => {
                    if ( discovered === false || enabled() === false ) { return; }
                    const wait = visibilityWait;
                    const tab = await browser.tabs.get(id).catch(() => undefined);
                    if ( tab?.active !== true ) { return; }
                    if ( activated && tab.incognito &&
                        (bootstrapped === false || (tab.url === idleURL && tabs.has(id) === false)) ) {
                        await refresh();
                        if ( activeTabId !== id ) { return; }
                    }
                    // Restoring focus to the same source is not a new chance to retry wrong mode.
                    if ( visibilityWait !== undefined && (visibilityWait.onlyVisibility !== true ||
                        (visibilityWait === wait && (id !== wait.id || activated === false))) ) {
                        return wakeDeferredRefill();
                    }
                    if ( preparing !== undefined || checking !== undefined ) { return; }
                    if ( activated && bootstrapped === false && tab.incognito && tab.url !== idleURL ) {
                        return prepare().catch(reason => {
                            console.error('Quer.ee inspection tab setup failed', reason);
                        });
                    }
                };
                browser.runtime.onMessage.addListener((message, sender) => {
                    if ( message?.what !== 'quereeRefillVisible' || sender.frameId !== 0 ||
                        visibilityWait?.id === undefined || visibilityWait.id !== sender.tab?.id ) { return; }
                    wakeDeferredRefill();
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
                        const entry = tabs.get(id);
                        if ( entry?.busy === false && !entry.resetUnconfirmed && changes.url !== idleURL ) {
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
                    if ( tabs.delete(id) ) {
                        publish();
                        wake();
                    }
                });
                browser.webNavigation.onCommitted.addListener(details => {
                    if ( details.frameId !== 0 ||
                        [ 'typed', 'auto_bookmark', 'keyword' ].includes(details.transitionType) === false ) { return; }
                    explicitNavigationGeneration += 1;
                    const entry = tabs.get(details.tabId);
                    // Protect temporary setup/probe tabs and evidence during a pending close.
                    if ( entry?.initializing !== true && entry?.disposable !== true ) { return; }
                    forget(details.tabId);
                    navigationGeneration += 1;
                    publish();
                    wake();
                });
            }
            try {
                const saved = await bounded(browser.storage.local.get(backgroundKey), 5000);
                if ( saved[backgroundKey] === 'running' || saved[backgroundKey] === 'paused' ) {
                    background = saved[backgroundKey];
                }
            } catch {
                // Tab discovery can still proceed without a saved result.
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

    function needsRefill(target = Infinity) {
        const count = size();
        return count < limit() && (replacements !== 0 || count < target);
    }

    function suppliedSlot() {
        if ( replacements === 0 ) { return; }
        replacements = size() >= limit() ? 0 : replacements - 1;
    }

    function refill(target, modeRetry = false) {
        target = Math.max(target, refilling?.target ?? 0, visibilityWait?.target ?? 0);
        if ( visibilityWait ) { visibilityWait.woken = false; }
        const operation = { target };
        operation.done = (refilling?.done || Promise.resolve()).then(async () => {
            await checking?.catch(() => {});
            return prepare(undefined, target, modeRetry);
        })
            .catch(reason => { console.error('Quer.ee inspection tab refill failed', reason); })
            .finally(() => {
                if ( refilling === operation ) { refilling = undefined; }
                runPendingRefills();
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
        if ( size() >= target ) { replacements = 0; }
        if ( visibilityWait && needsRefill(visibilityWait.target) === false ) { visibilityWait = undefined; }
        // A limit decrease can change Q without creating or closing any tabs.
        publish();
        if ( increased && size() !== 0 ) { return requestTopUp(target); }
    }

    function requestTopUp(target) {
        if ( needsRefill(target) === false || enabled() === false ) { return; }
        if ( preparing !== undefined || refilling !== undefined ) {
            pendingTopUp = Math.max(pendingTopUp, target);
            return;
        }
        return refill(target);
    }

    function wakeDeferredRefill() {
        const wait = visibilityWait;
        if ( needsRefill(wait.target) === false || enabled() === false ) {
            visibilityWait = undefined;
            return;
        }
        if ( preparing !== undefined || checking !== undefined || refilling !== undefined ) {
            // A wake belongs to this visibility check, not to a second creation attempt.
            wait.woken = true;
            return;
        }
        return refill(wait.target, wait.modeRetry);
    }

    function runPendingRefills() {
        if ( preparing !== undefined || refilling !== undefined ) { return; }
        if ( pendingTopUp !== 0 ) {
            const target = pendingTopUp;
            pendingTopUp = 0;
            requestTopUp(target);
        }
        if ( visibilityWait?.woken ) { wakeDeferredRefill(); }
    }

    function keep(id) {
        const entry = tabs.get(id);
        if ( entry === undefined || entry.disposable ) { return; }
        adopt(id);
        if ( size() >= limit() ) { return; }
        // Only a deliberate keep creates a replacement; ordinary losses do not.
        replacements += 1;
        return refill(0);
    }

    function adopt(id) {
        tabs.set(id, { busy: true, disposable: true });
        relinquished.add(id);
        bootstrapped = true;
    }

    function forget(id, relinquish = false) {
        if ( tabs.delete(id) || relinquish ) { relinquished.add(id); }
    }

    async function release(id, beforeClose) {
        const entry = tabs.get(id);
        if ( entry === undefined ) { return true; }
        if ( entry.disposable !== true ) {
            try {
                await navigate(id, idleURL);
                if ( tabs.get(id) === entry ) {
                    tabs.set(id, { busy: false });
                    if ( entry.initializing ) { suppliedSlot(); }
                }
                wake();
                publish();
                return true;
            } catch {
                // Never close a tab relinquished during cleanup or a diagnostic.
                if ( tabs.get(id) !== entry ) { return true; }
                if ( !entry.initializing ) {
                    // A failed reset is not a closed tab. Its next loan navigates it anew.
                    tabs.set(id, { busy: false, resetUnconfirmed: true });
                    wake();
                    publish();
                    return true;
                }
            }
        }
        if ( beforeClose !== undefined ) {
            await beforeClose().catch(() => {});
            if ( tabs.get(id) !== entry ) { return true; }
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
        get refillDeferred() {
            return visibilityWait !== undefined && enabled() && needsRefill(visibilityWait.target);
        },
        get size() { return size(); },
        get available() { return available(); },
    };
}
