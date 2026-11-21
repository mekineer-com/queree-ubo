import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const first = 'quereeDecision/0/fast-only';
const second = 'quereeDecision/1/local-only';
const third = 'quereeDecision/1/fast-only';
const unrelated = 'quereeDecision/0z/unrelated';
const fast = new Set([ 'assetCacheRegistry', first, unrelated, third ]);
const local = new Set([ second, 'assetSourceRegistry' ]);
let failLocalScan = false;
const removal = Promise.withResolvers();
const db = {
    transaction(name, mode) {
        const deleted = [];
        const transaction = {
            objectStore: () => ({
                openCursor() {
                    const scanKeys = Array.from(fast).sort();
                    const request = {};
                    let index = 0;
                    const next = () => queueMicrotask(() => {
                        const key = scanKeys[index++];
                        let advanced = false;
                        request.onsuccess({ target: { result: key === undefined ? null : {
                            key,
                            continue() { advanced = true; next(); },
                        } } });
                        if ( advanced === false ) { transaction.oncomplete(); }
                    });
                    next();
                    return request;
                },
                delete: key => deleted.push(key),
            }),
        };
        if ( mode === 'readwrite' ) {
            removal.promise.then(() => {
                for ( const key of deleted ) { fast.delete(key); }
                transaction.oncomplete();
            });
        }
        return transaction;
    },
};
const source = readFileSync(new URL('../../src/js/cachestorage.js', import.meta.url), 'utf8');
const api = vm.runInNewContext(
    source.slice(source.indexOf('const STORAGE_NAME ='), source.indexOf('export default cacheStorage;')) +
    '\ncacheStorage;', {
        indexedDB: { open() {
            const request = {};
            queueMicrotask(() => request.onsuccess({ target: { result: db } }));
            return request;
        } },
        vAPI: { defer: { once: () => new Promise(() => {}) } },
        webext: { storage: { local: {
            async get() {
                if ( failLocalScan ) { throw new Error('storage.local unavailable'); }
                return Object.fromEntries(Array.from(local, key => [ key, true ]));
            },
            async remove(keys) {
                for ( const key of keys ) { local.delete(key); }
            },
        } } },
        ubolog() {},
    }
);
failLocalScan = true;
assert.deepEqual(Array.from(await api.keys(/^quereeDecision\/[01]\//)), [ first, third ]);
failLocalScan = false;
assert.deepEqual(Array.from(await api.keys(/^quereeDecision\/[01]\//)), [ first, third, second ]);

// Exercise removal directly: the cursor fixture models keys, not value reads.
let finished = false;
const removing = api.remove([ first, second, third ]).then(() => { finished = true; });
await new Promise(resolve => setImmediate(resolve));
assert.equal(local.has(second), false, 'storage.local removal has already finished');
assert.equal(finished, false, 'Removal must wait for the IndexedDB transaction');
removal.resolve();
await removing;
assert.deepEqual(Array.from(fast), [ 'assetCacheRegistry', unrelated ]);
assert.deepEqual(Array.from(local), [ 'assetSourceRegistry' ]);

console.log('Passed: mixed IndexedDB key enumeration and committed removal');
