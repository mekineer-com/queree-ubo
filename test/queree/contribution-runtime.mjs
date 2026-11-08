import { adultSourceProfile, canonicalPageURL } from '../../src/js/queree/decision-cache.js';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const root = fileURLToPath(new URL('../..', import.meta.url));
let stored = JSON.stringify({ schema: 1, consent: false, key: 'qk_' + 'a'.repeat(43), outbox: [] });
let releaseDigest, signalDigest;
let holdDigest = true;
const digestStarted = new Promise(resolve => { signalDigest = resolve; });
const sent = [];
const lookupRequests = [];
let sharedShopping;
let sharedFlags = {};
const sharedStamp = new Date(Date.now() - 170 * 864e5).toISOString();
let sharedKind = 'advertising';
let nextId = 0;
let uploadStatus = 202;
let retryAlarm;
let permissionRemoved;
let uploadReply;
let holdUpload = false;
let uploadSignal;
const ctx = {
    URL, TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout, canonicalPageURL, adultSourceProfile,
    decisionPolicyRevision: 'policy-3',
    crypto: {
        randomUUID: () => `temporary-id-${++nextId}`,
        subtle: { digest: () => {
            if ( holdDigest === false ) return Promise.resolve(new ArrayBuffer(32));
            signalDigest(); return new Promise(resolve => { releaseDigest = resolve; });
        } },
    },
    browser: { permissions: {
        getAll: async () => ({ data_collection: [
            'browsingActivity', 'authenticationInfo', 'technicalAndInteraction', 'websiteContent',
        ] }),
        remove: async () => true,
        onRemoved: { addListener(listener) { permissionRemoved = listener; } },
    } },
    vAPI: {
        app: { version: '2.0.0' },
        storage: {
            get: async key => { ctx._read = JSON.stringify({ [key]: JSON.parse(stored) }); return vm.runInContext('JSON.parse(_read)', ctx); },
            set: async value => { stored = JSON.stringify(value.quereeContributionState); },
        },
        alarms: { create() {}, clear() {}, onAlarm: { addListener(listener) { retryAlarm = listener; } } },
    },
    µb: { isReadyPromise: new Promise(() => {}) },
    fetch: async (_url, options) => {
        const payload = JSON.parse(options.body);
        if ( _url.endsWith('/exclusions') ) {
            assert.equal(payload.schema, 1);
            lookupRequests.push(payload);
            if ( sharedShopping !== undefined ) {
                return { ok: true, text: async () => JSON.stringify({ schema: 1, exclusions: [{
                    url: payload.urls[0], observed_at: new Date().toISOString(),
                    verdict: 'candidate', shopping_signals: sharedShopping, referral_signals: false, single_domain: false,
                }] }) };
            }
            return { ok: true, text: async () => JSON.stringify({ schema: 1, exclusions: [{
                url: payload.urls[0], observed_at: sharedStamp, reasons: [{ kind: sharedKind }], ...sharedFlags,
            }] }) };
        }
        assert.equal(payload.schema, 2);
        sent.push(payload);
        if ( holdUpload ) {
            uploadSignal = options.signal;
            return new Promise((_resolve, reject) => {
                uploadSignal.addEventListener('abort', () =>
                    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
                );
            });
        }
        if ( uploadStatus !== 202 ) {
            return { ok: false, status: uploadStatus, headers: { get: () => '60' } };
        }
        if ( uploadReply !== undefined ) {
            return { ok: true, status: 202, json: async () => uploadReply };
        }
        if ( payload.exclusions ) {
            return { ok: true, status: 202, json: async () => ({ schema: 2, results: payload.exclusions.map((_,index)=>({ index, status:'acknowledged' })) }) };
        }
        if ( payload.document.url.endsWith('/poison') ) {
            return { ok: false, status: 400, json: async () => ({ schema: 1, error: 'document' }) };
        }
        return { ok: true, status: 202, json: async () => ({ schema: 2, status: 'acknowledged' }) };
    },
};
vm.createContext(ctx);
const coreSource = readFileSync(root + '/src/js/queree/contribution-core.js', 'utf8').replace(/^import .*\n/gm, '').replace(/^export /gm, '');
vm.runInContext(coreSource, ctx);
const source = readFileSync(root + '/src/js/queree/contribution.js', 'utf8');
vm.runInContext(source.slice(source.indexOf('const endpoint =')).replace(/^export /gm, '') + '\nthis.api = { setContributionConsent, enqueueObservations, getContributionEpoch, lookupSharedObservations };', ctx);
await ctx.api.setContributionConsent(true);
const decision = {
    verdict: 'candidate', original_url: 'https://example.net/page',
    observed_at: new Date().toISOString(),
    profile: { version: 'a'.repeat(64) }, deterministic_profile: {},
    contribution_epoch: ctx.api.getContributionEpoch(),
    document: {
        schema: 1, url: 'https://example.net/page', title: 'Fictional', body: 'Private test text',
        extraction_version: 'rendered-text-v2', truncated: false,
        indexing_directives: { complete: true, meta_robots: [], x_robots_tag: [] },
    },
};
ctx._input = JSON.stringify([decision]);
const pending = ctx.api.enqueueObservations(vm.runInContext('JSON.parse(_input)', ctx));
await digestStarted;
await ctx.api.setContributionConsent(false);
await ctx.api.setContributionConsent(true);
holdDigest = false;
releaseDigest(new ArrayBuffer(32));
await pending;
assert.equal(JSON.parse(stored).outbox.length, 0);
assert.equal(sent.length, 0);
await ctx.api.enqueueObservations(vm.runInContext('JSON.parse(_input)', ctx));
assert.equal(sent.length, 0);
decision.contribution_epoch = ctx.api.getContributionEpoch();
ctx._input = JSON.stringify([decision]);
await ctx.api.enqueueObservations(vm.runInContext('JSON.parse(_input)', ctx));
for (let i=0; i<100 && sent.length===0; i++) await new Promise(resolve => setTimeout(resolve, 1));
assert.equal(sent.length, 1);
assert.equal(sent[0].document.body, 'Private test text');
console.log('Passed: consent generation: old consent-epoch data is not sent; fresh consent works.');
const poison = structuredClone(decision);
poison.original_url = poison.document.url = 'https://example.net/poison';
const later = structuredClone(decision);
later.original_url = later.document.url = 'https://example.net/later';
ctx._input = JSON.stringify([poison, later]);
await ctx.api.enqueueObservations(vm.runInContext('JSON.parse(_input)', ctx));
for (let i=0; i<100 && sent.length<3; i++) await new Promise(resolve => setTimeout(resolve, 1));
assert.equal(sent.length, 3);
assert.equal(sent[2].document.url, 'https://example.net/later');
assert.equal(JSON.parse(stored).discarded, 1);
console.log('Passed: queue recovery: one rejected document does not block later pages.');
const hits = await ctx.api.lookupSharedObservations(['https://example.net/shared?id=4#/part'], { advertising: `sha256:${'a'.repeat(64)}` });
assert.equal(hits.length, 1);
assert.equal(hits[0].observed_at, sharedStamp);
assert.equal(lookupRequests[0].urls[0], 'https://example.net/shared?id=4#/part');
const adultDecision = {
    ...decision, verdict: 'exclude', original_url: 'https://example.net/clean',
    url: 'https://listed.example/current?id=3', final_url: 'https://listed.example/current?id=3',
    reasons: [ { kind: 'adult_domain', list: 'hagezi_nsfw', matched_hostname: 'listed.example' } ],
    shared_compatibility: { adult_domain: `sha256:${'b'.repeat(64)}` },
    deterministic_profile: { adult_lists: [ {
        name: 'hagezi_nsfw', sha256: 'f3f3d79ec8c0ee23572469930a8113b86451abe97140f9d531f04ed366f419d6',
    } ] },
    result_title: 'Must not send', result_description: 'Must not send',
};
ctx._input = JSON.stringify([adultDecision]);
await ctx.api.enqueueObservations(vm.runInContext('JSON.parse(_input)', ctx));
for (let i=0; i<100 && sent.length<4; i++) await new Promise(resolve => setTimeout(resolve, 1));
assert.equal(sent.length, 4);
assert.equal(sent[3].exclusions[0].decision.final_url, adultDecision.final_url);
assert.equal(sent[3].exclusions[0].decision.reasons[0].kind, 'adult_domain');
assert.equal(sent[3].exclusions[0].decision.compatibility.adult_domain, `sha256:${'b'.repeat(64)}`);
assert.deepEqual(sent[3].exclusions[0].decision.sender_profile, adultDecision.deterministic_profile);
assert.equal(JSON.stringify(sent[3]).includes('Must not send'), false);
assert.equal(JSON.stringify(sent[3]).includes('Private test text'), false);
sharedKind = 'adult_domain';
const adultHits = await ctx.api.lookupSharedObservations([adultDecision.url], adultDecision.shared_compatibility);
assert.equal(adultHits.length, 1);
assert.equal(adultHits[0].observed_at, sharedStamp);
assert.equal(adultHits[0].reasons[0].kind, 'adult_domain');
assert.equal(lookupRequests[1].compatibility.adult_domain, `sha256:${'b'.repeat(64)}`);
for ( const reused of [ { cached: true }, { server_sourced: true } ] ) {
    ctx._input = JSON.stringify([ { ...adultDecision, ...reused, observed_at: sharedStamp } ]);
    await ctx.api.enqueueObservations(vm.runInContext('JSON.parse(_input)', ctx));
}
assert.equal(sent.length, 4, 'Reused adult evidence must not be uploaded as a new observation');
console.log('Passed: adult URL-only upload, compatibility, shared lookup and no re-upload.');

const retryDecision = structuredClone(decision);
retryDecision.original_url = retryDecision.document.url = 'https://example.net/retry';
uploadStatus = 503;
ctx._input = JSON.stringify([retryDecision, adultDecision]);
await ctx.api.enqueueObservations(vm.runInContext('JSON.parse(_input)', ctx));
for (let i=0; i<100 && JSON.parse(stored).lastError !== 'temporary'; i++) await new Promise(resolve => setTimeout(resolve, 1));
const waiting = JSON.parse(stored);
assert.equal(waiting.outbox.length, 2);
assert.equal(waiting.attempts, 1);
assert(waiting.retryAt > Date.now());
ctx.decisionPolicyRevision = 'policy-next-source-data';
uploadStatus = 202;
stored = JSON.stringify({ ...waiting, retryAt: 0 });
retryAlarm({ name: 'quereeContributionRetry' });
for (let i=0; i<100 && JSON.parse(stored).outbox.length; i++) await new Promise(resolve => setTimeout(resolve, 1));
assert.equal(JSON.parse(stored).outbox.length, 0);
assert.equal(sent.length, 7);
assert.deepEqual(sent[4], sent[5], 'Retry preserves the queued capture and its original producer');
assert.deepEqual(sent[6].producer, waiting.outbox[1].producer);
assert.deepEqual(sent[6].exclusions[0].decision, waiting.outbox[1].decision);
assert.equal(sent[5].producer.policy_revision, 'policy-3');
assert.equal(JSON.parse(stored).consent, true);
assert.equal(JSON.parse(stored).key, 'qk_' + 'a'.repeat(43));
console.log('Passed: transient failures and source-policy changes preserve queued captures and exclusions.');

await ctx.api.setContributionConsent(false);
assert.equal((await ctx.api.lookupSharedObservations(['https://example.net/other'], {})).length, 0);
assert.equal(lookupRequests.length, 2);
console.log('Passed: shared lookup preserves observation time and requires opt-in.');

const restartState = {
    schema: 1, consent: true, key: 'qk_' + 'a'.repeat(43),
    outbox: [
        { id: 'page', url: sent[0].document.url, producer: sent[0].producer,
            result: sent[0].result, decision: sent[0].decision,
            document: sent[0].document, addedAt: Date.now() },
        { id: 'exclusion', url: adultDecision.final_url, producer: sent[3].producer,
            ...sent[3].exclusions[0], addedAt: Date.now() },
    ],
};
for ( const interruption of [ 'missing', 'consent', 'permission', 'ready' ] ) {
    let restartStored = JSON.stringify({
        ...restartState, outbox: interruption === 'ready' ? [] : restartState.outbox,
    });
    let resolvePermissions, revokePermission;
    const permissions = ctx.browser.permissions.getAll;
    const restarted = {
        ...ctx,
        browser: { permissions: {
            getAll: () => new Promise(resolve => { resolvePermissions = resolve; }),
            remove: async () => true,
            onRemoved: { addListener(listener) { revokePermission = listener; } },
        } },
        vAPI: {
            ...ctx.vAPI,
            alarms: { ...ctx.vAPI.alarms, onAlarm: { addListener() {} } },
            storage: {
                get: async key => { restarted._read = JSON.stringify({ [key]: JSON.parse(restartStored) }); return vm.runInContext('JSON.parse(_read)', restarted); },
                set: async value => { restartStored = JSON.stringify(value.quereeContributionState); },
            },
        },
        µb: { isReadyPromise: Promise.resolve() },
    };
    vm.createContext(restarted);
    vm.runInContext(coreSource, restarted);
    vm.runInContext(source.slice(source.indexOf('const endpoint =')).replace(/^export /gm, '') +
        '\nthis.api = { setContributionConsent, getContributionEpoch, getContributionState };', restarted);
    while ( resolvePermissions === undefined ) { await Promise.resolve(); }
    if ( interruption === 'consent' ) { await restarted.api.setContributionConsent(false); }
    if ( interruption === 'permission' ) {
        revokePermission({ data_collection: [ 'websiteContent' ] });
        assert.equal(restarted.api.getContributionEpoch(), undefined);
        await restarted.api.getContributionState();
    }
    resolvePermissions(interruption === 'missing' ? { data_collection: [
        'browsingActivity', 'authenticationInfo', 'technicalAndInteraction',
    ] } : await permissions());
    if ( interruption === 'ready' ) {
        for (let i=0; i<100 && restarted.api.getContributionEpoch() === undefined; i++) await new Promise(resolve => setTimeout(resolve, 1));
        assert.notEqual(restarted.api.getContributionEpoch(), undefined);
        assert.equal(JSON.parse(restartStored).consent, true);
        revokePermission({ data_collection: [ 'websiteContent' ] });
        assert.equal(restarted.api.getContributionEpoch(), undefined);
    }
    for (let i=0; i<100 && JSON.parse(restartStored).consent; i++) await new Promise(resolve => setTimeout(resolve, 1));
    await restarted.api.getContributionState();
    assert.equal(JSON.parse(restartStored).consent, false);
    assert.deepEqual(JSON.parse(restartStored).outbox, []);
    assert.equal(JSON.parse(restartStored).key, 'qk_' + 'a'.repeat(43));
    assert.equal(sent.length, 7);
}
console.log('Passed: startup permissions cannot revive revoked consent; a permitted restart still enables contribution.');

const firstExclusion = waiting.outbox[1];
const secondExclusion = {
    ...firstExclusion, id: 'second-exclusion', url: 'https://listed.example/second',
    result: { url: 'https://listed.example/second' },
    decision: { ...firstExclusion.decision, final_url: 'https://listed.example/second' },
};
for ( const [ entries, replies, acknowledged ] of [
    [ [ waiting.outbox[0] ], [ {}, { schema: 1, status: 'acknowledged' },
        { schema: 2, status: 'invalid' } ], { schema: 2, status: 'acknowledged' } ],
    [ [ firstExclusion, secondExclusion ], [ {}, { schema: 2, results: [] },
        { schema: 2, results: [ { index: 0, status: 'acknowledged' } ] },
        { schema: 2, results: [ { index: 0, status: 'acknowledged' }, { index: 0, status: 'invalid' } ] },
        { schema: 2, results: [ { index: 0, status: 'acknowledged' }, { index: 2, status: 'acknowledged' } ] },
        { schema: 2, results: [ { index: 0, status: 'acknowledged' }, { index: 1, status: 'pending' } ] },
    ], { schema: 2, results: [ { index: 1, status: 'invalid' }, { index: 0, status: 'acknowledged' } ] } ],
] ) {
    stored = JSON.stringify({ ...restartState, outbox: entries });
    let attempts = 0;
    for ( const reply of replies ) {
        uploadReply = reply;
        attempts += 1;
        stored = JSON.stringify({ ...JSON.parse(stored), retryAt: 0 });
        await ctx.api.setContributionConsent(true);
        for (let i=0; i<100 && JSON.parse(stored).attempts !== attempts; i++) await new Promise(resolve => setTimeout(resolve, 1));
        const state = JSON.parse(stored);
        assert.equal(state.attempts, attempts);
        assert.equal(state.lastError, 'invalid_response');
        assert(state.retryAt > Date.now());
        assert.deepEqual(state.outbox, entries, 'Malformed or partial acknowledgements leave the entire batch queued');
    }
    uploadReply = acknowledged;
    stored = JSON.stringify({ ...JSON.parse(stored), retryAt: 0 });
    retryAlarm({ name: 'quereeContributionRetry' });
    for (let i=0; i<100 && JSON.parse(stored).outbox.length; i++) await new Promise(resolve => setTimeout(resolve, 1));
    const state = JSON.parse(stored);
    assert.deepEqual(state.outbox, []);
    assert.equal(state.attempts, 0);
    assert.equal(state.retryAt, 0);
    assert.equal(state.lastError, '');
    assert.equal(state.discarded, 0);
}
console.log('Passed: document/batch acknowledgement validation preserves retries and shares successful cleanup.');

holdUpload = true;
ctx._input = JSON.stringify([ { ...decision, contribution_epoch: ctx.api.getContributionEpoch() } ]);
await ctx.api.enqueueObservations(vm.runInContext('JSON.parse(_input)', ctx));
for (let i=0; i<100 && uploadSignal === undefined; i++) await new Promise(resolve => setTimeout(resolve, 1));
assert(uploadSignal);
permissionRemoved({ data_collection: [ 'websiteContent' ] });
assert.equal(ctx.api.getContributionEpoch(), undefined, 'Revocation disables contributions before awaiting storage');
assert.equal(uploadSignal.aborted, true, 'Revocation aborts the in-flight upload synchronously');
for (let i=0; i<100 && JSON.parse(stored).outbox.length; i++) await new Promise(resolve => setTimeout(resolve, 1));
assert.deepEqual(JSON.parse(stored).outbox, []);
assert.equal(JSON.parse(stored).attempts, 0);
assert.equal(JSON.parse(stored).retryAt, 0);
assert.equal(JSON.parse(stored).lastError, '');
console.log('Passed: permission removal aborts an active upload without retrying revoked data.');

holdUpload = false;
await ctx.api.setContributionConsent(true);
for ( const value of [ false, true ] ) {
    sharedShopping = value;
    const observations = await ctx.api.lookupSharedObservations(['https://example.net/shopping'], {
        page_observation: `sha256:${'c'.repeat(64)}`,
    });
    assert.equal(observations.length, 1);
    assert.equal(observations[0].verdict, 'candidate');
    assert.equal(observations[0].shopping_signals, value);
    assert.equal(observations[0].referral_signals, false);
    assert.equal(observations[0].single_domain, false);
    assert.equal(observations[0].reasons, undefined, 'Shopping facts are not intrinsic exclusion reasons');
}
sharedShopping = 'not a boolean';
assert.equal((await ctx.api.lookupSharedObservations(['https://example.net/shopping'], {})).length, 0);
console.log('Passed: shared shopping observations retain both boolean values without becoming exclusions.');
sharedShopping = undefined;
sharedKind = 'commercial_store';
for ( const value of [ undefined, false, true ] ) {
    sharedFlags = value === undefined ? {} : { single_domain: value, shopping_signals: value, referral_signals: value };
    const observations = await ctx.api.lookupSharedObservations(['https://example.net/store'], {});
    assert.equal(observations.length, 1);
    assert.equal(observations[0].verdict, 'exclude');
    assert.equal(observations[0].reasons[0].kind, 'commercial_store');
    for ( const field of [ 'single_domain', 'shopping_signals', 'referral_signals' ] ) {
        assert.equal(observations[0][field], value);
        assert.equal(Object.hasOwn(observations[0], field), value !== undefined);
    }
}
console.log('Passed: shared store exclusions retain optional flags without manufacturing false values.');
