import { adultSourceProfile, canonicalPageURL, isSearchResultsPage, lifetimeDays, sharedReasonKinds } from '../../src/js/queree/decision-cache.js';
import { decisionPolicyRevision } from '../../src/js/queree/policy.js';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers';
import vm from 'node:vm';
const root = fileURLToPath(new URL('../..', import.meta.url));
const invitationKey = 'qk_' + 'a'.repeat(43);
const permissions = [ 'browsingActivity', 'authenticationInfo', 'technicalAndInteraction', 'websiteContent' ];
let nextId = 0;
const coreSource = readFileSync(root + '/src/js/queree/contribution-core.js', 'utf8').replace(/^import .*\n/gm, '').replace(/^export /gm, '');
const source = readFileSync(root + '/src/js/queree/contribution.js', 'utf8');
// Run the real module body, replacing only its browser/background dependencies.
function loadRuntime(context) {
    context.lifetimeDays = lifetimeDays;
    context.sharedReasonKinds = sharedReasonKinds;
    vm.createContext(context);
    vm.runInContext(coreSource, context);
    vm.runInContext(source.slice(source.indexOf('const endpoint =')).replace(/^export /gm, '') +
        '\nthis.api = { startContribution, setContributionConsent, setContributionKey, enqueueObservations, getContributionEpoch, getContributionState, lookupSharedObservations };', context);
}
const startup = readFileSync(root + '/src/js/start.js', 'utf8');
assert.match(startup, /µb\.isReadyPromise = \(async function start\(\) \{[\s\S]+?await startContribution\(\);\s*\}\)\(\);/);
async function waitFor(predicate, message) {
    for ( let i = 0; i < 200; i++ ) {
        if ( predicate() ) { return; }
        await new Promise(resolve => setTimeout(resolve, 1));
    }
    assert.fail(`Timed out: ${message}`);
}
function createRuntime(initialState = {}) {
    let saved = JSON.stringify({
        schema: 1, consent: true, key: invitationKey, outbox: [], discarded: 0, attempts: 0, retryAt: 0,
        lastError: '', ...initialState,
    });
    let alarm, permissionRemoved;
    const fixture = {
        now: Date.now(), writes: 0, digests: 0,
        requests: [], cleared: [], removed: [], pending: [], pendingErrors: [],
        status: 202, body: undefined,
        lookupStatus: 200, holdLookups: false, holdUploads: false,
        lookupReply: undefined,
        getPermissions: async () => ({ data_collection: permissions }),
        get state() { return JSON.parse(saved); },
    };
    const context = {
        URL, TextEncoder, TextDecoder, AbortController, setTimeout, clearTimeout,
        canonicalPageURL, adultSourceProfile, isSearchResultsPage, decisionPolicyRevision,
        Date: class extends Date { static now() { return fixture.now; } },
        crypto: {
            randomUUID: () => `fixture-id-${++nextId}`,
            subtle: { digest: async () => {
                fixture.digests += 1;
                if ( fixture.digest ) { await fixture.digest(); }
                return new ArrayBuffer(32);
            } },
        },
        browser: {
            storage: { local: {
                get: async key => {
                    context._read = JSON.stringify({ [key]: JSON.parse(saved) });
                    return vm.runInContext('JSON.parse(_read)', context);
                },
                set: async value => {
                    fixture.writes += 1;
                    if ( fixture.beforeWrite !== undefined ) {
                        await fixture.beforeWrite(value.quereeContributionState);
                    }
                    saved = JSON.stringify(value.quereeContributionState);
                },
            } },
            permissions: {
                getAll: () => fixture.getPermissions(),
                remove: async value => { fixture.removed.push(JSON.parse(JSON.stringify(value))); return true; },
                onRemoved: { addListener(listener) { permissionRemoved = listener; } },
            },
        },
        vAPI: {
            app: { version: '2.2.86' },
            alarms: {
                create() {},
                clear: name => fixture.cleared.push(name),
                onAlarm: { addListener(listener) { alarm = listener; } },
            },
        },
        fetch: async (url, options) => {
            const payload = JSON.parse(options.body);
            fixture.requests.push({ url, payload, options });
            if ( url.endsWith('/exclusions') ) {
                assert.equal(payload.schema, 1);
                const status = fixture.lookupStatus;
                const response = { ok: status === 200, status,
                    text: async () => JSON.stringify(fixture.lookupReply?.(payload) ?? { schema: 1, exclusions: [] }) };
                if ( fixture.holdLookups ) {
                    return new Promise(resolve => fixture.pending.push(() => resolve(response)));
                }
                return response;
            }
            assert.equal(payload.schema, 2);
            const status = fixture.status;
            const body = fixture.body ?? (payload.exclusions
                ? { schema: 2, results: payload.exclusions.map((_, index) => ({ index, status: 'acknowledged' })) }
                : { schema: 2, status: 'acknowledged' });
            const response = {
                ok: status >= 200 && status < 300, status,
                headers: { get: () => null },
                json: async () => body,
            };
            // A response can already be in flight when abort/key replacement happens.
            if ( fixture.holdUploads ) {
                return new Promise((resolve, reject) => {
                    fixture.pending.push(() => resolve(response));
                    fixture.pendingErrors.push(reject);
                });
            }
            return response;
        },
    };
    loadRuntime(context);
    return Object.assign(fixture, {
        api: context.api,
        revokePermission() { permissionRemoved({ data_collection: [ 'websiteContent' ] }); },
        setPolicyRevision(value) { context.decisionPolicyRevision = value; },
        async settle() {
            await new Promise(resolve => setImmediate(resolve));
        },
        async start() { await context.api.startContribution(); await fixture.settle(); },
        async fireAlarm(name = 'quereeContributionRetry') {
            alarm({ name }); await fixture.settle();
        },
        async enqueue(...values) {
            context._input = JSON.stringify(values);
            await context.api.enqueueObservations(vm.runInContext('JSON.parse(_input)', context));
            await fixture.settle();
        },
    });
}

const decision = {
    verdict: 'candidate', original_url: 'https://example.net/page',
    observed_at: new Date().toISOString(),
    profile: { version: 'a'.repeat(64) }, deterministic_profile: {},
    document: {
        schema: 1, url: 'https://example.net/page', title: 'Fictional', body: 'Private test text',
        extraction_version: 'rendered-text-v2', truncated: false,
        indexing_directives: { complete: true, meta_robots: [], x_robots_tag: [] },
    },
};

const initial = createRuntime({ consent: false });
await initial.api.setContributionConsent(true);
const oldDecision = { ...decision, contribution_epoch: initial.api.getContributionEpoch() };
const digest = Promise.withResolvers();
initial.digest = () => digest.promise;
const pending = initial.enqueue(oldDecision);
await waitFor(() => initial.digests === 1, 'document producer digest is in flight');
await initial.api.setContributionConsent(false);
await initial.api.setContributionConsent(true);
digest.resolve();
await pending;
assert.deepEqual(initial.state.outbox, []);
assert.equal(initial.requests.length, 0);
await initial.enqueue(oldDecision);
assert.equal(initial.requests.length, 0);
const freshDecision = { ...decision, contribution_epoch: initial.api.getContributionEpoch() };
await initial.enqueue(freshDecision);
assert.equal(initial.requests.length, 1);
const pageUpload = initial.requests[0].payload;
assert.equal(pageUpload.document.body, 'Private test text');
console.log('Passed: consent generation: old consent-epoch data is not sent; fresh consent works.');

const unshareable = [
    'https://search.brave.com/go/v1/example',
    'https://search.brave.com/go/v1#example',
    'https://www.bing.com/news/search?q=example',
    'https://bing.com/images/search?q=example', 'https://www.bing.com/videos/search/?q=example',
];
assert.equal((await initial.api.lookupSharedObservations(unshareable, {})).length, 0);
assert.equal(initial.requests.length, 1, 'Neither relays nor search pages should trigger a lookup');
const sharedStamp = new Date(Date.now() - 170 * 864e5).toISOString();
const sharedReply = (url, fields) => ({ schema: 1, exclusions: [{ url, observed_at: sharedStamp, ...fields }] });
initial.lookupReply = ({ urls }) => sharedReply(urls[0], { reasons: [{ kind: 'advertising' }] });
const hits = await initial.api.lookupSharedObservations(
    [ ...unshareable, 'https://example.net/shared?id=4#/part' ],
    { advertising: `sha256:${'a'.repeat(64)}` }
);
assert.equal(hits.length, 1);
assert.equal(hits[0].observed_at, sharedStamp);
assert.deepEqual(initial.requests[1].payload.urls, ['https://example.net/shared?id=4#/part']);
const adultDecision = {
    ...freshDecision, verdict: 'exclude', original_url: 'https://example.net/clean',
    profile: undefined,
    url: 'https://listed.example/current?id=3', final_url: 'https://listed.example/current?id=3',
    reasons: [ { kind: 'adult_domain', list: 'hagezi_nsfw', matched_hostname: 'listed.example' } ],
    shared_compatibility: { adult_domain: `sha256:${'b'.repeat(64)}` },
    deterministic_profile: { adult_lists: [ {
        name: 'hagezi_nsfw', sha256: 'f3f3d79ec8c0ee23572469930a8113b86451abe97140f9d531f04ed366f419d6',
    } ] },
    result_title: 'Must not send', result_description: 'Must not send',
};
await initial.enqueue(adultDecision);
assert.equal(initial.requests.length, 3);
const adultUpload = initial.requests[2].payload;
assert.equal(adultUpload.producer.ad_profile_digest, null, 'An upfront exclusion did not use an ad profile');
assert.equal(adultUpload.exclusions[0].decision.final_url, adultDecision.final_url);
assert.equal(adultUpload.exclusions[0].decision.reasons[0].kind, 'adult_domain');
assert.equal(adultUpload.exclusions[0].decision.compatibility.adult_domain, `sha256:${'b'.repeat(64)}`);
assert.deepEqual(adultUpload.exclusions[0].decision.sender_profile, adultDecision.deterministic_profile);
assert.equal(JSON.stringify(adultUpload).includes('Must not send'), false);
assert.equal(JSON.stringify(adultUpload).includes('Private test text'), false);
initial.lookupReply = ({ urls }) => sharedReply(urls[0], { reasons: [{ kind: 'adult_domain' }] });
const adultHits = await initial.api.lookupSharedObservations([adultDecision.url], adultDecision.shared_compatibility);
assert.equal(adultHits.length, 1);
assert.equal(adultHits[0].observed_at, sharedStamp);
assert.equal(adultHits[0].reasons[0].kind, 'adult_domain');
assert.equal(initial.requests[3].payload.compatibility.adult_domain, `sha256:${'b'.repeat(64)}`);
for ( const reused of [ { cached: true }, { server_sourced: true } ] ) {
    await initial.enqueue({ ...adultDecision, ...reused, observed_at: sharedStamp });
}
assert.equal(initial.requests.length, 4, 'Reused adult evidence must not be uploaded as a new observation');
console.log('Passed: adult URL-only upload, compatibility, shared lookup and no re-upload.');

await initial.api.setContributionConsent(false);
assert.equal((await initial.api.lookupSharedObservations(['https://example.net/other'], {})).length, 0);
assert.equal(initial.requests.length, 4);
console.log('Passed: shared lookup preserves observation time and requires opt-in.');

const restartState = {
    consent: true, key: invitationKey,
    outbox: [
        { id: 'page', url: pageUpload.document.url, producer: pageUpload.producer,
            result: pageUpload.result, decision: pageUpload.decision,
            document: pageUpload.document, addedAt: Date.now() },
        { id: 'exclusion', url: adultDecision.final_url, producer: adultUpload.producer,
            ...adultUpload.exclusions[0], addedAt: Date.now() },
    ],
};
const firstExclusion = restartState.outbox[1];
{
    const fixture = createRuntime();
    await fixture.start();
    const epoch = fixture.api.getContributionEpoch();
    const retry = structuredClone(decision);
    retry.original_url = retry.document.url = 'https://example.net/retry';
    fixture.status = 503;
    await fixture.enqueue({ ...retry, contribution_epoch: epoch }, { ...adultDecision, contribution_epoch: epoch });
    const waiting = fixture.state;
    assert.equal(waiting.outbox.length, 2);
    assert.equal(waiting.attempts, 1);
    assert.equal(waiting.lastError, 'temporary');
    assert(waiting.retryAt > fixture.now);
    fixture.setPolicyRevision('queree-policy-next');
    fixture.status = 202;
    fixture.now = waiting.retryAt;
    await fixture.fireAlarm();
    assert.equal(fixture.state.outbox.length, 0);
    assert.equal(fixture.requests.length, 2, 'Only the exclusion can still be sent after a policy change');
    const upload = fixture.requests.at(-1).payload;
    assert.deepEqual(upload.producer, waiting.outbox[1].producer);
    assert.deepEqual(upload.exclusions[0].decision, waiting.outbox[1].decision);
    assert.equal(upload.exclusions[0].submission_id, waiting.outbox[1].id);
    assert.equal(fixture.state.discarded, waiting.discarded + 1);
    assert.equal(fixture.state.consent, true);
    assert.equal(fixture.state.key, invitationKey);
}
console.log('Passed: an inspection policy change discards queued captures but preserves old exclusions.');

for ( const interruption of [ 'missing', 'consent', 'permission', 'ready' ] ) {
    const restarted = createRuntime({ ...restartState, outbox: interruption === 'ready' ? [] : restartState.outbox });
    const checking = Promise.withResolvers();
    const grant = Promise.withResolvers();
    restarted.getPermissions = () => { checking.resolve(); return grant.promise; };
    const ready = restarted.start();
    await checking.promise;
    if ( interruption === 'consent' ) { await restarted.api.setContributionConsent(false); }
    if ( interruption === 'permission' ) {
        restarted.revokePermission();
        assert.equal(restarted.api.getContributionEpoch(), undefined);
        await restarted.api.getContributionState();
    }
    grant.resolve({ data_collection: interruption === 'missing' ? permissions.slice(0, -1) : permissions });
    await ready;
    if ( interruption === 'ready' ) {
        assert.notEqual(restarted.api.getContributionEpoch(), undefined);
        assert.equal(restarted.state.consent, true);
        restarted.revokePermission();
        assert.equal(restarted.api.getContributionEpoch(), undefined);
    }
    await restarted.api.getContributionState();
    assert.equal(restarted.state.consent, false);
    assert.deepEqual(restarted.state.outbox, []);
    assert.equal(restarted.state.key, invitationKey);
    assert.equal(restarted.requests.length, 0);
}
console.log('Passed: startup permissions cannot revive revoked consent; a permitted restart still enables contribution.');

const secondExclusion = {
    ...firstExclusion, id: 'second-exclusion', url: 'https://listed.example/second',
    result: { url: 'https://listed.example/second' },
    decision: { ...firstExclusion.decision, final_url: 'https://listed.example/second' },
};

{
    const entries = [ firstExclusion, secondExclusion ];
    const fixture = createRuntime({ outbox: entries });
    fixture.body = { schema: 2, results: [ { index: 0, status: 'acknowledged' } ] };
    await fixture.start();
    assert.equal(fixture.state.lastError, 'invalid_response');
    assert.deepEqual(fixture.state.outbox, entries, 'Incomplete success acknowledgments leave the batch queued');
    fixture.body = undefined;
    fixture.now = fixture.state.retryAt;
    await fixture.fireAlarm();
    assert.deepEqual(fixture.state.outbox, []);
}

{
    const fixture = createRuntime();
    await fixture.start();
    fixture.holdUploads = true;
    await fixture.enqueue({ ...decision, contribution_epoch: fixture.api.getContributionEpoch() });
    const signal = fixture.requests[0].options.signal;
    fixture.revokePermission();
    assert.equal(fixture.api.getContributionEpoch(), undefined, 'Revocation disables contributions before awaiting storage');
    assert.equal(signal.aborted, true, 'Revocation aborts the in-flight upload synchronously');
    fixture.pendingErrors.shift()(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    await fixture.settle();
    assert.deepEqual(fixture.state.outbox, []);
    assert.equal(fixture.state.attempts, 0);
    assert.equal(fixture.state.retryAt, 0);
    assert.equal(fixture.state.lastError, '');
    assert.equal(fixture.requests.length, 1);
}
console.log('Passed: permission removal aborts an active upload without retrying revoked data.');

{
    const fixture = createRuntime();
    await fixture.start();
    const body = '\u{1f331}'.repeat(128 * 1024 / 4);
    const captured = vm.runInNewContext(readFileSync(
        root + '/src/js/queree/document-capture.js', 'utf8'
    ), {
        TextEncoder,
        document: { contentType: 'text/html', title: 'Fictional long page', body: { innerText: body }, querySelectorAll: () => [] },
        location: { href: decision.document.url },
    });
    for ( const truncated of [ false, true ] ) {
        await fixture.enqueue({ ...decision,
            contribution_epoch: fixture.api.getContributionEpoch(),
            document: { ...captured, truncated },
        });
        const request = fixture.requests.at(-1);
        assert.equal(request.payload.document.body, body, 'The real capture, outbox and pump retain 128 KiB of Unicode');
        assert.equal(request.payload.document.truncated, truncated);
        const bytes = new TextEncoder().encode(request.options.body).length;
        assert(bytes > 32 * 1024 && bytes <= 160 * 1024);
        assert.equal(fixture.state.outbox.length, 0, 'The full document acknowledgement drains the outbox');
    }
    assert.equal(fixture.requests.length, 2);
    const plaintext = vm.runInNewContext(readFileSync(root + '/src/js/queree/document-capture.js', 'utf8'), {
        document: { contentType: 'text/plain', body: { innerText: 'Not an HTML page' } },
    });
    assert.equal(plaintext, undefined);
    await fixture.enqueue({ ...decision, contribution_epoch: fixture.api.getContributionEpoch(), document: plaintext });
    assert.equal(fixture.requests.length, 2, 'A non-HTML document cannot reach the upload pump');
}
console.log('Passed: full-size Unicode captures survive serialization and the actual upload pump.');

for ( const key of [ '', 'invalid-key' ] ) {
    const fixture = createRuntime({ key, consent: false });
    const state = await fixture.api.setContributionConsent(true);
    assert.equal(state.consent, false);
    assert.equal(fixture.state.consent, false);
    assert.equal(fixture.api.getContributionEpoch(), undefined);
    await fixture.enqueue({ ...decision, contribution_epoch: undefined });
    assert.equal((await fixture.api.lookupSharedObservations([decision.original_url], {})).length, 0);
    assert.equal(fixture.state.outbox.length, 0);
    assert.equal(fixture.digests, 0, 'No key means no document preparation');
    assert.equal(fixture.requests.length, 0);
}
console.log('Passed: stale-pane consent cannot enable collection or lookup without a valid key.');

const replacementKey = 'qk_' + 'b'.repeat(43);
for ( const error of [ 'authentication', 'quota_exhausted' ] ) {
    const restarted = createRuntime({ ...restartState, lastError: error, attempts: 2 });
    await restarted.start();
    assert.equal(restarted.api.getContributionEpoch(), undefined);
    await restarted.api.lookupSharedObservations([decision.original_url], {});
    await restarted.fireAlarm();
    assert.equal(restarted.requests.length, 0, 'Persisted key failures stay paused at startup');
    const optedOut = await restarted.api.setContributionConsent(false);
    assert.equal(optedOut.consent, false);
    assert.deepEqual(restarted.state.outbox, [], 'Opting out while paused removes persisted waiting text');
    assert.equal(restarted.api.getContributionEpoch(), undefined);
    await restarted.api.lookupSharedObservations([decision.original_url], {});
    assert.equal(restarted.requests.length, 0, 'Opting out must not resume paused contribution work');
}
console.log('Passed: saved key failures stay paused across restart; opt-out clears waiting text.');

const lookupURLs = Array.from({ length: 21 }, (_, index) => `https://example.net/lookup-${index}`);
{
    const fixture = createRuntime();
    await fixture.start();
    const longURLs = lookupURLs.map(url => url.padEnd(2048, 'x'));
    await fixture.api.lookupSharedObservations(longURLs, { advertising: `sha256:${'a'.repeat(64)}` });
    assert(fixture.requests.length > 1);
    assert.deepEqual(fixture.requests.flatMap(request => request.payload.urls), longURLs,
        'Oversized lookup groups must split without dropping addresses');
    for ( const request of fixture.requests ) {
        assert(request.payload.urls.length <= 20);
        assert(new TextEncoder().encode(request.options.body).length <= 32 * 1024);
    }
}
console.log('Passed: long lookup addresses are split into requests within the body limit.');

for ( const exclusions of [ [], [ { url: 'https://unrequested.example/' } ] ] ) {
    const fixture = createRuntime();
    await fixture.start();
    fixture.lookupReply = () => ({ schema: 1, truncated: true, exclusions });
    assert.equal((await fixture.api.lookupSharedObservations([lookupURLs[0]], {})).length, 0);
    assert.equal(fixture.requests.length, 1, 'A no-progress truncated reply must not loop');
}
console.log('Passed: truncated lookup replies without usable hits do not loop.');

for ( const status of [ 401, 403 ] ) {
    const fixture = createRuntime({ outbox: restartState.outbox, retryAt: Date.now() + 60e3 });
    await fixture.start();
    const oldEpoch = fixture.api.getContributionEpoch();
    fixture.lookupStatus = status;
    assert.equal((await fixture.api.lookupSharedObservations(lookupURLs, {})).length, 0);
    assert.equal(fixture.requests.length, 1, 'A lookup key rejection stops subsequent URL groups');
    assert.equal(fixture.requests[0].payload.urls.length, 20);
    assert.equal(fixture.api.getContributionEpoch(), undefined);
    await fixture.enqueue({ ...decision, contribution_epoch: oldEpoch });
    await fixture.api.lookupSharedObservations(lookupURLs, {});
    await fixture.fireAlarm();
    assert.equal(fixture.requests.length, 1, 'Lookup-only rejection also stops future uploads/lookups');

    const stale = createRuntime();
    await stale.api.setContributionConsent(true);
    Object.assign(stale, { lookupStatus: status, holdLookups: true });
    const lookup = stale.api.lookupSharedObservations(lookupURLs, {});
    await waitFor(() => stale.pending.length === 1, 'first lookup group is in flight');
    await stale.api.setContributionKey(replacementKey);
    stale.pending.shift()();
    assert.equal((await lookup).length, 0);
    assert.equal(stale.requests.length, 1, 'A stale rejected lookup must not request the next group');
    assert.equal(stale.state.lastError, '', 'An old-key rejection cannot pause the replacement key');
    assert.notEqual(stale.api.getContributionEpoch(), undefined);
}
console.log('Passed: lookup-only 401/403 pauses all contribution work, stops later groups and ignores stale-key rejections.');

{
    const page = restartState.outbox[0];
    const legacy = {
        ...page, id: 'legacy-noindex',
        producer: { ...page.producer, extension_release: '2.2.66+queree.1', policy_revision: 'queree-policy-31' },
        result: { ...page.result, title: 'Old result title', description: 'Old result snippet' },
        document: { ...page.document, body: '', title: '',
            indexing_directives: { complete: true, meta_robots: [], x_robots_tag: [ 'queree: noindex' ] } },
    };
    const retryAt = Date.now() + 60e3;
    const recent = { ...legacy, id: 'recent-noindex', producer: page.producer,
        result: { url: legacy.result.url } };
    const fixture = createRuntime({
        outbox: [ legacy, recent, firstExclusion ], retryAt, lastError: 'temporary',
    });
    await fixture.start();
    assert.equal(fixture.requests.length, 0);
    assert.deepEqual(fixture.state.outbox, [ firstExclusion ], 'Blank documents are dropped even while upload is waiting');
    assert.equal(fixture.writes, 1);
    assert.equal(fixture.state.discarded, 2);
    const restarted = createRuntime(fixture.state);
    restarted.now = retryAt;
    await restarted.start();
    assert.equal(restarted.requests.length, 1, 'Only the URL exclusion is sent after restart');
    assert.deepEqual(restarted.requests[0].payload.exclusions.map(entry => entry.result), [ firstExclusion.result ]);
    assert.equal(restarted.state.outbox.length, 0);
}
console.log('Passed: queued noindex withdrawals are discarded without suppressing URL exclusions.');

{
    const expired = { ...restartState.outbox[0], addedAt: Date.now() - 24 * 60 * 60e3 };
    const fresh = restartState.outbox[1];
    const fixture = createRuntime({
        outbox: [ expired, fresh ], discarded: 4,
        retryAt: Date.now() + 60e3, attempts: 2, lastError: 'temporary',
    });
    const before = fixture.state;
    const state = await fixture.api.getContributionState();
    assert.equal(state.queued, 1);
    assert.equal(state.discarded, 5);
    const cleaned = { ...before, outbox: [ fresh ], discarded: 5 };
    delete cleaned.schema; // Old state loads normally; new writes omit the unused local marker.
    assert.deepEqual(fixture.state, cleaned, 'A read persists expired-text removal without changing key, consent or retry state');
    assert.equal(fixture.writes, 1, 'Expired cleanup is persisted even through read-only access');
}
console.log('Passed: reading contribution state persists expired-text removal.');

for ( const [ status, error ] of [ [ 401, 'authentication' ], [ 429, 'quota_exhausted' ] ] ) {
    const fixture = createRuntime({ outbox: [ firstExclusion, secondExclusion ] });
    fixture.status = status;
    fixture.body = { schema: 2, error, results: [ { index: 0, status: 'acknowledged' } ] };
    let release;
    fixture.beforeWrite = async state => {
        if ( release !== undefined || state.outbox.length !== 1 ) { return; }
        await new Promise(resolve => { release = resolve; });
    };
    const consent = fixture.api.setContributionConsent(true);
    await waitFor(() => release !== undefined, 'partial acknowledgment persistence is in flight');
    const oldEpoch = fixture.api.getContributionEpoch();
    fixture.status = 202;
    fixture.body = undefined;
    const replacement = fixture.api.setContributionKey(replacementKey);
    release();
    await Promise.all([ consent, replacement ]);
    await fixture.settle();
    assert.equal(fixture.state.consent, true);
    assert.notEqual(fixture.api.getContributionEpoch(), undefined);
    assert.notEqual(fixture.api.getContributionEpoch(), oldEpoch);
    assert.equal(fixture.state.lastError, '', `Old ${status} must not pause the replacement key`);
    assert.equal(fixture.requests.length, 2);
    assert.equal(fixture.requests[1].options.headers.Authorization, `Bearer ${replacementKey}`);
    assert.deepEqual(fixture.requests[1].payload.exclusions.map(entry => entry.result.url),
        [ secondExclusion.result.url ], 'Persisted acknowledgments stay removed across key replacement');
    assert.equal(fixture.state.outbox.length, 0);
}
console.log('Passed: key replacement during partial acknowledgment persistence ignores old authentication/quota failures.');

{
    const fixture = createRuntime({ outbox: [ firstExclusion ], retryAt: Date.now() + 60_000 });
    assert.equal((await fixture.api.setContributionConsent(true)).consent, true);
    await fixture.settle();
    assert.equal(fixture.state.outbox.length, 1);
    let release;
    fixture.beforeWrite = async state => {
        if ( release !== undefined || state.key !== replacementKey ) { return; }
        await new Promise(resolve => { release = resolve; });
    };
    const replacement = fixture.api.setContributionKey(replacementKey);
    await waitFor(() => release !== undefined, 'replacement key write is in flight');
    const optOut = fixture.api.setContributionConsent(false);
    release();
    const [ , optOutState ] = await Promise.all([ replacement, optOut ]);
    await fixture.settle();
    assert.equal(optOutState.consent, false, 'The later opt-out must win');
    assert.equal(fixture.state.consent, false);
    assert.equal(fixture.state.key, replacementKey);
    assert.equal(fixture.api.getContributionEpoch(), undefined);
    assert.equal(fixture.state.outbox.length, 0);
    assert.equal(fixture.requests.length, 0);
    assert.deepEqual(fixture.removed, [ { data_collection: [
        'browsingActivity', 'authenticationInfo', 'technicalAndInteraction', 'websiteContent',
    ] } ]);
}

{
    const fixture = createRuntime({ consent: true });
    let release;
    fixture.beforeWrite = async state => {
        if ( state.consent ) { return; }
        await new Promise(resolve => { release = resolve; });
    };
    const optOut = fixture.api.setContributionConsent(false);
    await waitFor(() => release !== undefined, 'opt-out write is in flight');
    const optIn = fixture.api.setContributionConsent(true);
    release();
    await Promise.all([ optOut, optIn ]);
    assert.equal(fixture.state.consent, true);
    assert.notEqual(fixture.api.getContributionEpoch(), undefined);
    assert.deepEqual(fixture.removed, [], 'A superseded opt-out must not revoke permissions');
}

{
    const fixture = createRuntime({ outbox: [ firstExclusion, secondExclusion ] });
    fixture.holdUploads = true;
    await fixture.api.setContributionConsent(true);
    await fixture.settle();
    fixture.pendingErrors.shift()(new TypeError('committed response was lost'));
    await fixture.settle();
    const ids = [ firstExclusion.id, secondExclusion.id ];
    assert.deepEqual(fixture.requests[0].payload.exclusions.map(entry => entry.submission_id), ids);
    assert.deepEqual(fixture.state.outbox.map(entry => entry.id), ids);
    assert.equal(fixture.state.lastError, 'transport');
    const restarted = createRuntime(fixture.state);
    restarted.now = fixture.state.retryAt;
    await restarted.start();
    assert.deepEqual(restarted.requests[0].payload.exclusions.map(entry => entry.submission_id), ids,
        'A lost response must retain receipt identities across restart');
    assert.equal(restarted.state.outbox.length, 0);
}
console.log('Passed: lost upload responses retain stable submission IDs across restart.');

for ( const [ status, body ] of [
    [ 202, undefined ], [ 401, undefined ],
    [ 429, { schema: 1, error: 'quota_exhausted' } ],
    [ 400, { schema: 1, error: 'document' } ],
] ) {
    const fixture = createRuntime({ outbox: [ restartState.outbox[0] ] });
    Object.assign(fixture, { status, body, holdUploads: true });
    await fixture.api.setContributionConsent(true);
    await fixture.settle();
    assert.equal(fixture.pending.length, 1);
    const oldEpoch = fixture.api.getContributionEpoch();
    await fixture.api.setContributionKey(replacementKey);
    assert.equal(fixture.requests[0].options.signal.aborted, true);
    assert.notEqual(fixture.api.getContributionEpoch(), oldEpoch);
    Object.assign(fixture, { status: 503, body: undefined, holdUploads: false });
    fixture.pending.shift()();
    await fixture.settle();
    assert.equal(fixture.requests.length, 2, 'The old response must not delete or pause the replacement-key queue');
    assert.equal(fixture.requests[1].options.headers.Authorization, `Bearer ${replacementKey}`);
    assert.deepEqual(fixture.state.outbox, [ restartState.outbox[0] ]);
    assert.equal(fixture.state.lastError, 'temporary');
    assert.equal(fixture.state.discarded, 0);
    const digests = fixture.digests;
    await fixture.enqueue({ ...decision, contribution_epoch: oldEpoch });
    assert.equal(fixture.digests, digests, 'Captures from the old key epoch cannot enter the new queue');
}
console.log('Passed: key replacement aborts uploads and ignores stale acknowledgments/auth/quota/rejection responses.');

{
    const fixture = createRuntime({ outbox: restartState.outbox, attempts: 3, retryAt: Date.now() + 60e3, lastError: 'temporary' });
    await fixture.start();
    const epoch = fixture.api.getContributionEpoch();
    const before = fixture.state;
    await assert.rejects(fixture.api.setContributionKey('bad-key'), /Invitation key is invalid/);
    assert.deepEqual(fixture.state, before);
    assert.equal(fixture.api.getContributionEpoch(), epoch);
    await fixture.api.setContributionKey('');
    assert.equal(fixture.api.getContributionEpoch(), undefined);
    assert.equal(fixture.state.key, '');
    assert.equal(fixture.state.consent, false);
    assert.deepEqual(fixture.state.outbox, []);
    assert.deepEqual(fixture.removed, [ { data_collection: [
        'browsingActivity', 'authenticationInfo', 'technicalAndInteraction', 'websiteContent',
    ] } ]);
    await fixture.enqueue({ ...decision, contribution_epoch: epoch });
    await fixture.api.lookupSharedObservations([decision.original_url], {});
    await fixture.fireAlarm();
    await fixture.api.setContributionConsent(true);
    assert.equal(fixture.state.consent, false, 'A stale pane cannot opt in again after key clear');
    await fixture.api.setContributionKey(replacementKey);
    assert.equal(fixture.api.getContributionEpoch(), undefined, 'Saving a key does not itself restore cleared consent');
    assert.equal(fixture.requests.length, 0);
    await fixture.api.setContributionConsent(true);
    await fixture.enqueue({ ...decision, contribution_epoch: fixture.api.getContributionEpoch() });
    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.requests[0].options.headers.Authorization, `Bearer ${replacementKey}`);
}
console.log('Passed: invalid keys preserve state; clearing a key clears queued text, retries and permissions and requires fresh consent.');

for ( const clearKey of [ false, true ] ) {
    const fixture = createRuntime({ outbox: restartState.outbox });
    Object.assign(fixture, { holdUploads: true, status: 401 });
    await fixture.api.setContributionConsent(true);
    await fixture.settle();
    assert.equal(fixture.pending.length, 1);
    const request = fixture.requests[0];
    const changed = clearKey
        ? fixture.api.setContributionKey('')
        : fixture.api.setContributionConsent(false);
    assert.equal(request.options.signal.aborted, true, 'Key clear/consent off aborts synchronously');
    assert.equal(fixture.api.getContributionEpoch(), undefined);
    await changed;
    const saved = fixture.state;
    fixture.pending.shift()();
    await fixture.settle();
    assert.deepEqual(fixture.state, saved, 'A late response cannot revive or change revoked contribution state');
    assert.equal(fixture.state.outbox.length, 0);
    assert.equal(fixture.state.lastError, clearKey ? 'key_required' : '');
    await fixture.fireAlarm();
    assert.equal(fixture.requests.length, 1);
}
console.log('Passed: key clear and consent off abort active uploads and ignore their late responses.');

{
    const fixture = createRuntime({ outbox: [ restartState.outbox[0] ] });
    fixture.holdUploads = true;
    await fixture.api.setContributionConsent(true);
    await fixture.settle();
    assert.equal(fixture.pendingErrors.length, 1);
    await fixture.api.setContributionKey(replacementKey);
    fixture.holdUploads = false;
    fixture.pendingErrors.shift()(new TypeError('old-key network request failed'));
    await fixture.settle();
    assert.equal(fixture.requests.length, 2, 'An old-key transport failure must not back off the replacement key');
    assert.equal(fixture.state.outbox.length, 0);
    assert.equal(fixture.state.retryAt, 0);
    assert.equal(fixture.state.lastError, '');
}
console.log('Passed: stale transport failures cannot impose backoff on a replacement key.');
