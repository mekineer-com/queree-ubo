import assert from 'node:assert/strict';

let deleteCount = 0;
let permission = true;
let permissionRemoved;
let visitResponses = [];

globalThis.browser = {
    history: {
        deleteUrl: async ( ) => { deleteCount += 1; },
        getVisits: async ( ) => {
            const response = visitResponses.shift();
            return typeof response === 'function' ? response() : response;
        },
    },
    permissions: {
        contains: async ( ) => permission,
        onRemoved: { addListener: listener => { permissionRemoved = listener; } },
    },
};

const {
    beginInspectionHistory,
    finishInspectionHistory,
    observeHistoryCommit,
    setInspectionHistoryEnabled,
    trackInspectionRedirect,
} = await import('../../src/js/queree/inspection-history.js');

const baseURL = 'https://example.test/inspection-';
let tabId = 0;

async function run({ initial = [], final = [], inspect = true, ordinary = false }) {
    tabId += 1;
    const url = baseURL + tabId;
    visitResponses = [ initial, final ];
    setInspectionHistoryEnabled(true);
    await beginInspectionHistory(tabId, url, true);
    if ( inspect ) { observeHistoryCommit({ tabId, frameId: 0, url }); }
    if ( ordinary ) { observeHistoryCommit({ tabId: 999, frameId: 0, url }); }
    await finishInspectionHistory(tabId);
}

await run({ initial: [ { visitTime: Date.now() - 1000 } ] });
await run({ final: [ { visitTime: Date.now() }, { visitTime: Date.now() } ] });
await run({ final: [ { visitTime: Date.now() } ], ordinary: true });
await run({ final: [ { visitTime: Date.now() } ], inspect: false });
assert.equal(deleteCount, 0);

tabId += 1;
const revokedURL = baseURL + tabId;
visitResponses = [ [], [ { visitTime: Date.now() } ] ];
setInspectionHistoryEnabled(true);
await beginInspectionHistory(tabId, revokedURL, true);
observeHistoryCommit({ tabId, frameId: 0, url: revokedURL });
permission = false;
permissionRemoved({ permissions: [ 'history' ] });
await finishInspectionHistory(tabId);
assert.equal(deleteCount, 0);
permission = true;

let resolveFinalVisits;
tabId += 1;
const raceURL = baseURL + tabId;
visitResponses = [ [], ( ) => new Promise(resolve => { resolveFinalVisits = resolve; }) ];
setInspectionHistoryEnabled(true);
await beginInspectionHistory(tabId, raceURL, true);
observeHistoryCommit({ tabId, frameId: 0, url: raceURL });
const finishing = finishInspectionHistory(tabId);
while ( resolveFinalVisits === undefined ) { await Promise.resolve(); }
setInspectionHistoryEnabled(false);
resolveFinalVisits([ { visitTime: Date.now() } ]);
await finishing;
assert.equal(deleteCount, 0);

await run({ final: ( ) => [ { visitTime: Date.now() } ] });
assert.equal(deleteCount, 1);

tabId += 1;
const sourceURL = baseURL + `${tabId}-source`;
const targetURL = baseURL + `${tabId}-target`;
visitResponses = [ [], [], ( ) => [ { visitTime: Date.now() } ] ];
setInspectionHistoryEnabled(true);
await beginInspectionHistory(tabId, sourceURL, true);
await trackInspectionRedirect(tabId, targetURL);
observeHistoryCommit({ tabId, frameId: 0, url: targetURL });
await finishInspectionHistory(tabId);
assert.equal(deleteCount, 2);
console.log('Passed: guarded history cleanup deletes only its single known visit');
