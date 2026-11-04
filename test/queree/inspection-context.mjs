import assert from 'node:assert/strict';

const identities = new Map([
    [ 'firefox-container-old', {
        cookieStoreId: 'firefox-container-old',
        name: 'Quer.ee',
    } ],
]);
const listeners = {
    created: [],
    removed: [],
    updated: [],
};
const storage = {
    quereeInspectionCookieStoreIds: [ 'firefox-container-old' ],
};
const tabs = new Map([
    [ 71, { id: 71, hidden: false, cookieStoreId: 'firefox-container-old' } ],
]);
let nextContainer = 1;
const getFailures = new Map([[ 'firefox-container-old', 1 ]]);

const event = name => ({
    addListener: listener => listeners[name].push(listener),
});

globalThis.browser = {
    contextualIdentities: {
        create: async details => {
            const identity = {
                ...details,
                cookieStoreId: `firefox-container-new-${nextContainer++}`,
            };
            identities.set(identity.cookieStoreId, identity);
            for ( const listener of listeners.created ) {
                listener({ contextualIdentity: identity });
            }
            return identity;
        },
        get: async id => {
            const failures = getFailures.get(id) || 0;
            if ( failures !== 0 ) {
                getFailures.set(id, failures - 1);
                throw new Error('temporary API failure');
            }
            if ( identities.has(id) === false ) { throw new Error('missing'); }
            return identities.get(id);
        },
        query: async ( ) => Array.from(identities.values()),
        remove: async id => {
            const identity = identities.get(id);
            if ( identity === undefined ) { throw new Error('missing'); }
            identities.delete(id);
            for ( const listener of listeners.removed ) {
                listener({ contextualIdentity: identity });
            }
            return identity;
        },
        onCreated: event('created'),
        onRemoved: event('removed'),
        onUpdated: event('updated'),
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
        set: async values => Object.assign(storage, values),
    } },
    tabs: {
        query: async ({ cookieStoreId }) => Array.from(tabs.values())
            .filter(tab => tab.cookieStoreId === cookieStoreId),
        remove: async ids => {
            for ( const id of Array.isArray(ids) ? ids : [ ids ]) { tabs.delete(id); }
        },
    },
};

const {
    createInspectionCookieStore,
    ordinaryCookieStoreIds,
    removeInspectionCookieStore,
} = await import('../../src/js/queree/inspection-context.js');

const freshId = await createInspectionCookieStore();
assert.equal(tabs.has(71), false);
assert.equal(identities.has('firefox-container-old'), false);
assert.equal(storage.quereeInspectionCookieStoreIds.includes('firefox-container-old'), false);
assert.equal(ordinaryCookieStoreIds().includes('firefox-container-old'), false);
assert.equal(ordinaryCookieStoreIds().includes(freshId), false);
assert.equal(await removeInspectionCookieStore(freshId), true);
assert.equal(identities.has(freshId), false);
console.log('Passed: restart recovery removes proven-owned tabs and containers');
