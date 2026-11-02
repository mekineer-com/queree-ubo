import assert from 'node:assert/strict';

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
