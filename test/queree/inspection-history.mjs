import assert from 'node:assert/strict';

let deleteCount = 0;
let permission = true;
let permissionRemoved;
let visitResponses = [];
let visitReads = 0;

globalThis.browser = {
    history: {
        deleteUrl: async ( ) => { deleteCount += 1; },
        getVisits: async ( ) => {
            visitReads += 1;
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
    discardInspectionHistory,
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

for ( const interruption of [ 'finish', 'discard', 'disable', 'denied', 'rejected' ] ) {
    tabId += 1;
    setInspectionHistoryEnabled(true);
    let resolvePermission, rejectPermission;
    globalThis.browser.permissions.contains = () => new Promise((resolve, reject) => {
        resolvePermission = resolve;
        rejectPermission = reject;
    });
    const readsBefore = visitReads;
    const beginning = beginInspectionHistory(tabId, baseURL + tabId, true);
    if ( interruption === 'finish' ) { await finishInspectionHistory(tabId); }
    if ( interruption === 'discard' ) { discardInspectionHistory(tabId); }
    if ( interruption === 'disable' ) { setInspectionHistoryEnabled(false); }
    if ( interruption === 'rejected' ) {
        rejectPermission(new Error('Permission check failed'));
    } else {
        resolvePermission(interruption !== 'denied');
    }
    await beginning;
    assert.equal(visitReads, readsBefore, `${interruption}: no late history lookup`);
    assert.equal(trackInspectionRedirect(tabId, baseURL + `${tabId}-late`), undefined,
        `${interruption}: no history owner survives the interrupted initialization`);
}
globalThis.browser.permissions.contains = async () => permission;
await run({ final: () => [ { visitTime: Date.now() } ] });
assert.equal(deleteCount, 3, 'A subsequent live inspection still cleans its own visit');
console.log('Passed: delayed history permission cannot resurrect a finished or discarded owner');

for ( const ordinary of [ false, true ] ) {
    tabId += 1;
    const url = baseURL + tabId;
    let resolveVisits;
    visitResponses = [ () => new Promise(resolve => { resolveVisits = resolve; }) ];
    const beginning = beginInspectionHistory(tabId, url, true);
    while ( resolveVisits === undefined ) { await Promise.resolve(); }
    observeHistoryCommit({ tabId: ordinary ? 999 : tabId, frameId: 0, url });
    resolveVisits([]);
    await beginning;
    observeHistoryCommit({ tabId, frameId: 0, url });
    await finishInspectionHistory(tabId);
    assert.equal(deleteCount, 3, 'A late baseline read cannot unprotect an observed navigation');
}
console.log('Passed: navigation during the initial history read remains protected');
