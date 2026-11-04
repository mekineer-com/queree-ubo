import {
    contributionDocument,
    contributionObservation,
    emptyState,
    enqueue,
    maxAge,
    maxEntries,
    nextBatch,
    normalizeShareableURL,
    sanitizeState,
    shareableDecisionURL,
} from '../../src/js/queree/contribution-core.js';
import assert from 'node:assert/strict';

const producer = suffix => ({
    extension_release: `test-${suffix}`,
    policy_revision: 'test-policy',
    ad_profile_digest: `sha256:${'a'.repeat(64)}`,
    deterministic_manifest_digest: `sha256:${'b'.repeat(64)}`,
});

assert.equal(
    normalizeShareableURL('HTTPS://Example.COM:443/Article'),
    'https://example.com/Article'
);
for ( const url of [
    'https://user@example.com/',
    'http://127.0.0.1/',
    'http://192.168.1.1/',
    'http://10.0.0.1/',
    'http://[fd00::1]/',
    'http://localhost/',
    'http://intranet/',
    'http://router.local/',
    'http://router.home.arpa/',
    'http://router.local./',
    'https://www.routerlogin.net/',
    'https://tplinkwifi.net/',
] ) {
    assert.equal(normalizeShareableURL(url), undefined, url);
}
assert.equal(
    shareableDecisionURL({
        verdict: 'candidate',
        original_url: 'https://example.com/article',
        url: 'https://example.com/article;session=private',
    }),
    'https://example.com/article'
);
assert.equal(
    shareableDecisionURL({
        verdict: 'candidate',
        url: 'https://example.com/redirected',
    }),
    undefined
);

let state = emptyState();
state.consent = true;
state.key = `qk_${'x'.repeat(43)}`;
state = enqueue(state, [
    { id: 'old', url: 'https://old.example/', producer: producer('a') },
], 1000);
state = enqueue(state, [
    { id: 'duplicate', url: 'https://old.example/', producer: producer('b') },
    { id: 'new', url: 'https://new.example/', producer: producer('b') },
], 2000);
assert.deepEqual(state.outbox.map(entry => entry.id), [ 'old', 'new' ]);
assert.equal(state.outbox[0].producer.extension_release, 'test-a');

state = sanitizeState(state, 1000 + maxAge + 1);
assert.deepEqual(state.outbox.map(entry => entry.id), [ 'new' ]);

state = emptyState();
state = enqueue(state, Array.from({ length: maxEntries + 5 }, (_, index) => ({
    id: String(index),
    url: `https://${index}.example/`,
    producer: producer('a'),
})), 3000);
assert.equal(state.outbox.length, maxEntries);
assert.equal(state.discarded, 5);

state = emptyState();
state = enqueue(state, Array.from({ length: 25 }, (_, index) => ({
    id: String(index),
    url: `https://${index}.example/`,
    producer: producer(index === 1 ? 'b' : 'a'),
})), 4000);
const batch = nextBatch(state);
assert.equal(batch.entries.length, 20);
assert(batch.entries.every(entry => entry.producer.extension_release === 'test-a'));
assert.deepEqual(batch.payload.urls, batch.entries.map(entry => entry.url));

const capture = {
    verdict: 'candidate',
    original_url: 'https://example.com/article',
    document: {
        schema: 1,
        url: 'https://example.com/article',
        title: 'Personal garden',
        body: '🌱'.repeat(20000),
        extraction_version: 'rendered-text-v2',
        truncated: false,
        indexing_directives: { complete: true, meta_robots: [], x_robots_tag: [] },
    },
};
const document = contributionDocument(capture, producer('a'));
assert(document.body.length > 0);
assert.equal(document.truncated, true);
assert(new TextEncoder().encode(JSON.stringify({
    schema: 2, producer: producer('a'), document,
})).length <= 32 * 1024);
assert.equal(contributionDocument({ ...capture, verdict: 'exclude' }, producer('a')), undefined);
assert.equal(contributionDocument({ ...capture, document: {
    ...capture.document, url: 'https://example.com/article?secret=1',
} }, producer('a')).url, 'https://example.com/article?secret=1');
assert.equal(contributionDocument({ ...capture,
    original_url: 'http://example.com/article',
}, producer('a')).url, 'https://example.com/article');
for ( const directives of [
    { complete: false, meta_robots: [], x_robots_tag: [] },
] ) {
    assert.equal(contributionDocument({ ...capture, document: {
        ...capture.document, indexing_directives: directives,
    } }, producer('a')), undefined);
}
for ( const directives of [
    { complete: true, meta_robots: [ 'noindex, follow' ], x_robots_tag: [] },
    { complete: true, meta_robots: [], x_robots_tag: [ 'queree: noindex' ] },
] ) {
    const noindex = contributionDocument({ ...capture, document: {
        ...capture.document, indexing_directives: directives,
    } }, producer('a'));
    assert.equal(noindex.body, '');
    assert.equal(noindex.title, '');
}
assert(contributionDocument({ ...capture, document: {
    ...capture.document,
    indexing_directives: {
        complete: true, meta_robots: [], x_robots_tag: [ 'googlebot: noindex' ],
    },
} }, producer('a')));
state = emptyState();
state = enqueue(state, [{
    id: 'document', url: capture.original_url, document, producer: producer('a'),
}], 5000);
assert.equal(nextBatch(state).payload.schema, 2);
assert.deepEqual(nextBatch(state).payload.document, document);
state = enqueue(emptyState(), [{
    id: 'legacy', url: capture.original_url, producer: producer('a'),
}], 5000);
state = enqueue(state, [{
    id: 'fresh', url: capture.original_url, document, producer: producer('a'),
}], 6000);
assert.equal(state.outbox.length, 1);
assert.equal(nextBatch(state).payload.schema, 2);
state = enqueue(emptyState(), Array.from({ length: 20 }, (_, index) => ({
    id: String(index), url: `https://${index}.example/`,
    producer: producer('a'), document,
})), 7000);
assert.equal(state.outbox.length, 20);
assert.equal(state.discarded, 0);

const excluded = contributionObservation({
    verdict: 'exclude', original_url: 'https://example.com/page?id=1#/chapter',
    observed_at: new Date().toISOString(),
    reasons: [{ kind: 'advertising', rule: '||ads.example^', request_url: 'https://ads.example/pixel?token=fictional' }],
    shared_compatibility: { advertising: `sha256:${'a'.repeat(64)}` },
}, producer('a'));
assert.equal(excluded.document, undefined);
assert.equal(excluded.result.url, 'https://example.com/page?id=1#/chapter');
assert.deepEqual(excluded.decision.reasons, [{ kind: 'advertising', rule: '||ads.example^', host: 'ads.example' }]);
const adult = contributionObservation({
    verdict: 'exclude', original_url: 'https://clean.example/article',
    url: 'https://listed.example/current?id=7', final_url: 'https://listed.example/current?id=7',
    observed_at: new Date().toISOString(),
    result_title: 'Must not send', result_description: 'Must not send',
    document: { url: 'https://old.example/previous', title: 'Must not send', body: 'Must not send' },
    reasons: [ { kind: 'adult_domain', list: 'hagezi_nsfw', matched_hostname: 'listed.example' } ],
    shared_compatibility: { adult_domain: `sha256:${'c'.repeat(64)}` },
    deterministic_profile: { adult_lists: [ {
        name: 'hagezi_nsfw', sha256: 'f3f3d79ec8c0ee23572469930a8113b86451abe97140f9d531f04ed366f419d6',
        retrieved_at: 'Must not send',
    } ], engine: 'Must not send' },
}, producer('a'));
assert.equal(adult.url, 'https://listed.example/current?id=7');
assert.deepEqual(adult.result, { url: 'https://clean.example/article' });
assert.equal(adult.decision.final_url, adult.url);
assert.deepEqual(adult.decision.reasons, [ {
    kind: 'adult_domain', list: 'hagezi_nsfw', host: 'listed.example',
} ]);
assert.equal(adult.decision.compatibility.adult_domain, `sha256:${'c'.repeat(64)}`);
assert.deepEqual(adult.decision.sender_profile, { adult_lists: [ {
    name: 'hagezi_nsfw', sha256: 'f3f3d79ec8c0ee23572469930a8113b86451abe97140f9d531f04ed366f419d6',
} ] });
assert.equal(adult.document, undefined);
assert.equal(JSON.stringify(adult).includes('Must not send'), false);
assert.equal(contributionObservation({ ...adult, cached: true }, producer('a')), undefined);
assert.equal(contributionObservation({ ...adult, server_sourced: true }, producer('a')), undefined);
const adultBatch = nextBatch(enqueue(emptyState(), [ { ...adult, id: 'adult' } ], Date.now()));
assert.equal(adultBatch.payload.schema, 2);
assert.equal(adultBatch.payload.exclusions[0].decision.reasons[0].kind, 'adult_domain');
assert.equal(adultBatch.payload.exclusions[0].document, undefined);
assert.equal(contributionObservation({ ...capture, cached: true }, producer('a')), undefined);
assert.equal(contributionObservation({ ...capture, server_sourced: true }, producer('a')), undefined);
state = enqueue(emptyState(), [
    { ...excluded, id: 'excluded' },
    { ...excluded, id: 'another', url: 'https://example.com/another', result: { url: 'https://example.com/another' } },
], Date.now());
assert.equal(nextBatch(state).payload.exclusions.length, 2);

const observationTime = Date.UTC(2026, 10, 4, 12);
const newerExclusion = {
    ...excluded, id: 'newer-exclusion',
    decision: { ...excluded.decision, observed_at: new Date(observationTime).toISOString() },
};
const olderPass = {
    ...newerExclusion, id: 'older-pass', document,
    decision: { verdict: 'candidate', observed_at: new Date(observationTime - 1).toISOString() },
};
state = enqueue(emptyState(), [ newerExclusion ], observationTime);
state = enqueue(state, [ olderPass ], observationTime + 1000);
assert.equal(state.outbox[0].id, 'newer-exclusion',
    'An older captured pass must not replace a newer queued exclusion');
assert.equal(state.outbox[0].addedAt, observationTime);
assert.equal(nextBatch(state).payload.exclusions[0].decision.verdict, 'exclude');
const equalPass = {
    ...olderPass, id: 'equal-pass',
    decision: { ...olderPass.decision, observed_at: newerExclusion.decision.observed_at },
};
state = enqueue(state, [ equalPass ], observationTime + 2000);
assert.equal(state.outbox[0].id, 'equal-pass', 'Equal timestamps still replace the queued entry');
state = enqueue(state, [ newerExclusion ], observationTime + 3000);
assert.equal(state.outbox[0].id, 'newer-exclusion', 'Equal-time exclusions can replace captures too');
const newerPass = {
    ...olderPass, id: 'newer-pass',
    decision: { ...olderPass.decision, observed_at: new Date(observationTime + 1).toISOString() },
};
state = enqueue(state, [ newerPass ], observationTime + 4000);
assert.equal(state.outbox[0].id, 'newer-pass');
state = enqueue(state, [ newerExclusion ], observationTime + 5000);
assert.equal(state.outbox[0].id, 'newer-pass', 'Older exclusions cannot replace newer captures either');
console.log('Passed: bounded document and exclusion contribution queue');
