import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { adultSourceProfile, canonicalPageURL } from '../../src/js/queree/decision-cache.js';
const root = fileURLToPath(new URL('../..', import.meta.url));
let stored = JSON.stringify({ schema: 1, consent: false, key: 'qk_' + 'a'.repeat(43), outbox: [] });
let releaseDigest, signalDigest;
let holdDigest = true;
const digestStarted = new Promise(resolve => { signalDigest = resolve; });
const sent = [];
const lookupRequests = [];
const sharedStamp = new Date(Date.now() - 170 * 864e5).toISOString();
let sharedKind = 'advertising';
let nextId = 0;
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
        onRemoved: { addListener() {} },
    } },
    vAPI: {
        app: { version: '2.0.0' },
        storage: {
            get: async key => { ctx._read = JSON.stringify({ [key]: JSON.parse(stored) }); return vm.runInContext('JSON.parse(_read)', ctx); },
            set: async value => { stored = JSON.stringify(value.quereeContributionState); },
        },
        alarms: { create() {}, clear() {}, onAlarm: { addListener() {} } },
    },
    µb: { isReadyPromise: new Promise(() => {}) },
    fetch: async (_url, options) => {
        const payload = JSON.parse(options.body);
        if ( _url.endsWith('/exclusions') ) {
            lookupRequests.push(payload);
            return { ok: true, text: async () => JSON.stringify({ schema: 1, exclusions: [{
                url: payload.urls[0], observed_at: sharedStamp, reasons: [{ kind: sharedKind }],
            }] }) };
        }
        sent.push(payload);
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
vm.runInContext(source.slice(source.indexOf('const endpoint =')).replace(/^export /gm, '') + '\nthis.api = { setContributionConsent, enqueueObservations, getContributionEpoch, lookupSharedExclusions };', ctx);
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
const hits = await ctx.api.lookupSharedExclusions(['https://example.net/shared?id=4#/part'], { advertising: `sha256:${'a'.repeat(64)}` });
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
const adultHits = await ctx.api.lookupSharedExclusions([adultDecision.url], adultDecision.shared_compatibility);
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
await ctx.api.setContributionConsent(false);
assert.equal((await ctx.api.lookupSharedExclusions(['https://example.net/other'], {})).length, 0);
assert.equal(lookupRequests.length, 2);
console.log('Passed: shared lookup preserves observation time and requires opt-in.');

let oldStored = JSON.stringify({
    schema: 1, consent: true, key: 'qk_' + 'a'.repeat(43),
    outbox: [
        { id: 'legacy', url: 'https://example.net/legacy', producer: {}, addedAt: Date.now() },
        { id: 'page', url: decision.original_url, document: decision.document, producer: {}, addedAt: Date.now() },
    ],
});
const old = {
    ...ctx,
    browser: { permissions: {
        getAll: async () => ({ data_collection: [
            'browsingActivity', 'authenticationInfo', 'technicalAndInteraction',
        ] }),
        remove: async () => true,
        onRemoved: { addListener() {} },
    } },
    vAPI: {
        ...ctx.vAPI,
        storage: {
            get: async key => { old._read = JSON.stringify({ [key]: JSON.parse(oldStored) }); return vm.runInContext('JSON.parse(_read)', old); },
            set: async value => { oldStored = JSON.stringify(value.quereeContributionState); },
        },
    },
    µb: { isReadyPromise: Promise.resolve() },
};
vm.createContext(old);
vm.runInContext(coreSource, old);
vm.runInContext(source.slice(source.indexOf('const endpoint =')).replace(/^export /gm, ''), old);
for (let i=0; i<100 && JSON.parse(oldStored).consent; i++) await new Promise(resolve => setTimeout(resolve, 1));
assert.equal(JSON.parse(oldStored).consent, false);
assert.deepEqual(JSON.parse(oldStored).outbox.map(item => item.id), ['legacy']);
console.log('Passed: restart permission handling: withdrawn text permission removes text and retains URL-only work.');
