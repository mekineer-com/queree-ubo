import assert from 'node:assert/strict';
import { normalizeShareableURL } from '../../src/js/queree/contribution-core.js';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers';
import vm from 'node:vm';

const controller = readFileSync(new URL('../../src/js/queree/controller.js', import.meta.url), 'utf8');
const section = (from, to) => controller.slice(controller.indexOf(from), controller.indexOf(to));
const settle = () => new Promise(resolve => setImmediate(resolve));

function fixture({ mobile = false, debug = true, cancelled = false } = {}) {
    const timers = new Map();
    const calls = [];
    const results = [];
    const pages = new Set([ 10 ]);
    let nextTimer = 0;
    let nextTab = 11;
    const job = { tabId: 10, started: true, finished: false, cancelled,
        mobileTab: mobile, cookieStoreId: mobile ? undefined : 'isolated',
        resolve: result => results.push(result) };
    const state = {
        µb: { hiddenSettings: { quereeKeepUnresolvedTabs: debug } },
        activeJobs: 1, inspectionTabs: new Map([[ 10, job ]]), inspectionPopups: new Set(),
        sourceLocations: new Map(), cancelSource() {},
        pendingJobs: [], dispatchPaused: false, queueTimer: undefined,
        sessionMalware: new Map(), normalizeShareableURL,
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
        section('function dispatch(', 'function enqueue(') +
        section('browser.tabs.onRemoved.addListener(', 'browser.storage.onChanged.addListener(') +
        ';({finish,dispatch,releaseKeptInspection})', state);
    return { state, api, job, calls, results, pages, timers };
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
    const f = fixture();
    f.api.finish(f.job, { verdict: 'unresolved' });
    await settle();
    f.state.pendingJobs.push({ finished: true });
    f.api.dispatch();
    await settle();
    assert.equal(f.job.kept, true, 'Canceled queued work must not evict retained evidence');
    assert.equal(f.state.pendingJobs.length, 0);
    assert.equal(f.state.activeJobs, 0);
}

for ( const mobile of [ false, true ] ) {
    const f = fixture({ mobile });
    Object.assign(f.job, {
        navigationId: 1, committedNavigationId: 1, loaded: true,
        destinationURL: 'https://evidence.example/',
        documentURLs: new Set([ 'https://evidence.example/' ]),
    });
    f.api.finish(f.job, { verdict: 'unresolved' });
    await settle();
    const before = { ...f.job, documentURLs: new Set(f.job.documentURLs) };
    const handlers = {};
    const noInspection = () => assert.fail('Finished evidence must not restart inspection');
    vm.runInNewContext(section('browser.tabs.onUpdated.addListener(', 'browser.tabs.onRemoved.addListener('), {
        inspectionTabs: f.state.inspectionTabs, sourceStates: new Map(),
        updateSourceLocation() {}, observeHistoryCommit() {},
        clearRecovery: noInspection, resetDestination: noInspection,
        resetScroll: noInspection, scheduleCompletion: noInspection,
        finishKnownDestination: noInspection, withoutTextDirective: url => url,
        browser: {
            tabs: {
                onUpdated: { addListener: callback => { handlers.updated = callback; } },
                executeScript: noInspection,
            },
            webNavigation: {
                onCommitted: { addListener: callback => { handlers.committed = callback; } },
                onHistoryStateUpdated: { addListener: callback => { handlers.history = callback; } },
            },
        },
    });
    handlers.updated(10, { url: 'https://evidence.example/#exploring', status: 'loading' });
    handlers.updated(10, { status: 'complete' });
    handlers.committed({ tabId: 10, frameId: 0, url: 'https://another.example/' });
    handlers.history({ tabId: 10, frameId: 0, url: 'https://another.example/route' });
    assert.deepEqual(f.job, before, 'Browsing retained evidence leaves the finished job untouched');
    assert.equal(f.pages.has(10), true);
    assert.equal(f.state.inspectionTabs.get(10), f.job);
    assert.equal(f.results.length, 1);
}

for ( const outcome of [ 'retry', 'failed', 'query_failed', 'already_closed' ] ) {
    const f = fixture({ debug: false });
    const errors = [];
    f.state.console = { error: message => errors.push(message) };
    let attempts = 0;
    let queries = 0;
    let releaseRetry;
    f.state.browser.tabs.remove = async id => {
        attempts += 1;
        if ( outcome === 'already_closed' ) { f.pages.delete(id); }
        if ( attempts === 2 && outcome === 'retry' ) {
            await new Promise(resolve => { releaseRetry = resolve; });
            f.pages.delete(id);
            return;
        }
        throw new Error('Close failed');
    };
    f.state.browser.tabs.query = async () => {
        queries += 1;
        if ( outcome === 'query_failed' ) { throw new Error('Query failed'); }
        return Array.from(f.pages, id => ({ id }));
    };
    const next = { finished: false };
    f.state.pendingJobs.push(next);
    f.api.finish(f.job, { verdict: 'candidate' });
    await settle();
    assert.equal(f.results.length, 1, 'Cleanup does not replace or delay the inspection verdict');
    assert.equal(attempts, outcome === 'already_closed' ? 1 : 2);
    if ( outcome === 'retry' ) {
        assert.equal(queries, 1);
        assert.equal(f.state.inspectionTabs.get(10), f.job);
        assert.equal(f.job.slotReleased, undefined, 'Keep capacity until the retry really closes the tab');
        assert.equal(next.started, undefined);
        releaseRetry();
        await settle();
    }
    const closed = outcome === 'retry' || outcome === 'already_closed';
    assert.equal(f.pages.has(10), !closed);
    assert.equal(f.state.inspectionTabs.has(10), !closed);
    assert.equal(f.job.slotReleased === true, closed);
    assert.equal(next.started === true, closed, 'Only a confirmed close frees capacity for queued work');
    assert.equal(f.state.activeJobs, 1);
    assert.equal(errors.length, closed ? 0 : 1, 'Permanent cleanup failure is reported separately');
    assert.ok(f.calls.some(call => call[0] === 'container'));
    assert.equal(f.calls.some(call => call[0] === 'history'), closed);
}

for ( const mobile of [ false, true ] ) {
    const f = fixture({ mobile });
    f.api.finish(f.job, { verdict: 'unresolved' });
    await settle();
    assert.equal(f.job.kept, true);
    assert.equal(f.state.activeJobs, 0, 'Retained evidence is outside working capacity');
    assert.equal(f.state.inspectionTabs.get(10), f.job);
    assert.equal(f.results.length, 1, 'Keeping the page does not delay its result');
    assert.deepEqual(f.calls, mobile ? [[ 'discard-history', 10 ], [ 'mobile-keep', 10 ]] : [[ 'discard-history', 10 ]]);
    const second = { finished: false };
    f.state.pendingJobs.push(second);
    f.api.dispatch();
    await settle();
    assert.equal(f.job.kept, true);
    assert.equal(f.state.activeJobs, 1);
    assert.equal(f.state.pendingJobs.length, 0);
    assert.equal(f.pages.size, 2, 'The next inspection uses a different tab');
    assert.equal(f.state.inspectionTabs.get(10), f.job);
    f.api.finish(second, { verdict: 'unresolved' });
    await settle();
    assert.equal(f.state.activeJobs, 0);
    assert.equal(f.pages.size, 2, 'Two unresolved pages pile up untouched');
    assert.equal(f.results.length, 2, 'Each result is reported once');
    assert.ok(f.calls.every(call => call[0] !== 'close' && call[0] !== 'mobile-release'));
    f.api.releaseKeptInspection(f.job);
    f.api.releaseKeptInspection(second);
    await settle();
    assert.equal(f.state.activeJobs, 0, 'Closing evidence never releases a working slot twice');
    assert.equal(f.pages.size, 0);
    assert.equal(f.state.inspectionTabs.size, 0);
}

{
    const f = fixture({ mobile: true });
    f.api.finish(f.job, { verdict: 'unresolved' });
    await settle();
    let release;
    f.state.mobileTabs.release = () => new Promise(resolve => { release = resolve; });
    f.api.releaseKeptInspection(f.job);
    f.timers.values().next().value();
    await settle();
    release(false);
    await settle();
    assert.equal(f.state.inspectionTabs.get(10), f.job);
    assert.equal(f.state.activeJobs, 0, 'A failed evidence-tab close never stalls working inspections');
    assert.equal(f.job.slotReleased, true);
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

{
    const f = fixture();
    f.state.inspectionTabs.delete(10);
    f.pages.delete(10);
    f.api.finish(f.job, { verdict: 'unresolved' });
    await settle();
    assert.equal(f.job.kept, false, 'A closed tab cannot be retained');
    assert.ok(f.calls.some(call => call[0] === 'container'), 'Closed-tab failure still removes its container');
}

for ( const [ debug, verdict, cancelled ] of [
    [ false, 'unresolved', false ], [ true, 'candidate', false ],
    [ true, 'exclude', false ], [ true, 'unresolved', true ],
] ) {
    const f = fixture({ debug, cancelled });
    f.api.finish(f.job, { verdict });
    await settle();
    assert.equal(f.job.kept, false);
    assert.equal(f.state.activeJobs, 0);
    assert.equal(f.pages.size, 0);
}

for ( const mobile of [ false, true ] ) {
    const f = fixture({ mobile });
    f.api.finish(f.job, { verdict: 'unresolved' });
    await settle();
    f.api.releaseKeptInspection(f.job);
    await settle();
    assert.equal(f.state.activeJobs, 0);
    assert.equal(f.state.inspectionTabs.size, 0);
    if ( mobile ) { assert.deepEqual(f.calls.at(-1), [ 'mobile-release', 10 ]); }
}

{
    const job = { finished: true, kept: true };
    const api = vm.runInNewContext(section('export function filterInspectionRequest(', 'function resetDestination(')
        .replace(/^export /gm, '') + ';({filterInspectionRequest,filterInspectionHeaders})', {
        inspectionTabs: new Map([[ 10, job ]]), inspectionPopups: new Set(),
    });
    for ( const fn of [
        context => api.filterInspectionRequest(context, {}),
        context => api.filterInspectionHeaders(context, [], [], 200, {}, {}),
    ] ) {
        assert.equal(Object.keys(fn({ tabId: 10 }, {})).length, 0,
            'A retained failure may continue loading or be explored manually');
        job.kept = false;
        assert.equal(fn({ tabId: 10 }, {}).cancel, true);
        job.kept = true;
    }
}

{
    const µb = { isReadyPromise: Promise.resolve(), hiddenSettings: { unrelated: 42 },
        changeHiddenSettings(settings) { this.hiddenSettings = settings; } };
    const toggle = vm.runInNewContext(section('export async function toggleKeepUnresolvedTabs(', 'function contextDetails(')
        .replace('export ', '') + ';toggleKeepUnresolvedTabs', { µb });
    assert.equal((await toggle()).keepUnresolvedTabs, true);
    assert.equal((await toggle()).keepUnresolvedTabs, false);
    assert.equal(µb.hiddenSettings.unrelated, 42);

    const commands = readFileSync(new URL('../../src/js/commands.js', import.meta.url), 'utf8');
    const manifest = JSON.parse(readFileSync(new URL('../../platform/firefox/manifest.json', import.meta.url), 'utf8'));
    assert.doesNotMatch(commands, /toggleKeepUnresolvedTabs/);
    assert.equal(manifest.commands['queree-toggle-keep-unresolved'], undefined);
}

{
    const source = readFileSync(new URL('../../src/js/queree/search-results.js', import.meta.url), 'utf8');
    const calls = [];
    let click;
    const heading = { addEventListener(type, listener) { assert.equal(type, 'click'); click = listener; } };
    const state = { keepUnresolvedTabs: true, panel: { querySelector: () => heading },
        vAPI: { messaging: { send: (...args) => calls.push(args) } },
    };
    const api = vm.runInNewContext(
        source.slice(source.indexOf('    function renderInspectionDebugMode('), source.indexOf('    function setMobileInspection(')) +
        source.slice(source.indexOf('    function bindDebugGesture('), source.indexOf('    async function onPageShow(')) +
        ';({renderInspectionDebugMode,bindDebugGesture})', state);
    api.renderInspectionDebugMode();
    assert.equal(heading.textContent, 'Quer.ee (debug)');
    state.keepUnresolvedTabs = false;
    api.renderInspectionDebugMode();
    assert.equal(heading.textContent, 'Quer.ee');
    api.bindDebugGesture(heading);
    const tap = (timeStamp, isTrusted = true) => click({ timeStamp, isTrusted });
    for ( let i = 0; i < 4; i++ ) { tap(i * 150); }
    assert.equal(calls.length, 0, 'Four taps do not toggle debug');
    tap(600, false);
    assert.equal(calls.length, 0, 'Programmatic clicks do not count');
    tap(750);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][1].what, 'toggleKeepUnresolvedTabs');
    for ( let i = 0; i < 5; i++ ) { tap(900 + i * 150); }
    assert.equal(calls.length, 2, 'Another five clicks toggle back without an extra sixth click');
    for ( let i = 0; i < 4; i++ ) { tap(2000 + i * 150); }
    tap(6000);
    assert.equal(calls.length, 2, 'A pause breaks the sequence');
    for ( let i = 1; i < 5; i++ ) { tap(6000 + i * 150); }
    assert.equal(calls.length, 3);
    assert.match(source, /bindDebugGesture\(panel\.querySelector\('strong'\)\)/);
    assert.doesNotMatch(source, /onDebugShortcut|addEventListener\('keydown'/);
}

console.log('Passed: unresolved tabs accumulate outside working capacity; cleanup and five-tap/click debug gestures stay intact');
