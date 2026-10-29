import {
    ContributionOutbox,
    shareableContributionURL,
} from '../../src/js/queree/contribution.js';
import assert from 'node:assert/strict';

const accepted = new Map([
    [ 'HTTPS://Example.NET:443/Path/%7e/', 'https://example.net/Path/%7e/' ],
    [ 'https://xn--bcher-kva.example/', 'https://xn--bcher-kva.example/' ],
]);
for ( const [ input, expected ] of accepted ) {
    assert.equal(shareableContributionURL(input), expected);
}
for ( const input of [
    'https://example.net/page?private=1',
    'https://example.net/page#private',
    'https://user@example.net/page',
    'http://127.1/page',
    'http://0x7f.0.0.1/page',
    'http://%31%32%37.0.0.1/page',
    'https://service.local/page',
    'https://intranet/page',
    'https://faß.example/page',
    'https://example.net../page',
    'https://example.net/%2e%2e/private',
    'https://example.net\\attacker.test/page',
] ) {
    assert.equal(shareableContributionURL(input), undefined, input);
}
console.log('Passed: contribution URLs use the conservative browser boundary');

class MemoryStorage {
    constructor(value = {}) {
        this.value = structuredClone(value);
    }
    async get(key) {
        return { [key]: structuredClone(this.value[key]) };
    }
    async set(value) {
        Object.assign(this.value, structuredClone(value));
    }
    async remove(key) {
        delete this.value[key];
    }
}

class MemoryAlarms {
    constructor() {
        this.created = [];
        this.cleared = [];
    }
    async create(name, details) {
        this.created.push({ name, ...details });
    }
    async clear(name) {
        this.cleared.push(name);
    }
}

const producer = {
    extension_release: '1.75.0+queree.1',
    policy_revision: '2026-10-29.1',
    ad_profile_digest: `sha256:${'a'.repeat(64)}`,
    deterministic_manifest_digest: `sha256:${'b'.repeat(64)}`,
};

async function waitFor(predicate) {
    for ( let i = 0; i < 100; i++ ) {
        if ( predicate() ) { return; }
        await new Promise(resolve => setTimeout(resolve, 0));
    }
    assert.fail('Timed out waiting for outbox state');
}

{
    const storage = new MemoryStorage({
        quereeContributionOutbox: { entries: [ { url: 'stale' } ], discarded: 0 },
    });
    const alarms = new MemoryAlarms();
    let calls = 0;
    const outbox = new ContributionOutbox({
        storage,
        alarms,
        fetcher: async () => { calls += 1; },
    });
    await outbox.setEnabled(false);
    assert.equal(storage.value.quereeContributionOutbox, undefined);
    assert.equal(await outbox.enqueue('https://example.net/page', producer), false);
    assert.equal(calls, 0);
}
console.log('Passed: disabled contribution clears storage and sends nothing');

{
    const storage = new MemoryStorage();
    const alarms = new MemoryAlarms();
    const calls = [];
    const outbox = new ContributionOutbox({
        storage,
        alarms,
        fetcher: async (url, options) => {
            calls.push({ url, options });
            return {
                ok: true,
                status: 202,
                headers: { get: () => null },
                json: async () => ({
                    schema: 1,
                    results: [ { index: 0, status: 'accepted' } ],
                }),
            };
        },
    });
    await outbox.setEnabled(true);
    assert.equal(await outbox.enqueue('https://example.net/page', producer), true);
    await waitFor(() => calls.length === 1 && outbox.sending === false);
    await outbox.serial;
    assert.equal(calls[0].url, 'https://api.quer.ee/v1/discoveries');
    assert.equal(calls[0].options.credentials, 'omit');
    assert.equal(calls[0].options.referrerPolicy, 'no-referrer');
    assert.deepEqual(JSON.parse(calls[0].options.body), {
        schema: 1,
        producer,
        urls: [ 'https://example.net/page' ],
    });
    assert.equal(storage.value.quereeContributionOutbox.entries.length, 0);
}
console.log('Passed: accepted candidates use only the allowlisted wire envelope');

{
    const storage = new MemoryStorage();
    const alarms = new MemoryAlarms();
    let calls = 0;
    const outbox = new ContributionOutbox({
        storage,
        alarms,
        clock: () => 1000,
        fetcher: async () => {
            calls += 1;
            return {
                ok: false,
                status: 503,
                headers: { get: () => '120' },
            };
        },
    });
    await outbox.setEnabled(true);
    await outbox.enqueue('https://example.net/retry', producer);
    await waitFor(() => calls === 1 && outbox.sending === false);
    await outbox.serial;
    const [ entry ] = storage.value.quereeContributionOutbox.entries;
    assert.equal(entry.retryAt, 121000);
    assert.equal(alarms.created.at(-1).when, 121000);
    await outbox.setEnabled(false);
    assert.equal(storage.value.quereeContributionOutbox, undefined);
}
console.log('Passed: retry state is bounded and disabling revokes the outbox');

{
    const entries = Array.from({ length: 25 }, (_, index) => ({
        url: `https://example.net/page-${index}`,
        producer,
        enqueuedAt: 1000,
        retryAt: 1000,
        attempts: 0,
    }));
    const storage = new MemoryStorage({
        quereeContributionOutbox: { entries, discarded: 0 },
    });
    const alarms = new MemoryAlarms();
    const batchSizes = [];
    const outbox = new ContributionOutbox({
        storage,
        alarms,
        clock: () => 1000,
        fetcher: async (_url, options) => {
            const body = JSON.parse(options.body);
            batchSizes.push(body.urls.length);
            return {
                ok: true,
                status: 202,
                headers: { get: () => null },
                json: async () => ({
                    schema: 1,
                    results: body.urls.map((_item, index) => ({
                        index,
                        status: 'accepted',
                    })),
                }),
            };
        },
    });
    await outbox.setEnabled(true);
    await waitFor(() => batchSizes.length === 2 && outbox.sending === false);
    await outbox.serial;
    assert.deepEqual(batchSizes, [ 20, 5 ]);
    assert.equal(storage.value.quereeContributionOutbox.entries.length, 0);
}
console.log('Passed: persisted contributions flush in bounded batches');
