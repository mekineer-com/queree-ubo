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
let nextId = 0;
const ctx = {
    URL, TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout,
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
        sent.push(payload);
        if ( payload.document.url.endsWith('/poison') ) {
            return { ok: false, status: 400, json: async () => ({ schema: 1, error: 'document' }) };
        }
        return { ok: true, status: 202, json: async () => ({ schema: 2, status: 'acknowledged' }) };
    },
};
vm.createContext(ctx);
vm.runInContext(readFileSync(root + '/src/js/queree/contribution-core.js', 'utf8').replace(/^export /gm, ''), ctx);
const source = readFileSync(root + '/src/js/queree/contribution.js', 'utf8');
vm.runInContext(source.slice(source.indexOf('const endpoint =')).replace(/^export /gm, '') + '\nthis.api = { setContributionConsent, enqueueCandidates, getContributionEpoch };', ctx);
await ctx.api.setContributionConsent(true);
const decision = {
    verdict: 'candidate', original_url: 'https://example.net/page',
    profile: { version: 'a'.repeat(64) }, deterministic_profile: {},
    contribution_epoch: ctx.api.getContributionEpoch(),
    document: {
        schema: 1, url: 'https://example.net/page', title: 'Fictional', body: 'Private test text',
        extraction_version: 'rendered-text-v2', truncated: false,
        indexing_directives: { complete: true, meta_robots: [], x_robots_tag: [] },
    },
};
ctx._input = JSON.stringify([decision]);
const pending = ctx.api.enqueueCandidates(vm.runInContext('JSON.parse(_input)', ctx));
await digestStarted;
await ctx.api.setContributionConsent(false);
await ctx.api.setContributionConsent(true);
holdDigest = false;
releaseDigest(new ArrayBuffer(32));
await pending;
assert.equal(JSON.parse(stored).outbox.length, 0);
assert.equal(sent.length, 0);
await ctx.api.enqueueCandidates(vm.runInContext('JSON.parse(_input)', ctx));
assert.equal(sent.length, 0);
decision.contribution_epoch = ctx.api.getContributionEpoch();
ctx._input = JSON.stringify([decision]);
await ctx.api.enqueueCandidates(vm.runInContext('JSON.parse(_input)', ctx));
for (let i=0; i<100 && sent.length===0; i++) await new Promise(resolve => setTimeout(resolve, 1));
assert.equal(sent.length, 1);
assert.equal(sent[0].document.body, 'Private test text');
console.log('Passed: consent generation: old consent-epoch data is not sent; fresh consent works.');
const poison = structuredClone(decision);
poison.original_url = poison.document.url = 'https://example.net/poison';
const later = structuredClone(decision);
later.original_url = later.document.url = 'https://example.net/later';
ctx._input = JSON.stringify([poison, later]);
await ctx.api.enqueueCandidates(vm.runInContext('JSON.parse(_input)', ctx));
for (let i=0; i<100 && sent.length<3; i++) await new Promise(resolve => setTimeout(resolve, 1));
assert.equal(sent.length, 3);
assert.equal(sent[2].document.url, 'https://example.net/later');
assert.equal(JSON.parse(stored).discarded, 1);
console.log('Passed: queue recovery: one rejected document does not block later pages.');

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
vm.runInContext(readFileSync(root + '/src/js/queree/contribution-core.js', 'utf8').replace(/^export /gm, ''), old);
vm.runInContext(source.slice(source.indexOf('const endpoint =')).replace(/^export /gm, ''), old);
for (let i=0; i<100 && JSON.parse(oldStored).consent; i++) await new Promise(resolve => setTimeout(resolve, 1));
assert.equal(JSON.parse(oldStored).consent, false);
assert.deepEqual(JSON.parse(oldStored).outbox.map(item => item.id), ['legacy']);
console.log('Passed: restart permission handling: withdrawn text permission removes text and retains URL-only work.');
