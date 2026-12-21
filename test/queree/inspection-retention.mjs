import { harness, run } from './mobile-inspection-fixture.mjs';
import assert from 'node:assert/strict';
import { createMobileInspectionTabs } from '../../src/js/queree/mobile-inspection-tabs.js';
import { isSearchResultsPage } from '../../src/js/queree/decision-cache.js';
import { mock } from 'node:test';
import { normalizeShareableURL } from '../../src/js/queree/contribution-core.js';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers';
import vm from 'node:vm';

const controller = readFileSync(new URL('../../src/js/queree/controller.js', import.meta.url), 'utf8');
const section = (from, to) => {
    const start = controller.indexOf(from);
    const end = controller.indexOf(to, start);
    assert.ok(start !== -1 && end > start, `Missing controller region: ${from} to ${to}`);
    return controller.slice(start, end);
};
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture({ mobile = false, debug = true, cancelled = false } = {}) {
    const timers = new Map();
    const calls = [];
    const results = [];
    const pages = new Set([ 10 ]);
    let nextTimer = 0;
    let nextTab = 11;
    const job = { tabId: 10, sourceTabId: 1, started: true, finished: false, cancelled,
        mobileTab: mobile, destinationURL: 'https://inspection.example/', cookieStoreId: mobile ? undefined : 'isolated',
        resolve: result => results.push(result) };
    const state = {
        µb: { hiddenSettings: { quereeKeepUnresolvedTabs: debug } },
        vAPI: { tabs: { select: async id => { calls.push([ 'select', id ]); } } },
        inspectionTabGeneration: 0, activeJobs: 1, inspectionTabs: new Map([[ 10, job ]]), inspectionPopups: new Set(),
        retainedTabs: { add() {}, remove() {}, discard() {}, wait: async () => {}, beforeDiscover: async () => {} },
        sourceLocations: new Map(), cancelSource() {},
        pendingJobs: [], dispatchPaused: false, queueTimer: undefined,
        sessionMalware: new Map(), normalizeShareableURL, isSearchResultsPage, getMalwareGeneration: () => 0,
        queueStallTimeout: 100000, resourceCleanupTimeout: 5000,
        settings: () => ({ simultaneousInspections: 1 }),
        setTimeout: callback => { timers.set(++nextTimer, callback); return nextTimer; },
        clearTimeout: id => timers.delete(id),
        clearRecovery() {}, detachFromSource() {}, cancelJobs() {},
        discardInspectionHistory: id => calls.push([ 'discard-history', id ]),
        finishInspectionHistory: async id => calls.push([ 'history', id ]),
        removeInspectionCookieStore: async id => { calls.push([ 'container', id ]); return true; },
        mobileTabs: { android: mobile, size: 1, available: 0,
            keep: id => { calls.push([ 'mobile-keep', id ]); state.mobileTabs.available = 1; },
            release: async id => {
                calls.push([ 'mobile-release', id ]);
                pages.delete(id);
                state.mobileTabs.available = 1;
                return true;
            },
        },
        browser: { tabs: {
            onRemoved: { addListener: listener => { state.onRemoved = listener; } },
            remove: async id => { pages.delete(id); calls.push([ 'close', id ]); },
            show: async id => { calls.push([ 'show', id ]); },
        } },
        start: next => {
            state.activeJobs += 1;
            next.tabId = nextTab++;
            next.started = true;
            next.mobileTab = mobile;
            next.resolve = result => results.push(result);
            state.inspectionTabs.set(next.tabId, next);
            pages.add(next.tabId);
            calls.push([ 'start', next.tabId ]);
            if ( mobile ) { state.mobileTabs.available -= 1; }
            assert.equal(state.activeJobs, 1, 'Extra retained tabs never increase concurrent inspections');
        },
    };
    const api = vm.runInNewContext(
        section('function rememberMalware(', 'function rememberExclusion(') +
        section('function releaseSlot(', 'function clearRecovery(') +
        section('function finish(', 'function scheduleCompletion(') +
        section('export async function openInspectionTab(', 'export async function filterInspectionPopup(').replace('export ', '') +
        section('function dispatch(', 'function enqueue(') +
        section('browser.tabs.onRemoved.addListener(', 'browser.storage.onChanged.addListener(') +
        ';({finish,dispatch,releaseKeptInspection,openInspectionTab})', state);
    return { state, api, job, calls, results, pages, timers };
}

for ( const [ relay, url, failedRelay ] of [
    [ 'Google', 'https://www.google.com/goto?url=opaque', false ],
    [ 'Google', 'https://www.google.com/goto?url=opaque', true ],
    [ 'Brave', 'https://search.brave.com/go/v1#token', true ],
] ) {
    const f = fixture({ mobile: true });
    let saved;
    f.state.retainedTabs.add = entry => { saved = entry; };
    const publisherURL = failedRelay ? undefined : 'https://birds.example/guide';
    Object.assign(f.job, { url, relay, observedURL: publisherURL || url, publisherURL,
        relayDocument: failedRelay ? relay : undefined });
    const reason = { kind: 'http_error', detail: '429', retry_after: '60' };
    if ( failedRelay ) { reason.relay = relay; }
    f.api.finish(f.job, { verdict: 'unresolved', reasons: [ reason ] });
    assert.deepEqual({ ...saved.reason }, reason);
    assert.equal(saved.final_url, publisherURL, 'Only a publisher address is retained as the destination');
}

for (const helper of ['initial launcher', 'redirect']) {
    const f = fixture({ mobile: true });
    if (helper === 'initial launcher') { f.job.destinationURL = undefined; }
    else { f.job.mobileHop = { navigationId: 1 }; }
    f.api.finish(f.job, { verdict: 'unresolved', reasons: [ { kind: 'navigation_failed' } ] });
    await settle();
    assert.equal(f.results[0].inspection_tab_id, undefined, 'An empty redirect helper is not evidence');
    assert.ok(f.calls.some(call => call[0] === 'mobile-release'));
}

for ( const mobile of [ false, true ] ) {
    const f = fixture({ mobile });
    f.api.finish(f.job, { verdict: 'unresolved' });
    await settle();
    assert.equal(f.results[0].inspection_tab_id, 10, 'Only retained inspection results carry their tab ID');
    assert.equal(await f.api.openInspectionTab(1, 10), true);
    assert.equal(f.pages.size, 1, 'Opening evidence reuses its tab instead of creating another');
    assert.equal(f.calls.some(call => call[0] === 'show'), !mobile, 'Only desktop uses the tab-show API');
    assert.ok(f.calls.some(call => call[0] === 'select' && call[1] === 10));
    const before = f.calls.length;
    assert.equal(await f.api.openInspectionTab(2, 10), false, 'Other search tabs cannot select this result\'s evidence');
    assert.equal(await f.api.openInspectionTab(1, 999), false, 'Closed or unknown tabs are never recreated');
    f.state.µb.hiddenSettings.quereeKeepUnresolvedTabs = false;
    assert.equal(await f.api.openInspectionTab(1, 10), false);
    f.state.µb.hiddenSettings.quereeKeepUnresolvedTabs = true;
    f.job.kept = false;
    assert.equal(await f.api.openInspectionTab(1, 10), false, 'A reused working tab is not debug evidence');
    assert.equal(f.calls.length, before);
}

{
    const f = fixture();
    f.api.finish(f.job, { verdict: 'unresolved' });
    await settle();
    f.pages.delete(10);
    f.state.onRemoved(10);
    await settle();
    assert.equal(f.state.activeJobs, 0);
    assert.ok(f.calls.some(call => call[0] === 'container'),
        'Manually closing a retained desktop tab still removes its container');
}

{
    const f = fixture({ mobile: true });
    f.api.finish(f.job, { verdict: 'unresolved' });
    await settle();
    f.state.mobileTabs.size = 0;
    f.state.mobileTabs.available = 0;
    f.state.mobileTabs.replenishing = true;
    const next = { finished: false };
    f.state.pendingJobs.push(next);
    f.api.dispatch();
    assert.equal(f.state.pendingJobs.length, 1, 'Wait for replacement tabs instead of inventing failed inspections');
    assert.equal(f.state.activeJobs, 0);
    assert.equal(f.state.queueTimer, undefined, 'Waiting for private-tab replacement is not a stalled page');
    f.state.mobileTabs.available = 1;
    f.state.mobileTabs.size = 1;
    f.state.mobileTabs.replenishing = false;
    f.api.dispatch();
    assert.equal(f.state.pendingJobs.length, 0);
    assert.equal(f.state.activeJobs, 1);
}

for ( const [ debug, verdict, cancelled ] of [
    [ false, 'unresolved', false ], [ true, 'candidate', false ],
    [ true, 'unresolved', true ],
] ) {
    const f = fixture({ debug, cancelled });
    f.api.finish(f.job, { verdict });
    await settle();
    assert.equal(f.job.kept, false);
    assert.equal(f.state.activeJobs, 0);
    assert.equal(f.pages.size, 0);
}

async function integratedMobileFixture(slots = 1) {
    const f = fixture({ mobile: true });
    const h = harness({ slots, firstId: 10 });
    Object.assign(f.state, {
        browser: h.browser, createMobileInspectionTabs, queueMicrotask,
        mobileStateRevision: 0, inspectionTimeout: 90000,
        settings: () => ({ enabled: true, simultaneousInspections: slots }),
        record: (_job, verdict, reasons) => ({ verdict, reasons }),
        cancelJobs: (jobs, kind) => {
            for (const job of jobs) { f.api.finish(job, {verdict:'unresolved', reasons:[{kind}]}); }
        },
    });
    h.browser.tabs.sendMessage = async () => {};
    h.browser.tabs.onRemoved.addListener(f.state.onRemoved);
    Object.assign(f.state, {
        observeHistoryCommit() {}, updateSourceLocation() {},
        resetDestination: () => assert.fail('Manual navigation is not a search result'),
        finishKnownDestination: () => assert.fail('Manual navigation is not a search result'),
    });
    vm.runInNewContext(section('browser.webNavigation.onCommitted.addListener(',
        'browser.webNavigation.onHistoryStateUpdated.addListener('), f.state);
    h.pool = vm.runInNewContext(
        section('const mobileTabs = createMobileInspectionTabs(', 'export async function getMobileInspectionState(') +
        ';mobileTabs', f.state);
    f.state.mobileTabs = h.pool;
    vm.runInNewContext(section('async function start(', 'function dispatch('), f.state);
    await run(h.pool.prepare());
    assert.equal(h.pool.acquire(), f.job.tabId);
    const flush = () => run((async () => {
        while (h.pool.replenishing) { await settle(); }
        await settle();
    })());
    return { f, h, flush };
}

mock.timers.enable({ apis: ['setTimeout'] });
try {
    for (const resume of ['visible', 'timeout']) {
        const { f, h, flush } = await integratedMobileFixture();
        h.setHidden(true);
        const next = {url:'https://inspection.example/next', started:false, finished:false,
            sharedLookups:new Set(), resolve: result => f.results.push(result)};
        f.state.pendingJobs.push(next);
        f.api.finish(f.job, {verdict:'unresolved', reasons:[{kind:'incomplete_load'}]});
        await flush();
        assert.equal(h.pool.size, 0);
        assert.equal((await h.pool.status()).replenishing, false, 'Q is not busy while creation is deferred');
        assert.equal(next.finished, false, 'A hidden replacement is not an unavailable pool');
        assert.equal(f.state.pendingJobs[0], next);
        const timer = f.state.queueTimer;
        assert.ok(f.timers.has(timer), 'The existing queue-stall limit still bounds visibility deferral');
        await run(h.browser.tabs.onUpdated.emit(1, {status:'complete'}));
        await flush();
        assert.equal(f.state.queueTimer, timer, 'Dispatch without progress does not restart the deadline');
        if (resume === 'visible') {
            h.setHidden(false);
            await flush();
            assert.equal(next.started, true, 'Visibility lets the same queued job start');
            assert.equal(f.state.queueTimer, undefined);
            f.api.finish(next, {verdict:'candidate'});
        } else if (resume === 'timeout') {
            f.timers.get(timer)();
            await settle();
            assert.equal(next.finished, true);
            assert.equal(f.results.at(-1).reasons[0].kind, 'inspection_queue_stalled');
            assert.equal(h.pool.replenishing, false);
        }
        await flush();
    }
    {
        const { f, h, flush } = await integratedMobileFixture();
        const tabId = f.job.tabId;
        const old = 'https://search-result.example/article';
        const chosen = 'https://personal.example/chosen';
        Object.assign(f.job, { url: old, destinationURL: chosen, observedURL: chosen,
            exclusionReasons: [{ kind:'advertising' }], contributionEpoch:1 });
        Object.assign(f.state, { now:Date.now, deterministicProfile:{} });
        vm.runInNewContext(section('function record(', 'function cachedRecord('), f.state);
        await h.activate(tabId);
        assert.equal(f.job.finished, false, 'Watching is not manual navigation');
        const before = h.calls.length;
        await h.browser.webNavigation.onCommitted.emit({
            tabId, frameId: 0, transitionType: 'typed', url: chosen,
        });
        assert.equal(f.job.finished, true);
        await h.browser.webNavigation.onCommitted.emit({ tabId, frameId:0, transitionType:'link', url:chosen + '/more' });
        await flush();
        const [result] = f.results;
        assert.equal(f.results.length, 1);
        assert.equal(result.url, old);
        assert.equal(result.verdict, 'unresolved');
        assert.equal(result.reasons[0].kind, 'manual_navigation');
        assert.equal(result.inspection_tab_id, undefined, 'Not retained even in debug mode');
        assert.equal(h.calls.slice(before).filter(c => c[0] === 'update' && c[1] === tabId && c[2].url).length, 1);
        assert.equal(h.current.get(tabId).url, h.browser.runtime.getURL('queree-inspection.html'));
        await h.activate(1);
        assert.equal(h.pool.acquire(), tabId);
    }
    {
        const { f, h, flush } = await integratedMobileFixture();
        await h.browser.tabs.update(10, {url:'https://evidence.example/first'});
        await h.activate(10);
        assert.equal(f.job.finished, false, 'Watching an inspection does not cancel or transfer it');
        const next = {url:'https://evidence.example/second', started:false, finished:false,
            resolve: result => f.results.push(result)};
        f.state.pendingJobs.push(next);
        f.api.finish(f.job, {verdict:'unresolved'});
        assert.equal(h.pool.replenishing, true);
        assert.equal(h.pool.size, 0);
        await flush();
        assert.equal(next.started, true, 'Queued work starts automatically on a replacement tab');
        assert.notEqual(next.tabId, 10);
        assert.equal(f.state.activeJobs, 1);
        assert.equal(h.pool.size, 1);
        assert.equal(h.current.get(10).url, 'https://evidence.example/first');
        assert.equal(h.current.get(10).active, true, 'Replacement restores the retained tab being watched');
        assert.equal(h.calls.some(call => call[0] === 'probe'), false, 'Replacement does not retest background execution');
        f.api.finish(next, {verdict:'candidate'});
        f.api.releaseKeptInspection(f.job);
        await flush();
        assert.equal(h.current.has(10), false, 'Releasing evidence closes the retained tab');
        assert.equal(h.pool.size, 1, 'Retained cleanup leaves replacement capacity intact');
        assert.equal(h.current.get(1).url, 'https://www.google.com/search?q=test');
        assert.equal(h.current.get(2).url, 'https://personal.example/');
        assert.equal(f.results.length, 2, 'Retention and cleanup do not emit duplicate results');
    }
} finally {
    mock.timers.reset();
}

console.log('Passed: retained-tab access, cleanup, and mobile replacement ownership');
