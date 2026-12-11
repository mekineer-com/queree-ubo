import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers';

const old = 'firefox-container-old';
const identities = new Map([[old, { cookieStoreId: old, name: 'Quer.ee' }]]);
const storage = {
    quereeInspectionCookieStoreIds: [old],
};
const tabs = new Map([
    [ 71, { id: 71, hidden: false, cookieStoreId: 'firefox-container-old' } ],
    [ 72, { id: 72, hidden: false, cookieStoreId: 'firefox-container-old' } ],
    [ 73, { id: 73, hidden: true, cookieStoreId: 'firefox-container-old' } ],
    [ 74, { id: 74, hidden: true, cookieStoreId: 'firefox-container-old' } ],
]);
const markers = new Map([ [ 71, true ], [ 74, 'true' ] ]);
const removed = [];
const retries = [];
const originalSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (callback, delay, ...args) => {
    if ( delay !== 30000 ) { return originalSetTimeout(callback, delay, ...args); }
    retries.push(callback);
    return callback;
};
let failLookup = true;
let startupQuery = true;
const startupReason = 'temporary startup query failure: ' + 'x'.repeat(256);
const diagnosticWrites = [];
const diagnosticWrite = Promise.withResolvers();
const created = new Set(), removedIdentities = new Set();
const event = listeners => ({ addListener: listener => listeners.add(listener) });

globalThis.browser = {
    sessions: {
        getTabValue: async (id, key) => {
            assert.equal(key, 'quereeInspection');
            if ( id === 73 ) { throw new Error('marker lookup failed'); }
            return markers.get(id);
        },
    },
    contextualIdentities: {
        create: async details => {
            const identity = { ...details, cookieStoreId: 'firefox-container-new' };
            identities.set(identity.cookieStoreId, identity);
            for ( const listener of created ) { listener({ contextualIdentity: identity }); }
            return identity;
        },
        get: async id => {
            if ( id === old && failLookup ) {
                failLookup = false;
                throw new Error('temporary API failure');
            }
            if ( identities.has(id) === false ) { throw new Error('missing'); }
            return identities.get(id);
        },
        query: async ( ) => {
            if ( startupQuery ) {
                startupQuery = false;
                throw new Error(startupReason);
            }
            return Array.from(identities.values());
        },
        remove: async id => {
            const identity = identities.get(id);
            if ( identity === undefined ) { throw new Error('missing'); }
            identities.delete(id);
            for ( const listener of removedIdentities ) { listener({ contextualIdentity: identity }); }
            return identity;
        },
        onCreated: event(created),
        onRemoved: event(removedIdentities),
        onUpdated: { addListener() {} },
    },
    extension: {
        isAllowedIncognitoAccess: async ( ) => false,
    },
    storage: { local: {
        get: async keys => Object.fromEntries(
            keys.filter(key => storage[key] !== undefined).map(key => [ key, storage[key] ])
        ),
        remove: async keys => {
            for ( const key of Array.isArray(keys) ? keys : [ keys ]) {
                delete storage[key];
            }
        },
        set: async values => {
            if ( Object.hasOwn(values, 'quereeStartupContainerFailure') ) {
                diagnosticWrites.push(values.quereeStartupContainerFailure);
                await diagnosticWrite.promise;
            }
            Object.assign(storage, values);
        },
    } },
    tabs: {
        query: async ({ cookieStoreId }) => Array.from(tabs.values())
            .filter(tab => tab.cookieStoreId === cookieStoreId),
        remove: async ids => {
            for ( const id of Array.isArray(ids) ? ids : [ ids ]) {
                removed.push(id);
                tabs.delete(id);
            }
        },
    },
};

const startupTime = Date.now();
const {
    createInspectionCookieStore,
    isOrdinaryCookieStore,
    ordinaryCookieStoreIds,
    removeInspectionCookieStore,
} = await import('../../src/js/queree/inspection-context.js');

await new Promise(resolve => setImmediate(resolve));
assert.equal(diagnosticWrites.length, 1, 'Record the startup failure even when retry succeeds');
const diagnostic = diagnosticWrites[0];
assert.equal(diagnostic.reason, startupReason.slice(0, 256));
const failureTime = Date.parse(diagnostic.timestamp);
assert.ok(failureTime >= startupTime && failureTime <= Date.now());
assert.deepEqual(ordinaryCookieStoreIds(), ['firefox-default'], 'Startup retries without a container event');
assert.equal(isOrdinaryCookieStore('firefox-default'), true);
assert.equal(isOrdinaryCookieStore('firefox-container-unknown'), false);
const freshId = await createInspectionCookieStore();
await new Promise(resolve => setImmediate(resolve));
assert.equal(tabs.has(71), false);
assert.deepEqual(removed, [ 71 ], 'Restart closes only the marked inspection tab');
assert.equal(storage.quereeStartupContainerFailure, undefined, 'Recovery does not wait for the diagnostic write');
diagnosticWrite.resolve();
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(storage.quereeStartupContainerFailure, diagnostic);
assert.ok(tabs.has(72), 'Preserve the unmarked user tab in the same container');
assert.ok(tabs.has(73), 'A failed marker lookup cannot authorize closing a tab');
assert.ok(tabs.has(74), 'Only a literal true marker proves ownership');
assert.equal(identities.has('firefox-container-old'), true);
assert.equal(storage.quereeInspectionCookieStoreIds.includes('firefox-container-old'), true);
assert.equal(ordinaryCookieStoreIds().includes('firefox-container-old'), false);
assert.equal(ordinaryCookieStoreIds().includes(freshId), false);
assert.equal(isOrdinaryCookieStore(old), false, 'An owned container being recovered is not ordinary');
assert.equal(isOrdinaryCookieStore(freshId), false);
assert.equal(await removeInspectionCookieStore(freshId), true);
assert.equal(identities.has(freshId), false);

// Only after the user closes the remaining tabs may recovery remove the container.
for ( const id of [ 72, 73, 74 ] ) { tabs.delete(id); }
assert.equal(retries.length, 1);
retries.shift()();
await new Promise(resolve => setImmediate(resolve));
assert.equal(identities.has('firefox-container-old'), false);
assert.equal(storage.quereeInspectionCookieStoreIds, undefined);
assert.deepEqual(removed, [ 71 ]);
globalThis.setTimeout = originalSetTimeout;

const query = browser.contextualIdentities.query;
const stalled = Promise.withResolvers();
browser.contextualIdentities.query = ( ) => {
    browser.contextualIdentities.query = query;
    return stalled.promise;
};
let expireLookup;
globalThis.setTimeout = (callback, delay, ...args) => {
    if ( delay !== 5000 ) { return originalSetTimeout(callback, delay, ...args); }
    expireLookup = callback;
};
for ( const listener of created ) { listener(); }
await new Promise(resolve => setImmediate(resolve));
globalThis.setTimeout = originalSetTimeout;

const ordinary = 'firefox-container-ordinary';
identities.set(ordinary, { cookieStoreId: ordinary });
for ( const listener of created ) { listener(); }
expireLookup?.();
await new Promise(resolve => setImmediate(resolve));
const expected = [ 'firefox-default', ordinary ].sort();
assert.deepEqual(ordinaryCookieStoreIds(), expected, 'A stalled lookup cannot block the queued refresh');

stalled.resolve([{ cookieStoreId: 'firefox-container-stale' }]);
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(ordinaryCookieStoreIds(), expected, 'A timed-out lookup cannot publish stale data');

const geckoFailure = new Error('Firefox container query failed');
browser.contextualIdentities.query = async ( ) => { throw geckoFailure; };
await assert.rejects(createInspectionCookieStore(), reason => reason === geckoFailure);
assert.equal(diagnosticWrites.length, 1, 'Later lookup failures do not overwrite the startup diagnostic');
console.log('Passed: inspection cleanup, container lookup recovery, and late-result rejection');
