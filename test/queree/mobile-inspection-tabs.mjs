import assert from 'node:assert/strict';
import { createMobileInspectionTabs } from '../../src/js/queree/mobile-inspection-tabs.js';
import { mock } from 'node:test';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers';
import vm from 'node:vm';

// Advance browser delays without a device, real waits, or source-text extraction.
mock.timers.enable({ apis: [ 'setTimeout' ] });
const settle = () => new Promise(resolve => setImmediate(resolve));
async function run(promise) {
    let done = false, value, failure;
    Promise.resolve(promise).then(result => { value = result; done = true; }, error => { failure = error; done = true; });
    for ( let i = 0; done === false && i < 240; i++ ) {
        await settle();
        if ( done === false ) { mock.timers.tick(250); }
    }
    assert.equal(done, true, 'The operation must settle within its bounded delays');
    if ( failure ) { throw failure; }
    return value;
}

function event() {
    const listeners = new Set();
    return {
        addListener: f => listeners.add(f), removeListener: f => listeners.delete(f),
        emit: (...args) => Promise.all([...listeners].map(f => f(...args))),
        get size() { return listeners.size; },
    };
}

function harness({ os = 'android', allowed = true, privateTab = true, wrongMode = false, backgroundRuns = true } = {}) {
    const current = new Map([[1, { id: 1, incognito: false, active: true, url: 'https://www.google.com/search?q=test' }]]);
    if ( privateTab ) { current.set(2, { id: 2, incognito: true, active: false, url: 'https://personal.example/' }); }
    const calls = [], states = [], takeovers = [];
    let nextId = 3, enabled = true, pending = false, wakes = 0;
    let onWake = () => {};
    const browser = {
        runtime: { getURL: path => `moz-extension://fixture/${path}`, getPlatformInfo: async () => ({ os }) },
        extension: { isAllowedIncognitoAccess: async () => allowed },
        webNavigation: { onCommitted: event() },
        tabs: {
            onUpdated: event(), onRemoved: event(), onActivated: event(),
            executeScript: async (id, details) => {
                calls.push(['probe', id, details]);
                return details.code.includes('setTimeout') ? [true] : [{ hidden: true, fired: backgroundRuns }];
            },
            query: async query => [...current.values()].filter(t => !query.active || t.active).map(t => ({ ...t })),
            get: async id => { if (!current.has(id)) { throw Error('Closed'); } return { ...current.get(id) }; },
            create: async details => {
                calls.push(['create', details]);
                const tab = { ...details, id: nextId++, incognito: !wrongMode, status: 'complete' };
                if (details.active) { for (const t of current.values()) { t.active = false; } }
                current.set(tab.id, tab);
                if (details.active) { void browser.tabs.onActivated.emit({ tabId: tab.id }); }
                return { ...tab };
            },
            update: async (id, details) => {
                if (!current.has(id)) { throw Error('Closed'); }
                calls.push(['update', id, details]);
                if (details.active) { for (const t of current.values()) { t.active = false; } }
                const tab = current.get(id);
                Object.assign(tab, details, { status: 'complete' });
                if (details.active) { void browser.tabs.onActivated.emit({ tabId: id }); }
                if (details.url) { void browser.tabs.onUpdated.emit(id, {status:'complete',url:details.url}, { ...tab }); }
                return { ...tab };
            },
            remove: async id => {
                calls.push(['remove', id]);
                if (!current.delete(id)) { throw Error('Closed'); }
                void browser.tabs.onRemoved.emit(id);
            },
        },
    };
    const options = { browser, enabled: () => enabled, limit: () => 2,
        changed: state => states.push(state), takenOver: id => takeovers.push(id),
        wake: () => { wakes++; onWake(); }, hasPending: () => pending };
    const pool = createMobileInspectionTabs(options);
    const activate = async id => {
        for (const tab of current.values()) { tab.active = tab.id === id; }
        await browser.tabs.onActivated.emit({ tabId: id });
    };
    return { pool, options, browser, current, calls, states, takeovers, activate,
        disable: () => { enabled = false; }, setPending: value => { pending = value; },
        setWake: callback => { onWake = callback; }, get wakes() { return wakes; },
        setBackgroundRuns: value => { backgroundRuns = value; } };
}
const created = h => h.calls.filter(c => c[0] === 'create').length;
const probes = h => h.calls.filter(c => c[0] === 'probe').length;
const idleURL = 'moz-extension://fixture/queree-inspection.html';

try {
    for ( const options of [{os:'linux'}, {allowed:false}, {privateTab:false}] ) {
        const h = harness(options);
        const result = await run(h.pool.prepare(1));
        assert.equal(result.ready, false);
        assert.equal(h.calls.length, 0, 'Missing setup must not disturb browsing');
        assert.equal(h.pool.replenishing, false);
    }
    {
        const h = harness();
        const [a, b] = await run(Promise.all([h.pool.prepare(1), h.pool.prepare(1)]));
        assert.equal(a.ready, true);
        assert.equal(b.ready, true);
        assert.equal(a.replenishing, false, 'Returned setup state is settled');
        assert.equal(created(h), 2, 'Concurrent Q requests share setup and probe');
        assert.equal(probes(h), 2, 'One timer start and one result read');
        assert.equal(h.current.get(1).active, true);
        assert.equal(h.current.get(2).url, 'https://personal.example/');
        const first = h.pool.acquire(), second = h.pool.acquire();
        assert.notEqual(first, second);
        assert.equal(h.pool.acquire(), undefined);
        await h.browser.tabs.update(first, { url: 'https://fixture.example/page' });
        assert.equal(await run(h.pool.release(first)), true);
        assert.equal(h.current.get(first).url, idleURL);
        assert.equal(h.pool.acquire(), first);
        await run(h.pool.release(first));
        await run(h.pool.release(second));
        h.disable();
        await run(h.pool.prepare(1));
        assert.equal(h.pool.size, 2, 'Disabling retains the reusable tabs');
        const recovered = createMobileInspectionTabs(h.options);
        await recovered.initialize();
        assert.equal(recovered.size, 2, 'Startup rediscovers waiting pages only');
        for ( const id of [first, second] ) { await h.browser.tabs.remove(id); }
        const empty = await h.pool.status();
        assert.equal(empty.tabsReady, false);
        assert.equal(empty.background, 'running', 'Pool emptying preserves the saved pass');
    }
    for ( const wrongMode of [true, false] ) {
        const h = harness({wrongMode});
        if (!wrongMode) {
            const create = h.browser.tabs.create;
            h.browser.tabs.create = async details => { const tab = await create(details); h.disable(); return tab; };
        }
        await run(h.pool.prepare(1));
        assert.equal(h.pool.size, 0);
        assert.equal(h.current.size, 2, 'Wrong-context or disabled creation is cleaned up');
        assert.equal(h.calls.some(c => c[0] === 'update' && c[2].url), false);
    }
    console.log('Passed: bounded private setup, reuse, startup recovery and saved background pass');

    for ( const missedEvent of [false, true] ) {
        const h = harness();
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        await run(h.pool.release(id));
        if (missedEvent) { h.current.get(id).url = 'https://personal.example/taken-over'; }
        else { await h.browser.tabs.update(id, { url: 'https://personal.example/taken-over' }); }
        await h.pool.status();
        assert.equal(h.pool.size, 1);
        const calls = h.calls.length;
        h.pool.keep(id);
        assert.equal(await h.pool.release(id), true);
        assert.equal(h.calls.length, calls, 'Unowned release/keep must not navigate or close');
        assert.notEqual(h.pool.acquire(), id);
        await h.browser.tabs.update(id, { url: idleURL });
        await h.pool.status();
        assert.equal(h.pool.size, 1, 'Back to idle must not re-adopt a user tab');
    }
    {
        const h = harness();
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        await h.browser.tabs.update(id, { url: 'https://fixture.example/progress' });
        await h.activate(id);
        assert.equal(h.pool.size, 2, 'Looking at a busy inspection preserves ownership');
        assert.deepEqual(h.takeovers, []);
        await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:0, transitionType:'link'});
        await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:0, transitionType:'auto_subframe'});
        assert.equal(h.pool.size, 2, 'Ambiguous navigation is not fabricated user intent');
        await h.activate(1);
        await run(h.pool.release(id));
        await h.activate(id);
        assert.notEqual(h.pool.acquire(), id, 'An active idle page is not lent out');
        assert.equal(h.pool.size, 2, 'Looking at idle does not confiscate it');
    }
    for ( const transitionType of ['typed', 'auto_bookmark', 'keyword'] ) {
        const h = harness();
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        await h.activate(id);
        await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:1, transitionType});
        assert.deepEqual(h.takeovers, [], 'Child-frame navigation cannot take over the tab');
        await h.browser.tabs.update(id, { url: 'https://personal.example/user-page' });
        await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:0, transitionType});
        assert.deepEqual(h.takeovers, [id]);
        assert.equal(h.pool.size, 1);
        const calls = h.calls.length;
        await h.pool.release(id);
        h.pool.keep(id);
        assert.equal(h.calls.length, calls, 'Cleanup cannot replace or close a taken-over page');
    }
    {
        const h = harness();
        await run(h.pool.prepare(1));
        const first = h.pool.acquire(), second = h.pool.acquire();
        // Retention includes failures still displaying the idle URL.
        h.pool.keep(first); h.pool.keep(second);
        assert.equal(h.pool.replenishing, false, 'Retention leaves no fictional refill pending');
        assert.equal((await h.pool.status()).tabsReady, false);
        const calls = h.calls.length;
        await h.pool.release(first); await h.pool.release(second);
        assert.equal(h.calls.length, calls, 'Retained debug cleanup belongs to the controller');
        await run(h.activate(2));
        assert.equal(h.pool.size, 2, 'Private activation can prepare an empty pool');
        assert.equal(h.current.get(2).active, true, 'Automatic preparation restores its actual source');
        assert.equal(probes(h), 2, 'Refill does not repeat the diagnostic');
        assert.equal(h.current.get(first).url, idleURL);
        assert.equal(h.current.get(second).url, idleURL);
        assert.equal(created(h), 4);
        const replacement = h.pool.acquire();
        assert.equal([first,second].includes(replacement), false);
        await h.browser.tabs.remove(replacement);
        const before = created(h);
        await run(h.activate(2));
        assert.equal(created(h), before, 'A partial usable pool is not automatically topped up');
    }
    console.log('Passed: observation preserved, explicit navigation relinquishes, retained/user pages stay untouched');

    for ( const action of ['navigate', 'close', 'roundtrip'] ) {
        const h = harness();
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        await run(h.pool.release(id));
        if (action === 'roundtrip') { h.current.get(id).url = 'https://fixture.example/stale'; }
        const query = h.browser.tabs.query;
        let resolveSnapshot, snapshotReady;
        const ready = new Promise(resolve => { snapshotReady = resolve; });
        h.browser.tabs.query = async options => {
            const snapshot = await query(options);
            if ( resolveSnapshot === undefined && !options.active ) {
                return new Promise(resolve => { resolveSnapshot = () => resolve(snapshot); snapshotReady(); });
            }
            return snapshot;
        };
        const stale = h.pool.status();
        await ready;
        if (action === 'close') { await h.browser.tabs.remove(id); }
        else if (action === 'navigate') { await h.browser.tabs.update(id, { url: 'https://personal.example/user-page' }); }
        else {
            assert.equal(h.pool.acquire(), id);
            await run(h.pool.release(id));
        }
        resolveSnapshot();
        await stale;
        assert.equal(h.pool.size, action === 'roundtrip' ? 2 : 1,
            'A stale snapshot cannot retire a loan returned since its query or recover a removed tab');
    }
    {
        const h = harness();
        const query = h.browser.tabs.query;
        let calls = 0;
        h.browser.tabs.query = async options => { if (++calls === 1) { throw Error('Discovery failed'); } return query(options); };
        await assert.rejects(h.pool.initialize(), /Discovery failed/);
        const counts = [h.browser.tabs.onActivated.size, h.browser.tabs.onUpdated.size, h.browser.webNavigation.onCommitted.size];
        await h.pool.initialize();
        assert.deepEqual([h.browser.tabs.onActivated.size, h.browser.tabs.onUpdated.size, h.browser.webNavigation.onCommitted.size], counts);
        assert.equal((await run(h.pool.prepare(1))).ready, true, 'Q recovers from initial discovery failure');
    }
    console.log('Passed: stale snapshots cannot erase reassigned entries; failed discovery retries without duplicate listeners');

    {
        const h = harness();
        const update = h.browser.tabs.update;
        h.browser.tabs.update = async (id, details) => {
            if (details.url) { throw Error('Waiting page navigation failed'); }
            return update(id, details);
        };
        const state = await run(h.pool.prepare(1));
        assert.equal(state.problem, 'private_tab_needed');
        assert.equal(h.pool.size, 0);
        assert.equal(h.pool.replenishing, false);
        assert.equal(h.current.size, 2, 'Failed blank-page initialization cleans up new tabs');
        assert.equal(h.current.get(1).active, true, 'Failed setup still restores its source');
        assert.ok(created(h) <= 2, 'Failed setup has bounded creation attempts');
    }

    for ( const failure of ['update', 'get', 'redirect', 'script', 'foreground', 'visibleLater', 'paused'] ) {
        const h = harness({backgroundRuns:failure !== 'paused'});
        const update = h.browser.tabs.update;
        const get = h.browser.tabs.get;
        const script = h.browser.tabs.executeScript;
        h.browser.tabs.update = async (id, details) => {
            if (details.url === 'https://quer.ee/favicon.svg') {
                if (failure === 'update') { return new Promise(() => {}); }
                if (failure === 'redirect') { return update(id, {url:'https://redirect.example/'}); }
            }
            return update(id, details);
        };
        h.browser.tabs.get = async id => {
            if (failure === 'get' && h.current.get(id)?.url === 'https://quer.ee/favicon.svg') { return new Promise(() => {}); }
            return get(id);
        };
        h.browser.tabs.executeScript = async (id, details) => {
            if (failure === 'script') { throw Error('Injection unavailable'); }
            if (failure === 'foreground') { return [false]; }
            if (failure === 'visibleLater' && !details.code.includes('setTimeout')) { return [{hidden:false, fired:true}]; }
            return script(id, details);
        };
        const result = await run(h.pool.prepare(1));
        assert.equal(result.background, failure === 'paused' ? 'paused' : 'unchecked', failure);
        assert.equal(result.problem, failure === 'paused' ? undefined : 'background_check_failed', failure);
        assert.equal(h.pool.replenishing, false);
        assert.equal(h.pool.available, 2);
        assert.equal(h.current.get(1).active, true);
        assert.ok(h.states.some(s => s.background === 'checking'), 'Publish checking at the start');
    }
    console.log('Passed: probe hangs, redirects, injection failures and foreground timers remain retryable, not falsely paused');

    for ( const runs of [true, false] ) {
        const h = harness();
        const documents = new Map();
        h.browser.tabs.executeScript = async (id, details) => {
            if (!documents.has(id)) {
                documents.set(id, vm.createContext({window:{}, document:{
                    get hidden() { return h.current.get(id).active === false; },
                    addEventListener() {}, removeEventListener() {},
                }, setTimeout: callback => { if (runs) { setTimeout(callback, 1000); } }}));
            }
            return [vm.runInContext(details.code, documents.get(id))];
        };
        assert.equal((await run(h.pool.prepare(1))).background, runs ? 'running' : 'paused',
            'The actual injected scripts distinguish a hidden timer firing from a suspended timer');
    }

    {
        const h = harness();
        await run(h.pool.prepare());
        assert.equal(probes(h), 0);
        h.setPending(true);
        assert.equal((await run(h.pool.prepare(1))).background, 'waiting');
        assert.equal(h.pool.available, 2, 'A pending inspection wins even when a slot is free');
        const first = h.pool.acquire(), second = h.pool.acquire();
        await run(h.pool.release(first));
        assert.equal(probes(h), 0, 'A returned slot must still prefer queued jobs');
        h.current.get(1).url += '&ved=updated-by-google';
        h.setPending(false);
        await run(h.pool.release(second));
        await run((async () => { while (probes(h) < 2 || h.pool.replenishing) { await settle(); } })());
        assert.equal((await h.pool.status()).background, 'running');
        assert.equal(h.pool.available, 2);
    }
    for ( const departed of ['inactive', 'navigated', 'closed'] ) {
        const h = harness();
        await run(h.pool.prepare(1));
        const first = h.pool.acquire(); h.pool.acquire();
        assert.equal((await run(h.pool.prepare(1))).background, 'waiting');
        if (departed === 'inactive') { await h.activate(2); }
        if (departed === 'navigated') { h.current.get(1).url = 'https://other.example/'; }
        if (departed === 'closed') { await h.browser.tabs.remove(1); }
        const before = probes(h);
        await run(h.pool.release(first));
        assert.equal(probes(h), before, 'Delayed diagnostics must not take focus from a departed source');
    }
    console.log('Passed: queued inspections precede diagnostics; departed sources do not restart the probe');

    for ( const moment of ['permission', 'activation', 'creation'] ) {
        const h = harness();
        h.current.set(90, {id:90, incognito:false, active:false, url:'https://other.example/'});
        if (moment === 'permission') {
            h.browser.extension.isAllowedIncognitoAccess = async () => { await h.activate(90); return true; };
        } else if (moment === 'activation') {
            const update = h.browser.tabs.update;
            h.browser.tabs.update = async (id, details) => {
                const result = await update(id, details);
                if (id === 2 && details.active) { await h.activate(90); }
                return result;
            };
        } else {
            const create = h.browser.tabs.create;
            h.browser.tabs.create = async details => { const tab = await create(details); await h.activate(90); return tab; };
        }
        await run(h.pool.prepare(1));
        assert.equal(h.current.get(90).active, true, moment);
        assert.equal(probes(h), 0, 'Interrupted setup must not activate a probe');
        assert.equal(h.pool.replenishing, false, 'Abandoned setup leaves no pending refill');
        const before = h.calls.length;
        await h.browser.tabs.onUpdated.emit(1, {status:'complete'});
        assert.equal(h.calls.length, before, 'Normal-tab updates do not restart setup');
    }
    for ( const settingsURL of ['about:config?filter=dom.suspend_inactive.enabled', 'chrome://geckoview/content/config.xhtml'] ) {
        const h = harness({backgroundRuns:false});
        await run(h.pool.prepare(1));
        const before = probes(h);
        await h.activate(1);
        assert.equal(probes(h), before, 'Ordinary switches retain the check');
        h.current.get(1).url = settingsURL;
        await h.browser.tabs.onUpdated.emit(1, {status:'complete'});
        h.setBackgroundRuns(true);
        h.current.get(1).url = 'https://www.google.com/search?q=test&rewritten=1';
        await run(h.browser.tabs.onUpdated.emit(1, {status:'complete'}));
        assert.equal((await h.pool.status()).ready, true, 'Settings return tolerates a rewritten search URL');
        assert.equal(probes(h), before + 2);
    }
    console.log('Passed: interrupted setup respects user focus; Q settings returns retest by active source id');

    for ( const phase of ['setup', 'probe'] ) {
        const h = harness();
        const create = h.browser.tabs.create, update = h.browser.tabs.update;
        if (phase === 'setup') {
            h.browser.tabs.create = async details => {
                const tab = await create(details);
                setTimeout(() => {
                    void update(tab.id, {url:'https://personal.example/typed'});
                    void h.browser.webNavigation.onCommitted.emit({tabId:tab.id, frameId:0, transitionType:'typed'});
                }, 250);
                return tab;
            };
        } else {
            h.browser.tabs.update = async (id, details) => {
                if (details.url === 'https://quer.ee/favicon.svg') {
                    await update(id, {url:'https://personal.example/typed'});
                    await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:0, transitionType:'typed'});
                    return {...h.current.get(id)};
                }
                return update(id, details);
            };
        }
        await run(h.pool.prepare(1));
        const id = h.takeovers[0];
        assert.notEqual(id, undefined);
        assert.equal(h.current.get(id).active, true, 'Setup must not restore focus away from a user navigation');
        assert.equal(h.current.get(id).url, 'https://personal.example/typed');
        if (phase === 'setup') { assert.equal(created(h), 1, 'User navigation interrupts the fill loop'); }
    }

    {
        const h = harness();
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        const update = h.browser.tabs.update, remove = h.browser.tabs.remove;
        h.browser.tabs.update = async (id, details) => {
            if (details.url) { throw Error('Cannot blank'); }
            return update(id, details);
        };
        let attempts = 0;
        h.browser.tabs.remove = async id => { if (++attempts === 1) { throw Error('Transient close failure'); } return remove(id); };
        assert.equal(await run(h.pool.release(id)), true);
        assert.equal(attempts, 2, 'Retry close once after failed blanking');
    }
    {
        const h = harness();
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        h.browser.tabs.update = async () => { throw Error('Cannot blank'); };
        h.browser.tabs.remove = async () => { throw Error('Cannot close'); };
        assert.equal(await run(h.pool.release(id)), false, 'Report permanent cleanup failure');
        assert.equal(h.pool.size, 1, 'A failed cleanup is not usable capacity');
    }
    {
        const h = harness();
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        const update = h.browser.tabs.update;
        h.browser.tabs.update = async (target, details) => {
            if (target === id && details.url === idleURL) {
                await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:0, transitionType:'typed'});
                throw Error('User navigated during cleanup');
            }
            return update(target, details);
        };
        const calls = h.calls.length;
        assert.equal(await run(h.pool.release(id)), true);
        assert.equal(h.calls.slice(calls).some(c => c[0] === 'remove'), false,
            'A relinquished tab cannot be closed by failed cleanup');
    }
    {
        const h = harness();
        await run(h.pool.prepare(1));
        const first = h.pool.acquire(), second = h.pool.acquire();
        const before = h.states.length, wakes = h.wakes;
        await run(h.pool.release(first));
        await run(h.pool.release(second));
        assert.equal(h.states.length, before, 'Slot return does not rebroadcast unchanged Q state');
        assert.ok(h.wakes > wakes, 'Slot return still wakes dispatch');
        for (let i = 1; i < h.states.length; i++) {
            assert.ok(h.states[i].revision > h.states[i - 1].revision);
        }
        assert.equal((await h.pool.status()).revision, h.states.at(-1).revision);
    }
    console.log('Passed: bounded cleanup retries, takeover during cleanup, deduplicated state revisions and dispatch wakeups');
} finally {
    mock.timers.reset();
}

{
    const script = readFileSync(new URL('../../src/js/queree/inspection-navigation.js', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../../src/queree-inspection.html', import.meta.url), 'utf8');
    assert.ok(html.includes('src="js/queree/inspection-navigation.js"'));
    for ( const target of [null, 'https://fixture.example/post?a=b%26c#part', 'http://fixture.example/',
        'javascript:alert(1)', 'intent://fixture.example/'] ) {
        const visited = [];
        vm.runInNewContext(script, {
            URLSearchParams,
            window: { location: { search: target === null ? '' : '?url=' + encodeURIComponent(target),
                replace: url => visited.push(url) } },
        });
        assert.deepEqual(visited, target !== null && /^https?:\/\//.test(target) ? [target] : [],
            'Waiting-page navigation preserves web addresses and rejects non-web destinations');
    }
}
console.log('Passed: waiting-page navigation preserves web addresses and rejects non-web destinations');
