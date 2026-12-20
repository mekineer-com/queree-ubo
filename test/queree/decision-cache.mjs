import {
    adultSourceProfile,
    braveRelayURL,
    canonicalPageURL,
    createDecisionCache,
    decisionPolicyFingerprint,
    isGoogleRelay,
    needsCharacteristicChecks,
    sharedDecisionCompatibility,
    titleTag,
} from '../../src/js/queree/decision-cache.js';
import { matchPersonalCategory } from '../../src/js/queree/personal-categories.js';
import adultSources from '../../src/js/queree/vendor/adult-domains.js';
import assert from 'node:assert/strict';
import { loadAdultSources } from '../../tools/queree-adult-sources.mjs';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import './cachestorage.mjs';

async function cachedVerdict(cache, url, policy) {
    return (await cache.getObservation(url, policy))?.verdict;
}

for ( const [ input, expected ] of [
    [ 'HTTPS://Example.COM:443/Article?utm_source=google&id=7#details', 'https://example.com/Article?id=7#details' ],
    [ 'https://example.com/path?ID=1&UtM_CaMpAiGn=sale&id=2&srsltid=abc', 'https://example.com/path?ID=1&id=2' ],
    [ 'https://example.com/path?ref=friend&source=archive&q=birds&q=bees',
        'https://example.com/path?ref=friend&source=archive&q=birds&q=bees' ],
    [ 'http://example.com/path', 'http://example.com/path' ],
    [ 'not a URL', undefined ],
    [ 'file:///tmp/page.html', undefined ],
    [ 'https://example.com/guide#:~:text=chapter', 'https://example.com/guide' ],
    [ 'https://example.com/guide#/chapter:~:text=section', 'https://example.com/guide#/chapter' ],
    [ 'https://e.com/p?a=b,c:d/e&utm_source=x', 'https://e.com/p?a=b,c:d/e' ],
    [ 'https://e.com/p?flag&utm_source=x', 'https://e.com/p?flag' ],
    [ 'https://e.com/p?a=x%20y&utm_source=x', 'https://e.com/p?a=x%20y' ],
    [ "https://e.com/p?a=~!'()&utm_source=x", 'https://e.com/p?a=~!%27()' ],
    [ 'https://www.bing.com/ck/a?u=opaque', undefined ],
] ) {
    assert.equal(canonicalPageURL(input), expected, input);
}
for ( const host of [ 'google.com', 'www.google.com', 'google.com.pe', 'www.google.com.pe.' ] ) {
    for ( const path of [ 'url', 'goto' ] ) {
        const url = `https://${host}/${path}?url=opaque`;
        assert.equal(isGoogleRelay(new URL(url)), true, url);
        assert.equal(canonicalPageURL(url), undefined, url);
    }
}
for ( const url of [ 'https://google.example/url?q=birds', 'https://www.google.com.example/goto?url=birds' ] ) {
    assert.equal(isGoogleRelay(new URL(url)), false, url);
    assert.equal(canonicalPageURL(url), url, 'Unrelated addresses remain eligible for a saved decision');
}
for ( const url of [ 'https://www.google.com/search?q=birds', 'https://www.bing.com/ck/a',
    'https://search.brave.com/go/v1/birds' ] ) {
    assert.equal(isGoogleRelay(new URL(url)), false, url);
}

class MemoryStorage {
    constructor() {
        this.data = new Map();
        this.setCalls = 0;
    }

    async keys(pattern) {
        return new Set(Array.from(this.data.keys()).filter(key =>
            pattern.test(key)
        ));
    }

    async get(keys) {
        return Object.fromEntries(keys.filter(key => this.data.has(key)).map(
            key => [ key, this.data.get(key) ]
        ));
    }

    async set(bin) {
        this.setCalls += 1;
        for ( const [ key, value ] of Object.entries(bin) ) {
            this.data.set(key, value);
        }
    }

    async remove(keys) {
        for ( const key of [ keys ].flat() ) { this.data.delete(key); }
    }
}

const [ adultSource ] = loadAdultSources();
assert.equal(adultSource.name, 'hagezi_nsfw');
assert.equal(Object.hasOwn(adultSources[0], 'domains'), false,
    'Vendor metadata must not ship a second runtime domain array');
const adultProfile = { adult_lists: [ {
    name: adultSource.name, sha256: adultSource.sha256,
} ] };
const adultCompatibility = await sharedDecisionCompatibility(adultProfile);
assert.equal(adultCompatibility.adult_domain,
    'sha256:3fa29ac936ec5fe3b4ed99b5c036ed16be94306b25e335c7b1c056c380a4324a',
    'Adult compatibility is canonical source-only JSON, with no global policy revision');
assert.equal((await sharedDecisionCompatibility({
    ...adultProfile, engine: 'unrelated change', promotion_lists: [ { sha256: 'd'.repeat(64) } ],
})).adult_domain, adultCompatibility.adult_domain);
assert.deepEqual(adultSourceProfile({ adult_lists: [
    { name: 'z-source', sha256: 'b'.repeat(64), retrieved_at: 'ignored' },
    { name: 'a-source', sha256: 'c'.repeat(64) },
    { name: 'a-source', sha256: 'a'.repeat(64) },
] }), { adult_lists: [
    { name: 'a-source', sha256: 'a'.repeat(64) },
    { name: 'a-source', sha256: 'c'.repeat(64) },
    { name: 'z-source', sha256: 'b'.repeat(64) },
] });
const adultFingerprint = await decisionPolicyFingerprint(adultProfile);
adultProfile.adult_lists[0].retrieved_at = 'ignored';
assert.equal((await sharedDecisionCompatibility(adultProfile)).adult_domain,
    adultCompatibility.adult_domain);
adultProfile.adult_lists[0].sha256 = 'c'.repeat(64);
assert.notEqual((await sharedDecisionCompatibility(adultProfile)).adult_domain,
    adultCompatibility.adult_domain);
assert.notEqual(await decisionPolicyFingerprint(adultProfile), adultFingerprint);
assert.equal((await sharedDecisionCompatibility(adultProfile)).commercial_store,
    adultCompatibility.commercial_store, 'Adult updates must not invalidate other shared reasons');
const fingerprint = await decisionPolicyFingerprint(
    { domain_lists: [ { sha256: 'a'.repeat(64) } ] }
);
const changedFingerprint = await decisionPolicyFingerprint({
    domain_lists: [ { sha256: 'b'.repeat(64) } ],
});
assert.notEqual(fingerprint, changedFingerprint);

let time = Date.UTC(2026, 9, 31);
const rollbackStorage = new MemoryStorage();
const rollbackCache = createDecisionCache(rollbackStorage, { now: ( ) => time });
const pdlFingerprint = await decisionPolicyFingerprint({
    domain_lists: [ { sha256: 'a'.repeat(64) } ],
    corporate_lists: [ { name: 'pdl_companies', sha256: 'b'.repeat(64) } ],
});
for ( const url of [ 'https://en.wikipedia.org/wiki/Example', 'https://urlhaus.abuse.ch/' ] ) {
    await rollbackCache.put([ { url, verdict: 'candidate' } ], fingerprint);
    await rollbackCache.put([ { url, verdict: 'exclude' } ], pdlFingerprint);
    assert.equal(await cachedVerdict(rollbackCache, url, fingerprint), 'candidate');
    assert.equal(await cachedVerdict(rollbackCache, url, pdlFingerprint), 'exclude');
}
await rollbackCache.put([ { url: 'https://example.com/other', verdict: 'exclude' } ], fingerprint);
assert.equal(await cachedVerdict(rollbackCache, 'https://example.com/other', fingerprint), 'exclude');
assert.equal(rollbackStorage.data.size, 5, 'Rollback ignores incompatible verdicts without clearing saved decisions');

const storage = new MemoryStorage();
const cache = createDecisionCache(
    storage,
    { now: ( ) => time, maxEntries: 2 }
);
await cache.put([ {
    url: 'https://example.com/article?utm_source=test',
    verdict: 'candidate',
} ], fingerprint);
const writesAfterPut = storage.setCalls;
const relayURLs = [
    'https://search.brave.com/go/v1/example',
    'https://search.brave.com/go/v1#example',
    'http://search.brave.com:8080/go/v1?example',
    'https://SEARCH.BRAVE.COM./go/v1/example',
];
for ( const url of relayURLs ) {
    assert.equal(braveRelayURL.test(new URL(url).href), true, url);
    assert.equal(await cache.getObservation(url, fingerprint), undefined, url);
}
await cache.put(relayURLs.map(url => ({ url, verdict: 'candidate' })), fingerprint);
assert.equal(storage.setCalls, writesAfterPut, 'Relay addresses must not produce cache writes');
const searchPages = [
    'https://www.google.com/search?q=example', 'https://google.com.pe/search/?q=example',
    'https://bing.com/search?q=example', 'https://WWW.BING.COM./news/search?q=example',
    'https://bing.com/images/search?q=example', 'https://www.bing.com/videos/search/?q=example',
    'http://ecosia.org/search?q=example', 'https://search.brave.com/search?q=example',
];
for ( const url of searchPages ) {
    assert.equal(canonicalPageURL(url), undefined, url);
}
await cache.put(searchPages.map(url => ({ url, verdict: 'exclude' })), fingerprint);
assert.equal(storage.setCalls, writesAfterPut, 'Search result pages must not produce cache writes');
for ( const url of [
    'https://search.brave.com/go/v10/example',
    'https://search.brave.com/help?q=example', 'https://example.com/search?q=example',
    'https://bing.com.example/news/search?q=example', 'https://www.google.com/search/about',
    'https://example.com/images/search?q=example', 'https://www.bing.com/videos/search/help',
    'https://search.brave.com.example/go/v1/example',
    'https://example.com/#https://search.brave.com/go/v1/example',
] ) {
    assert.equal(braveRelayURL.test(url), false, url);
    assert.equal(canonicalPageURL(url), url);
}
assert.equal(
    await cachedVerdict(cache, 'https://example.com/article?fbclid=tracking', fingerprint),
    'candidate'
);
assert.equal(storage.setCalls, writesAfterPut);
assert.equal(
    await cachedVerdict(cache, 'https://example.com/article?edition=print', fingerprint),
    undefined
);
assert.equal(
    await cachedVerdict(cache, 'https://example.com/article', changedFingerprint),
    undefined
);

await cache.put([
    { url: 'https://excluded.example/', verdict: 'exclude' },
    { url: 'https://unresolved.example/', verdict: 'unresolved' },
    { url: 'https://newest.example/', verdict: 'candidate' },
], fingerprint);
assert.equal(storage.data.size, 2);
assert.equal(await cachedVerdict(cache, 'https://unresolved.example/', fingerprint), undefined);

time += 181 * 24 * 60 * 60 * 1000;
assert.equal(await cachedVerdict(cache, 'https://excluded.example/', fingerprint), undefined);
assert.equal(await cache.count(), 0);
await cache.clear();
assert.equal(await cache.count(), 0);
assert.equal(storage.data.size, 0);

const adultStorage = new MemoryStorage();
const adultCache = createDecisionCache(adultStorage, { now: () => time });
const adultURL = 'https://listed.example/page?id=1#/part';
const adultStamp = new Date(time - 170 * 864e5).toISOString();
const routeURL = 'https://example.net/#/one';
const adultReasons = [ {
    kind: 'adult_domain', list: adultSource.name, matched_hostname: 'listed.example',
    request_url: adultURL, title: 'Must not persist',
} ];
await adultCache.put([ {
    url: adultURL, verdict: 'exclude', reasons: adultReasons, observed_at: adultStamp,
} ], adultFingerprint);
assert.deepEqual(await adultCache.getObservation(adultURL, adultFingerprint), {
    verdict: 'exclude', observed_at: adultStamp, reasons: [ { kind: 'adult_domain' } ],
});
assert.equal(JSON.stringify(Array.from(adultStorage.data)).includes('listed.example'), false,
    'Hashed local cache keys must not be paired with plaintext adult hostnames');
assert.deepEqual(Array.from(adultStorage.data.values())[0].slice(3),
    [ [ 'adult_domain' ], null, null ]);
assert.equal(JSON.stringify(Array.from(adultStorage.data)).includes('Must not persist'), false);
assert.equal(await cachedVerdict(adultCache, adultURL, await decisionPolicyFingerprint(adultProfile)), undefined,
    'Removing or changing adult input must invalidate its cached exclusion');
await adultCache.put([ { url: routeURL, verdict: 'exclude', observed_at: adultStamp } ], fingerprint);
assert.equal(await cachedVerdict(adultCache, 'https://example.net/#/two', fingerprint), undefined);
assert.deepEqual(await adultCache.getObservation(routeURL, fingerprint), {
    verdict: 'exclude', observed_at: adultStamp,
}, 'Metadata retains the original server observation age');
assert.equal(await cachedVerdict(adultCache, 'https://sibling.example/page', adultFingerprint), undefined);
assert.equal(await cachedVerdict(adultCache, `${adultURL}/other`, adultFingerprint), undefined);
time += 11 * 864e5;
assert.equal(await cachedVerdict(adultCache, adultURL, adultFingerprint), undefined,
    'Adult evidence expires from its original observation time');
assert.equal(await adultCache.getObservation(routeURL, fingerprint), undefined);
console.log('Passed: adult cache retains only the reason kind and original expiry');

{
    const storage = new MemoryStorage();
    const cache = createDecisionCache(storage, { now: () => time });
    const stamp = new Date(time).toISOString();
    const cases = [
        [ 'advertising', { kind: 'advertising', rule: 'private rule' }, { kind: 'advertising' } ],
        [ 'affiliate_link', { kind: 'affiliate_link' }, { kind: 'affiliate_link' } ],
        [ 'commercial_store', { kind: 'commercial_store' }, { kind: 'commercial_store' } ],
        [ 'adult_domain', { kind: 'adult_domain' }, { kind: 'adult_domain' } ],
        [ 'scam', { kind: 'scam' }, { kind: 'scam' } ],
        [ 'retired-commercial', { kind: 'commercial_domain' }, undefined ],
        [ 'source', { kind: 'source_category', category: 'commercial_corporate', list: 'private list' }, undefined ],
        [ 'search-ad', { kind: 'search_advertising' }, undefined ],
        [ 'unknown', { kind: 'unknown' }, undefined ],
        [ 'bad-category', { kind: 'source_category', category: 'private category' }, undefined ],
    ];
    for ( const [ name, reason, expected ] of cases ) {
        const url = `https://${name}.example/`;
        await cache.put([ { url, verdict: 'exclude', observed_at: stamp, reasons: [ reason ] } ], fingerprint);
        const observation = await cache.getObservation(url, fingerprint);
        if ( reason.kind === 'source_category' ) {
            assert.equal(observation, undefined, 'A category-only hide is not a saved page observation');
            continue;
        }
        assert.deepEqual(observation.reasons, expected === undefined ? undefined : [ expected ], name);
    }
    const raw = JSON.stringify(Array.from(storage.data));
    for ( const secret of [ 'private rule', 'private list', 'private category', 'example/' ] ) {
        assert.equal(raw.includes(secret), false, `Cache must not retain ${secret}`);
    }
    const url = 'https://advertising.example/';
    await cache.put([ { url, verdict: 'exclude', observed_at: stamp } ], fingerprint);
    assert.deepEqual((await cache.getObservation(url, fingerprint)).reasons, [ { kind: 'advertising' } ],
        'A same-observation write without reasons must not erase known evidence');
    time += 1;
    await cache.put([ { url, verdict: 'exclude', observed_at: new Date(time).toISOString() } ], fingerprint);
    assert.equal((await cache.getObservation(url, fingerprint)).reasons, undefined,
        'A genuinely newer observation must not inherit an older reason');
    const reloaded = createDecisionCache(storage, { now: () => time });
    assert.equal(await reloaded.getObservation('https://source.example/', fingerprint), undefined);
    assert.equal((await reloaded.getObservation('https://unknown.example/', fingerprint)).reasons, undefined);
}
console.log('Passed: bounded reason codes, equal-time writes and privacy');

const freshnessTime = Date.UTC(2026, 10, 4, 12, 0, 0, 123);
const day = Math.floor(freshnessTime / 864e5);
for ( const verdict of [ 'candidate', 'exclude' ] ) {
    const freshnessStorage = new MemoryStorage();
    let observationTime = freshnessTime;
    let freshnessCache = createDecisionCache(freshnessStorage, { now: () => observationTime });
    const url = `https://${verdict}.example/page`;
    const opposite = verdict === 'candidate' ? 'exclude' : 'candidate';
    const localWrite = freshnessCache.put([ { url, verdict } ], fingerprint);
    assert.deepEqual(await freshnessCache.getObservation(url, fingerprint), {
        verdict, observed_at: new Date(freshnessTime).toISOString(),
    }, 'Metadata lookup waits for pending completed-inspection writes');
    await localWrite;
    const [ key, value ] = Array.from(freshnessStorage.data)[0];
    assert.match(key, /^quereeDecision\/1\/[a-f0-9]{64}\/[a-f0-9]{64}$/);
    assert.deepEqual(value, [ verdict === 'candidate' ? 'p' : 'x',
        day + (verdict === 'candidate' ? 90 : 180), freshnessTime,
        ...(verdict === 'candidate' ? [ null, null ] : [ [], null, null ]) ]);
    freshnessCache = createDecisionCache(freshnessStorage, { now: () => observationTime });
    const writes = freshnessStorage.setCalls;
    await freshnessCache.put([ {
        url, verdict: opposite, observed_at: new Date(freshnessTime - 1).toISOString(),
    } ], fingerprint);
    assert.equal(await cachedVerdict(freshnessCache, url, fingerprint), verdict,
        'Reloaded cache rejects same-day observations even one millisecond older');
    assert.equal(freshnessStorage.setCalls, writes, 'Rejected stale observations do not write storage');
    if ( verdict === 'candidate' ) {
        await freshnessCache.put([ {
            url, verdict: 'exclude', observed_at: new Date(freshnessTime - 170 * 864e5).toISOString(),
        } ], fingerprint);
        assert.equal(await cachedVerdict(freshnessCache, url, fingerprint), 'candidate',
            'A late shared exclusion must not overwrite a completed local pass');
    }
    const newerStamp = new Date(freshnessTime + 1).toISOString();
    observationTime += 1;
    const newerWrite = freshnessCache.put([ {
        url, verdict: opposite, observed_at: newerStamp,
    } ], fingerprint);
    const staleWrite = freshnessCache.put([ {
        url, verdict, observed_at: new Date(freshnessTime).toISOString(),
    } ], fingerprint);
    await newerWrite;
    await staleWrite;
    assert.deepEqual(await freshnessCache.getObservation(url, fingerprint), {
        verdict: opposite, observed_at: newerStamp,
    }, 'Serialized writes compare observation time, not differing verdict expiration dates');
    await freshnessCache.put([ { url, verdict, observed_at: newerStamp } ], fingerprint);
    assert.equal(await cachedVerdict(freshnessCache, url, fingerprint), verdict,
        'Equal-time writes retain the existing last-write behavior');
    assert.equal(await freshnessCache.getObservation(`${url}/missing`, fingerprint), undefined);
}

{
    const storage = new MemoryStorage();
    let now = freshnessTime;
    const cache = createDecisionCache(storage, { now: () => now });
    const url = 'https://corrected.example/article';
    const tag = await titleTag('corrected.example', 'Article');
    const original = { url, verdict: 'candidate', single_domain: false, single_domain_lenient: true,
        shopping_signals: false, title_tag: tag };
    await cache.put([ original ], fingerprint);
    const saved = await cache.getObservation(url, fingerprint);
    now += 1;
    const replacement = cache.put([ { ...original, shopping_signals: true } ], fingerprint);
    await cache.put([ { url, ...saved, single_domain_lenient: false } ], fingerprint, saved.verdict);
    await replacement;
    const current = await cache.getObservation(url, fingerprint);
    assert.notEqual(current.observed_at, saved.observed_at);
    assert.equal(current.shopping_signals, true);
    assert.equal(current.single_domain_lenient, true, 'A correction cannot modify a replacement row');
    const [ before ] = storage.data.values();
    await cache.put([ { url, ...current, shopping_signals: false, single_domain_lenient: false } ], fingerprint, current.verdict);
    const [ after ] = storage.data.values();
    assert.deepEqual(after, [ ...before.slice(0, 3), [ false, false ], true, tag ]);
    await cache.remove(url, fingerprint);
    await cache.put([ { url, ...current, single_domain_lenient: false } ], fingerprint, current.verdict);
    assert.equal(await cache.getObservation(url, fingerprint), undefined);
}

{
    const storage = new MemoryStorage();
    const url = 'https://partial.example/article';
    const stamp = new Date(freshnessTime).toISOString();
    const cache = createDecisionCache(storage, { now: () => freshnessTime });
    await cache.put([ { url, verdict: 'exclude', observed_at: stamp,
        reasons: [ { kind: 'cross_site_tracking' } ], single_domain: false, shopping_signals: false } ], fingerprint);
    assert.equal([...storage.data.values()][0].length, 6, 'Partial rows keep the existing compact shape');
    const restored = createDecisionCache(storage, { now: () => freshnessTime });
    const partial = await restored.getObservation(url, fingerprint);
    assert.equal(partial.observed_at, stamp);
    assert.equal(needsCharacteristicChecks(partial, {}), false, 'A sufficient enabled reason reuses an existing row');
    assert.equal(needsCharacteristicChecks({ ...partial, reasons: [ { kind: 'advertising' } ] }, {
        requireSingleDomain: true, lenientSingleDomain: true,
    }), false, 'A known advertising exclusion does not need lenient remeasurement');
    assert.equal(needsCharacteristicChecks(partial, { excludeCrossSiteTracking: false }), true,
        'Existing rows do not invent passed Advertising checks');
    const tag = await titleTag('partial.example', 'Article');
    await restored.put([ { url, ...partial, single_domain: undefined, single_domain_lenient: true, title_tag: tag } ], fingerprint);
    assert.deepEqual([...storage.data.values()][0].slice(4), [ [ false, true ], false, tag ]);
    const partialReload = createDecisionCache(storage, { now: () => freshnessTime });
    assert.deepEqual((await partialReload.findByPairs([ tag ], fingerprint)).get(tag), {
        ...partial, single_domain_lenient: true,
    }, 'A trailing tag cannot look like completed checks');
    await restored.put([ { url, ...partial, checks_complete: true } ], fingerprint);
    assert.deepEqual([...storage.data.values()][0].slice(4), [ [ false, true ], false, true, tag ]);
    const complete = await createDecisionCache(storage, { now: () => freshnessTime }).getObservation(url, fingerprint);
    assert.equal(complete.checks_complete, true);
    assert.equal(complete.single_domain, false);
    assert.equal(complete.single_domain_lenient, true);
    assert.equal(needsCharacteristicChecks(complete, { excludeCrossSiteTracking: false }), false);
    await restored.put([ { url, verdict: 'exclude', observed_at: stamp,
        reasons: [ { kind: 'advertising' } ] } ], fingerprint);
    const merged = await restored.getObservation(url, fingerprint);
    assert.deepEqual(merged, { ...complete,
        reasons: [ { kind: 'cross_site_tracking' }, { kind: 'advertising' } ],
    }, 'An equal-time partial observation cannot erase completed checks or known measurements');
    assert.deepEqual((await restored.findByPairs([ tag ], fingerprint)).get(tag), merged);
    const [ key ] = storage.data.keys();
    storage.data.set(key, [ ...storage.data.get(key).slice(0, 6), false, tag ]);
    assert.equal(await createDecisionCache(storage, { now: () => freshnessTime }).getObservation(url, fingerprint), undefined,
        'The optional completion slot accepts only true');
}
console.log('Passed: six-field exclusions survive and only fully checked rows gain a trailing completion marker');

{
    const storage = new MemoryStorage();
    const url = 'https://news.example/article';
    const title = 'A headline with spaces';
    const tag = await titleTag('news.example', title);
    const renamed = await titleTag('news.example', 'A new headline');
    assert.match(tag, /^t[a-f0-9]{64}$/);
    assert.equal(await titleTag('NEWS.EXAMPLE', '  A\theadline\nwith  spaces '), tag);
    assert.notEqual(await titleTag('example', title), tag, 'Do not collapse subdomains');
    assert.notEqual(await titleTag('other.news.example', title), tag);
    assert.notEqual(await titleTag('news.example', title.toLowerCase()), tag, 'Keep title case');

    let now = freshnessTime;
    const cache = createDecisionCache(storage, { now: () => now });
    await cache.put([ { url, verdict: 'candidate', shopping_signals: false } ], fingerprint);
    const saved = await cache.getObservation(url, fingerprint);
    const [ before ] = storage.data.values();
    const generation = cache.writeGeneration;
    now += 864e5;
    const update = cache.tag(`${url}?utm_source=google`, fingerprint, tag, saved.observed_at);
    assert.deepEqual(await cache.findByPairs([ tag ], fingerprint), new Map([[ tag, saved ]]));
    await update;
    assert.deepEqual([...storage.data.values()][0], [ ...before, tag ], 'Tagging cannot renew or change evidence');
    assert.equal(cache.writeGeneration, generation + 1, 'A new tag can invalidate a pending pair lookup');
    const writes = storage.setCalls;
    await cache.tag(url, fingerprint, tag, saved.observed_at);
    await cache.tag(`${url}/missing`, fingerprint, tag, saved.observed_at);
    assert.equal(cache.writeGeneration, generation + 1);
    assert.equal(storage.setCalls, writes);

    await cache.put([ { url, ...saved } ], fingerprint);
    assert.deepEqual((await cache.findByPairs([ tag ], fingerprint)).get(tag), saved);
    await cache.put([ { url, ...saved, title_tag: renamed } ], fingerprint);
    assert.deepEqual(await cache.findByPairs([ tag, renamed ], fingerprint), new Map([[ renamed, saved ]]));
    assert.doesNotMatch(JSON.stringify([...storage.data]), /news\.example|A new headline/);
    const beforeRetag = cache.writeGeneration;
    await cache.tag(url, fingerprint, tag, saved.observed_at);
    assert.deepEqual(await cache.findByPairs([ tag, renamed ], fingerprint), new Map([[ tag, saved ]]));
    assert.equal(cache.writeGeneration, beforeRetag + 1);

    now = (day + 90) * 864e5;
    assert.equal((await cache.findByPairs([ tag ], fingerprint)).size, 0, 'Retagging cannot extend expiry');
    const replacement = cache.put([ { url, verdict: 'candidate' } ], fingerprint);
    const replacementGeneration = cache.writeGeneration;
    const stale = cache.tag(url, fingerprint, renamed, saved.observed_at);
    await replacement;
    await stale;
    assert.equal(cache.writeGeneration, replacementGeneration);
    assert.equal((await cache.findByPairs([ renamed ], fingerprint)).size, 0,
        'A queued stale tag cannot attach to an untagged replacement');
}

{
    const storage = new MemoryStorage();
    let now = freshnessTime;
    const options = { now: () => now, maxEntries: 3 };
    const cache = createDecisionCache(storage, options);
    const first = 'https://edition.example/first';
    const second = 'https://edition.example/second';
    const tag = await titleTag('edition.example', 'Same title');
    const pass = { url: first, verdict: 'candidate', title_tag: tag };
    const exclusion = { url: second, verdict: 'exclude', title_tag: tag };
    await cache.put([ pass ], fingerprint);
    await cache.put([ exclusion ], changedFingerprint);
    const firstObservation = await cache.getObservation(first, fingerprint);
    assert.deepEqual(await cache.findByPairs([ tag, tag ], fingerprint), new Map([[ tag, firstObservation ]]));
    const collision = cache.put([ exclusion ], fingerprint);
    assert.equal((await cache.findByPairs([ tag ], fingerprint)).size, 0, 'A queued second URL makes the tag ambiguous');
    await collision;
    const restored = createDecisionCache(storage, options);
    assert.equal((await restored.findByPairs([ tag ], fingerprint)).size, 0, 'Ambiguity survives restart');
    await restored.remove(second, fingerprint);
    assert.deepEqual((await restored.findByPairs([ tag ], fingerprint)).get(tag), firstObservation);

    now += 864e5;
    await restored.put([ { url: `${first}/new`, verdict: 'candidate' }, { ...exclusion, title_tag: undefined } ], fingerprint);
    assert.equal((await restored.findByPairs([ tag ], fingerprint)).size, 0, 'Evicted observations no longer match');
    assert.equal((await restored.findByPairs([ tag ], changedFingerprint)).get(tag).verdict, 'exclude');
    await restored.clear();
    assert.equal((await restored.findByPairs([ tag ], changedFingerprint)).size, 0);
}
console.log('Passed: hashed title matches are policy-scoped, unambiguous, and never renew observations');

for ( const verdict of [ 'candidate', 'exclude' ] ) {
    const storage = new MemoryStorage();
    const url = 'https://shared.example/article';
    const tag = await titleTag('shared.example', 'Article');
    let now = freshnessTime;
    const options = { now: () => now };
    const cache = createDecisionCache(storage, options);
    const observation = { verdict, observed_at: new Date(now).toISOString(),
        single_domain: false, single_domain_lenient: true, shopping_signals: false,
        ...(verdict === 'exclude' ? { reasons: [ { kind: 'advertising' } ], checks_complete: true } : {}),
    };
    await cache.put([ { url, ...observation, server_sourced: true } ], fingerprint);
    const restored = createDecisionCache(storage, options);
    const saved = await restored.getObservation(url, fingerprint);
    assert.deepEqual(saved, observation, 'Shared rows keep the ordinary observation shape after reload');

    const generation = restored.writeGeneration;
    const writes = storage.setCalls;
    await restored.tag(url, fingerprint, tag, saved.observed_at);
    assert.equal((await restored.findByPairs([ tag ], fingerprint)).size, 0, 'A URL hit cannot tag a shared answer');
    assert.equal(restored.writeGeneration, generation);
    assert.equal(storage.setCalls, writes);

    const corrected = { ...saved, single_domain_lenient: false };
    await restored.put([ { url, ...corrected } ], fingerprint, verdict);
    assert.deepEqual(await restored.getObservation(url, fingerprint), corrected);
    await restored.tag(url, fingerprint, tag, saved.observed_at);
    assert.equal((await restored.findByPairs([ tag ], fingerprint)).size, 0, 'Corrections retain shared provenance');
    await restored.put([ { url, ...corrected, title_tag: tag } ], fingerprint);
    assert.equal((await restored.findByPairs([ tag ], fingerprint)).size, 0, 'An equal-time write cannot retag shared evidence');

    now += 1;
    const local = { ...corrected, observed_at: new Date(now).toISOString() };
    await restored.put([ { url, ...local } ], fingerprint);
    await restored.tag(url, fingerprint, tag, local.observed_at);
    assert.deepEqual((await restored.findByPairs([ tag ], fingerprint)).get(tag), local);
    await restored.put([ { url, ...local, server_sourced: true, title_tag: tag } ], fingerprint);
    assert.equal((await restored.findByPairs([ tag ], fingerprint)).size, 0, 'Shared writes remove equal-time tags');
}
console.log('Passed: shared observations remain URL-only across reloads, corrections and equal-time writes');

for ( const [ reasons, verdict, days ] of [
    [ [], 'uninspected', 90 ],
    [ [ { kind: 'affiliate_publisher', request_url: 'https://file.example/private' } ], 'exclude', 180 ],
    [ [ { kind: 'source_category', category: 'commercial_corporate' } ], 'uninspected', 90 ],
] ) {
    const storage = new MemoryStorage();
    const original = 'https://redirect.example/export';
    const destination = 'https://file.example/report.pdf#page=2';
    const stamp = new Date(freshnessTime).toISOString();
    let now = freshnessTime;
    const cache = createDecisionCache(storage, { now: () => now });
    const tag = await titleTag('file.example', 'Report');
    await cache.put([ { url: original, final_url: destination, domain_only: true,
        verdict: reasons.length ? 'exclude' : 'uninspected', reasons, observed_at: stamp, title_tag: tag,
        document: { body: 'Must not persist' }, shopping_signals: true, single_domain: true,
    } ], fingerprint);
    const restored = createDecisionCache(storage, { now: () => now });
    assert.equal(await restored.getObservation(original, fingerprint), undefined, 'Do not cache the redirect source');
    assert.equal(await restored.getObservation(destination.split('#')[0], fingerprint), undefined,
        'A file hit follows the same address normalization as other saved decisions');
    assert.deepEqual(await restored.getObservation(destination, fingerprint), {
        verdict, domain_only: true, observed_at: stamp,
        ...(verdict === 'exclude' ? { reasons: [ { kind: 'affiliate_publisher' } ] } : {}),
    });
    await restored.tag(destination, fingerprint, tag, stamp);
    assert.equal((await restored.findByPairs([ tag ], fingerprint)).size, 0, 'Files never receive a title tag');
    assert.equal([...storage.data.values()][0].length, 4);
    assert.equal(JSON.stringify([...storage.data]).includes('file.example'), false);
    assert.equal(JSON.stringify([...storage.data]).includes('Must not persist'), false);
    now = (day + days) * 864e5;
    assert.equal(await restored.getObservation(destination, fingerprint), undefined, 'Normal cache expiry');
}
console.log('Passed: local file facts survive reload and expire without storing documents, overrides or redirect sources');

for ( const verdict of [ 'candidate', 'exclude' ] ) {
    for ( const kinds of [ [ 'malware' ], [ 'advertising', 'malware' ],
        [ 'malware', 'adult_domain' ], [ 'source_category', 'malware' ] ] ) {
        const storage = new MemoryStorage();
        const cache = createDecisionCache(storage, { now: () => freshnessTime });
        const url = 'https://synthetic.example/malware';
        await cache.put([ { url, verdict, reasons: kinds.map(kind => ({ kind })) } ], fingerprint);
        assert.equal(await cache.getObservation(url, fingerprint), undefined,
            'No malware-bearing decision may become a reusable cached observation');
        assert.equal(await createDecisionCache(storage).count(), 0);
    }
}
console.log('Passed: malware-bearing decisions never enter persistent cache, including mixed reasons');

for ( const mandatory of [ 'scam', 'adult_domain' ] ) {
    for ( const kinds of [ [ 'commercial_store', mandatory ], [ 'advertising', mandatory ],
        [ mandatory, 'commercial_store' ] ] ) {
        const storage = new MemoryStorage();
        const url = 'https://shortcut.example/redirected-store';
        await createDecisionCache(storage, { now: () => freshnessTime }).put([ {
            url, verdict: 'exclude', reasons: kinds.map(kind => ({ kind })),
        } ], fingerprint);
        const restored = createDecisionCache(storage, { now: () => freshnessTime });
        const observation = await restored.getObservation(url, fingerprint);
        assert.equal(observation.reasons.some(reason => reason.kind === mandatory), true,
            'Compaction must never turn a mandatory exclusion into an optional reason');
    }
}

{
    const storage = new MemoryStorage();
    const cache = createDecisionCache(storage, { now: () => freshnessTime });
    const url = 'https://measured.example/article';
    for ( const [ strict, lenient, encoded ] of [
        [ undefined, undefined, null ],
        [ true, undefined, true ],
        [ false, false, [ false, false ] ],
        [ false, true, [ false, true ] ],
        [ undefined, false, [ null, false ] ],
        [ undefined, true, [ null, true ] ],
        [ true, true, true ],
        [ false, undefined, false ],
    ] ) {
        await cache.put([{ url, verdict: 'candidate', single_domain: strict, single_domain_lenient: lenient }], fingerprint);
        const observation = await createDecisionCache(storage, { now: () => freshnessTime }).getObservation(url, fingerprint);
        assert.equal(observation.verdict, 'candidate');
        assert.equal(observation.single_domain, strict);
        assert.equal(Object.hasOwn(observation, 'single_domain'), strict !== undefined);
        assert.equal(observation.single_domain_lenient, strict === true ? undefined : lenient);
        assert.deepEqual([...storage.data.values()][0].slice(3), [ encoded, null ]);
    }
    for ( const verdict of [ 'unresolved', 'uninspected' ] ) {
        await cache.put([{ url, verdict }], fingerprint);
    }
    assert.equal((await cache.getObservation(url, fingerprint)).single_domain, false,
        'Failed remeasurement does not overwrite a reusable intrinsic pass');
    await cache.put([{ url, verdict: 'exclude', single_domain: true }], fingerprint);
    assert.equal([...storage.data.values()][0].length, 6, 'Partial exclusions retain their compact format');
    assert.equal((await cache.getObservation(url, fingerprint)).single_domain, true);
}

for ( const [ strict, lenient, strictRedo, lenientRedo ] of [
    [ undefined, undefined, true, true ],
    [ true, undefined, false, false ],
    [ false, undefined, false, true ],
    [ false, false, false, false ],
    [ false, true, false, false ],
    [ undefined, true, true, false ],
] ) {
    const decision = { verdict: 'candidate', single_domain: strict, single_domain_lenient: lenient, shopping_signals: false };
    assert.equal(needsCharacteristicChecks(decision, { lenientSingleDomain: true }), false);
    assert.equal(needsCharacteristicChecks(decision, { requireSingleDomain: true }), strictRedo);
    assert.equal(needsCharacteristicChecks(decision, { requireSingleDomain: true, lenientSingleDomain: true }), lenientRedo);
}
assert.equal(needsCharacteristicChecks({ verdict: 'candidate', single_domain: false, single_domain_lenient: true }, {
    requireSingleDomain: true, lenientSingleDomain: true,
}), true, 'A lenient pass still needs other enabled characteristics');

const controller = readFileSync(new URL('../../src/js/queree/controller.js', import.meta.url), 'utf8');
const lookupStart = controller.indexOf('shared.then(async byURL =>');
const callbackStart = controller.indexOf('.then(', lookupStart) + '.then('.length;
const callbackEnd = controller.indexOf(').catch(( ) => { })', callbackStart);
assert(lookupStart !== -1 && callbackStart > lookupStart && callbackEnd > callbackStart);
const sharedReplySource = controller.slice(callbackStart, callbackEnd);
const sharedSelectionStart = controller.indexOf('const lenientResourceHosts =');
assert(sharedSelectionStart !== -1);
const sharedSelectionSource = controller.slice(sharedSelectionStart,
    controller.indexOf('async function candidateRecord(')) +
    controller.slice(controller.indexOf('    const sharedObservation ='), controller.indexOf('    let adFailure;'));
for ( const scenario of [ 'completed', 'local-excluded', 'pending-write', 'no-cache', 'finished', 'stale', 'disabled', 'write-during-lookup', 'write-after-read', 'clear-after-read', 'measured', 'measurement-needed', 'lenient-server-ad' ] ) {
    const replyCache = createDecisionCache(new MemoryStorage(), { now: () => freshnessTime });
    const url = 'https://simultaneous.example/page';
    const searchA = { id: 'search-a', url, finished: false };
    const searchB = { id: 'search-b', url, finished: false };
    assert.equal(await cachedVerdict(replyCache, searchA.url, fingerprint), undefined);
    assert.equal(await cachedVerdict(replyCache, searchB.url, fingerprint), undefined);
    const local = { url, verdict: 'candidate', shopping_signals: false, observed_at: new Date(freshnessTime).toISOString() };
    if ( scenario === 'local-excluded' ) {
        local.verdict = 'exclude';
        local.reasons = [ { kind: 'affiliate_link' } ];
    }
    if ( scenario === 'measured' ) { local.single_domain = false; }
    const noLocal = [ 'no-cache', 'lenient-server-ad' ].includes(scenario);
    let localWrite = noLocal || [ 'write-during-lookup', 'write-after-read' ].includes(scenario)
        ? Promise.resolve()
        : replyCache.put([ local ], fingerprint);
    searchA.finished = scenario !== 'write-during-lookup';
    if ( scenario !== 'pending-write' ) { await localWrite; }
    const finished = [];
    let enabled = true;
    let stale;
    let dispatches = 0;
    let reads = 0;
    const context = {
        batchStartedAt: freshnessTime,
        batchJobs: new Set([ searchB ]),
        sessionMalwareDecision: () => undefined,
        currentSettings: {
            requireSingleDomain: [ 'measured', 'measurement-needed', 'lenient-server-ad' ].includes(scenario),
            lenientSingleDomain: scenario === 'lenient-server-ad',
            personalCategories: [],
        },
        settings: () => context.currentSettings,
        matchPersonalCategory, needsCharacteristicChecks,
        cacheFingerprint: fingerprint,
        normalizeShareableURL: canonicalPageURL,
        staleBatchReason: () => enabled ? stale : 'filtering_disabled',
        decisionCache: {
            get writeGeneration() { return replyCache.writeGeneration; },
            getObservation: async (...args) => {
                reads += 1;
                const reading = replyCache.getObservation(...args);
                if ( scenario === 'write-during-lookup' && reads === 1 ) {
                    searchA.finished = true;
                    localWrite = replyCache.put([ local ], fingerprint);
                }
                const observation = await reading;
                if ( scenario === 'write-after-read' && reads === 1 ) {
                    localWrite = replyCache.put([ local ], fingerprint);
                }
                if ( scenario === 'clear-after-read' && reads === 1 ) {
                    const generation = replyCache.writeGeneration;
                    localWrite = replyCache.clear();
                    assert.equal(replyCache.writeGeneration, generation + 1,
                        'Clearing advances the generation before its queued mutation runs');
                }
                assert.equal(context.dispatchPaused, false, 'Dispatch must not stay paused during cache lookup');
                if ( scenario === 'finished' ) { searchB.finished = true; }
                if ( scenario === 'stale' ) { stale = 'source_changed'; }
                if ( scenario === 'disabled' ) { enabled = false; }
                return observation;
            },
        },
        record: (job, verdict, reasons) => ({ id: job.id, url: job.url, verdict, reasons }),
        finish: (job, result) => {
            assert.equal(context.dispatchPaused, false);
            assert.equal(job.finished, false, 'A completed local job must not be finished again');
            job.finished = true;
            finished.push(result);
        },
        dispatchPaused: false,
        dispatch: () => { dispatches += 1; },
    };
    const sharedReply = vm.runInNewContext(`${sharedSelectionSource}\n(${sharedReplySource})`, context);
    const hit = { verdict: 'exclude', url, observed_at: new Date(freshnessTime - 1).toISOString(),
        reasons: [ { kind: 'advertising' } ],
    };
    await sharedReply(new Map([[ url, hit ]]));
    await localWrite;
    if ( [ 'finished', 'stale', 'disabled', 'measurement-needed' ].includes(scenario) ) {
        assert.equal(finished.length, 0, `Shared reply must recheck ${scenario} after awaiting metadata`);
        assert.equal(dispatches, 0);
    } else {
        assert.equal(finished.length, 1);
        const result = finished[0];
        const newer = noLocal === false && scenario !== 'clear-after-read';
        assert.equal(result.verdict, newer ? local.verdict : 'exclude',
            'Search B must reuse search A\'s fresher decision');
        assert.equal(result.observed_at, newer ? local.observed_at : hit.observed_at);
        assert.equal(result.cached, true, 'Reused decisions must bypass contribution uploads');
        assert.equal(result.server_sourced, newer === false);
        assert.equal(result.reasons.length, newer ? (local.reasons?.length || 0) : hit.reasons.length);
        if ( scenario === 'local-excluded' ) {
            assert.equal(result.reasons[0].kind, 'affiliate_link',
                'A fresher local exclusion keeps its reason instead of the shared reason');
        }
        assert.equal(result.single_domain, local.single_domain);
        assert.equal(dispatches, 0, 'Shared reuse leaves dispatching to finish/resource cleanup');
    }
    assert.equal(reads, [ 'write-during-lookup', 'write-after-read', 'clear-after-read' ].includes(scenario) ? 2 : 1,
        'Only a queued write, not the metadata read itself, requires another read');
    assert.equal(context.dispatchPaused, false);
}
console.log('Passed: actual shared-reply callback preserves cross-search freshness and rechecks async races');

{
    const storage = new MemoryStorage();
    const cache = createDecisionCache(storage, { now: () => freshnessTime });
    const url = 'https://evict.example/page';
    const other = 'https://evict.example/other';
    const writing = cache.put([ { url, verdict: 'candidate' }, { url: other, verdict: 'candidate' } ], fingerprint);
    const generation = cache.writeGeneration;
    const removing = cache.remove(url, fingerprint);
    assert.equal(cache.writeGeneration, generation + 1, 'Eviction invalidates an already queued shared read');
    await Promise.all([ writing, removing ]);
    const restored = createDecisionCache(storage, { now: () => freshnessTime });
    assert.equal(await restored.getObservation(url, fingerprint), undefined, 'Eviction survives a fresh cache instance');
    assert.equal((await restored.getObservation(other, fingerprint)).verdict, 'candidate', 'Eviction is page-specific');
}
console.log('Passed: page eviction is serialized, generation-visible and persistent without retaining malware');
