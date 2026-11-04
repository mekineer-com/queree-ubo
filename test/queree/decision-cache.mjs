import {
    canonicalPageURL,
    createDecisionCache,
    decisionPolicyFingerprint,
    sharedDecisionCompatibility,
} from '../../src/js/queree/decision-cache.js';
import assert from 'node:assert/strict';

assert.equal(
    canonicalPageURL(
        'HTTPS://Example.COM:443/Article?utm_source=google&id=7#details'
    ),
    'https://example.com/Article?id=7#details'
);
assert.equal(
    canonicalPageURL(
        'https://example.com/path?ID=1&UtM_CaMpAiGn=sale&id=2&srsltid=abc'
    ),
    'https://example.com/path?ID=1&id=2'
);
assert.equal(
    canonicalPageURL(
        'https://example.com/path?ref=friend&source=archive&q=birds&q=bees'
    ),
    'https://example.com/path?ref=friend&source=archive&q=birds&q=bees'
);
assert.equal(
    canonicalPageURL('http://example.com/path'),
    'http://example.com/path'
);
assert.equal(canonicalPageURL('not a URL'), undefined);
assert.equal(canonicalPageURL('file:///tmp/page.html'), undefined);
assert.equal(
    canonicalPageURL('https://example.com/guide#:~:text=chapter'),
    'https://example.com/guide'
);
assert.equal(
    canonicalPageURL('https://example.com/guide#/chapter:~:text=section'),
    'https://example.com/guide#/chapter'
);
for ( const [ tracked, clean ] of [
    [
        'https://e.com/p?a=b,c:d/e&utm_source=x',
        'https://e.com/p?a=b,c:d/e',
    ],
    [ 'https://e.com/p?flag&utm_source=x', 'https://e.com/p?flag' ],
    [ 'https://e.com/p?a=x%20y&utm_source=x', 'https://e.com/p?a=x%20y' ],
    [ "https://e.com/p?a=~!'()&utm_source=x", "https://e.com/p?a=~!'()" ],
] ) {
    assert.equal(canonicalPageURL(tracked), canonicalPageURL(clean));
}
assert.equal(
    canonicalPageURL('https://www.google.com/goto?url=opaque'),
    undefined
);
assert.equal(
    canonicalPageURL('https://www.bing.com/ck/a?u=opaque'),
    undefined
);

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

class FlakyStorage extends MemoryStorage {
    constructor() {
        super();
        this.failures = 0;
    }

    async get(keys) {
        if ( this.failures !== 0 ) {
            this.failures -= 1;
            throw new Error('temporary read failure');
        }
        return super.get(keys);
    }
}

const sourceControls = {
    commercial_corporate: false,
    community_contribution: true,
    government_education: true,
    professional_publication: false,
    public_interest_organization: true,
};
const fingerprint = await decisionPolicyFingerprint(
    { domain_lists: [ { sha256: 'a'.repeat(64) } ] },
    sourceControls,
    'ad-profile-a'
);
const affiliateProfile = { affiliate_referral_lists: [{
    name: 'referral-list', sha256: 'a'.repeat(64), retrieved_at: 'old',
    excluded_sources: [{ name: 'shorteners', sha256: 'b'.repeat(64), retrieved_at: 'old' }],
}] };
const affiliateCompatibility = await sharedDecisionCompatibility(affiliateProfile);
affiliateProfile.affiliate_referral_lists[0].retrieved_at = 'new';
affiliateProfile.affiliate_referral_lists[0].excluded_sources[0].retrieved_at = 'new';
assert.equal((await sharedDecisionCompatibility(affiliateProfile)).affiliate_link, affiliateCompatibility.affiliate_link);
affiliateProfile.affiliate_referral_lists[0].excluded_sources[0].sha256 = 'c'.repeat(64);
assert.notEqual((await sharedDecisionCompatibility(affiliateProfile)).affiliate_link, affiliateCompatibility.affiliate_link);
const promotionProfile = {
    url_pattern_matcher: '@ublacklist/match-pattern@2.0.0',
    promotion_lists: [ { name: 'advertorials', sha256: 'a'.repeat(64) } ],
};
const promotionCompatibility = await sharedDecisionCompatibility(promotionProfile);
const promotionFingerprint = await decisionPolicyFingerprint(promotionProfile, sourceControls);
promotionProfile.promotion_lists[0].sha256 = 'b'.repeat(64);
const changedPromotionCompatibility = await sharedDecisionCompatibility(promotionProfile);
assert.notEqual(changedPromotionCompatibility.advertising,
    promotionCompatibility.advertising);
assert.notEqual(await decisionPolicyFingerprint(promotionProfile, sourceControls), promotionFingerprint);
assert.equal((await sharedDecisionCompatibility(promotionProfile)).commercial_domain,
    promotionCompatibility.commercial_domain, 'Promotion updates must not change domain-source compatibility');
promotionProfile.url_pattern_matcher = '@ublacklist/match-pattern@next';
assert.notEqual((await sharedDecisionCompatibility(promotionProfile)).advertising,
    changedPromotionCompatibility.advertising);
console.log('Passed: URL-list and matcher updates invalidate the correct decision fingerprints');
const changedFingerprint = await decisionPolicyFingerprint(
    { domain_lists: [ { sha256: 'a'.repeat(64) } ] },
    { ...sourceControls, professional_publication: true },
    'ad-profile-a'
);
assert.notEqual(fingerprint, changedFingerprint);
const changedAdvertisingFingerprint = await decisionPolicyFingerprint(
    { domain_lists: [ { sha256: 'a'.repeat(64) } ] },
    sourceControls,
    'ad-profile-b'
);
assert.equal(fingerprint, changedAdvertisingFingerprint);
assert.equal(
    await decisionPolicyFingerprint(
        { domain_lists: [ { sha256: 'a'.repeat(64) } ] },
        sourceControls,
        'ad-profile-a'
    ),
    fingerprint
);

let time = Date.UTC(2026, 9, 31);
const rollbackStorage = new MemoryStorage();
const rollbackCache = createDecisionCache(rollbackStorage, { now: ( ) => time });
const pdlFingerprint = await decisionPolicyFingerprint({
    domain_lists: [ { sha256: 'a'.repeat(64) } ],
    corporate_lists: [ { name: 'pdl_companies', sha256: 'b'.repeat(64) } ],
}, sourceControls);
for ( const url of [ 'https://en.wikipedia.org/wiki/Example', 'https://urlhaus.abuse.ch/' ] ) {
    await rollbackCache.put([ { url, verdict: 'candidate' } ], fingerprint);
    await rollbackCache.put([ { url, verdict: 'exclude' } ], pdlFingerprint);
    assert.equal(await rollbackCache.get(url, fingerprint), 'candidate');
    assert.equal(await rollbackCache.get(url, pdlFingerprint), 'exclude');
}
await rollbackCache.put([ { url: 'https://example.com/other', verdict: 'exclude' } ], fingerprint);
assert.equal(await rollbackCache.get('https://example.com/other', fingerprint), 'exclude');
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
assert.equal(
    await cache.get('https://example.com/article?fbclid=tracking', fingerprint),
    'candidate'
);
assert.equal(storage.setCalls, writesAfterPut);
assert.equal(
    await cache.get('https://example.com/article?edition=print', fingerprint),
    undefined
);
assert.equal(
    await cache.get('https://example.com/article', changedFingerprint),
    undefined
);

await cache.put([
    { url: 'https://excluded.example/', verdict: 'exclude' },
    { url: 'https://unresolved.example/', verdict: 'unresolved' },
    { url: 'https://newest.example/', verdict: 'candidate' },
], fingerprint);
assert.equal(storage.data.size, 2);
assert.equal(await cache.get('https://unresolved.example/', fingerprint), undefined);

time += 181 * 24 * 60 * 60 * 1000;
assert.equal(await cache.get('https://excluded.example/', fingerprint), undefined);
assert.equal(await cache.count(), 0);
await cache.clear();
assert.equal(await cache.count(), 0);
assert.equal(storage.data.size, 0);

const flakyStorage = new FlakyStorage();
const warmCache = createDecisionCache(flakyStorage, { now: ( ) => time });
await warmCache.put([ {
    url: 'https://resilient.example/',
    verdict: 'candidate',
} ], fingerprint);
flakyStorage.failures = 1;
const errors = [];
const coldCache = createDecisionCache(flakyStorage, {
    now: ( ) => time,
    onError: reason => errors.push(reason),
});
assert.equal(
    await coldCache.get('https://resilient.example/', fingerprint),
    undefined
);
assert.equal(flakyStorage.data.size, 1);
assert.equal(
    await coldCache.get('https://resilient.example/', fingerprint),
    'candidate'
);
assert.equal(errors.length, 1);

const sharedStorage = new MemoryStorage();
const sharedCache = createDecisionCache(sharedStorage, { now: () => time });
await sharedCache.put([{
    url:'https://example.net/#/one', verdict:'exclude',
    observed_at:new Date(time - 170 * 864e5).toISOString(),
}], fingerprint);
assert.equal(await sharedCache.get('https://example.net/#/one',fingerprint),'exclude');
assert.equal(await sharedCache.get('https://example.net/#/two',fingerprint),undefined);
time += 11 * 864e5;
assert.equal(await sharedCache.get('https://example.net/#/one',fingerprint),undefined);
console.log('Passed: cache separates routes and preserves shared exclusion expiry');
