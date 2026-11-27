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
const failureKey = 'quereeMobileInspectionFailures';
const backgroundKey = 'quereeMobileInspectionBackground';
const failures = async h => { await settle(); return h.storage[failureKey] || []; };
const drain = h => run((async () => {
    while (h.pool.replenishing) { await new Promise(resolve => setTimeout(resolve, 250)); }
})());

try {
    for (const [name, prefix] of [['Firefox', 'chrome://geckoview/content/config.xhtml?filter=dom.suspend_inactive.enabled'],
        ['Waterfox', 'about:config?filter=suspend_inactive%7Cxpinstall.signatures.required']]) {
        const h = harness();
        h.browser.runtime.getBrowserInfo = async () => ({ name });
        assert.equal((await run(h.pool.status())).backgroundSettingsURL, prefix);
    }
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
    for (const storageFailure of [undefined, 'get', 'set', 'throw', 'pending']) {
        const h = harness({slots:1, selectNeighbourOnRemove:true});
        if (storageFailure === 'throw') { h.browser.storage.local.get = () => { throw Error('Storage failed'); }; }
        else if (storageFailure === 'pending') { h.browser.storage.local.get = () => new Promise(() => {}); }
        else if (storageFailure) { h.browser.storage.local[storageFailure] = async () => { throw Error('Storage failed'); }; }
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
        ], 'Storage never changes the native tab action sequence or the initialization deadline outcome');
        assert.equal(h.pool.size, 0);
        const records = await failures(h);
        if (storageFailure) { assert.equal(records.length, 0); continue; }
        assert.deepEqual(records.map(r => r.reason), ['waiting_page_initialization_failed']);
        const failed = records[0];
        assert.equal(failed.tabId, 3);
        assert.equal(failed.poolSize, 1, 'Snapshot is taken before the failed new tab is removed');
        assert.equal(failed.owned, true);
        assert.equal(failed.timedOut, true);
        assert.equal(failed.observed.status, 'loading');
        assert.equal(failed.observed.targetMatched, true);
        assert.equal(failed.error.message, 'Inspection tab operation timed out');
        assert.equal(typeof failed.time, 'number');
        assert.doesNotMatch(JSON.stringify(records), /https?:|moz-extension:|example/);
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
        assert.equal((await failures(h))[0].reason, 'created_tab_not_active');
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
        const h = harness({privateTab:false});
        h.storage[failureKey] = Array.from({length:20}, (_, i) => ({reason:'older', time:i}));
        for (let i = 0; i < 23; i++) { await run(h.pool.prepare()); }
        const records = await failures(h);
        assert.equal(records.length, 20, 'Persisted history stays bounded across many failures');
        assert.ok(records.every(r => r.reason === 'private_seed_missing'));
        assert.equal(h.calls.length, 0);
    }
    for (const reason of ['source_unavailable', 'disabled', 'new_tab_lost', 'created_tab_not_private', 'setup_exception']) {
        const h = harness({slots:1, wrongMode:reason === 'created_tab_not_private',
            selectNeighbourOnRemove:reason === 'new_tab_lost'});
        const error = new Error('Native create failed: ' + 'x'.repeat(300));
        if (reason === 'source_unavailable') { h.current.get(1).active = false; }
        if (reason === 'disabled') { h.disable(); }
        if (reason === 'new_tab_lost') {
            const create = h.browser.tabs.create;
            h.browser.tabs.create = async details => {
                const tab = await create(details);
                setTimeout(() => { void h.browser.tabs.remove(tab.id); }, 250);
                return tab;
            };
        }
        if (reason === 'setup_exception') {
            h.browser.tabs.create = async () => { throw error; };
            await assert.rejects(run(h.pool.prepare()), thrown => thrown === error);
        } else { await run(h.pool.prepare()); }
        const record = (await failures(h)).find(r => r.reason === reason);
        assert.ok(record, reason);
        if (reason === 'new_tab_lost') {
            assert.equal(h.current.get(2).active, true, 'External loss leaves the selected neighbour alone');
        }
        if (reason === 'created_tab_not_private') {
            const milestones = ['switchRequestedAt', 'switchResolvedAt', 'waitStartedAt',
                'waitFinishedAt', 'createRequestedAt', 'createResolvedAt'];
            for (let i = 0; i < milestones.length; i++) {
                assert.equal(typeof record.timing[milestones[i]], 'number');
                if (i > 0) { assert.ok(record.timing[milestones[i]] >= record.timing[milestones[i - 1]]); }
            }
            assert.ok(record.time >= record.timing.createResolvedAt);
        }
        if (reason === 'setup_exception') {
            assert.equal(typeof record.timing.createRequestedAt, 'number');
            assert.equal(record.timing.createResolvedAt, undefined);
            assert.equal(record.error.name, 'Error');
            assert.equal(record.error.message.length, 240);
        }
    }
    for (const phase of ['mode_wait', 'created']) {
        const h = harness({slots:1});
        if (phase === 'mode_wait') { setTimeout(() => h.disable(), 500); }
        else {
            const create = h.browser.tabs.create;
            h.browser.tabs.create = async details => { const tab = await create(details); h.disable(); return tab; };
        }
        await run(h.pool.prepare());
        assert.equal(created(h), phase === 'mode_wait' ? 0 : 1);
        assert.equal(h.pool.size, 0);
        assert.ok((await failures(h)).some(r => r.reason === 'disabled' && r.phase === 'creation'));
    }
    console.log('Passed: bounded local diagnostics preserve native actions, exceptions and storage-failure outcomes');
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
    for (const resume of ['activation', 'navigation', 'visibility']) {
        const h = harness({slots:1});
        await run(h.pool.prepare());
        const before = created(h);
        h.setHidden(true);
        await h.browser.tabs.remove(h.pool.acquire());
        await drain(h);
        assert.equal(h.pool.size, 0);
        assert.equal(h.pool.replenishing, false);
        if (resume === 'activation') {
            h.setHidden(false);
            await run(h.activate(2));
        } else if (resume === 'navigation') {
            await h.browser.tabs.update(1, {url:'https://other.example/'});
            await settle();
            await drain(h);
            assert.equal(h.documents.size, 0, 'Loss does not arm a visibility waiter');
            h.setHidden(false);
        } else { h.setHidden(false); }
        await drain(h);
        assert.equal(h.pool.size, 0, `${resume} does not bootstrap a depleted pool`);
        assert.equal(created(h), before);
        const state = await h.pool.status();
        assert.equal(state.tabsReady, false);
        assert.equal(state.needsRefill, false, 'An empty pool is not a partial pool');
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
    for (const failure of ['rejected', 'empty', 'pending']) {
        for (const resume of ['activation', 'navigation']) {
            const h = harness({slots:2});
            await run(h.pool.prepare());
            const inspecting = h.pool.acquire(), before = created(h);
            h.current.get(1).url = 'about:addons';
            const execute = h.browser.tabs.executeScript;
            let attempts = 0;
            h.browser.tabs.executeScript = (id, details) => {
                if (details.code.includes('__quereeRefillVisibility') && id === 1 && h.current.get(id).url === 'about:addons') {
                    attempts++;
                    if (failure === 'rejected') { return Promise.reject(Error('Missing host permission')); }
                    if (failure === 'empty') { return Promise.resolve([]); }
                    return new Promise(() => {});
                }
                if (id !== 1 && id !== 90) { throw Error('Cannot inject into a private seed/helper page'); }
                return execute(id, details);
            };
            h.setSlots(3);
            await run(h.pool.topUp());
            assert.equal(h.pool.replenishing, false);
            assert.equal(h.pool.size, 2, 'Unreadable visibility leaves the existing pool intact');
            assert.equal(h.pool.available, 1, 'The existing busy inspection is still owned');
            assert.equal(created(h), before, 'Injection failure is not permission to create');
            mock.timers.tick(60000);
            await settle();
            assert.equal(attempts, 1, 'Injection rejection, empty results and hangs do not cause runaway retries');
            if (resume === 'activation') {
                h.current.set(90, {id:90, incognito:false, active:false, url:'https://eligible.example/'});
                await run(h.activate(90));
            } else {
                await h.browser.tabs.update(1, {url:'https://eligible.example/'});
                await settle();
            }
            await drain(h);
            assert.equal(h.pool.size, 3, `${failure}: next eligible visible ${resume} resumes refill`);
            assert.equal(created(h), before + 1);
            await run(h.pool.release(inspecting));
            assert.equal(h.pool.available, 3, 'Returning the existing inspection restores the full pool');
        }
    }
    for (const resume of ['message', 'activation', 'navigation', 'query']) {
        const h = harness({slots:1});
        await run(h.pool.prepare());
        h.setSlots(2);
        h.setHidden(true);
        const execute = h.browser.tabs.executeScript;
        let intercepted = false;
        if (resume === 'query') {
            const query = h.browser.tabs.query;
            h.browser.tabs.query = async options => {
                const result = await query(options);
                if (!options.active && !intercepted) {
                    intercepted = true;
                    h.current.set(90, {id:90, incognito:false, active:false, url:'https://eligible.example/'});
                    h.current.get(1).active = false;
                    h.setHidden(false);
                    await h.activate(90);
                }
                return result;
            };
        }
        h.browser.tabs.executeScript = async (id, details) => {
            const result = await execute(id, details);
            if (details.code.includes('__quereeRefillVisibility') && !intercepted) {
                intercepted = true;
                // Deliver the event while executeScript still owes the hidden result.
                if (resume === 'message') { h.setHidden(false); }
                else if (resume === 'activation') {
                    h.current.set(90, {id:90, incognito:false, active:false, url:'https://eligible.example/'});
                    h.current.get(1).active = false;
                    h.setHidden(false);
                    await h.activate(90);
                } else {
                    await h.browser.tabs.update(1, {url:'https://eligible.example/'});
                    h.setHidden(false);
                    await settle();
                }
            }
            return result;
        };
        await run(h.pool.topUp());
        await drain(h);
        assert.equal(h.pool.size, 2, `An in-flight ${resume} is not lost`);
        assert.equal(created(h), 2, 'The deferred wake creates exactly the missing slot');
    }
    {
        const h = harness({slots:1});
        await run(h.pool.prepare());
        h.setHidden(true);
        h.setSlots(2);
        await run(h.pool.topUp());
        h.disable();
        h.setHidden(false);
        await settle();
        assert.equal(created(h), 1, 'A late visibility event rechecks whether inspection is enabled');
        assert.equal(h.pool.replenishing, false);
    }
    for (const supersede of ['manual', 'full']) {
        const h = harness({slots:1, backgroundRuns:false});
        await run(h.pool.prepare(1));
        h.setSlots(2);
        const execute = h.browser.tabs.executeScript;
        h.browser.tabs.executeScript = async () => { throw Error('Injection unavailable'); };
        await run(h.pool.topUp());
        h.browser.tabs.executeScript = execute;
        if (supersede === 'manual') { await run(h.pool.prepare(1)); }
        else { h.setSlots(1); }
        const before = h.calls.length;
        h.current.get(1).url = 'about:config';
        await h.browser.tabs.onUpdated.emit(1, {status:'complete'});
        h.setBackgroundRuns(true);
        h.current.get(1).url = 'https://www.google.com/search?q=test';
        await run(h.browser.tabs.onUpdated.emit(1, {status:'complete'}));
        assert.equal(h.calls.length, before, `${supersede} clears the deferred refill without a settings-return action`);
        assert.equal((await h.pool.status()).background, 'paused');
    }
    for (const interruption of ['missing-active', 'new-active-during-query', 'failed-Q', 'ordinary-close',
        'wrong-mode-hidden', 'wrong-mode-switch', 'wrong-mode-reload', 'wrong-mode-unreadable']) {
        const h = harness({slots:2, firstId:5});
        for (const id of [3, 4]) { h.current.set(id, {id, incognito:true, active:false, url:idleURL}); }
        await h.pool.initialize();
        const kept = h.pool.acquire();
        const query = h.browser.tabs.query, execute = h.browser.tabs.executeScript;
        const wrongMode = interruption.startsWith('wrong-mode-');
        if (interruption === 'missing-active' || interruption === 'new-active-during-query') {
            h.browser.tabs.query = async options => {
                h.browser.tabs.query = query;
                h.current.get(1).active = false;
                const snapshot = await query(options);
                if (interruption === 'new-active-during-query') { await h.activate(1); }
                return snapshot;
            };
        } else if (wrongMode) {
            const create = h.browser.tabs.create, remove = h.browser.tabs.remove;
            h.browser.tabs.create = async details => {
                h.browser.tabs.create = create;
                h.setHidden(true);
                const tab = await create(details);
                h.current.get(tab.id).incognito = tab.incognito = false;
                return tab;
            };
            h.browser.tabs.remove = async id => {
                await remove(id);
                await h.activate(2);
            };
            if (interruption === 'wrong-mode-unreadable') {
                h.browser.tabs.executeScript = async (id, details) => {
                    if (id === 1 && created(h) === 1 && details.code.includes('__quereeRefillVisibility')) {
                        throw Error('Cannot read the old page');
                    }
                    return execute(id, details);
                };
            }
        } else {
            h.setHidden(true);
        }
        await run(h.pool.keep(kept));
        await drain(h);
        assert.equal(h.pool.replenishing, false, 'A deferred replacement does not hold the lock');
        const before = created(h);
        if (interruption === 'missing-active') {
            assert.equal(before, 0);
            await run(h.activate(1));
        } else if (interruption === 'new-active-during-query') {
            assert.equal(before, 1, 'An activation before the no-active reply is not lost');
        } else {
            if (interruption === 'failed-Q') {
                // The original waiter exists, but its message has not arrived yet.
                h.setHidden(false, false);
                h.browser.tabs.executeScript = async (id, details) => {
                    if (details.code === 'document.hidden === false') { h.setHidden(true); }
                    return execute(id, details);
                };
                assert.equal((await run(h.pool.prepare(1))).problem, 'source_unavailable');
                assert.equal(created(h), before, 'An unsuccessful Q may not switch tabs');
            } else if (interruption === 'ordinary-close') {
                await h.browser.tabs.remove(4);
            } else {
                assert.equal(h.current.get(1).active, true, 'The failed attempt returned to its hidden source');
                assert.equal(before, 1, 'The wrong-mode attempt did not retry while hidden');
                if (interruption === 'wrong-mode-switch' || interruption === 'wrong-mode-unreadable') {
                    if (interruption === 'wrong-mode-unreadable') { h.setHidden(false); }
                    h.current.set(90, {id:90, incognito:false, active:false, url:'https://eligible.example/'});
                    await run(h.activate(90));
                    if (interruption === 'wrong-mode-switch') {
                        assert.equal(created(h), 1, 'A different hidden tab does not permit creation');
                    }
                } else if (interruption === 'wrong-mode-reload') {
                    await h.browser.tabs.update(1, {url:h.current.get(1).url});
                    await settle();
                    await drain(h);
                    assert.equal(created(h), 1, 'A hidden reloaded page does not permit creation');
                }
            }
            h.setHidden(false);
        }
        await drain(h);
        assert.equal(h.pool.size, interruption === 'ordinary-close' ? 1 : 2, interruption);
        assert.equal(created(h), wrongMode ? 2 : 1, 'Only one private replacement is shown');
        assert.equal(probes(h), 0);
        if (interruption === 'ordinary-close') {
            await run(h.activate(1));
            assert.equal(created(h), 1, 'Subsequent activation does not replace the ordinary loss');
            await run(h.pool.prepare(1));
            assert.equal(h.pool.size, 2, 'Q can still refill the ordinary loss');
        }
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
        const h = harness({slots:3, firstId:6});
        for (const id of [3, 4]) { h.current.set(id, {id, incognito:true, active:false, url:idleURL}); }
        await h.pool.initialize();
        h.setHidden(true);
        await run(h.pool.keep(h.pool.acquire()));
        h.current.set(5, {id:5, incognito:true, active:false, url:idleURL});
        await h.pool.status();
        assert.equal(h.pool.refillDeferred, false, 'Rediscovery can supply the held slot without creating');
        await h.browser.tabs.remove(4);
        h.setHidden(false);
        await drain(h);
        assert.equal(h.pool.size, 1);
        assert.equal(created(h), 0, 'A spent replacement does not pay for a later ordinary loss');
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
    {
        const h = harness({slots:7, firstId:10});
        for (let id = 3; id < 8; id++) {
            h.current.set(id, {id, incognito:true, active:false, url:idleURL});
        }
        await h.pool.initialize();
        await drain(h);
        assert.equal(h.pool.size, 5, 'Startup recovers existing tabs without topping up');
        assert.equal(created(h), 0);
        assert.equal(h.states.at(-1).needsRefill, true);
        assert.equal(h.current.get(1).active, true);
        assert.equal(h.current.get(2).url, 'https://personal.example/');
        const busy = h.pool.acquire();
        h.setSlots(6);
        await run(h.pool.topUp());
        assert.equal(created(h), 0, 'A decrease does not refill a still-undersized pool');
        h.setSlots(3);
        h.pool.topUp();
        await drain(h);
        assert.equal(h.pool.size, 5, 'Reducing concurrency does not close idle or busy tabs');
        assert.equal(h.states.at(-1).needsRefill, false, 'A lower limit publishes the cleared refill state');
        assert.equal(h.current.has(busy), true);
        h.setSlots(8);
        await run(h.pool.topUp());
        assert.equal(h.pool.size, 8, 'An increased limit fills only the missing slots');
        assert.equal(h.current.has(busy), true);
    }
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
        const h = harness({slots:3});
        h.current.get(2).url = idleURL;
        const restored = await h.pool.status();
        assert.equal(restored.background, 'unchecked', 'Restored tabs do not initiate a timer check');
        assert.equal(restored.needsRefill, true);
        assert.equal(h.pool.size, 1);
        assert.equal(created(h), 0);
        const explicit = await run(h.pool.prepare(1));
        assert.equal(explicit.ready, true);
        assert.equal(explicit.needsRefill, false);
        assert.equal(h.pool.size, 3);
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
    {
        const h = harness({slots:2});
        const update = h.browser.tabs.update;
        let increased = false;
        h.browser.tabs.update = async (id, details) => {
            if (id === 1 && details.active && !increased) {
                increased = true;
                h.setSlots(3);
                h.pool.topUp();
            }
            return update(id, details);
        };
        await run(h.pool.prepare());
        await drain(h);
        assert.equal(h.pool.size, 3, 'A limit increase during setup gets one follow-up refill');
    }
    for (const phase of ['prepare', 'refill']) {
        for (const trigger of ['close', 'increase']) {
            const h = harness({slots:phase === 'prepare' ? 2 : 1});
            if (phase === 'refill') {
                await run(h.pool.prepare());
                h.setSlots(2);
            } else {
                await h.pool.initialize();
            }
            const update = h.browser.tabs.update;
            let triggered = false;
            h.browser.tabs.update = async (id, details) => {
                if (id === 1 && details.active && !triggered) {
                    triggered = true;
                    if (trigger === 'close') {
                        await h.browser.tabs.remove(3);
                    } else {
                        h.setSlots(3);
                        h.pool.topUp();
                    }
                }
                return update(id, details);
            };
            await run(phase === 'prepare' ? h.pool.prepare() : h.pool.topUp());
            await drain(h);
            assert.equal(triggered, true);
            assert.equal(h.pool.size, trigger === 'close' ? 1 : 3,
                `Only an increase during ${phase} restoration gets a follow-up refill`);
        }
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
    {
        const h = harness({slots:2});
        await h.pool.initialize();
        const update = h.browser.tabs.update;
        let increased = false;
        h.browser.tabs.update = async (id, details) => {
            if (details.url === idleURL && !increased) {
                increased = true;
                h.setSlots(3);
                h.pool.topUp();
            }
            return update(id, details);
        };
        await run(h.pool.prepare());
        await drain(h);
        assert.equal(increased, true);
        assert.equal(h.pool.size, 3, 'A limit increase during creation outlives the initial attempt limit');
    }
    {
        const h = harness({slots:1});
        await h.pool.initialize();
        const update = h.browser.tabs.update;
        let closed = false;
        h.browser.tabs.update = async (id, details) => {
            if (id === 1 && details.active && !closed) {
                closed = true;
                await h.browser.tabs.remove(3);
            }
            return update(id, details);
        };
        await run(h.pool.prepare());
        await drain(h);
        assert.equal(closed, true);
        assert.equal(h.pool.size, 0, 'Closing the last tab during source restoration does not schedule a replacement');
    }
    {
        const h = harness({slots:1});
        await run(h.pool.prepare());
        const script = h.browser.tabs.executeScript;
        let checked = false;
        h.browser.tabs.executeScript = async (id, details) => {
            if (details.code.includes('__quereeBackgroundTimer')) {
                const before = created(h);
                h.setSlots(2);
                h.pool.topUp();
                assert.equal(h.pool.replenishing, true);
                return new Promise(resolve => setTimeout(() => {
                    assert.equal(created(h), before, 'An ordinary top-up waits for the diagnostic');
                    checked = true;
                    resolve([{hidden:true, fired:true}]);
                }, 1000));
            }
            return script(id, details);
        };
        await run(h.pool.prepare(1));
        await drain(h);
        assert.equal(checked, true);
        assert.equal(h.pool.size, 2, 'The ordinary top-up resumes after the diagnostic');
    }
    {
        const h = harness({slots:2});
        await run(h.pool.prepare(1));
        const id = h.pool.acquire();
        await run(h.pool.release(id));
        const create = h.browser.tabs.create;
        h.browser.tabs.create = async details => {
            const tab = await create(details);
            tab.incognito = false;
            return tab;
        };
        const before = created(h), diagnostic = probes(h);
        await h.browser.tabs.remove(id);
        h.setSlots(3);
        await run(h.pool.topUp());
        assert.equal(created(h), before + 1, 'A failed refill makes one bounded attempt, not a focus loop');
        assert.equal(h.pool.size, 1);
        assert.notEqual(h.pool.acquire(), undefined, 'Remaining working capacity is still usable');
        assert.equal(probes(h), diagnostic);
        h.browser.tabs.create = create;
        await run(h.pool.prepare(1));
        assert.equal(h.pool.size, 3, 'Explicit Q can retry the failed refill');
    }
    {
        const h = harness({slots:1});
        await run(h.pool.prepare());
        const update = h.browser.tabs.update;
        h.browser.tabs.update = async (id, details) => {
            if (details.url === idleURL) { throw Error('Cannot initialize tab'); }
            return update(id, details);
        };
        const before = created(h);
        h.setSlots(2);
        await run(h.pool.topUp());
        await drain(h);
        assert.equal(created(h), before + 1, 'Failed initialization does not trigger another refill');
        assert.equal(h.pool.size, 1);
    }
    {
        const h = harness({ wrongMode: true });
        const remove = h.browser.tabs.remove;
        h.browser.tabs.remove = async id => {
            await remove(id);
            await h.activate(2);
        };
        await run(h.pool.prepare(1));
        assert.equal(h.current.get(1).active, true, 'Removing a wrong-mode fallback returns to the search, not its neighbour');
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
    {
        const h = harness();
        h.current.get(2).url = idleURL;
        const create = h.browser.tabs.create;
        let failed = false;
        h.browser.tabs.create = details => {
            if ( failed === false ) {
                failed = true;
                h.setSlots(3);
                h.pool.topUp();
                return Promise.reject(new Error('First setup failed'));
            }
            return create(details);
        };
        await assert.rejects(run(h.pool.prepare(1)), /First setup failed/);
        await drain(h);
        assert.equal(h.pool.size, 3, 'An intentional setting increase survives a failed setup');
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
        await run(h.pool.prepare(1));
        const first = h.pool.acquire(), second = h.pool.acquire();
        // Retention includes failures still displaying the idle URL.
        const replacements = [h.pool.keep(first), h.pool.keep(second)];
        assert.equal(h.pool.size, 0, 'Retained evidence is outside working capacity');
        assert.equal(h.pool.replenishing, true, 'Queued work waits only for actual replacement attempts');
        await run(Promise.all(replacements));
        assert.equal(h.pool.replenishing, false);
        assert.equal(h.pool.size, 2, 'Retention automatically restores working capacity');
        assert.equal(h.current.get(1).active, true, 'Replacement restores the search without a manual switch');
        assert.equal(probes(h), 1, 'Refill does not repeat the diagnostic');
        assert.equal(h.current.get(first).url, idleURL);
        assert.equal(h.current.get(second).url, idleURL);
        assert.equal(created(h), 5);
        const replacement = h.pool.acquire();
        assert.equal([first,second].includes(replacement), false);
        await run(Promise.all([h.pool.release(first), h.pool.release(second)]));
        assert.equal(h.current.has(first) || h.current.has(second), false, 'Debug-off closes retained pages');
        await h.browser.tabs.remove(replacement);
        await drain(h);
        const before = created(h);
        await run(h.activate(2));
        assert.equal(h.pool.size, 1, 'Closing a debug replacement leaves only the survivor');
        assert.equal(created(h), before, 'Ordinary switches do not trigger another refill');
    }
    {
        const h = harness({slots:8});
        await run(h.pool.prepare());
        for (let i = 0; i < 3; i++) { await h.browser.tabs.remove(h.pool.acquire()); }
        const first = h.pool.acquire(), second = h.pool.acquire();
        const before = created(h);
        h.setHidden(true);
        await run(Promise.all([h.pool.keep(first), h.pool.keep(second)]));
        assert.equal(h.pool.size, 3);
        assert.equal(created(h), before);
        h.setHidden(false);
        await drain(h);
        assert.equal(h.pool.size, 5, 'Deferred debug keeps replace only the retained slots');
        assert.equal(created(h), before + 2);
        assert.equal((await h.pool.status()).needsRefill, true);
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
        assert.equal(created(h), 1, 'Failed setup stops creating after returning to the source');
        const record = (await failures(h)).find(r => r.reason === 'waiting_page_initialization_failed');
        assert.equal(record.timedOut, false);
        assert.equal(record.error.message, 'Waiting page navigation failed');
    }

    for ( const failure of ['update', 'get', 'redirect', 'script', 'foreground', 'visibleLater', 'missingFired', 'paused'] ) {
        const h = harness({backgroundRuns:failure !== 'paused' && failure !== 'missingFired'});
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
            if (details.code === 'document.hidden === false') { return script(id, details); }
            if (failure === 'script') { throw Error('Injection unavailable'); }
            if (failure === 'foreground') { return [false]; }
            if (failure === 'visibleLater') { return [{hidden:false, fired:true}]; }
            if (failure === 'missingFired' && !details.code.includes('setTimeout')) { return [{hidden:true}]; }
            return script(id, details);
        };
        const result = await run(h.pool.prepare(1));
        assert.equal(result.background, failure === 'paused' ? 'paused' : 'unavailable', failure);
        assert.equal(result.problem, failure === 'paused' ? undefined : 'background_check_failed', failure);
        assert.equal(h.storage[backgroundKey], failure === 'paused' ? 'paused' : undefined, failure);
        assert.equal(h.pool.replenishing, false);
        assert.equal(h.pool.available, 2);
        assert.equal(h.current.get(1).active, true);
        assert.ok(h.states.some(s => s.background === 'checking'), 'Publish checking at the start');
    }
    console.log('Passed: probe hangs, redirects, injection failures and foreground timers remain retryable, not falsely paused');
    {
        const h = harness({slots:1, selectNeighbourOnRemove:true});
        await run(h.pool.prepare());
        const query = h.browser.tabs.query, update = h.browser.tabs.update;
        let id, rejected = false;
        h.browser.tabs.update = async (tabId, details) => {
            if (details.url === 'https://quer.ee/favicon.svg') {
                id = tabId;
                throw Error('Probe navigation failed');
            }
            return update(tabId, details);
        };
        h.browser.tabs.query = async options => {
            if (options.active && id !== undefined && !rejected) {
                rejected = true;
                throw Error('Focus lookup failed during probe cleanup');
            }
            return query(options);
        };
        const reply = await run(h.pool.prepare(1));
        assert.equal(rejected, true);
        assert.equal(reply.problem, 'background_check_failed');
        assert.equal(h.current.has(id), false, 'A rejected focus query does not skip probe cleanup');
        assert.equal(h.pool.size, 1);
        assert.equal(h.pool.replenishing, false);
    }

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
    {
        const h = harness({slots:1, storage:{[backgroundKey]:'unavailable'}});
        h.current.get(2).url = idleURL;
        assert.equal((await h.pool.status()).background, 'unchecked', 'Ignore nonconclusive stored values');
        h.browser.storage.local.set = async () => { throw Error('Storage failed'); };
        assert.equal((await run(h.pool.prepare(1))).background, 'running', 'A failed save does not invalidate the live measurement');
    }
    console.log('Passed: both conclusive results survive restart; inconclusive retests neither write nor retry');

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

    {
        const h = harness({slots:1});
        await run(h.pool.prepare());
        const id = h.pool.acquire();
        assert.equal((await run(h.pool.prepare(1))).background, 'running', 'A busy pool does not postpone the diagnostic');
        assert.equal(h.pool.size, 1);
        await run(h.pool.release(id));
        const before = probes(h);
        await h.activate(2);
        assert.equal(probes(h), before, 'Ordinary tab switches do not restart the probe');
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
        if (moment !== 'permission') {
            assert.ok((await failures(h)).some(r => r.reason === 'focus_lost' && r.phase === 'creation'));
        }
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

    for ( const moment of ['seed', 'restore'] ) {
        const h = harness();
        h.current.set(90, {id:90, incognito:false, active:false, url:'https://other.example/'});
        const query = h.browser.tabs.query;
        let captured = false;
        h.browser.tabs.query = async options => {
            const snapshot = await query(options);
            if (options.active && !captured && (moment === 'seed' || created(h) !== 0)) {
                captured = true;
                await h.activate(90);
            }
            return snapshot;
        };
        await run(h.pool.prepare(1));
        assert.equal(captured, true);
        assert.equal(h.current.get(90).active, true, 'Stale focus-query replies cannot undo a newer user activation');
        if (moment === 'seed') {
            const record = (await failures(h)).find(r => r.reason === 'activation_changed');
            assert.ok(record.queryGeneration < record.activationGeneration);
        }
        assert.equal(probes(h), 0);
    }
    for (const persistent of [false, true]) {
        const h = harness({slots:2});
        await run(h.pool.prepare());
        const update = h.browser.tabs.update;
        let restores = 0;
        h.browser.tabs.update = async (id, details) => {
            if (id === 1 && details.active && (++restores === 1 || persistent)) {
                throw Error('Source activation failed');
            }
            return update(id, details);
        };
        const before = created(h);
        await run(h.pool.keep(h.pool.acquire()));
        await drain(h);
        assert.equal(restores, 2, 'The existing final restore gets one chance after a rejection');
        assert.equal(h.current.get(1).active, !persistent);
        assert.equal(created(h), before + 1, 'A focus failure does not launch another refill');
        assert.ok((await failures(h)).some(r => r.reason === 'source_restore_failed'));
    }

    for ( const failure of ['interrupted', 'no_seed'] ) {
        const h = harness({slots:1});
        await run(h.pool.prepare());
        const id = h.pool.acquire();
        if (failure === 'no_seed') {
            const query = h.browser.tabs.query;
            let removed = false;
            h.browser.tabs.query = async options => {
                if (!removed) {
                    removed = true;
                    await h.browser.tabs.remove(2);
                    await h.browser.tabs.remove(id);
                }
                return query(options);
            };
        } else {
            const query = h.browser.tabs.query;
            h.browser.tabs.query = async options => {
                const snapshot = await query(options);
                if (options.active) { await h.activate(2); }
                return snapshot;
            };
        }
        await run(h.pool.keep(id));
        assert.equal(h.pool.replenishing, false, 'An unsuccessful replacement leaves no phantom wait');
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
    console.log('Passed: bounded cleanup retries, retained evidence protection, deduplicated state revisions and dispatch wakeups');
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
