import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const tabs = new Map([
    [ 1, { id: 1, hidden: true } ],
    [ 2, { id: 2, hidden: true } ],
    [ 3, { id: 3, hidden: true } ],
    [ 4, { id: 4, hidden: false } ],
]);
const markers = new Map([ [ 1, true ], [ 2, true ], [ 4, true ] ]);
const active = new Set([ 2 ]);
const removed = [];
let onCreated, onUpdated;
let deferMarker;

globalThis.browser = {
    sessions: {
        getTabValue: async id => id === 7
            ? new Promise(resolve => { deferMarker = resolve; })
            : markers.get(id),
        setTabValue: async (id, _key, value) => markers.set(id, value),
    },
    tabs: {
        get: async id => {
            if ( tabs.has(id) === false ) { throw new Error('closed'); }
            return tabs.get(id);
        },
        query: async ( ) => Array.from(tabs.values()).filter(tab => tab.hidden),
        remove: async id => { removed.push(id); tabs.delete(id); },
        onCreated: { addListener: listener => { onCreated = listener; } },
        onUpdated: { addListener: listener => { onUpdated = listener; } },
    },
};

const { markInspectionTab, startInspectionTabRecovery } = await import(
    '../../src/js/queree/inspection-tab-recovery.js'
);
const sweep = startInspectionTabRecovery(id => active.has(id));
await new Promise(resolve => setTimeout(resolve, 0));
assert.deepEqual(removed, [ 1 ], 'Only the tagged, inactive hidden tab is closed');

tabs.set(5, { id: 5, hidden: true });
onCreated(tabs.get(5));
await markInspectionTab(5);
await new Promise(resolve => setTimeout(resolve, 550));
assert.deepEqual(removed, [ 1, 5 ], 'A late restored tag is detected');

tabs.set(6, { id: 6, hidden: true });
active.add(6);
await markInspectionTab(6);
onCreated(tabs.get(6));
onUpdated(6, { status: 'complete' }, tabs.get(6));
await new Promise(resolve => setTimeout(resolve, 550));
assert.deepEqual(removed, [ 1, 5 ], 'Active inspections are never closed');
assert.ok(tabs.has(2) && tabs.has(3) && tabs.has(4));

tabs.set(7, { id: 7, hidden: true });
onUpdated(7, { hidden: true }, tabs.get(7));
while ( deferMarker === undefined ) { await Promise.resolve(); }
active.add(7);
deferMarker(true);
await new Promise(resolve => setTimeout(resolve, 0));
assert.ok(tabs.has(7), 'A tab becoming active during a lookup is preserved');

tabs.set(8, { id: 8, hidden: true });
await markInspectionTab(8);
sweep();
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(tabs.has(8), false, 'A later cleanup retries missed tabs');

console.log('Passed: only abandoned tagged inspection tabs are closed');

const controller = readFileSync(new URL('../../src/js/queree/controller.js', import.meta.url), 'utf8');
const ownedTabs = new Map();
let closeFails = false;
let removeContext = true;
let onRemoved;
const lifecycle = vm.createContext({
    inspectionTabs: ownedTabs,
    browser: { tabs: {
        remove: async id => {
            if ( closeFails ) { throw new Error('close failed'); }
            tabs.delete(id);
        },
        query: async () => Array.from(tabs.values()),
        onRemoved: { addListener: listener => { onRemoved = listener; } },
    } },
    removeInspectionCookieStore: async () => removeContext,
    finishInspectionHistory: async () => { throw new Error('history unavailable'); },
    discardInspectionHistory: () => {},
    detachFromSource: () => {},
    cancelSource: () => {},
    record: (_job, verdict, reasons) => ({ verdict, reasons }),
    setTimeout, clearTimeout,
    resourceCleanupTimeout: 10,
});
vm.runInContext(`
    let activeJobs = 1;
    let dispatchPaused = false;
    let dispatched = 0;
    function dispatch() { dispatched += 1; }
    ${controller.slice(controller.indexOf('function releaseSlot('),
        controller.indexOf('function scheduleCompletion('))}
    ${controller.slice(controller.indexOf('browser.tabs.onRemoved.addListener('),
        controller.indexOf('browser.webNavigation.onErrorOccurred.addListener('))}
`, lifecycle);
const drain = async () => { for ( let i = 0; i < 30; i++ ) { await Promise.resolve(); } };
const newJob = extra => ({
    started: true, finished: false, cookieStoreId: 'firefox-container-test',
    ...extra,
});

let verdict;
const stuckTab = newJob({ tabId: 20, resolve: value => { verdict = value; } });
tabs.set(20, { id: 20, hidden: true });
ownedTabs.set(20, stuckTab);
closeFails = true;
lifecycle.finish(stuckTab, { verdict: 'candidate' });
await drain();
assert.equal(verdict.verdict, 'unresolved');
assert.equal(vm.runInContext('activeJobs', lifecycle), 1,
    'A tab that failed to close still occupies its inspection slot');
assert.ok(ownedTabs.has(20), 'Keep proven ownership until closure is confirmed');
tabs.delete(20);
onRemoved(20);
await drain();
assert.equal(vm.runInContext('activeJobs', lifecycle), 0,
    'Later recovery closure releases the held slot');
onRemoved(20);
await drain();
assert.equal(vm.runInContext('activeJobs', lifecycle), 0, 'Never release a slot twice');

closeFails = false;
removeContext = false;
vm.runInContext('activeJobs = 1', lifecycle);
const dirtyContext = newJob({ resolve: value => { verdict = value; } });
lifecycle.finish(dirtyContext, { verdict: 'candidate' });
await drain();
assert.equal(verdict.verdict, 'unresolved', 'Failed disposable-state removal cannot report success');
assert.equal(vm.runInContext('activeJobs', lifecycle), 0, 'No live tab remains');

removeContext = true;
vm.runInContext('activeJobs = 1', lifecycle);
let createTab;
const delayedTab = newJob({
    tabPromise: new Promise(resolve => { createTab = resolve; }),
    resolve: value => { verdict = value; },
});
lifecycle.finish(delayedTab, { verdict: 'candidate' });
await new Promise(resolve => setTimeout(resolve, 25));
assert.equal(verdict.verdict, 'unresolved', 'Cleanup timeout settles the verdict');
assert.equal(vm.runInContext('activeJobs', lifecycle), 1,
    'An unresolved tab creation cannot free capacity early');
tabs.set(21, { id: 21, hidden: true });
createTab(tabs.get(21));
await drain();
assert.equal(tabs.has(21), false, 'A late-created tab is closed');
assert.equal(vm.runInContext('activeJobs', lifecycle), 0);
assert.equal(ownedTabs.size, 0);
vm.runInContext('activeJobs = 1', lifecycle);
const cleanTab = newJob({ tabId: 22, resolve: value => { verdict = value; } });
tabs.set(22, { id: 22, hidden: true });
ownedTabs.set(22, cleanTab);
lifecycle.finish(cleanTab, { verdict: 'candidate' });
await drain();
assert.equal(verdict.verdict, 'candidate', 'History cleanup remains best effort');
assert.equal(vm.runInContext('activeJobs', lifecycle), 0);
console.log('Passed: cleanup failures and late tab creation retain capacity until actual closure');

let createContext;
lifecycle.createInspectionCookieStore = () => new Promise(resolve => { createContext = resolve; });
lifecycle.inspectionTimeout = 5;
vm.runInContext(controller.slice(controller.indexOf('async function start('),
    controller.indexOf('function dispatch(')), lifecycle);
vm.runInContext('activeJobs = 0', lifecycle);
const stalledContext = newJob({ started: false, resolve: value => { verdict = value; } });
delete stalledContext.cookieStoreId;
const started = lifecycle.start(stalledContext);
await new Promise(resolve => setTimeout(resolve, 30));
assert.equal(verdict.verdict, 'unresolved');
assert.equal(vm.runInContext('activeJobs', lifecycle), 0,
    'Stalled pre-tab context creation must not permanently consume tab capacity');
createContext('firefox-container-late');
await started;
await drain();
assert.equal(stalledContext.tabPromise, undefined, 'A late context cannot create a tab for a finished job');
assert.equal(vm.runInContext('activeJobs', lifecycle), 0);
console.log('Passed: stalled pre-tab context creation settles without blocking later inspections');
