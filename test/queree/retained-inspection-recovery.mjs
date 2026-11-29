import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import { createMobileInspectionTabs } from '../../src/js/queree/mobile-inspection-tabs.js';
import { createRetainedInspectionTabs } from '../../src/js/queree/retained-inspection-tabs.js';
import { personalDisplayRecord } from '../../src/js/queree/personal-categories.js';
import { harness } from './mobile-inspection-fixture.mjs';

const key = 'quereeRetainedInspectionTabs';
const page = 'https://www.google.com/search?q=fixture';
const record = { tabId: 2, sourceTabId: 1, sourcePageURL: page,
    url: 'https://result.example/', reason: { kind: 'http_error', detail: '429', retry_after: '120' } };
const controller = readFileSync(new URL('../../src/js/queree/controller.js', import.meta.url), 'utf8');
const event = () => {
    let listener;
    return { addListener(fn) { listener = fn; }, emit(value) { return listener(value); } };
};
function fixture(saved = [ record ], canRestore = async () => true, onRelease = () => {}) {
    const h = harness();
    h.storage[key] = structuredClone(saved);
    h.browser.storage.local.remove = async name => { delete h.storage[name]; };
    h.browser.runtime.onInstalled = event();
    h.browser.runtime.onStartup = event();
    const adopted = new Map();
    const released = [];
    const pool = createMobileInspectionTabs({ ...h.options, beforeDiscover: () => manager.beforeDiscover() });
    const manager = createRetainedInspectionTabs({ browser: h.browser, canRestore,
        adopt: item => { adopted.set(item.tabId, item); pool.adopt(item.tabId); },
        release: id => { released.push(id); adopted.delete(id); onRelease(pool, id); },
        discard: id => { adopted.delete(id); pool.forget(id, true); },
    });
    return { ...h, pool, manager, adopted, released };
}

{
    const f = fixture();
    await f.manager.wait();
    assert.equal(f.adopted.size, 0, 'Ordinary operation never waits for or invents a lifecycle event');
    await f.browser.runtime.onInstalled.emit({ reason: 'update' });
    assert.deepEqual([...f.adopted.keys()], [ 2 ]);
    assert.deepEqual(f.storage[key][0].reason, record.reason);
    await f.browser.runtime.onStartup.emit();
    assert.equal(f.storage[key], undefined, 'A browser restart clears old IDs');
}

{
    const f = fixture();
    const start = readFileSync(new URL('../../src/js/start.js', import.meta.url), 'utf8');
    const µb = { isReadyPromise: new Promise(() => {}), hiddenSettings: { quereeKeepUnresolvedTabs: false } };
    const injected = [];
    const live = { id: 2, url: record.url, incognito: true };
    f.browser.tabs.query = async () => [live];
    f.browser.runtime.getManifest = () => ({ content_scripts: [{ js: ['/js/contentscript.js'] }] });
    µb.tabContextManager = { commit() {} };
    µb.bindTabToPageStore = () => {};
    const init = controller.slice(controller.indexOf('const inspectionTabs ='),
        controller.indexOf('const pendingJobs =')).replace(/^export /gm, '');
    const inspectionCheck = controller.slice(controller.indexOf('export function isInspectionTab('),
        controller.indexOf('function preserveRetainedInspectionLink(')).replace('export ', '');
    const tabsStartup = start.slice(start.indexOf('const initializeTabs ='), start.indexOf('const onVersionReady ='));
    const launch = start.slice(start.indexOf('// Final initialization steps after all needed assets are in memory.'),
        start.indexOf('// Force an update of the context menu'));
    const { run, isInspectionTab } = vm.runInNewContext(init + inspectionCheck + tabsStartup + `
        ({ run: async () => { ${launch} }, isInspectionTab })`, {
        browser: f.browser, µb, createRetainedInspectionTabs, mobileTabs: f.pool,
        scriptletFilteringEngine: { async start() {
            assert.equal(isInspectionTab(2), true, 'Scriptlet startup must see the retained owner');
        } },
        webRequest: { start() {
            assert.equal(isInspectionTab(2), true, 'Network startup must see the retained owner');
        } },
        vAPI: { tabs: { query: f.browser.tabs.query, async executeScript(id, options) {
            injected.push([id, options.file]);
            return [true];
        } } },
    });
    void f.browser.runtime.onInstalled.emit({ reason: 'update' });
    await setImmediate();
    assert.deepEqual(f.storage[key], [record], 'Update cannot discard evidence before debug settings load');
    µb.hiddenSettings.quereeKeepUnresolvedTabs = true;
    await run();
    assert.deepEqual(injected, [], 'The retained tab receives no startup cosmetic injection');
}

for ( const eventName of [ 'closed', 'takeover' ] ) {
    const f = fixture();
    let resolveQuery;
    const snapshot = [...f.current.values()].map(tab => ({ ...tab }));
    f.browser.tabs.query = () => new Promise(resolve => { resolveQuery = resolve; });
    const update = f.browser.runtime.onInstalled.emit({ reason: 'update' });
    while ( resolveQuery === undefined ) { await setImmediate(); }
    let discard;
    if ( eventName === 'closed' ) {
        const begin = controller.indexOf('browser.tabs.onRemoved.addListener(');
        const end = controller.indexOf('// Root failures arrive', begin);
        vm.runInNewContext(controller.slice(begin, end), {
            browser: f.browser, retainedTabs: f.manager, inspectionPopups: new Set(),
            sourceLocations: new Map(), inspectionTabs: new Map(), cancelSource() {},
        });
        f.current.delete(2);
        await f.browser.tabs.onRemoved.emit(2);
        discard = f.manager.wait();
    } else {
        const begin = controller.indexOf('browser.webNavigation.onCommitted.addListener(');
        const end = controller.indexOf('browser.webNavigation.onHistoryStateUpdated.addListener(', begin);
        vm.runInNewContext(controller.slice(begin, end), {
            browser: f.browser, retainedTabs: f.manager, inspectionTabs: new Map(),
            observeHistoryCommit() {}, updateSourceLocation() {},
        });
        await f.browser.webNavigation.onCommitted.emit({
            frameId: 0, tabId: 2, url: 'https://personal.example/', transitionType: 'typed',
        });
        discard = f.manager.wait();
    }
    resolveQuery(snapshot);
    await Promise.all([ update, discard ]);
    assert.equal(f.adopted.size, 0, `${eventName} during discovery removes stale adoption`);
    assert.deepEqual(f.storage[key], [], `${eventName} cannot resurrect a saved record`);
}

{
    const f = fixture();
    await f.browser.runtime.onInstalled.emit({ reason: 'update' });
    const write = f.browser.storage.local.set;
    let writes = 0;
    f.browser.storage.local.set = async values => {
        if ( ++writes === 1 ) { throw Error('Relinquishment write rejected'); }
        await write(values);
    };
    await f.manager.discard(2);
    assert.equal(f.current.has(2), true, 'Relinquishment leaves the user tab open');
    const updated = fixture(f.storage[key]);
    await updated.browser.runtime.onInstalled.emit({ reason: 'update' });
    await updated.manager.clear();
    assert.deepEqual(updated.released, [], 'An update cannot regain ownership after a rejected write');
}

{
    const saved = [ record, { ...record, tabId: 3 }, { ...record, tabId: 4 } ];
    const f = fixture(saved);
    f.current.get(2).url = f.browser.runtime.getURL('queree-inspection.html');
    for ( const id of [ 3, 4, 5 ] ) { f.current.set(id, { ...f.current.get(2), id }); }
    let broken = true;
    const query = f.browser.tabs.query;
    f.browser.tabs.query = async options => {
        if ( broken ) { throw Error('Recovery unavailable'); }
        return query(options);
    };
    await f.browser.runtime.onInstalled.emit({ reason: 'update' });
    await assert.rejects(f.pool.initialize(), /Recovery unavailable/);
    assert.equal(f.pool.acquire(), undefined, 'Unknown ownership blocks lending');
    assert.deepEqual(f.storage[key], saved, 'Failed recovery does not erase evidence records');

    const begin = controller.indexOf('browser.webNavigation.onCommitted.addListener(');
    const end = controller.indexOf('browser.webNavigation.onHistoryStateUpdated.addListener(', begin);
    vm.runInNewContext(controller.slice(begin, end), {
        browser: f.browser, retainedTabs: f.manager, inspectionTabs: new Map(),
        observeHistoryCommit() {}, updateSourceLocation() {},
    });
    await f.browser.webNavigation.onCommitted.emit({
        frameId: 0, tabId: 3, url: f.current.get(3).url, transitionType: 'typed',
    });
    f.current.delete(4);
    await f.manager.discard(4);
    broken = false;
    await f.pool.initialize();
    assert.deepEqual([...f.adopted.keys()], [ 2 ], 'Later discovery recovers only still-owned evidence');
    assert.deepEqual(f.storage[key], [ record ]);
    assert.equal(f.pool.acquire(), 5, 'Relinquished waiting pages cannot be lent after recovery');
    await f.manager.clear();
    assert.deepEqual(f.released, [ 2 ], 'Debug-off does not close the user-owned tab');
}

{
    let resolveRestore;
    const restore = new Promise(resolve => { resolveRestore = resolve; });
    let releasing;
    const f = fixture([ record, ...[ 1, 3, 4 ].map(tabId => ({ ...record, tabId })) ],
        () => restore, (pool, id) => { releasing = pool.release(id); });
    const waiting = { ...f.current.get(2), url: f.browser.runtime.getURL('queree-inspection.html') };
    for ( const id of [ 2, 3, 5 ] ) { f.current.set(id, { ...waiting, id }); }
    let finishRemove;
    const remove = f.browser.tabs.remove;
    f.browser.tabs.remove = async id => {
        await new Promise(resolve => { finishRemove = resolve; });
        await remove(id);
    };
    const update = f.browser.runtime.onInstalled.emit({ reason: 'update' });
    await setImmediate();
    const clear = f.manager.clear();
    const discard = f.manager.discard(3);
    const discover = f.pool.initialize();
    resolveRestore(false);
    await Promise.all([ update, clear, discard, discover ]);
    assert.deepEqual(f.released, [ 2 ], 'Only validated, still-owned evidence is released');
    assert.equal(f.pool.acquire(), 5, 'Only unrelated waiting tabs can be lent during cleanup');
    assert.equal(f.pool.acquire(), undefined);
    finishRemove();
    await releasing;
    assert.deepEqual(f.calls.filter(([ name ]) => name === 'remove'), [[ 'remove', 2 ]],
        'Queued clear uses the normal pool release');
    assert.equal(f.adopted.size, 0);
    assert.equal(f.storage[key], undefined);
}

{
    const f = fixture();
    f.current.get(2).incognito = false;
    await f.browser.runtime.onInstalled.emit({ reason: 'update' });
    assert.equal(f.adopted.size, 0, 'Non-private and missing targets cannot become evidence');
    assert.deepEqual(f.storage[key], []);
}

{
    const h = harness();
    h.current.get(2).url = 'moz-extension://fixture/queree-inspection.html';
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const pool = createMobileInspectionTabs({ ...h.options, beforeDiscover: () => gate });
    const initializing = pool.initialize();
    pool.adopt(2);
    release();
    await initializing;
    assert.equal(pool.acquire(), undefined, 'Retained waiting-page IDs cannot be loaned during discovery');
    assert.equal(pool.size, 0);
}

{
    const begin = controller.indexOf('export async function takeRestoredInspectionDecisions(');
    const end = controller.indexOf('export async function filterInspectionPopup(', begin);
    const code = controller.slice(begin, end).replace(/^export /gm, '');
    const job = { kept: true, restored: true, sourceTabId: 1, sourcePageURL: page, mobileTab: true, requests: new Set() };
    const saved = structuredClone(record);
    saved.final_url = saved.url;
    saved.url = 'https://search.brave.com/go/v1/opaque';
    const f = fixture([ saved ]);
    f.current.get(2).url = 'https://unrelated.example/';
    await f.browser.runtime.onInstalled.emit({ reason: 'update' });
    let sourceURL = page;
    const selects = [];
    const api = vm.runInNewContext(code + ';({ takeRestoredInspectionDecisions, openInspectionTab })', {
        retainedTabs: f.manager,
        inspectionTabs: new Map([[ 2, job ]]), inspectionTabGeneration: 4,
        personalDisplayRecord,
        settings: () => ({ personalCategories: [{ name: 'Show', enabled: true, entries: [ 'result.example/*' ] }] }),
        searchPageURL: value => value,
        browser: { tabs: { get: async () => ({ url: sourceURL, incognito: false }) } },
        µb: { hiddenSettings: { quereeKeepUnresolvedTabs: true } },
        vAPI: { tabs: { select: async id => selects.push(id) } },
    });
    sourceURL = 'https://www.google.com/search?q=other';
    assert.equal((await api.takeRestoredInspectionDecisions(1, sourceURL)).length, 0);
    assert.equal(await api.openInspectionTab(1, 2), false);
    assert.equal(f.adopted.size, 1, 'A different search does not destroy the restored link');
    sourceURL = page;
    const delivered = await api.takeRestoredInspectionDecisions(1, page);
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].inspection_tab_id, 2);
    assert.equal(delivered[0].url, saved.url, 'Recovery still matches the original result URL');
    assert.equal(Object.hasOwn(delivered[0], 'final_url'), false, 'The destination stays in the background');
    assert.deepEqual(delivered[0].personal_category, { name: 'Show', enabled: true },
        'Restored unresolved evidence honors the current personal Show rule');
    assert.equal(delivered[0].reasons[0].retry_after, '120');
    assert.equal(delivered[0].recheck, false, 'The first handoff does not request a fresh check');
    const [ restored ] = await api.takeRestoredInspectionDecisions(1, page);
    assert.deepEqual({ ...restored }, { ...delivered[0], recheck: true });
    assert.equal(await api.openInspectionTab(1, 2), true);
    assert.deepEqual(selects, [ 2 ]);
    await f.manager.decision(2);
    assert.equal(f.storage[key][0].final_url, undefined, 'Retiring the decision drops its destination');
    assert.equal((await api.takeRestoredInspectionDecisions(1, page)).length, 0,
        'A retry retires the restored decision without releasing the evidence tab');
}
console.log('Passed: update-only retained recovery, reloads, private ownership and lifecycle races');
