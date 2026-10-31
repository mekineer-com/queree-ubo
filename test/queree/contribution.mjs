import {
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
    'https://example.com/?private=1',
    'https://example.com/#private',
    'https://example.com/path;session=private',
    'https://user@example.com/',
    'http://127.0.0.1/',
    'http://localhost/',
    'http://intranet/',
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

console.log('Passed: bounded local-only Quer.ee contribution queue');
