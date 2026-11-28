import { harness, run, settle } from './mobile-inspection-fixture.mjs';
import assert from 'node:assert/strict';
import { createMobileInspectionTabs } from '../../src/js/queree/mobile-inspection-tabs.js';
import { mock } from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Advance browser delays without a device, real waits, or source-text extraction.
mock.timers.enable({ apis: [ 'setTimeout' ] });
const created = h => h.calls.filter(c => c[0] === 'create').length;
const probes = h => h.calls.filter(c => c[0] === 'probe').length;
const idleURL = 'moz-extension://fixture/queree-inspection.html';
const backgroundKey = 'quereeMobileInspectionBackground';
const drain = h => run((async () => {
    while (h.pool.replenishing) { await new Promise(resolve => setTimeout(resolve, 250)); }
})());

try {
    for (const [disposable, omitted] of [[false, true], [true, true], [false, false], [true, false]]) {
        const h = harness({slots:1});
        await run(h.pool.prepare());
        const id = h.pool.acquire();
        const articleURL = 'https://fixture.example/article';
        await h.browser.tabs.update(id, {url:articleURL});
        if (disposable) { h.pool.adopt(id); }
        const query = h.browser.tabs.query;
        if (omitted) {
            h.browser.tabs.query = async options => (await query(options)).filter(tab => tab.id !== id);
        } else {
            h.current.get(id).incognito = false;
        }
        await h.pool.status();
        assert.equal(h.pool.size, omitted && !disposable ? 1 : 0);
        assert.equal(await run(h.pool.release(id)), true);
        assert.equal(h.current.get(id)?.url, omitted ? (disposable ? undefined : idleURL) : articleURL,
            omitted ? 'An omitted tab still gets cleaned up' : 'A known non-private tab is left untouched');
    }
    {
        const h = harness({slots:1, selectNeighbourOnRemove:true});
        const update = h.browser.tabs.update;
        h.browser.tabs.update = async (id, details) => {
            if (details.url !== idleURL) { return update(id, details); }
            h.calls.push(['update', id, details]);
            Object.assign(h.current.get(id), details, {status:'loading'});
            return {...h.current.get(id)};
        };
        const result = await run(h.pool.prepare());
        assert.equal(result.problem, 'private_tab_needed');
        assert.equal(result.replenishing, false);
        assert.equal(h.current.get(1).active, true, 'A failed waiting page restores the source');
        assert.deepEqual(h.calls, [
            ['update', 2, {active:true}], ['create', {active:true, url:'about:blank'}],
            ['update', 3, {url:idleURL}], ['update', 1, {active:true}], ['remove', 3],
        ], 'Failed initialization restores focus before removing the unused blank');
        assert.equal(h.pool.size, 0);
    }
    for ( const selection of ['before_close', 'after_fallback'] ) {
        const h = harness({slots:1, selectNeighbourOnRemove:true});
        h.current.set(90, {id:90, incognito:false, active:false, url:'https://other.example/'});
        const create = h.browser.tabs.create;
        h.browser.tabs.create = async details => {
            const tab = await create(details);
            setTimeout(async () => {
                if (selection === 'before_close') { await h.activate(90); }
                await h.browser.tabs.remove(tab.id);
                if (selection === 'after_fallback') { await h.activate(90); }
            }, 250);
            return tab;
        };
        await run(h.pool.prepare());
        assert.equal(h.current.get(90).active, true, 'A user selection survives loss of the shown tab');
        assert.equal(h.calls.some(c => c[0] === 'update' && c[1] === 1), false);
    }
    for (const url of [undefined, '']) {
        const h = harness({slots:1});
        const create = h.browser.tabs.create;
        h.browser.tabs.create = async details => ({...await create(details), url});
        const result = await run(h.pool.prepare(1));
        assert.equal(result.ready, true, 'A normal active reply does not need initial URL metadata');
        assert.equal(h.pool.size, 1);
        assert.equal(h.current.get(3).url, idleURL);
        assert.equal(probes(h), 1);
        assert.equal(h.current.get(1).active, true);
    }
    {
        const h = harness({slots:1});
        const create = h.browser.tabs.create;
        h.browser.tabs.create = async details => ({...await create(details), active:false});
        const result = await run(h.pool.prepare());
        assert.equal(result.tabsReady, true, 'An inactive creation reply does not add a setup exit');
        assert.equal(created(h), 1);
        assert.equal(h.current.has(3), true);
    }
    for (const phase of ['setup', 'probe', 'newer-focus']) {
        const h = harness({slots:1});
        if (phase === 'probe') { await run(h.pool.prepare()); }
        if (phase === 'newer-focus') {
            h.current.set(90, {id:90, incognito:false, active:false, url:'https://personal.example/'});
        }
        const create = h.browser.tabs.create;
        let id;
        h.browser.tabs.create = async details => {
            const tab = await create({...details, active:false});
            id = tab.id;
            if (phase === 'newer-focus') { await h.activate(90); }
            return tab;
        };
        await run(h.pool.prepare(1));
        assert.equal(h.pool.size, phase === 'probe' ? 1 : 0, 'An unseen tab is not working capacity');
        assert.equal(h.current.get(phase === 'newer-focus' ? 90 : 1).active, true,
            'Return from the seed to the source only if the user has not switched tabs');
        assert.deepEqual(h.calls.filter(c => c[1] === id), [['remove', id]], 'Only close the unused blank; never navigate it');
        assert.equal(h.current.has(id), false);
        assert.equal(probes(h), 0, 'An unseen probe cannot measure background suspension');
    }
    for (const wrongMode of [false, true]) {
        const h = harness({slots:1, wrongMode});
        const create = h.browser.tabs.create;
        let id;
        h.browser.tabs.create = async details => {
            const tab = await create(details);
            id = tab.id;
            await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:0, transitionType:'typed'});
            return tab;
        };
        await run(h.pool.prepare(1));
        assert.equal(h.pool.size, 0);
        assert.equal(h.current.has(id), true, 'A typed commit before the create reply disqualifies ownership');
        assert.deepEqual(h.calls.filter(c => c[1] === id), []);
    }
    {
        const h = harness({slots:3});
        await run(h.pool.prepare(1));
        const retained = h.pool.acquire(), inspecting = h.pool.acquire();
        const before = created(h), diagnostic = probes(h);
        h.setHidden(true);
        await run(h.pool.keep(retained));
        assert.equal(created(h), before, 'A hidden source defers only replacement creation');
        assert.equal(h.current.get(1).active, true, 'Deferral does not switch browsing modes');
        assert.equal(h.pool.size, 2);
        assert.equal(h.pool.replenishing, false, 'A hidden page does not hold the refill lock');
        assert.equal(h.documents.get(1).visibility.size, 1);
        await run(h.pool.release(inspecting));
        assert.notEqual(h.pool.acquire(), undefined, 'Inspections can keep using the remaining slots');
        assert.equal(h.current.get(retained).url, idleURL, 'The retained tab is not repurposed');
        const scripts = h.scripts.length;
        mock.timers.tick(60000);
        await settle();
        assert.equal(h.scripts.length, scripts, 'Hidden refills do not poll or retry themselves');
        h.setHidden(false);
        await drain(h);
        assert.equal(h.pool.size, 3, 'Same-document visibility alone refills without activation or Q');
        assert.equal(created(h), before + 1);
        assert.equal(probes(h), diagnostic, 'Automatic replacement does not repeat the background check');
        assert.equal(h.documents.get(1).visibility.size, 0, 'The visibility listener is one-shot');
        assert.equal(h.documents.get(1).pagehide.size, 0);
        const gateScripts = h.scripts.filter(([, d]) => d.code.includes('__quereeRefillVisibility'));
        assert.ok(gateScripts.every(([id, d]) => id === 1 && d.runAt === 'document_start'),
            'Native execution checks the source immediately, never a private seed or helper page');
    }
    {
        const h = harness({slots:2, firstId:4});
        h.current.set(3, {id:3, incognito:true, active:false, url:idleURL});
        h.setHidden(true);
        await h.pool.initialize();
        await drain(h);
        assert.equal(created(h), 0, 'Startup recovery never creates missing tabs');
        assert.equal(h.pool.size, 1);
        // An intentional change can arm a new waiter when its document changes.
        h.setSlots(3);
        await run(h.pool.topUp());
        assert.equal(h.documents.get(1).visibility.size, 1);
        assert.equal(h.documents.get(1).pagehide.size, 1);
        const oldDocument = h.documents.get(1);
        await h.browser.tabs.update(1, {url:'https://replacement.example/'});
        await settle();
        await drain(h);
        assert.equal(oldDocument.visibility.size, 0, 'Navigation removes the old listener');
        assert.equal(oldDocument.pagehide.size, 0);
        h.setHidden(false);
        await drain(h);
        assert.equal(h.pool.size, 3);
        assert.equal(probes(h), 0);
    }
    for (const foreground of [true, false]) {
        const h = harness({slots:2, firstId:5, wrongMode:true});
        for (const id of [3, 4]) { h.current.set(id, {id, incognito:true, active:false, url:idleURL}); }
        await h.pool.initialize();
        const create = h.browser.tabs.create, remove = h.browser.tabs.remove, execute = h.browser.tabs.executeScript;
        h.browser.tabs.create = async details => {
            if (!foreground) { h.setHidden(true); }
            return create(details);
        };
        h.browser.tabs.remove = async id => {
            await remove(id);
            await h.activate(2);
        };
        let signaled = false;
        h.browser.tabs.executeScript = async (id, details) => {
            const result = await execute(id, details);
            if (!signaled && details.code.includes('__quereeRefillVisibility')) {
                signaled = true;
                await h.browser.tabs.onUpdated.emit(1, {status:'complete'});
            }
            return result;
        };
        await run(h.pool.keep(h.pool.acquire()));
        await drain(h);
        assert.equal(created(h), 1, 'A wake during a successful visibility check is not another refill request');
        h.setHidden(false);
        await drain(h);
        h.setHidden(false);
        await run(h.activate(1));
        await drain(h);
        assert.equal(created(h), foreground ? 1 : 2, 'Persistent wrong mode cannot start a focus cycle');
        assert.equal(h.pool.refillDeferred, false);
    }
    {
        const h = harness({slots:1});
        h.current.get(2).url = 'about:config';
        h.browser.tabs.executeScript = async () => { throw Error('Privileged page'); };
        await h.pool.initialize();
        await run(h.activate(2));
        assert.equal(h.pool.size, 1, 'Opening a private settings tab still seeds manual setup without injection');
    }
    console.log('Passed: deferred refill wakes without polling, preserves inspections and recovers from unreadable sources');
    for (const loss of ['close', 'takeover']) {
        const h = harness({slots:6});
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        await run(h.pool.release(id));
        const before = created(h);
        if (loss === 'close') { await h.browser.tabs.remove(id); }
        else { await h.browser.tabs.update(id, {url:'https://personal.example/taken'}); }
        await drain(h);
        assert.equal(h.pool.size, 5, `${loss} leaves surviving capacity intact`);
        assert.equal(created(h), before, 'Ordinary loss does not create a replacement or diagnostic');
        const state = await h.pool.status();
        assert.equal(state.tabsReady, true);
        assert.equal(state.ready, true);
        assert.equal(state.needsRefill, true);
        if (loss === 'takeover') {
            assert.equal(h.current.get(id).url, 'https://personal.example/taken');
            await h.browser.tabs.update(id, {url:idleURL});
            await h.pool.status();
            assert.notEqual(h.pool.acquire(), id, 'A user-owned tab is not recaptured');
        }
        const start = h.calls.length;
        const diagnostic = probes(h);
        await run(h.pool.prepare(1));
        assert.equal(h.pool.size, 6, 'Explicit Q fills the missing slot');
        assert.equal(probes(h), diagnostic + 1);
        const returns = h.calls.slice(start).filter(([op, id, details]) =>
            op === 'update' && id === 1 && details.active);
        assert.equal(returns.length, 1, 'Refill and check return to the search just once');
        assert.equal(h.states.at(-1).needsRefill, false);
    }
    {
        const h = harness({slots:1});
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        await h.browser.tabs.remove(id);
        await h.browser.tabs.remove(2);
        const before = created(h);
        assert.equal((await h.pool.status()).tabsReady, false);
        assert.equal((await run(h.pool.prepare(1))).problem, 'private_tab_needed');
        assert.equal(probes(h), 1, 'Q cannot diagnose an empty pool');
        assert.equal(created(h), before, 'Q cannot refill without a live private seed');
        h.current.set(90, {id:90, incognito:true, active:false, url:'about:blank'});
        await run(h.activate(90));
        assert.equal(h.pool.size, 1, 'Q without a seed re-arms setup when a private tab is opened');
    }
    {
        const h = harness();
        await h.pool.initialize();
        h.current.set(90, {id:90, incognito:true, active:false, url:idleURL});
        await run(h.activate(90));
        assert.equal(created(h), 0, 'Activating a restored waiting page does not bootstrap an empty pool');
        assert.equal(h.pool.size, 1);
        assert.equal(h.pool.available, 0, 'The restored tab cannot be loaned while active');
        await h.activate(1);
        assert.equal(h.pool.available, 1);
        await h.browser.tabs.remove(90);
        h.current.set(91, {id:91, incognito:false, active:false, url:idleURL});
        h.current.set(92, {id:92, incognito:true, active:false, url:idleURL + '?url=https://fixture.example/'});
        h.current.set(93, {id:93, incognito:true, active:false, url:idleURL});
        h.current.set(94, {id:94, incognito:true, active:false, url:idleURL});
        h.pool.adopt(93);
        h.pool.adopt(94);
        h.pool.forget(94);
        assert.equal((await h.pool.status()).tabsReady, false,
            'Normal, running, retained and relinquished pages do not become waiting slots');
        h.current.set(95, {id:95, incognito:true, active:false, url:'about:blank'});
        await h.browser.tabs.update(95, {url:idleURL});
        await settle();
        assert.equal(h.pool.size, 1, 'A background waiting page can reappear under a new ID');
        for (const id of [96, 97]) {
            h.current.set(id, {id, incognito:true, active:false, url:idleURL});
        }
        assert.equal((await h.pool.status()).needsRefill, false);
        assert.equal(h.pool.size, 2, 'Runtime discovery respects the configured limit');
        assert.deepEqual([h.pool.acquire(), h.pool.acquire()], [95, 96]);
        assert.equal(created(h), 0);
    }
    for (const phase of ['focus-query', 'create-reply']) {
        const h = harness({slots:2, firstId:5});
        h.current.set(3, {id:3, incognito:true, active:false, url:idleURL});
        await h.pool.initialize();
        const create = h.browser.tabs.create, query = h.browser.tabs.query;
        const rediscover = async () => {
            h.current.set(4, {id:4, incognito:true, active:false, url:idleURL});
            await h.pool.status();
        };
        if (phase === 'focus-query') {
            h.browser.tabs.query = async options => {
                const snapshot = await query(options);
                if (options.active && h.current.get(2).active) {
                    h.browser.tabs.query = query;
                    await rediscover();
                }
                return snapshot;
            };
        } else {
            h.browser.tabs.create = async details => {
                h.browser.tabs.create = create;
                const tab = await create(details);
                await rediscover();
                return tab;
            };
        }
        await run(h.pool.prepare());
        assert.equal(h.pool.size, 2, `Discovery during ${phase} must not overfill the unchanged limit`);
        assert.equal(created(h), phase === 'focus-query' ? 0 : 1, 'Do not show an additional blank once discovery fills the slot');
        assert.equal(h.current.has(4), true, 'Do not close a rediscovered user-visible waiting tab');
    }
    for (const takeover of [false, true]) {
        const h = harness({slots:1, wrongMode:true});
        const get = h.browser.tabs.get;
        let blankLookups = 0;
        h.browser.tabs.get = async id => {
            const snapshot = await get(id);
            // The first lookup checks focus; interrupt cleanup's ownership check.
            if (id === 3 && ++blankLookups === 2) {
                if (takeover) {
                    await h.browser.tabs.update(id, {url:'https://personal.example/'});
                } else {
                    await h.activate(1);
                }
            }
            return snapshot;
        };
        await run(h.pool.prepare());
        assert.equal(h.current.get(3)?.url, takeover ? 'https://personal.example/' : undefined,
            'A fresh lookup closes only the untouched blank');
        assert.equal(h.current.get(takeover ? 3 : 1).active, true);
    }
    for (const outcome of ['blank', 'user-page', 'stale-user-page', 'typed-blank', 'relinquished', 'second-rejection']) {
        const h = harness({slots:1, wrongMode:true});
        const removeError = Error('Wrong-mode tab could not be removed');
        const remove = h.browser.tabs.remove, get = h.browser.tabs.get;
        if (outcome === 'blank') {
            const create = h.browser.tabs.create;
            h.browser.tabs.create = async details => ({...await create(details), url:undefined});
        }
        const removals = [];
        h.browser.tabs.remove = async id => {
            removals.push(id);
            if (removals.length !== 1) {
                if (outcome === 'second-rejection') { throw removeError; }
                return remove(id);
            }
            if (outcome === 'user-page') {
                await h.browser.tabs.update(id, {url:'https://personal.example/'});
            } else if (outcome === 'stale-user-page' || outcome === 'typed-blank') {
                // The takeover arrives after the retry query captured the original blank.
                h.browser.tabs.get = async fetchedId => {
                    const snapshot = await get(fetchedId);
                    if (fetchedId !== id) { return snapshot; }
                    h.browser.tabs.get = get;
                    if (outcome === 'stale-user-page') {
                        await h.browser.tabs.update(id, {url:'https://personal.example/'});
                    } else {
                        await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:0, transitionType:'typed'});
                    }
                    return snapshot;
                };
            } else if (outcome === 'relinquished') {
                h.pool.forget(id, true);
            }
            throw removeError;
        };
        if (outcome === 'blank') { await run(h.pool.prepare(1)); }
        else { await assert.rejects(run(h.pool.prepare(1)), removeError); }
        const [ id ] = removals;
        assert.equal(h.pool.size, 0, 'A wrong-mode tab is never admitted, even if removal fails');
        await run(h.activate(1));
        const expected = outcome === 'blank' || outcome === 'second-rejection' ? [id, id] : [id];
        assert.deepEqual(removals, expected, 'Retry only the same blank tab still owned by setup, and only once');
        assert.equal(h.current.get(id)?.url, outcome.endsWith('user-page') ? 'https://personal.example/' :
            outcome === 'blank' ? undefined : 'about:blank');
    }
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
        assert.equal(created(h), 3, 'Concurrent Q requests share the pool and one temporary probe');
        assert.equal(h.current.size, 4, 'The temporary diagnostic tab closes after the check');
        assert.equal(probes(h), 1, 'The timer returns its result without a second read');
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
    {
        const h = harness({slots:1});
        h.current.get(2).url = idleURL;
        await h.pool.initialize();
        const script = h.browser.tabs.executeScript;
        let visible = false;
        h.browser.tabs.executeScript = (id, details) => details.code === 'document.hidden === false'
            ? Promise.resolve([visible]) : script(id, details);
        const hidden = await run(h.pool.prepare(1));
        assert.equal(hidden.background, 'unchecked');
        assert.equal(hidden.problem, 'source_unavailable');
        assert.equal(h.calls.length, 0, 'An app-hidden source must not switch browsing modes or create a probe');
        visible = true;
        const ready = await run(h.pool.prepare(1));
        assert.equal(ready.background, 'running', 'Recovered tabs can be checked when the search becomes visible');
        assert.equal(h.pool.size, 1);
        assert.equal(created(h), 1, 'The manual check reuses the pool and creates only its temporary probe');
        assert.equal(h.current.size, 2, 'The temporary probe is removed');
    }
    {
        const h = harness({wrongMode:true, slots:1});
        h.current.get(2).url = idleURL;
        await h.pool.initialize();
        const result = await run(h.pool.prepare(1));
        assert.equal(result.background, 'unavailable', 'An attempted check is distinct from one never started');
        assert.equal(result.problem, 'background_check_failed');
        assert.equal(h.pool.size, 1, 'Wrong-mode diagnostics preserve the recovered inspection pool');
        assert.equal(h.current.size, 2, 'A nonprivate probe is removed without loading the test URL');
        assert.equal(h.calls.some(c => c[0] === 'update' && c[2].url), false);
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
        await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:0, transitionType:'link'});
        await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:0, transitionType:'auto_subframe'});
        assert.equal(h.pool.size, 2, 'Ambiguous navigation is not fabricated user intent');
        await h.activate(1);
        await run(h.pool.release(id));
        await h.activate(id);
        assert.notEqual(h.pool.acquire(), id, 'An active idle page is not lent out');
        assert.equal(h.pool.size, 2, 'Looking at idle does not confiscate it');
    }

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
        assert.equal(created(h), 1, 'Failed setup stops creating after returning to the source');
    }

    for ( const failure of ['update', 'script', 'foreground', 'paused'] ) {
        const h = harness({backgroundRuns:failure !== 'paused'});
        const update = h.browser.tabs.update;
        const script = h.browser.tabs.executeScript;
        h.browser.tabs.update = async (id, details) => {
            if (details.url === 'https://quer.ee/favicon.svg') {
                if (failure === 'update') { return new Promise(() => {}); }
            }
            return update(id, details);
        };
        h.browser.tabs.executeScript = async (id, details) => {
            if (details.code === 'document.hidden === false') { return script(id, details); }
            if (failure === 'script') { throw Error('Injection unavailable'); }
            if (failure === 'foreground') { return [false]; }
            return script(id, details);
        };
        const result = await run(h.pool.prepare(1));
        assert.equal(result.background, failure === 'paused' ? 'paused' : 'unavailable', failure);
        assert.equal(result.problem, failure === 'paused' ? undefined : 'background_check_failed', failure);
        assert.equal(h.storage[backgroundKey], failure === 'paused' ? 'paused' : undefined, failure);
        assert.equal(h.pool.replenishing, false);
        assert.equal(h.pool.available, 2);
        assert.equal(h.current.get(1).active, true);
    }
    console.log('Passed: probe hangs, injection failures and foreground timers remain retryable, not falsely paused');
    for (const background of ['running', 'paused']) {
        const h = harness({slots:1, backgroundRuns:background === 'running'});
        assert.equal((await run(h.pool.prepare(1))).background, background);
        assert.equal(h.storage[backgroundKey], background);

        const fresh = harness({slots:1, storage:h.storage});
        fresh.current.get(2).url = idleURL;
        await fresh.pool.initialize();
        assert.equal(fresh.states.at(-1).background, background, 'Initialization publishes the saved result');
        assert.equal((await fresh.pool.status()).ready, background === 'running');
        assert.equal(fresh.calls.length, 0, 'Restart restores the result without creating or probing a tab');

        const execute = fresh.browser.tabs.executeScript;
        fresh.browser.tabs.executeScript = async (id, details) => {
            if (details.code.includes('setTimeout')) { throw Error('Timer injection failed'); }
            return execute(id, details);
        };
        const result = await run(fresh.pool.prepare(1));
        assert.equal(result.background, 'unavailable');
        assert.equal(result.ready, false);
        assert.equal(result.problem, 'background_check_failed');
        assert.equal(fresh.storage[backgroundKey], background, 'An inconclusive retest leaves the saved result alone');
        fresh.browser.tabs.executeScript = execute;
        const before = fresh.calls.length;
        await fresh.activate(1);
        await run(fresh.browser.tabs.onUpdated.emit(1, {status:'complete'}));
        assert.equal((await fresh.pool.status()).background, 'unavailable');
        assert.equal(fresh.calls.length, before, 'No automatic retry follows an inconclusive retest');
    }

    for ( const runs of [true, false] ) {
        const h = harness();
        const documents = new Map();
        let deadlineElapsed = false, deadline;
        h.browser.tabs.executeScript = async (id, details) => {
            if (!documents.has(id)) {
                documents.set(id, vm.createContext({window:{}, document:{
                    get hidden() { return h.current.get(id).active === false; },
                    addEventListener() {}, removeEventListener() {},
                }, setTimeout: callback => { if (runs) { setTimeout(callback, 1000); } }}));
            }
            if (details.code.includes('setTimeout')) {
                deadline = setTimeout(() => { deadlineElapsed = true; }, 6000);
            }
            return [await vm.runInContext(details.code, documents.get(id))];
        };
        assert.equal((await run(h.pool.prepare(1))).background, runs ? 'running' : 'paused',
            'The actual injected scripts distinguish a hidden timer firing from a suspended timer');
        assert.equal(deadlineElapsed, !runs, 'A working timer reports success before the failure deadline');
        clearTimeout(deadline);
    }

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
        assert.equal((await h.pool.status()).background, 'paused', 'Settings return keeps the last measurement');
        assert.equal(probes(h), before, 'No timer runs on settings return');
        assert.equal((await run(h.pool.prepare(1))).background, 'running', 'A later tap retests explicitly');
        assert.equal(probes(h), before + 1);
        assert.equal(h.storage[backgroundKey], 'running', 'A conclusive retest replaces the saved result');
    }
    console.log('Passed: interrupted setup respects user focus; settings return does not retest without a tap');

    for (const outcome of ['retry', 'probe', 'unrelated', 'focus_lost']) {
        const h = harness({slots:1});
        h.current.set(90, {id:90, incognito:true, active:false, url:outcome === 'probe' ? idleURL : 'about:blank'});
        h.current.set(91, {id:91, incognito:false, active:false, url:'https://other.example/'});
        const update = h.browser.tabs.update, switches = [];
        const error = Error('Seed switch failed');
        h.browser.tabs.update = async (id, details) => {
            if (details.active) { switches.push(id); }
            if (id === 2 && details.active) {
                if (outcome !== 'unrelated') { await h.browser.tabs.remove(id); }
                if (outcome === 'focus_lost') { await h.activate(91); }
                throw error;
            }
            return update(id, details);
        };
        if (outcome === 'unrelated') {
            await assert.rejects(run(h.pool.prepare()), thrown => thrown === error);
            assert.deepEqual(switches, [2], 'A failure against a still-live seed is not retried');
        } else if (outcome === 'focus_lost') {
            assert.equal((await run(h.pool.prepare())).problem, 'source_unavailable');
            assert.deepEqual(switches, [2]);
            assert.equal(h.current.get(91).active, true, 'No fallback overrides a newer user focus');
        } else {
            const result = await run(outcome === 'probe' ? h.pool.prepare(1) : h.pool.prepare());
            assert.equal(result.tabsReady, true);
            assert.equal(created(h), 1);
            assert.deepEqual(switches, [2, 90, 1], 'A vanished seed is replaced within the same action');
            if (outcome === 'probe') { assert.equal(result.background, 'running'); }
        }
    }

    for ( const phase of ['setup', 'probe'] ) {
        const h = harness();
        const create = h.browser.tabs.create, update = h.browser.tabs.update;
        let id;
        if (phase === 'setup') {
            h.browser.tabs.create = async details => {
                const tab = await create(details);
                setTimeout(() => {
                    id = tab.id;
                    void update(tab.id, {url:'https://personal.example/typed'});
                    void h.browser.webNavigation.onCommitted.emit({tabId:tab.id, frameId:0, transitionType:'typed'});
                }, 250);
                return tab;
            };
        } else {
            h.browser.tabs.update = async (target, details) => {
                if (details.url === 'https://quer.ee/favicon.svg') {
                    id = target;
                    await update(id, {url:'https://personal.example/typed'});
                    await h.browser.webNavigation.onCommitted.emit({tabId:id, frameId:0, transitionType:'typed'});
                    return {...h.current.get(id)};
                }
                return update(target, details);
            };
        }
        await run(h.pool.prepare(1));
        assert.notEqual(id, undefined);
        assert.equal(h.current.get(id).active, true, 'Setup must not restore focus away from a user navigation');
        assert.equal(h.current.get(id).url, 'https://personal.example/typed');
        if (phase === 'setup') { assert.equal(created(h), 1, 'User navigation interrupts the fill loop'); }
    }

    for (const reset of ['rejected', 'silent']) {
        const h = harness();
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        await h.browser.tabs.update(id, {url:'https://fixture.example/article'});
        const before = h.calls.length;
        h.browser.tabs.update = async () => {
            if (reset === 'rejected') { throw Error('Cannot blank'); }
            return new Promise(() => {});
        };
        assert.equal(await run(h.pool.release(id)), true);
        assert.equal(h.current.has(id), true, 'Keep the working private tab open');
        await h.browser.tabs.onUpdated.emit(id, {url:h.current.get(id).url});
        await h.pool.status();
        assert.equal(h.calls.slice(before).some(c => c[0] === 'remove'), false);
        assert.equal(h.pool.available, 2);
        assert.equal(h.pool.acquire(), id, 'The next inspection can use the same tab');
    }
    {
        const h = harness();
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        h.pool.adopt(id);
        let attempts = 0;
        h.browser.tabs.remove = async tabId => {
            attempts += 1;
            await h.browser.tabs.update(tabId, {url:'https://personal.example/typed'});
            await h.browser.webNavigation.onCommitted.emit({tabId, frameId:0, transitionType:'typed'});
            throw Error('Could not close evidence');
        };
        assert.equal(await run(h.pool.release(id)), true);
        assert.equal(attempts, 1, 'Cleanup must not retry closing evidence that has been relinquished');
        assert.equal(h.current.get(id).url, 'https://personal.example/typed');
    }
} finally {
    mock.timers.reset();
}

{
    const script = readFileSync(new URL('../../src/js/queree/inspection-navigation.js', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../../src/queree-inspection.html', import.meta.url), 'utf8');
    // A messaging bootstrap makes Firefox close idle tabs when the extension updates.
    assert.deepEqual(Array.from(html.matchAll(/<script src="([^"]+)"/g), m => m[1]), ['js/queree/inspection-navigation.js']);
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
