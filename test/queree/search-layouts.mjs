import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import bundled from '../../src/js/queree/search-layouts-v1.json' with { type: 'json' };
import { initializeSearchLayouts, layoutAssetKey as key, searchLayouts } from '../../src/js/queree/search-layouts.js';

// Exercise the native full download and cache commit with a disposable store.
const source = readFileSync(new URL('../../src/js/assets.js', import.meta.url), 'utf8');
let cached, savedRegistry, download, observer, registration, persist = true;
const registry = {};
const assets = {
    addObserver(fn) { observer = fn; },
    async registerAssetSource(id, entry) { assert.equal(id, key); registration = entry; },
    async fromCache(id) { assert.equal(id, key); return savedRegistry?.[key] && cached; },
    async fetchText() { return { content: download, statusText: 'offline' }; },
};
const getRemote = runInNewContext(
    source.slice(source.indexOf('async function assetCacheWrite('), source.indexOf('async function assetCacheRemove(')) +
    source.slice(source.indexOf('async function getRemote('), source.indexOf('assets.put =')) +
    ';getRemote', {
        assets, assetSourceGetDetails: () => registration, assetCacheGetDetails: () => registry[key],
        getContentURLs: () => registration.contentURL, reIsExternalPath: /^https:/,
        stringIsNotEmpty: s => Boolean(s), resourceIsStale: () => false,
        getAssetCacheRegistry: () => registry, saveAssetCacheRegistry() { savedRegistry = structuredClone(registry); },
        registerAssetSource() {}, ubolog() {},
        fireNotification: (topic, details) => observer(topic, details),
        cacheStorage: { async set(bin) {
            if ( !persist ) { return false; }
            assert.deepEqual(Object.keys(bin), [ 'cache/' + key ], 'Keep registry writes separate from the raw layout');
            cached = bin['cache/' + key];
            return true;
        } },
    });
globalThis.document = { documentElement: { matches(selector) {
    if ( selector === 'a >' ) { throw new SyntaxError('incomplete selector'); }
} } };
await initializeSearchLayouts(assets);
assert.equal(searchLayouts(), bundled);
assert.equal(registration.updateAfter, 1);
assert.equal(registration.content, 'text');
assert.doesNotThrow(() => observer('before-asset-cache-write', { assetKey: 'easylist', content: '! a list' }));
for ( const nextSelector of [
    'a[aria-label="Next page"]', 'a[href^="/search?"]', 'a[href*="&start="]', 'h3 + div', 'h3 ~ div',
    'a[data-ved="0ahUKEw.x"]', 'a[title="Más resultados (2)"]', 'a[data-x=""]',
] ) {
    const content = JSON.stringify({ ...bundled, google: { ...bundled.google, nextSelector }, revision: bundled.revision + 1 });
    observer('before-asset-cache-write', { assetKey: key, content });
}
const repair = structuredClone(bundled);
repair.revision++;
repair.google.nextSelector += ', a#mobile-next';
download = JSON.stringify(repair);
assert.equal((await getRemote(key)).error, undefined);
assert.deepEqual(searchLayouts(), repair);
assert.equal((await getRemote(key)).error, undefined, 'An unchanged revision refreshes normally');
const openPage = searchLayouts();
const restart = await import('../../src/js/queree/search-layouts.js?restart');
await restart.initializeSearchLayouts(assets);
assert.deepEqual(restart.searchLayouts(), repair, 'Restart uses the cached repair');
const next = { ...bundled, revision: repair.revision + 1 };
for ( const bad of [
    '', '{', JSON.stringify(bundled), JSON.stringify({ ...bundled, revision: repair.revision }),
    JSON.stringify({ ...next, format: 2 }), JSON.stringify({ ...next, google: {} }),
    JSON.stringify({ ...next, extra: 1 }),
    JSON.stringify({ ...next, google: { ...next.google, offsetParameter: 'page' } }),
    JSON.stringify({ ...next, google: { ...next.google, containerSelector: '#removed' } }),
    ...[ '#title', 'h3[id]', '[jsname="title"]' ].map(headingSelector =>
        JSON.stringify({ ...next, google: { ...next.google, headingSelector } })),
    ...[ 'a >', 'a {color:red}', 'a:has(*)', '.x'.repeat(300), 'a[title="x', 'a[href=x]',
        'a[title="x\ny"]', 'a[title="x\\"]', 'a[title="x"]{}', 'a/**/b', 'a::before' ].map(nextSelector =>
        JSON.stringify({ ...next, google: { ...next.google, nextSelector } })),
] ) {
    download = bad;
    assert.equal((await getRemote(key)).error, 'ENOTFOUND');
    assert.equal(cached, JSON.stringify(repair));
    assert.deepEqual(restart.searchLayouts(), repair);
}
download = JSON.stringify(next);
persist = false;
assert.equal((await getRemote(key)).error, 'ENOTFOUND');
assert.deepEqual(restart.searchLayouts(), repair, 'Failed writes do not activate a revision');
persist = true;
assert.equal((await getRemote(key)).error, undefined);
assert.deepEqual(restart.searchLayouts(), next, 'Restore old contents by publishing a newer revision');
assert.deepEqual(openPage, repair);
observer('after-asset-updated', { assetKey: key });
assert.equal(restart.searchLayouts(), bundled, 'Purging the cached file restores the bundled layouts');
console.log('Passed: native layout update, offline restart, validation, failed write and restoration');
