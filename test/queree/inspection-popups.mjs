import assert from 'node:assert/strict';
import { markInspectionTab } from '../../src/js/queree/inspection-tab-recovery.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../src/js/tab.js', import.meta.url), 'utf8');
const start = source.indexOf('    const onTabCreated = async function(');
const end = source.indexOf('    const gcPeriod =', start);
assert.ok(start !== -1 && end > start);

const active = new Set([ 1 ]);
const markers = new Map();
const tabs = new Set([ 10, 11, 12, 13, 14 ]);
const calls = [];
let tagFails = false;
let closeFails = false;
let retained = false;
const openingFrames = [];
globalThis.browser = {
    sessions: { setTabValue: async (id, key, value) => {
        calls.push([ 'tag', id ]);
        assert.equal(key, 'quereeInspection');
        if ( tagFails ) { throw new Error('marker write failed'); }
        markers.set(id, value);
        active.delete(1);
    } },
};

// Execute the native production hook without loading the filtering engines.
const onTabCreated = runInNewContext(`${source.slice(start, end)}\nonTabCreated;`, {
    isInspectionTab: id => active.has(id),
    filterInspectionPopup: (source, target, _url, frameId) => {
        calls.push([ 'inspect', source, target ]);
        openingFrames.push(frameId);
        return retained === false;
    },
    markInspectionTab,
    vAPI: { tabs: { remove: async id => {
        calls.push([ 'close', id ]);
        if ( closeFails === false ) { tabs.delete(id); }
    } } },
    popupCandidates: new Map(),
    webext: { webNavigation: { getFrame: async ({ tabId, frameId }) => {
        calls.push([ 'frame', tabId, frameId ]);
        return { url: 'https://ordinary.example/' };
    } } },
    PopupCandidate: class {
        constructor(details) { calls.push([ 'candidate', details.tabId ]); }
    },
    popupCandidateTest: id => calls.push([ 'filter', id ]),
});

await onTabCreated({ sourceTabId: 1, sourceFrameId: 0, tabId: 10 });
assert.deepEqual(calls, [ [ 'inspect', 1, 10 ], [ 'tag', 10 ], [ 'close', 10 ] ]);
assert.equal(markers.get(10), true);
assert.equal(tabs.has(10), false,
    'The popup closes even if the inspection finishes during the marker write');

calls.length = 0;
active.add(1);
tagFails = true;
await onTabCreated({ sourceTabId: 1, sourceFrameId: 0, tabId: 11 });
assert.deepEqual(calls, [ [ 'inspect', 1, 11 ], [ 'tag', 11 ], [ 'close', 11 ] ]);
assert.equal(tabs.has(11), false, 'A failed marker write still closes the popup');
assert.equal(markers.has(11), false);

calls.length = 0;
tagFails = false;
closeFails = true;
await onTabCreated({ sourceTabId: 1, sourceFrameId: 2, tabId: 12 });
assert.deepEqual(calls, [ [ 'inspect', 1, 12 ], [ 'tag', 12 ], [ 'close', 12 ] ]);
assert.equal(tabs.has(12), true);
assert.equal(markers.get(12), true, 'Failed native removal retains the recovery marker');
assert.deepEqual(openingFrames, [ 0, 0, 2 ], 'The native hook preserves the opening frame');
calls.length = 0;
retained = true;
active.add(1);
await onTabCreated({ sourceTabId: 1, sourceFrameId: 0, tabId: 15 });
assert.deepEqual(calls, [ [ 'inspect', 1, 15 ] ], 'Retained debug pages can open links without tagging or closing them');
retained = false;

for ( const sourceTabId of [ 2, undefined ] ) {
    calls.length = 0;
    const tabId = sourceTabId === 2 ? 13 : 14;
    await onTabCreated({ sourceTabId, sourceFrameId: 0, tabId,
        cookieStoreId: 'firefox-container-inspection' });
    assert.deepEqual(calls, [
        [ 'frame', sourceTabId, 0 ], [ 'frame', sourceTabId, 0 ],
        [ 'candidate', tabId ], [ 'filter', tabId ],
    ], 'An ordinary or absent source retains native popup handling, regardless of container');
    assert.equal(tabs.has(tabId), true);
    assert.equal(markers.has(tabId), false);
}

console.log('Passed: inspection popups are marked then closed, ordinary popups retain native handling');
