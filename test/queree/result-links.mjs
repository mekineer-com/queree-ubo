import { communityDomainFromHostname } from '../../src/js/queree/community-domains.js';
import { contributionObservation, normalizeShareableURL } from '../../src/js/queree/contribution-core.js';
import {
    domainIndexData,
    listedDomainReasons,
    listedSourceDomainReasons,
    loadDomainIndexFromBuffer,
} from '../../src/js/queree/domain-index.js';
import { matchPersonalCategory, personalDisplayRecord, validatePersonalCategories } from '../../src/js/queree/personal-categories.js';
import { braveRelayURL, canonicalPageURL, createDecisionCache, isGoogleRelay, isSearchResultsPage, needsCharacteristicChecks, withoutTextDirective } from '../../src/js/queree/decision-cache.js';
import { storefrontSources } from '../../src/js/queree/vendor/website-lists.js';
import assert from 'node:assert/strict';
import commerceFingerprints from '../../src/js/queree/vendor/commerce-fingerprints.js';
import { detect } from '../../src/js/queree/vendor/opentechalyzer/detect/engine.js';
import { domainFromHostname } from '../../src/js/uri-utils.js';
import {fileURLToPath} from 'node:url';
import { listedAffiliateLinkReasons, listedPromotionalURLReasons } from '../../src/js/queree/website-lists.js';
import publicSuffixList from '../../src/lib/publicsuffixlist/publicsuffixlist.js';
import {readFileSync} from 'node:fs';
import { setImmediate } from 'node:timers';
import vm from 'node:vm';

function sourcePosition(text, anchor, from = 0) {
    const position = text.indexOf(anchor, from);
    assert.ok(position >= 0, `Missing source anchor: ${anchor}`);
    return position;
}

const root = fileURLToPath(new URL('../..', import.meta.url));
const domainIndex = readFileSync(root + '/src/assets/queree/domain-index.bin');
loadDomainIndexFromBuffer(domainIndex.buffer.slice(
    domainIndex.byteOffset,
    domainIndex.byteOffset + domainIndex.byteLength
));
const adultLists = domainIndexData.categories.adult_domain;
for ( const host of [ 'xhamstersexvideo.com.123freedownload.com',
    'sub.xhamstersexvideo.com.123freedownload.com', 'i.4cdn.org' ] ) {
    assert.equal(listedDomainReasons(`https://${host}/`, adultLists, 'adult_domain')[0]?.kind, 'adult_domain', host);
}
for ( const host of [ 'xhamstersexvideo.com.123freedownload.com.evil.test', 'safe.4cdn.org',
    'scarleteen.com', 'plannedparenthood.org', 'reddit.com', 'wordpress.com' ] ) {
    assert.equal(listedDomainReasons(`https://${host}/`, adultLists, 'adult_domain').length, 0, host);
}
const source=readFileSync(root + '/src/js/queree/search-results.js','utf8');
const controller=readFileSync(root + '/src/js/queree/controller.js','utf8');
function controllerSection(start, end) {
    const from = sourcePosition(controller, start);
    return controller.slice(from, sourcePosition(controller, end, from));
}
const firefoxManifest=readFileSync(root + '/platform/firefox/manifest.json','utf8');
const messaging=readFileSync(root + '/src/js/messaging.js','utf8');
const traffic=readFileSync(root + '/src/js/traffic.js','utf8');
const quereeMessaging=readFileSync(root + '/src/js/queree/messaging.js','utf8');
const privilegedOperations = [
    [ 'clearDecisionCache', {}, [] ],
    [ 'getDecisionCacheState', {}, [] ],
    [ 'getContributionState', {}, [] ],
    [ 'setContributionConsent', { consent: true }, [ true ] ],
    [ 'setContributionKey', { key: 'qk_fixture' }, [ 'qk_fixture' ] ],
];
const messageCalls = [];
const messageReplies = [];
const messageResponse = { status: 'ok' };
const messageRegistrations = [];
const unhandledMessage = Symbol('unhandled');
const verificationTabEvents = {};
const quereeMessagingContext = {
    searchLayouts: () => ({ revision: 7 }),
    URL,
    settingsRevision: 0, inspectionTabGeneration: 0,
    maxSimultaneousInspections: 8,
    ...Object.fromEntries(privilegedOperations.map(([ what ]) => [
        what, async (...args) => {
            messageCalls.push({ what, args });
            return messageResponse;
        },
    ])),
    inspectResults: async (...args) => {
        messageCalls.push({ what: 'inspectResults', args });
        return messageResponse;
    },
    openInspectionTab: async (...args) => {
        messageCalls.push({ what: 'openInspectionTab', args });
        return true;
    },
    getMobileInspectionState: async () => ({ mobile: false, ready: false }),
    prepareMobileInspections: async () => ({ mobile: true, ready: true }),
    µb: { userSettings: { quereeEnabled: true, quereePersonalCategories: [] }, hiddenSettings: {}, isReadyPromise: Promise.resolve() },
    vAPI: { messaging: {
        UNHANDLED: unhandledMessage,
        listen: registration => messageRegistrations.push(registration),
    } },
    browser: { tabs: {
        onRemoved: { addListener: listener => { verificationTabEvents.removed = listener; } },
        onUpdated: { addListener: listener => { verificationTabEvents.updated = listener; } },
    } },
};
quereeMessagingContext.settingsSnapshot = vm.runInNewContext(
    controller.match(/^function settings\(\) \{[\s\S]*?^\}/m)[0] + '\n' +
    controller.match(/^export function settingsSnapshot\(\) \{[\s\S]*?^\}/m)[0].replace('export ', '') +
    '\nsettingsSnapshot', quereeMessagingContext
);
const registerQuereeMessaging = vm.runInNewContext(
    controller.slice(controller.indexOf('function searchPageURL('), controller.indexOf('export async function inspectResults(')) +
    (readFileSync(root + '/src/js/queree/verification-tabs.js', 'utf8') + quereeMessaging)
        .replace(/^import[\s\S]*?;\n/gm, '')
        .replace(/^export /gm, '') + ';registerQuereeMessaging',
    quereeMessagingContext
);
assert.equal(messageRegistrations.length, 0, 'Importing must not register the channel');
registerQuereeMessaging();
assert.equal(messageRegistrations.length, 1);
assert.equal(messageRegistrations[0].name, 'queree');
const layout = await new Promise(resolve =>
    messageRegistrations[0].listener({ what: 'getSearchContext' }, {}, resolve));
assert.equal(layout.layouts.revision, 7);
const quereeMessageListener = messageRegistrations[0].listener;
{
    const { getMobileInspectionState } = quereeMessagingContext;
    let queries = 0;
    quereeMessagingContext.getMobileInspectionState = async () => { queries++; return { mobile: true }; };
    const read = privileged => new Promise(resolve =>
        quereeMessageListener({ what: 'getSettings' }, { privileged }, resolve));
    assert.equal((await read(true)).enabled, true);
    assert.equal(queries, 0, 'The dashboard and popup need no inspection tab discovery');
    assert.equal((await read(false)).mobileInspection.mobile, true);
    quereeMessagingContext.getMobileInspectionState = getMobileInspectionState;
}
{
    const { µb } = quereeMessagingContext;
    const ready = µb.isReadyPromise;
    µb.isReadyPromise = Promise.reject(new Error('Startup failed'));
    const replies = [];
    for ( const what of [ 'getSettings', 'getSearchContext' ] ) {
        await quereeMessageListener({ what }, {}, reply => replies.push(reply));
    }
    assert.deepEqual(replies, [undefined, undefined], 'Startup failure must not leave a snapshot waiting');
    µb.isReadyPromise = ready;
}
for ( const [ route, offset, filter, challenges ] of [
    [ 'https://www.ecosia.org/search', 'p', 'freshness', [ '/search?q=pond&freshness=day&p=2&__cf_chl_tk=opaque' ] ],
    [ 'https://www.google.com/search', 'start', 'tbs', [ '/sorry/index?continue=opaque' ] ],
    [ 'https://www.google.com.pe/search', 'start', 'hl', [ '/sorry/index?continue=opaque' ] ],
    [ 'https://www.bing.com/search', 'first', 'filters', [ '/turing/captcha?token=opaque' ] ],
    [ 'https://www.bing.com/news/search', 'first', 'qft', [ '/turing/challenge?token=opaque' ] ],
    [ 'https://search.brave.com/search', 'offset', 'country', [ '/captcha', '/captcha/slider?token=opaque' ] ],
] ) {
    const sourceURL = `${route}?q=pond&${filter}=day`;
    const target = `${sourceURL}&${offset}=2`;
    const actual = target + (offset === 'start' ? '&google_abuse=opaque' : '&method=index');
    const source = { tabId: 1, frameId: 0, frameURL: sourceURL };
    const helper = { tabId: 2, frameId: 0, frameURL: actual };
    let expectedTarget = target;
    const call = (what, sender, data) => new Promise(resolve => {
        quereeMessageListener({ what, ...data }, sender, resolve);
    });
    const verificationURL = async sender => (await call('getSearchContext', sender)).verificationURL;
    let relays = 0;
    let incognito = true;
    let cookieStoreId = 'firefox-default';
    let startup;
    let imported = false;
    let sourceActive = true;
    let helperActive = true;
    let helperURL = actual;
    let liveSourceURL = sourceURL;
    let helperMissing = false;
    let removeFails = false;
    let holdCreate;
    let duringRelay;
    let creates = 0;
    let lastRelay;
    const returns = [];
    Object.assign(quereeMessagingContext.browser.tabs, {
        get: async id => {
            if ( id === 2 && helperMissing ) { throw new Error('No such tab'); }
            return {
                url: id === 1 ? liveSourceURL : helperURL, active: id === 1 ? sourceActive : helperActive,
                incognito: false,
                cookieStoreId: id === 1 ? 'firefox-default' : cookieStoreId,
            };
        },
        create: async options => {
            creates += 1;
            assert.deepEqual({ ...options }, {
                url: expectedTarget, windowId: undefined, active: true, cookieStoreId: 'firefox-default',
            });
            await Promise.resolve();
            startup = verificationURL(expectedTarget === target ? helper : { ...helper, frameURL: expectedTarget });
            await holdCreate;
            return { id: 2, incognito, cookieStoreId };
        },
        update: async (id, options) => {
            assert.deepEqual({ ...options }, { active: true }, 'Never navigate after creating the helper');
            returns.push(['select', id]);
        },
        sendMessage: async (id, message, { frameId }) => {
            assert.equal(id, 1);
            assert.equal(frameId, 0);
            assert.equal(message.url, expectedTarget);
            lastRelay = { ...message };
            relays += 1;
            await duringRelay?.();
            return imported;
        },
        remove: async id => {
            if ( removeFails ) { throw new Error('Could not close tab'); }
            returns.push(['close', id]);
        },
    });
    assert.equal(await call('openVerificationPage', source, { sourceURL, url: target.replace('pond', 'river') }), false);
    if ( offset !== 'offset' ) {
        assert.equal(await call('openVerificationPage', source, {
            sourceURL, url: target.replace('pond', 'river'), correctedQuery: 'river',
        }), false, 'Only Brave may change query via an explicit correction');
    }
    assert.equal(await call('openVerificationPage', source, { sourceURL, url: target.replace('day', 'week') }), false);
    assert.equal(await call('openVerificationPage', source, { sourceURL, url: target + `&${offset}=3` }), false);
    assert.equal(await call('openVerificationPage', source, { sourceURL, url: target }), false);
    assert.equal(await startup, undefined, 'Do not claim a private helper');
    incognito = false;
    cookieStoreId = 'firefox-container-1';
    assert.equal(await call('openVerificationPage', source, { sourceURL, url: target }), false);
    assert.equal(await startup, undefined, 'Do not claim a helper in a different cookie store');
    cookieStoreId = 'firefox-default';
    const payload = {
        html: '<html><head><style>.result { color: red; }</style></head><body><div></div></body></html>',
        baseURI: route + '/base/', next: `${sourceURL}&${offset}=3`,
    };
    for ( const sourceClosed of [ false, true ] ) {
        assert.equal(await call('openVerificationPage', source, { sourceURL, url: target, layouts: { revision: 6 } }), true);
        assert.equal(await startup, target, 'Startup lookup before create resolves must see the owned helper');
        assert.equal((await call('getSearchContext', helper)).layouts.revision, 6,
            'An older search keeps its layout in the verification tab after a background update');
        assert.equal(await call('verifiedSearchPage', { ...helper, tabId: 3 }, payload), false);
        if ( sourceClosed ) { verificationTabEvents.removed(1); }
        assert.equal(await call('verifiedSearchPage', helper, payload), false);
        assert.equal(await verificationURL(helper), undefined);
    }
    assert.equal(relays, 1, 'Only the owned helper with a live source may relay HTML');
    assert.deepEqual(returns, [], 'A rejected import must not select or close a tab');
    imported = true;
    for ( helperActive of [ true, false ] ) {
        assert.equal(await call('openVerificationPage', source, { sourceURL, url: target }), true);
        for ( const path of challenges ) {
            helperURL = new URL(path, route).href;
            verificationTabEvents.updated(2, { url: helperURL });
            const challenge = { ...helper, frameURL: helperURL };
            assert.equal(await verificationURL(challenge), undefined, 'Do not bootstrap on challenges');
            assert.equal(await call('verifiedSearchPage', challenge, payload), false);
            assert.equal(await call('verifiedSearchPage', helper, payload), false, 'The live tab is still on a challenge');
        }
        helperURL = actual;
        verificationTabEvents.updated(2, { url: helperURL });
        assert.equal(await verificationURL(helper), target, 'The helper still owns the returned results');
        const next = helperActive ? payload.next : new URL(challenges[0], route).href;
        assert.equal(await call('verifiedSearchPage', helper, { ...payload, next }), true);
        assert.deepEqual(lastRelay, {
            what: 'quereeVerifiedSearchPage', url: target, ...payload, next: helperActive ? payload.next : null,
        });
        assert.deepEqual(returns.splice(0), helperActive ? [['select', 1], ['close', 2]] : [['close', 2]]);
    }
    if ( route.startsWith('https://search.brave.com/') ) {
        assert.equal(await call('openVerificationPage', source, { sourceURL, url: target }), true);
        verificationTabEvents.updated(2, { url: 'https://search.brave.com/captcha-debug' });
        assert.equal(await verificationURL(helper), undefined, 'Debug routes are not verification redirects');
        assert.deepEqual(returns, []);

        const corrected = target.replace('pond', 'ponds');
        const openCorrected = (url, correctedQuery = 'ponds') =>
            call('openVerificationPage', source, { sourceURL, url, correctedQuery });
        assert.equal(await openCorrected(corrected, 'river'), false);
        assert.equal(await openCorrected(corrected.replace('country=day', 'country=week')), false);
        assert.equal(await openCorrected(corrected.replace('offset=2', 'offset=0')), false);
        assert.equal(await openCorrected(corrected.replace('search.brave.com', 'www.google.com')), false);
        assert.equal(await openCorrected(corrected + '#results'), false);
        expectedTarget = helperURL = corrected;
        const correctedHelper = { ...helper, frameURL: corrected };
        assert.equal(await openCorrected(corrected), true);
        assert.equal(await startup, corrected);
        assert.equal(await call('verifiedSearchPage', helper, payload), false, 'Helper must show the corrected query');
        liveSourceURL = sourceURL.replace('pond', 'ponds');
        assert.equal(await call('verifiedSearchPage', correctedHelper, payload), false,
            'The live source must still be the original search, not the correction');
        liveSourceURL = sourceURL;
        const next = payload.next.replace('pond', 'ponds');
        assert.equal(await call('verifiedSearchPage', correctedHelper, { ...payload, next }), true);
        assert.equal(lastRelay.next, next);
        assert.deepEqual(returns, [['close', 2]]);
    }
    if ( offset !== 'p' ) { continue; }

    const stalePort = { ...source, frameURL: sourceURL.replace('pond', 'old-query') };
    const open = () => call('openVerificationPage', stalePort, { sourceURL, url: target });
    let finishCreate;
    holdCreate = new Promise(resolve => { finishCreate = resolve; });
    const before = creates;
    const pending = open();
    const repeated = open();
    finishCreate();
    assert.deepEqual(await Promise.all([ pending, repeated ]), [ true, true ]);
    assert.equal(creates, before + 1, 'Overlapping Verify taps share creation even with a stale port URL');
    assert.equal(await call('openVerificationPage', stalePort, { sourceURL, url: payload.next }), false);
    assert.equal(creates, before + 1, 'A different target cannot replace a usable helper');
    sourceActive = false;
    assert.equal(await open(), false, 'An inactive source cannot refocus a helper');
    assert.deepEqual(returns, []);
    sourceActive = true;
    helperMissing = true;
    assert.equal(await open(), true, 'Retry replaces a dead helper even without onRemoved');
    assert.equal(creates, before + 2);
    helperMissing = false;
    helperURL = 'https://www.ecosia.org/';
    assert.equal(await open(), true, 'Retry also replaces a live helper that left its target');
    assert.equal(creates, before + 3);
    assert.deepEqual(returns, [], 'Replacing ownership never closes the old tab');
    helperURL = actual;

    const submit = data => call('verifiedSearchPage', helper, data);
    const empty = { html: '', next: null };
    const unreadable = { ...empty, html: null };
    const beforeRelay = relays;
    liveSourceURL = sourceURL + '&p=1';
    assert.equal(await submit(empty), false, 'A live source at another offset cannot receive a handback');
    liveSourceURL = sourceURL + '&method=index#results';
    verificationTabEvents.updated(1, { url: liveSourceURL });
    assert.equal(await open(), true, 'A fragment and tracking parameter do not change source ownership');
    returns.length = 0;
    assert.equal(await submit({ ...empty, next: payload.next }), false);
    assert.equal(await submit({ ...unreadable, next: undefined }), false);
    assert.equal(await submit({ ...payload, baseURI: undefined }), false);
    assert.equal(await submit({ ...empty, html: [] }), false);
    assert.equal(await call('verifiedSearchPage', { ...helper, frameId: 1 }, unreadable), false);
    assert.equal(relays, beforeRelay);
    imported = false;
    assert.equal(await submit(unreadable), false, 'The receiver can restore ordinary Retry and reject import');
    assert.deepEqual(lastRelay, { what: 'quereeVerifiedSearchPage', url: target, ...unreadable });
    assert.deepEqual(returns, []);

    assert.equal(await open(), true);
    imported = true;
    assert.equal(await submit({ ...empty, baseURI: payload.baseURI }), true);
    assert.deepEqual(lastRelay, { what: 'quereeVerifiedSearchPage', url: target, ...empty });
    assert.deepEqual(returns.splice(0), [['close', 2]]);

    assert.equal(await open(), true);
    let overlapping;
    duringRelay = () => {
        overlapping = submit(empty);
        helperURL = actual + '#results';
        verificationTabEvents.updated(2, { url: helperURL });
    };
    assert.equal(await submit(payload), true);
    assert.equal(await overlapping, true, 'Overlapping handbacks share the acknowledgement');
    assert.equal(lastRelay.html, payload.html, 'Only the first handback supplies content');
    assert.deepEqual(returns.splice(0), [['close', 2]], 'A same-target URL change does not strand the helper');
    assert.equal(relays, beforeRelay + 3);

    assert.equal(await open(), true);
    duringRelay = () => {
        helperURL = 'https://www.ecosia.org/';
        verificationTabEvents.updated(2, { url: helperURL });
    };
    assert.equal(await submit(payload), true, 'Acknowledgement survives ownership loss after import');
    assert.deepEqual(returns, [], 'Do not close a navigated helper');

    helperURL = actual;
    assert.equal(await open(), true);
    duringRelay = () => verificationTabEvents.removed(1);
    assert.equal(await submit(payload), true, 'Closing the source does not revoke its acknowledgement');
    assert.deepEqual(returns, [], 'Closing the source leaves the helper open');

    duringRelay = undefined;
    assert.equal(await open(), true);
    removeFails = true;
    assert.equal(await submit(payload), true, 'A failed close does not undo the import acknowledgement');
    assert.equal(await verificationURL(helper), undefined);

    assert.equal(await open(), true);
    verificationTabEvents.updated(1, { url: sourceURL + '&p=1' });
    verificationTabEvents.updated(1, { url: liveSourceURL });
    assert.equal(await verificationURL(helper), undefined, 'Changing source offset revokes ownership');
}
const messageCallback = reply => { messageReplies.push(reply); };
await quereeMessageListener({ what: 'openInspectionTab', tabId: 10, sourceTabId: 999 },
    { tabId: 1 }, messageCallback);
assert.deepEqual(messageCalls.splice(0), [ { what: 'openInspectionTab', args: [ 1, 10 ] } ]);
assert.deepEqual(messageReplies.splice(0), [ true ]);
// The isolated channel test above does not exercise the native bootstrap call site.
assert.equal(messaging.match(/registerQuereeMessaging\(\);/g).length, 1);
assert.ok(sourcePosition(messaging, 'registerQuereeMessaging();') > sourcePosition(messaging, 'vAPI.messaging.setup('));
assert.match(messaging, /if \( isInspectionTab\(tabId\) \) \{ return \{\}; \}/);
for ( const [ what, request, expectedArgs ] of privilegedOperations ) {
    for ( const privileged of [ false, undefined, 'true' ] ) {
        assert.equal(quereeMessageListener({ what, ...request }, { privileged }, messageCallback), unhandledMessage);
        assert.equal(messageCalls.length, 0, `${what}: unprivileged requests cannot reach the operation`);
        assert.equal(messageReplies.length, 0);
    }
    await quereeMessageListener({ what, ...request }, { privileged: true }, messageCallback);
    assert.deepEqual(messageCalls.splice(0), [ { what, args: expectedArgs } ]);
    assert.deepEqual(messageReplies.splice(0), [ messageResponse ]);
}
for ( const what of [ 'getContributionState', 'setContributionConsent', 'setContributionKey' ] ) {
    const operation = quereeMessagingContext[what];
    quereeMessagingContext[what] = async () => { throw new Error('Storage unavailable'); };
    await quereeMessageListener({ what }, { privileged: true }, messageCallback);
    assert.deepEqual(messageReplies.splice(0), [ undefined ],
        `${what}: failed storage must answer the dashboard instead of leaving its request hung`);
    quereeMessagingContext[what] = operation;
}
assert.equal(quereeMessageListener({ what: 'unknown' }, { privileged: true }, messageCallback), unhandledMessage);
assert.equal(messageCalls.length, 0);
assert.equal(messageReplies.length, 0);
console.log('Passed: deferred Quer.ee registration preserves native order, privileged callbacks and sender identity');
{
    const inspect = quereeMessagingContext.inspectResults;
    quereeMessagingContext.inspectResults = async () => { throw new Error('Synthetic inspection rejection'); };
    const replies = [];
    await quereeMessageListener({ what: 'inspectResults', items: [], batchId: 'failed' },
        { tabId: 17, url: 'https://www.google.com/search?q=birds' }, reply => replies.push(reply));
    assert.deepEqual(replies, [ undefined ], 'Rejected inspections still answer exactly once');
    quereeMessagingContext.inspectResults = inspect;
}
{
    const previous = quereeMessagingContext.µb.userSettings.quereePersonalCategories;
    const writes = [];
    quereeMessagingContext.validatePersonalCategories = validatePersonalCategories;
    quereeMessagingContext.browser = { storage: { local: { set: values => {
        const gate = Promise.withResolvers();
        writes.push({ values, ...gate });
        return gate.promise;
    } } } };
    const categories = name => [ { name, enabled: true, entries: [ 'https://personal.example/' ] } ];
    const replies = [];
    const save = name => quereeMessageListener({ what: 'setPersonalCategories', categories: categories(name) },
        { privileged: true }, reply => replies.push(reply));
    const failed = save('Failed');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(replies.length, 0, 'Do not report success before native storage finishes');
    writes[0].reject(new Error('Synthetic native write failure'));
    await failed;
    assert.equal(replies.pop().error, 'Synthetic native write failure');
    assert.equal(quereeMessagingContext.µb.userSettings.quereePersonalCategories, previous);

    const older = save('Older');
    await new Promise(resolve => setImmediate(resolve));
    const newer = save('Newer');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes.length, 2, 'Category saves share the ordered settings-write queue');
    writes[1].reject(new Error('Older save failed late'));
    await older;
    assert.equal(replies.pop().error, 'Older save failed late');
    await new Promise(resolve => setImmediate(resolve));
    writes[2].resolve();
    await newer;
    const saved = replies.pop().categories;
    assert.equal(saved[0].name, 'Newer');
    assert.equal(writes[2].values.quereePersonalCategories, saved);
    assert.equal(quereeMessagingContext.µb.userSettings.quereePersonalCategories, saved,
        'A stale failed write must not roll back a newer successful save');
    quereeMessagingContext.µb.userSettings.quereePersonalCategories = previous;
}
console.log('Passed: inspection rejection answers the caller and native category-save failures preserve newer saves');
{
    let listener;
    const cleanup = [];
    vm.runInNewContext(controller.slice(
        controller.indexOf('browser.storage.onChanged.addListener('),
        controller.indexOf('\nonBroadcast(message =>')
    ), {
        browser: { storage: { onChanged: { addListener(fn) { listener = fn; } } } },
        setInspectionHistoryEnabled: value => cleanup.push(value),
    });
    for ( const change of [ { newValue: true }, { newValue: false }, { oldValue: false } ] ) {
        listener({ quereeCleanHistory: change }, 'local');
    }
    assert.deepEqual(cleanup, [ true, false, true ], 'Removing the stored override restores the true default');
}
console.log('Passed: native storage-key removal re-enables inspection-history cleanup');
const manifest=JSON.parse(firefoxManifest);
for ( const [ href, supported, inIncognitoContext = false ] of [
    [ 'https://www.google.com/search?q=test', true ],
    [ 'https://www.google.com/search?q=test', false, true ],
    [ 'https://www.google.com.pe/search?q=test', true ],
    [ 'https://www.google.com/sorry/index', false ],
    [ 'https://www.bing.com/search?q=test', true ],
    [ 'https://www.ecosia.org/search?q=test', true ],
    [ 'https://www.ecosia.org.evil.test/search?q=test', false ],
    [ 'https://search.brave.com/search?q=test', true ],
    [ 'https://search.brave.com/search/extra?q=test', false ],
    [ 'https://search.brave.com.evil.test/search?q=test', false ],
    [ 'https://www.bing.com/turing/captcha', false ],
    [ 'https://mail.google.com/mail/u/0/', false ],
    [ 'https://docs.google.com/document/d/test', false ],
    [ 'http://www.google.com/search?q=test', false ],
] ) {
    const context = { vAPI: {}, browser: { extension: { inIncognitoContext } }, location: new URL(href), reached: false };
    const prefix = source.slice(0, source.indexOf('    let processed ='));
    await vm.runInNewContext(`${prefix} reached = true; })());`, context);
    assert.equal(context.reached, supported, href);
}
assert.deepEqual(
    manifest.browser_specific_settings.gecko.data_collection_permissions,
    {
        required: [ 'none' ],
        optional: [
            'browsingActivity',
            'authenticationInfo',
            'technicalAndInteraction',
            'websiteContent',
        ],
    }
);
assert(manifest.permissions.includes('contextualIdentities'));
assert(manifest.permissions.includes('cookies'));
const layouts = readFileSync(root + '/src/js/queree/search-layouts-v1.json', 'utf8');
const collectCode='const layouts = ' + layouts + ';\n' + source.slice(
    source.indexOf('    function searchEngineAdapter('),
    source.indexOf('    function apply(')
);
const statusSelector = '.queree-unresolved, .queree-characteristic';
function resultElement(tagName, text = '', selectors = []) {
    let textNode = { textContent: text };
    return {
        tagName: tagName.toUpperCase(), children: [], dataset: {},
        checkVisibility: () => true,
        get textContent() { return text + this.children.map(child => child.textContent).join(''); },
        set textContent(value) { text = value; textNode = { textContent: value }; this.children = []; },
        get firstChild() { return text ? textNode : this.children[0] || null; },
        get lastElementChild() { return this.children.at(-1) || null; },
        setAttribute(name, value) { this[name] = value; },
        removeAttribute(name) { delete this[name]; },
        matches(selector) {
            return selector.split(',').some(part => {
                const value = part.trim();
                return selectors.includes(value) || value === tagName ||
                    (value.startsWith('#') && value.slice(1) === this.id) ||
                    (value === 'a[href]' && tagName === 'a' && this.href !== undefined) ||
                    (value.startsWith('.') && value.slice(1) === this.className);
            });
        },
        append(child) {
            child.remove?.();
            child.parentElement = this;
            this.children.push(child);
        },
        remove() {
            const parent = this.parentElement;
            if ( !parent ) { return; }
            parent.children.splice(parent.children.indexOf(this), 1);
            this.parentElement = null;
        },
        closest(selector) {
            return this.matches(selector) ? this : this.parentElement?.closest(selector) || null;
        },
        querySelectorAll(selector) {
            return this.children.flatMap(child => [
                ...(child.matches(selector) ? [ child ] : []),
                ...child.querySelectorAll(selector),
            ]);
        },
        querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
        cloneNode(deep) {
            const clone = resultElement(tagName, text, selectors);
            clone.className = this.className;
            clone.href = this.href;
            if ( deep ) {
                for ( const child of this.children ) { clone.append(child.cloneNode(true)); }
            }
            return clone;
        },
    };
}
{
    const container = { dataset: {}, querySelector: () => null, querySelectorAll: () => [ heading ] };
    const anchor = { href: 'https://search.brave.com/go/v1#token', closest: () => container, querySelectorAll: () => [] };
    const heading = Object.assign(resultElement('div', 'Brave web result'), {
        closest: selector => selector === 'a[href]' ? anchor : container,
    });
    const collect = vm.runInNewContext('(function(){' + collectCode + ';return collect;})()', {
        document: { querySelectorAll: () => [ heading ] },
        location: new URL('https://search.brave.com/search?q=test'), processed: new WeakMap(),
        relayTargets: new Map(), URL, Date,
    });
    assert.deepEqual(Array.from(collect(), item => item.url), [ anchor.href ],
        'A Brave relay resolves in the inspection tab');
}
function linkSelectors(hostname, href, rawHref = href) {
    return Array.from(vm.runInNewContext(
        `(function(){${collectCode};return hrefAttributeSelectors(anchor)})()`,
        {
            anchor: { href, getAttribute: ( ) => rawHref },
            atob,
            CSS: { escape: JSON.stringify },
            document: { querySelector: ( ) => null },
            location: new URL(`https://${hostname}/search?q=test`),
            TextDecoder,
            Uint8Array,
            URL,
        }
    ));
}
{
    const host = 'www.google.com';
    const googleSelectors = raw => linkSelectors(host, `https://${host}${raw}`, raw);
    for ( const prefix of [ '/goto?q=first', '/goto?source=web&q=first' ] ) {
        const selectors = googleSelectors(prefix + '&url=shared&tracking=old');
        assert.deepEqual(selectors, [ prefix, `https://${host}${prefix}` ].flatMap(base => [
            `[href="${base}"]`, `[href^="${base}&"]:not([href*="#"])`,
        ]));
        assert.deepEqual(googleSelectors(prefix + '&url=shared&tracking=new'), selectors,
            'Changes after the primary q preserve hiding');
        for ( const other of [ '/goto?q=second&url=shared', '/goto?q=second&q=first&url=shared' ] ) {
            assert.ok(googleSelectors(other).every(selector => !selectors.includes(selector)),
                'A secondary url or a later q must not hide a different result');
        }
    }
    for ( const raw of [ '/goto?url=opaque', '/goto?q=&url=opaque', '/goto?q=first&url=shared#section' ] ) {
        assert.deepEqual(googleSelectors(raw), [ raw, `https://${host}${raw}` ].map(value => `[href="${value}"]`));
    }
}
console.log('Passed: relay selectors preserve safe tracking changes and fall back to exact links without a primary parameter');
const startCode=controller.slice(
    sourcePosition(controller, 'async function start('),
    sourcePosition(controller, 'function dispatch(')
);
assert.ok(
    sourcePosition(startCode, 'job.timeout = setTimeout') <
        sourcePosition(startCode, 'job.tabPromise = browser.tabs.create'),
    'Inspection timeout must cover tab creation'
);
assert(manifest.permissions.includes('tabHide'));
assert(manifest.permissions.includes('history'));
const presentationLimits = vm.runInNewContext(source.slice(
    source.indexOf('    const maxExcludedSelectors ='),
    source.indexOf('    const summaryHoldDuration =')
) + ';({ maxExcludedSelectors, maxExclusionCSSLength })');
function resultPresentationFixture({
    requireSingleDomain = false,
    maxSelectors = presentationLimits.maxExcludedSelectors,
    names = [ 'measured', 'unknown', 'excluded' ],
} = {}) {
    const items = names.map(id => {
        const heading = resultElement('h3');
        const url = `https://personal.example/${id}`;
        return { id, url, sourceHref: url, anchor: { id, href: url }, heading };
    });
    const styles = new Set();
    const replies = [];
    let onMessage;
    const context = {
        enabled: true, settingEnabled: true, requireSingleDomain, lenientSingleDomain: false, excludeAdvertisingSignals: true, excludeCrossSiteTracking: true, excludeShoppingSignals: true, shuttingDown: false,
        keepUnresolvedTabs: false, inspectionTabGeneration: 0, personalCategories: undefined, sourceControls: undefined,
        settingsRevision: -1, renderInspectionDebugMode() {},
        mobileInspection: { mobile: false, ready: false }, mobileQ: undefined, mobileHelp: undefined,
        renderMobileInspection() {},
        generation: 1, restoreGeneration: 0, restoring: undefined, batchSequence: 0, settingsGeneration: 0, simultaneousInspections: 6, running: false, rescan: false,
        emptyTimer: undefined, emptyStartedAt: undefined, emptyStored: false,
        scanTimer: undefined, summaryTimer: undefined, activeBatches: new Set(),
        observer: undefined, panel: undefined, status: undefined, style: undefined, toggle: undefined,
        paginationTarget: 8, paginationAuto: true, paginationComplete: false, paginationLoading: false,
        paginationNext: undefined, paginationCancel: undefined, paginationButton: undefined,
        paginationSource: undefined, restoreOnly: false,
        maybeLoadMore() {}, renderPagination() {},
        searchEngineAdapter: () => ({}),
        location: { href: 'initial' }, sourceSearchIdentity: 'initial', searchIdentity: href => href,
        recorded: new Map(), relayTargets: new Map(), activeItems: new Map(),
        selectorReasons: new Map(),
        exclusionStylesheets: new Map(),
        appliedStylesheets: new Set(styles),
        processed: new WeakMap(),
        document: {
            documentElement: { removeAttribute() {} },
            querySelectorAll: () => items.flatMap(item => item.heading.querySelectorAll(statusSelector)),
            createElement: resultElement,
        },
        selectorsForExcludedResult: anchor => [ `#${anchor.id}` ],
        collect: () => items.filter(item => {
            if ( context.processed.get(item.anchor) === item.anchor.href ) { return false; }
            context.processed.set(item.anchor, item.anchor.href);
            return true;
        }),
        stylesheetOperation: Promise.resolve(), stylesheetOperationsPending: 0,
        excludedVisible: false, hidingUnavailable: false, maxExcludedSelectors: maxSelectors,
        maxExclusionCSSLength: presentationLimits.maxExclusionCSSLength,
        vAPI: {
            userStylesheet: {
                add: css => styles.add(css), remove: css => styles.delete(css),
                apply: done => { done(); },
            },
            messaging: { destroyPort() {}, send: (_channel, request) => new Promise(resolve => {
                if ( request.what === 'getSettings' ) {
                    resolve(context.backgroundSettings);
                    return;
                }
                if ( request.what === 'takeRestoredInspectionDecisions' ) { resolve([]); return; }
                assert.equal(request.what, 'inspectResults');
                replies.push({ request, resolve });
            }) },
        },
        browser: { runtime: { onMessage: { addListener: listener => { onMessage = listener; } } } },
        MutationObserver: class { observe() {} disconnect() {} },
        window: { addEventListener() {} },
        isGoogleImages: () => false, isSearchPage: () => true, hasResultAnchor: () => items.length !== 0,
        ensurePanel() {}, updateStatus() {}, holdStatusSummary() {}, startProgress() {}, stopProgress() {}, updateProgress() {},
        clearTimeout() {}, setTimeout() {},
    };
    const lifecycle = vm.runInNewContext(
        source.slice(source.indexOf('    function setMobileInspection('), source.indexOf('    function updateStatus(')) +
        source.slice(source.indexOf('    function exclusionCSS('), source.indexOf('    function matchedExcludedContainers(')) +
        source.slice(source.indexOf('    function reasonApplies('),
            source.indexOf('    function emptySourceStatus(')) +
        source.slice(source.indexOf('    async function scan('),
            source.indexOf('    async function handBackVerificationPage(')) +
        'browser.runtime.onMessage.addListener(onMessage);' +
        ';({ scan, start, refreshCharacteristic })', context);
    return { context, items, styles, replies, ...lifecycle, onMessage };
}
{
    const f = resultPresentationFixture({ names: [ 'retained', 'fresh' ] });
    f.context.enabled = false;
    f.context.keepUnresolvedTabs = true;
    let deliver;
    const requests = [];
    f.context.vAPI.messaging.send = (_channel, request) => {
        if ( request.what === 'takeRestoredInspectionDecisions' ) {
            return new Promise(resolve => { deliver = resolve; });
        }
        requests.push(request);
        return Promise.resolve(request.items.map(item => ({ id: item.id, verdict: 'candidate' })));
    };
    f.start();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, 0, 'The first scan waits for update restoration');
    const restored = { url: f.items[0].url, verdict: 'unresolved', reasons: [{ kind: 'incomplete_load' }],
        inspection_tab_id: 10, inspection_tab_generation: 0 };
    deliver([{ ...restored, recheck: false }]);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(Array.from(requests[0].items, item => item.url), [ f.items[1].url ],
        'Rebuilding the label never reinspects retained evidence');
    assert.equal(f.context.recorded.get(f.items[0].url).inspection_tab_id, 10);

    const reload = resultPresentationFixture({ names: [ 'retained' ] });
    reload.context.enabled = false;
    reload.context.keepUnresolvedTabs = true;
    const send = reload.context.vAPI.messaging.send;
    reload.context.vAPI.messaging.send = (channel, request) =>
        request.what === 'takeRestoredInspectionDecisions'
            ? Promise.resolve([{ ...restored, recheck: true }])
            : send(channel, request);
    reload.start();
    await new Promise(resolve => setImmediate(resolve));
    const [ item ] = reload.items;
    const label = item.heading.querySelector(statusSelector);
    assert.equal(label.role, 'button', 'The retained link is clickable while the fresh check runs');
    assert.equal(label.dataset.inspectionTabId, '10');
    assert.equal(reload.replies.length, 1);
    assert.equal(reload.replies[0].request.items[0].url, restored.url);
    reload.context.processed = new WeakMap();
    await reload.scan();
    assert.equal(reload.replies.length, 1, 'A rescan does not duplicate the in-flight check');
    reload.replies[0].resolve([{ id: item.id, verdict: 'candidate' }]);
    await new Promise(resolve => setImmediate(resolve));
    await reload.scan();
    assert.equal(reload.context.recorded.get(item.url).verdict, 'candidate');
    assert.equal(item.heading.querySelector(statusSelector), null, 'The fresh verdict replaces the old link');
    assert.equal(reload.replies.length, 1, 'A settled recheck is not repeated on this page');
}
for ( const reply of [ undefined, [], new Error('Disconnected') ] ) {
    const fixture = resultPresentationFixture({ names: [ 'finished', 'missing' ] });
    const scanning = fixture.scan();
    await new Promise(resolve => setImmediate(resolve));
    const { request, resolve } = fixture.replies[0];
    fixture.onMessage({ what: 'quereeInspectionProgress', batchId: request.batchId,
        completed: 1, total: 2, decision: { id: 'finished', verdict: 'candidate' } });
    resolve(reply instanceof Error ? Promise.reject(reply) : reply);
    if ( reply === undefined ) {
        await new Promise(resolve => setImmediate(resolve));
        fixture.replies[1].resolve(undefined);
    }
    await scanning;
    assert.equal(fixture.context.recorded.get(fixture.items[0].url).verdict, 'candidate');
    assert.equal(fixture.context.recorded.get(fixture.items[1].url).verdict, 'unresolved');
    assert.equal(fixture.items[1].heading.querySelector(statusSelector).className, 'queree-unresolved');
    assert.equal(fixture.context.running, false);
    assert.equal(fixture.context.activeItems.size, 0);
}
{
    const fixture = resultPresentationFixture({ names: [ 'repeated' ] });
    const previous = fixture.scan();
    await new Promise(resolve => setImmediate(resolve));
    const originalGeneration = fixture.context.generation;
    fixture.context.location.href = 'changed';
    fixture.onMessage({ what: 'quereeSearchURLChanged' });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(fixture.context.generation > originalGeneration);
    assert.equal(fixture.replies.length, 2, 'A new query inspects repeated URLs in a new batch');
    fixture.replies[0].resolve([ { id: 'repeated', verdict: 'unresolved', reasons: [ { kind: 'source_changed' } ] } ]);
    await previous;
    assert.equal(fixture.context.recorded.size, 0, 'Cancelled work from the old query stays retired');
    fixture.replies[1].resolve([ { id: 'repeated', verdict: 'candidate' } ]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(fixture.context.recorded.get(fixture.items[0].url).verdict, 'candidate');
}
console.log('Passed: in-page search changes retire old replies and reinspect repeated results');
{
    const f = resultPresentationFixture({ names: [ 'personal' ] });
    const categories = [ { name: 'My pages', enabled: false, entries: [ f.items[0].url ] } ];
    f.onMessage({ what: 'quereeSettingsChanged', enabled: true, personalCategories: categories });
    const previous = f.scan();
    await new Promise(resolve => setImmediate(resolve));
    const generation = f.context.generation;
    f.onMessage({ what: 'quereeSettingsChanged', enabled: true,
        personalCategories: [ { ...categories[0], enabled: true } ] });
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(f.context.generation > generation);
    assert.equal(f.replies.length, 2, 'Personal category edits request fresh display decisions');
    f.replies[0].resolve([ { id: 'personal', verdict: 'exclude',
        personal_category: { name: 'My pages', enabled: false } } ]);
    await previous;
    assert.equal(f.context.recorded.size, 0, 'A reply from before a category edit cannot restore old hiding');
    f.replies[1].resolve([ { id: 'personal', verdict: 'uninspected',
        personal_category: { name: 'My pages', enabled: true } } ]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.context.recorded.get(f.items[0].url).personal_category.enabled, true);
    assert.equal(f.styles.size, 0);
}
console.log('Passed: personal category changes retire stale replies and refresh visibility');
{
    const f = resultPresentationFixture({ names: [ 'hold', 'limited', 'unavailable', 'publisher', 'brave' ] });
    const scanning = f.scan();
    await new Promise(resolve => setImmediate(resolve));
    const reasons = [
        { kind: 'navigation_failed', google_relay: true },
        { kind: 'http_error', detail: '429', retry_after: '120', relay: 'Google' },
        { kind: 'http_error', detail: '503', relay: 'Brave' },
        { kind: 'http_error', detail: '429' },
        { kind: 'navigation_failed', relay: 'Brave' },
    ];
    f.replies[0].resolve(f.items.map(({ id }, i) => ({ id, verdict: 'unresolved', reasons: [ reasons[i] ] })));
    await scanning;
    const labels = f.items.map(item => item.heading.querySelector(statusSelector));
    assert.deepEqual(labels.map(label => label.textContent), [
        'Google did not forward this result', 'Google returned HTTP 429',
        'Brave returned HTTP 503', 'Site rate limit reached', 'Brave did not forward this result',
    ]);
    assert.match(labels[1].title, /Retry-After: 120/);
}
{
    const reasons = {
        ad: [ 'advertising' ], affiliate: [ 'affiliate_link' ],
        promotion: [ 'advertising' ], search: [ 'search_advertising' ],
        tracking: [ 'cross_site_tracking' ],
        trackedAd: [ 'cross_site_tracking', 'advertising' ],
        trackedShop: [ 'cross_site_tracking', 'commercial_store' ],
        shop: [ 'commercial_store' ], scam: [ 'scam' ], adult: [ 'adult_domain' ],
        malware: [ 'malware' ], bank: [ 'source_category' ],
        mixed: [ 'advertising', 'cross_site_tracking', 'commercial_store', 'scam' ],
        optional: [ 'advertising', 'commercial_store' ], unknown: [ 'unknown' ], empty: [],
    };
    const fixture = resultPresentationFixture({ names: Object.keys(reasons) });
    const { context } = fixture;
    for ( const item of fixture.items ) {
        item.sourceReasons = reasons[item.id].map(kind => ({ kind }));
        context.recorded.set(item.url, { verdict: 'exclude', single_domain: true,
            shopping_signals: false, checks_complete: true,
            reasons: reasons[item.id].map(kind => ({ kind, category: 'commercial_corporate' })) });
    }
    const snapshot = JSON.stringify([...context.recorded]);
    await fixture.refreshCharacteristic(false);
    assert.equal(context.selectorReasons.size, Object.keys(reasons).length);
    for ( const tracking of [ false, true ] ) {
        for ( const advertising of [ false, true ] ) {
            for ( const shopping of [ false, true ] ) {
                fixture.onMessage({
                    what: 'quereeSettingsChanged', enabled: true, requireSingleDomain: false,
                    excludeAdvertisingSignals: advertising, excludeCrossSiteTracking: tracking,
                    excludeShoppingSignals: shopping,
                });
                await context.stylesheetOperation;
                const expected = Object.keys(reasons).filter(name =>
                    [ 'scam', 'adult', 'malware', 'bank', 'mixed', 'unknown', 'empty' ].includes(name) ||
                    (advertising && [ 'ad', 'affiliate', 'promotion', 'search', 'optional', 'trackedAd' ].includes(name)) ||
                    (tracking && [ 'tracking', 'trackedAd', 'trackedShop' ].includes(name)) ||
                    (shopping && [ 'shop', 'optional', 'trackedShop' ].includes(name)));
                assert.deepEqual([...context.selectorReasons.keys()], expected.map(name => `#${name}`));
                assert.equal(context.selectorReasons.get('#mixed'), advertising ? 'Advertising'
                    : tracking ? 'Cross-site tracking' : shopping ? 'Shopping' : 'Fake store / scam');
                assert.equal(JSON.stringify([...context.recorded]), snapshot,
                    'Showing an excluded result must never turn it into an indexable candidate');
            }
        }
    }
    assert.equal(fixture.replies.length, 0, 'All filter changes reuse observations without inspecting pages');
}
console.log('Passed: advertising, tracking and shopping controls are independent and mixed reasons cannot waive safety');
{
    const f = resultPresentationFixture({ names: [ 'malware' ] });
    f.context.recorded.set(f.items[0].url, { verdict: 'exclude', reasons: [ { kind: 'malware' } ],
        personal_category: { name: 'My pages', enabled: true } });
    await f.refreshCharacteristic(false);
    assert.equal(f.context.selectorReasons.get('#malware'), 'Malware', 'Personal Show cannot reveal known malware');
}
for ( const [ ready, late ] of [[ false, false ], [ false, true ], [ true, true ]] ) {
    const f = resultPresentationFixture({ names: [ 'phone' ], requireSingleDomain: true });
    f.context.mobileInspection = { mobile: true, ready: false, tabsReady: false };
    const scans = [];
    f.context.setTimeout = callback => { scans.push(callback); };
    const pending = f.scan();
    await new Promise(resolve => setImmediate(resolve));
    const setup = () => f.onMessage({ what: 'quereeMobileInspectionState',
        mobile: true, ready, tabsReady: true, needsRefill: true });
    if ( late ) { setup(); }
    const [ item ] = f.items;
    f.replies[0].resolve([ { id: item.id, verdict: 'unresolved', reasons: [ { kind: 'private_tab_needed' } ] } ]);
    await pending;
    assert.equal(f.context.selectorReasons.size, 0, 'Single-domain leaves setup-needed results visible');
    assert.equal(item.heading.querySelector(statusSelector)?.textContent, late ? undefined : 'Private inspection tab needed');
    if ( !late ) { setup(); }
    assert.equal(f.context.recorded.has(item.url), false);
    assert.equal(f.context.processed.has(item.anchor), false);
    assert.ok(scans.length > 0, 'Resume automatically after Q setup');
}
{
    const f = resultPresentationFixture({ names: [ 'bing-mobile' ] });
    const [ item ] = f.items;
    const anchor = resultElement('a', '', [ '.b_algoheader > a[href]' ]);
    anchor.href = item.sourceHref;
    anchor.getAttribute = () => anchor.href;
    const header = resultElement('div');
    header.className = 'b_algoheader';
    const row = resultElement('li', '', [ '#b_results > li.b_algo' ]);
    row.append(header);
    header.append(anchor);
    anchor.append(item.heading);
    Object.assign(f.context, { URL, CSS: { escape: JSON.stringify } });
    const { resultAnchor, selectorsForExcludedResult } = vm.runInNewContext(
        `(function(){${collectCode};return { resultAnchor, selectorsForExcludedResult };})()`, {
        ...f.context, location: new URL('https://www.bing.com/search?q=pond'),
    });
    assert.equal(resultAnchor(item.heading), anchor);
    assert.match(selectorsForExcludedResult(anchor)[0], /\.b_algoheader > a\[href=.*\] > h2/);
}
for ( const cached of [ false, true ] ) {
    const f = resultPresentationFixture({ names: [ 'late-tracking' ] });
    const item = f.items[0];
    const first = f.scan();
    await new Promise(resolve => setImmediate(resolve));
    f.onMessage({ what: 'quereeSettingsChanged', enabled: true,
        excludeAdvertisingSignals: true, excludeCrossSiteTracking: false, excludeShoppingSignals: true });
    f.replies[0].resolve([ { id: item.id, verdict: 'exclude', cached,
        reasons: [ { kind: 'cross_site_tracking' } ] } ]);
    await first;
    assert.equal(f.context.recorded.get(item.url).cached, true,
        'A late reply using the old display choices must not waive newly required checks');
    const recheck = f.scan();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(f.replies.length, 2);
    f.replies[1].resolve([ { id: item.id, verdict: 'exclude', reasons: [ { kind: 'advertising' } ] } ]);
    await recheck;
    assert.equal(f.context.selectorReasons.get('#late-tracking'), 'Advertising');
}
console.log('Passed: settings changes during fresh or cached work recheck late partial replies');
{
    const f = resultPresentationFixture({
        requireSingleDomain: true, names: [ 'strict', 'lenient', 'unknown', 'neither' ],
    });
    const { context, items } = f;
    for ( const [ index, [ single_domain, single_domain_lenient ] ] of [
        [ true ], [ false, true ], [ false ], [ false, false ],
    ].entries() ) {
        context.recorded.set(items[index].url, { verdict: 'candidate', single_domain, single_domain_lenient });
    }
    await f.refreshCharacteristic(false);
    assert.deepEqual([...context.selectorReasons.keys()], [ '#lenient', '#unknown', '#neither' ]);
    const settings = (requireSingleDomain, lenientSingleDomain) => f.onMessage({
        what: 'quereeSettingsChanged', enabled: true, requireSingleDomain, lenientSingleDomain,
    });
    settings(true, true);
    await context.stylesheetOperation;
    assert.deepEqual([...context.selectorReasons.keys()], [ '#neither' ]);
    assert.equal(context.selectorReasons.get('#neither'), 'Not single-domain');
    assert.equal(context.recorded.get(items[2].url).cached, true);
    assert.equal(context.processed.has(items[2].anchor), false);
    assert.equal(items[2].heading.querySelector(statusSelector), null, 'Pending lenient measurement stays visible');

    const scanning = f.scan();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(Array.from(f.replies[0].request.items, item => item.id), [ 'unknown' ]);
    f.replies[0].resolve([ { id: 'unknown', verdict: 'candidate', single_domain: false } ]);
    await scanning;
    assert.equal(context.selectorReasons.get('#unknown'), 'Single-domain unconfirmed');

    settings(true, false);
    await context.stylesheetOperation;
    assert.deepEqual([...context.selectorReasons.keys()], [ '#lenient', '#unknown', '#neither' ]);
    settings(false, true);
    await context.stylesheetOperation;
    assert.equal(context.selectorReasons.size, 0, 'Lenient mode has no effect with the filter off');
}

const url = 'https://example.net/article';
let captureTabURL = url;
let captureCalls = 0;
const capturedDocument = {
    url,
    title: 'Personal article',
    body: 'Article text.',
    extraction_version: 'rendered-text-v2',
    truncated: false,
    indexing_directives: { complete: true, meta_robots: [], x_robots_tag: [] },
};
const candidateRecordCode = controller.slice(
    controller.indexOf('const lenientResourceHosts ='),
    controller.indexOf('function detachFromSource(')
);
const challengePatterns = vm.runInNewContext(controller.slice(
    controller.indexOf('const challengeTitle'),
    controller.indexOf('const shoppingDomainLists')
) + ';({ challengeTitle })');
const captureCandidate = vm.runInNewContext(candidateRecordCode + ';candidateRecord', {
    ...challengePatterns, isSearchResultsPage,
    malwareDecision: () => undefined, recheckMalwareResult: result => result,
    browser: { tabs: {
        executeScript: async () => {
            captureCalls += 1;
            return [ structuredClone(capturedDocument) ];
        },
        get: async () => ({ url: captureTabURL }),
    } },
    record: (_job, verdict, reasons = []) => ({ verdict, reasons }),
    domainFromHostname,
    inspectionPollInterval: 3000,
    scheduleCompletion() {},
    recoverBeforeFailure: () => assert.fail('Clean capture fixture unexpectedly entered recovery'),
    URL,
    withoutTextDirective,
});
const captureJob = {
    captureDocument: false,
    destinationURL: url,
    finished: false,
    loaded: true,
    navigationId: 1,
    requestHosts: new Set([ new URL(url).hostname ]),
    requests: new Set(),
    rootHeaders: {},
    tabId: 1,
    xRobotsTags: [ 'noindex' ],
};
let captureResult = await captureCandidate(captureJob, 1, url);
assert.equal(captureCalls, 0);
assert.equal(captureResult.document, undefined);
captureJob.captureDocument = true;
captureResult = await captureCandidate(captureJob, 1, url);
assert.equal(captureCalls, 1);
assert.equal(captureResult.document.title, 'Personal article');
assert.deepEqual(
    Array.from(captureResult.document.indexing_directives.x_robots_tag),
    [ 'noindex' ]
);
assert.equal(captureResult.document.indexing_directives.complete, true);
const beforeCorporateCapture = captureCalls;
captureTabURL = 'https://bing.com/news/search?q=example';
const searchResult = await captureCandidate({ ...captureJob, destinationURL: captureTabURL }, 1, captureTabURL);
assert.equal(searchResult.verdict, 'candidate');
assert.equal(searchResult.document, undefined);
assert.equal(captureCalls, beforeCorporateCapture, 'A redirect to search results does not run document capture');
captureTabURL = url;
for ( const sourceCategories of [ [ 'commercial_corporate' ], [ 'government_education' ], [] ] ) {
    const result = await captureCandidate({ ...captureJob, sourceCategories }, 1, url);
    assert.equal(result.verdict, 'candidate', 'Index admission must not hide external company results');
    assert.equal(result.document !== undefined, !sourceCategories.includes('commercial_corporate'));
}
assert.equal(captureCalls, beforeCorporateCapture + 2, 'Company pages must not run document capture');
captureJob.xRobotsTags = Array(9).fill('index');
captureResult = await captureCandidate(captureJob, 1, url);
assert.equal(captureResult.document.indexing_directives.complete, false);
captureTabURL = 'https://other.example/article';
captureJob.captureDocument = false;
assert.deepEqual(
    JSON.parse(JSON.stringify(await captureCandidate(captureJob, 1, url))),
    {
        verdict: 'unresolved',
        reasons: [ { kind: 'stale_observation' } ],
    }
);
console.log('Passed: worker capture is opt-in and bound to the inspected document');

captureTabURL = url;
publicSuffixList.parse('net\norg\ncom\nio\ngithub.io\n', value => value);
for ( const [ hosts, strict, lenient ] of [
    [ [ 'example.net', 'images.example.net' ], true, true ],
    ...[
        'fonts.googleapis.com', 'fonts.gstatic.com', 'fonts.bunny.net', 'upload.wikimedia.org',
        'tile.openstreetmap.org', 'vector.openstreetmap.org', 'api.iconify.design', 'code.jquery.com',
        'live.staticflickr.com', 'c8.staticflickr.com', 'farm6.staticflickr.com', 'farm66.staticflickr.com',
        'static.flickr.com', 'farm1.static.flickr.com', 'farm66.static.flickr.com',
    ].map(host => [ [ 'example.net', host ], false, true ]),
    ...[ 'combo.static.flickr.com', 'combo.staticflickr.com', 'farm42.staticflickr.com',
        'fonts.gstatic.com.example.org', 'cdn.fonts.gstatic.com' ].map(host => [ [ 'example.net', host ], false, false ]),
    [ [ 'example.net', 'fonts.gstatic.com', 'cdn.example.org' ], false, false ],
    [ [ 'example.net', 'cdn.example.org', 'fonts.gstatic.com' ], false, false ],
    [ [ 'fonts.gstatic.com' ], false, undefined ],
] ) {
    const result = await captureCandidate({ ...captureJob, requestHosts: new Set(hosts) }, 1, url);
    assert.equal(result.verdict, 'candidate');
    assert.equal(result.single_domain, strict, String(hosts));
    assert.equal(result.single_domain_lenient, lenient, String(hosts));
}

const recoveryHelpersCode = controller.slice(
    controller.indexOf('function clearRecovery('),
    controller.indexOf('function finish(')
);
const completionCode = controller.slice(
    controller.indexOf('async function completed('),
    controller.indexOf('async function start(')
);
const committedCode = controller.slice(
    controller.indexOf('browser.webNavigation.onCommitted.addListener('),
    controller.indexOf('browser.webNavigation.onHistoryStateUpdated.addListener(')
);
const firefoxRestrictedHosts = vm.runInNewContext(controller.slice(
    controller.indexOf('const firefoxRestrictedHosts ='),
    controller.indexOf('async function prepareProfile(')
) + ';firefoxRestrictedHosts');

function recoveryClock() {
    let now = 100000;
    let nextId = 0;
    const timers = new Map();
    return {
        timers,
        Date: { now: () => now },
        setTimeout(callback, delay) {
            const id = ++nextId;
            timers.set(id, { callback, at: now + delay });
            return id;
        },
        clearTimeout: id => timers.delete(id),
        async advance(delay) {
            const end = now + delay;
            for (;;) {
                const next = Array.from(timers).filter(([, timer]) => timer.at <= end)
                    .sort((a, b) => a[1].at - b[1].at)[0];
                if ( next === undefined ) { break; }
                const [ id, timer ] = next;
                timers.delete(id);
                now = timer.at;
                await timer.callback();
            }
            now = end;
            await new Promise(resolve => setImmediate(resolve));
        },
    };
}


const inspectionDeadlineCode = controller.match(/job\.timeout = setTimeout\(\( \) => \{[\s\S]*?\}, inspectionTimeout\);/)[0];
for ( const reason of [ { kind: 'http_error', detail: '429', retry_after: '120' },
    { kind: 'challenge_page', challenge_provider: 'cloudflare' }, { kind: 'navigation_failed' } ] ) {
    const clock = recoveryClock();
    const job = { recovery: { reason } };
    let result;
    vm.runInNewContext(inspectionDeadlineCode, {
        ...clock, job,
        inspectionTimeout: Number(controller.match(/const inspectionTimeout = (\d+);/)[1]),
        record: (_job, verdict, reasons) => ({ verdict, reasons }), finish: (_job, recorded) => { result = recorded; },
    });
    await clock.advance(79999);
    assert.equal(result, undefined, 'The overall inspection allowance lasts the full eighty seconds');
    await clock.advance(1);
    assert.equal(result.reasons[0], reason, 'The overall deadline preserves a late failure and its diagnostics');
}

function recoveryFixture(targetURL = url, realScroll = false) {
    const clock = recoveryClock();
    const results = [];
    const handlers = {};
    const state = {
        tab: { url: targetURL, status: 'complete', title: 'Personal article' },
        lookup: () => state.tab,
        readiness: () => [ { url: targetURL, complete: true, content: true } ],
        capture: () => [ structuredClone({ ...capturedDocument, url: targetURL }) ],
        commerce: async () => undefined,
        reload: async () => {},
        safety: () => [],
        source: () => undefined,
        record: (_job, verdict, reasons = []) => ({ verdict, reasons: [ ...(_job.exclusionReasons || []), ...reasons ] }),
        scripts: [], scrolls: 0, reloads: [], cleanups: 0, detachments: 0, advertising: false,
        frame: async () => undefined, malware: false,
        tracking: false, settings: {},
        sectionIDs: new Set(),
        sectionCheck: code => [ vm.runInNewContext(code, {
            location: new URL(state.tab.url),
            document: { getElementById: id => state.sectionIDs.has(id) ? { id } : null },
        }) ],
        scroll: () => [ { moved: false } ],
    };
    const target = {
        url: targetURL, tabId: 1, started: true, finished: false, loaded: true,
        navigationId: 1, committedNavigationId: 1, destinationURL: targetURL,
        documentURLs: new Set([ targetURL.split('#', 1)[0] ]),
        sourceCategories: communityDomainFromHostname(new URL(targetURL).hostname)
            ? [ 'community_contribution' ] : [],
        statusCode: 200, requests: new Set(), requestHosts: new Set(),
        contentReadyAt: clock.Date.now() - 20000,
        scrollDone: true, resolve: result => results.push(result),
    };
    const hooks = vm.runInNewContext(
        controllerSection('function relayEngine(', 'async function inspectBatch(') +
        controller.slice(controller.indexOf('function inspectionDestinationURL('), controller.indexOf('function cachedRecord(')) +
        controller.slice(controller.indexOf('function rememberExclusion('), controller.indexOf('function malwareDecision(')) +
        controller.slice(controller.indexOf('function malwareReason('), controller.indexOf('function rememberMalware(')) +
        controller.slice(controller.indexOf('export async function filterInspectionPopup('),
            controller.indexOf('export async function getDecisionCacheState(')).replace(/^export /gm, '') +
        controller.slice(controller.indexOf('const inspectionPollInterval'), controller.indexOf('const queueStallTimeout')) +
        controller.slice(controller.indexOf('const challengeTitle'), controller.indexOf('const shoppingDomainLists')) +
        controller.slice(controller.indexOf('function clearRecovery('), controller.indexOf('async function advanceScroll(')) +
        controller.slice(controller.indexOf('async function updateInspectionRoute('),
            controller.indexOf('browser.tabs.onUpdated.addListener(')) +
        candidateRecordCode +
        completionCode +
        controller.slice(controller.indexOf('export function filterInspectionRequest('),
            controller.indexOf('function cancelSource(')).replace(/^export /gm, '') +
        controller.slice(controller.indexOf('browser.tabs.onUpdated.addListener('),
            controller.indexOf('browser.webNavigation.onCommitted.addListener(')) + committedCode +
        controller.slice(controller.indexOf('browser.webNavigation.onHistoryStateUpdated.addListener('),
            controller.indexOf('browser.tabs.onRemoved.addListener(')) +
        (realScroll ? controller.slice(controller.indexOf('async function advanceScroll('),
            controller.indexOf('async function commerceDecision(')) : '') +
        ';({ clearRecovery, resumeAfterChallenge, recoverBeforeFailure, candidateRecord, finish, completed, scheduleCompletion, advanceScroll, cancelJobs, filterInspectionRequest, filterInspectionHeaders, filterInspectionPopup, inspectionRequestFinished })', {
            ...clock, URL, braveRelayURL, isGoogleRelay, canonicalPageURL, isSearchResultsPage, withoutTextDirective, domainFromHostname, communityDomainFromHostname,
            needsCharacteristicChecks, personalDisplayRecord,
            firefoxRestrictedHosts,
            matchPersonalCategory, settings: () => ({ personalCategories: [], ...state.settings }),
            µb: { hiddenSettings: {} },
            matchMalwareRequest: () => ({ result: state.malware ? 1 : 0 }),
            matchMalwareHeaders: () => ({ result: state.malware ? 1 : 0 }),
            matchTrackingRequest: () => ({ result: state.tracking ? 1 : 0 }),
            malwareDecision: () => undefined, recheckMalwareResult: result => result,
            rememberMalware() {}, sessionMalwareDecision: () => undefined,
            savedDecision: async () => undefined, cacheFingerprintPromise: undefined,
            isLANAddress: () => false,
            browser: {
                tabs: {
                    get: async () => state.lookup(),
                    update: () => assert.fail('Optional checks must not navigate around canceled requests'),
                    reload: async (id, options) => {
                        state.reloads.push({ id, ...options });
                        await state.reload();
                    },
                    executeScript: async (_tabId, details) => {
                        if ( details.code !== undefined ) { return state.sectionCheck(details.code); }
                        state.scripts.push(details.file);
                        if ( details.file.endsWith('inspection-dom.js') ) { return []; }
                        if ( details.file.endsWith('scroll.js') ) { return state.scroll(); }
                        return details.file.endsWith('document-capture.js')
                            ? state.capture() : state.readiness();
                    },
                    onUpdated: { addListener: callback => { handlers.updated = callback; } },
                    sendMessage: async () => {},
                },
                webNavigation: {
                    getFrame: () => state.frame(),
                    onCommitted: { addListener: callback => { handlers.committed = callback; } },
                    onHistoryStateUpdated: { addListener: callback => { handlers.history = callback; } },
                },
            },
            inspectionTabs: new Map([[ 1, target ]]), inspectionPopups: new Set(),
            sourceAdmissions: new Map(), sourceStates: new Map(),
            safetyExclusionReasons: (...args) => state.safety(...args),
            record: (...args) => state.record(...args),
            detachFromSource: () => { state.detachments += 1; },
            finalizeJobResources: async () => { state.cleanups += 1; return true; },
            dispatchPaused: false, dispatch: () => {},
            sourceDecision: rawURL => communityDomainFromHostname(new URL(rawURL).hostname)
                ? { categories: [ 'community_contribution' ] } : state.source(rawURL),
            listedPromotionalURLReasons,
            listedSourceDomainReasons: () => [], shoppingDomainLists: [],
            contextDetails: () => ({}),
            policyCommand: ({ what }) => {
                if ( what === 'matchHeaders' && state.failAdHeaders ) { throw new Error('Ad header check failed'); }
                return { result: state.advertising ? 1 : 0 };
            },
            advertisingReason: fctxt => ({ kind: 'advertising', request_type: fctxt.type }),
            trackingReason: fctxt => ({ kind: 'cross_site_tracking', request_type: fctxt.type }),
            observeHistoryCommit: () => {}, updateSourceLocation: () => {}, trackInspectionRedirect: () => {},
            commerceDecision: (...args) => state.commerce(...args),
            advanceScroll: async job => {
                state.scrolls += 1;
                job.scrollDone = true;
                hooks.scheduleCompletion(job);
            },
        }
    );
    const request = (type = 'script') => ({
        tabId: 1, type, url: targetURL, isRootDocument: () => type === 'main_frame',
    });
    const fail = (details = {}) => {
        const event = { tabId: 1, requestId: 'failed-request', type: 'main_frame', statusCode: 403, ...details };
        target.requests.add(event.requestId);
        hooks.inspectionRequestFinished(event);
    };
    return { clock, results, handlers, state, job: target, hooks, request, fail };
}



for ( const [ redirected, kind ] of [
    [ false, 'tracking' ], [ true, 'tracking' ], [ false, 'advertising' ], [ true, 'advertising' ],
] ) {
    const original = 'https://personal.example/article';
    const blockedURL = redirected ? 'https://blocked.example/destination' : original;
    const h = recoveryFixture(original);
    Object.assign(h.job, { url: original, id: 'blocked-root' });
    h.state.record = vm.runInNewContext(controller.slice(controller.indexOf('function record('),
        controller.indexOf('function exclusionRecord(')) + ';record', {
        deterministicProfile: {}, now: () => '2026-11-13T00:00:00.000Z',
    });
    h.state.settings = kind === 'tracking'
        ? { excludeCrossSiteTracking: false } : { excludeAdvertisingSignals: false };
    h.state.tracking = kind === 'tracking';
    h.state.advertising = kind === 'advertising';
    const reply = h.hooks.filterInspectionRequest({ ...h.request('main_frame'), url: blockedURL },
        { requestId: 'blocked-root' });
    assert.equal(reply.cancel, true, 'Disabling the display filter never uncancels a root request');
    assert.equal(reply.redirectUrl, undefined, 'Do not follow an address canceled by the engine');
    assert.equal(h.job.loaded, false);
    assert.equal(h.results.length, 1, 'A canceled root finishes immediately instead of waiting for a failure timer');
    h.hooks.inspectionRequestFinished({ tabId: 1, requestId: 'blocked-root', type: 'main_frame', error: 'NS_BINDING_ABORTED' });
    await h.clock.advance(10000);
    const [ result ] = h.results;
    assert.equal(result.verdict, 'exclude');
    assert.equal(result.checks_complete, false);
    assert.equal(result.inspection_error, undefined);
    assert.equal(result.url, blockedURL);
    assert.equal(result.final_url, blockedURL);
    assert.equal(result.original_url, original);
    assert.equal(h.state.scripts.length, 0, 'A canceled root cannot acquire checks from the previous document');
}
console.log('Passed: canceled roots and redirect targets remain canceled, excluded and incomplete without another navigation');

for ( const path of [ 'request', 'commit' ] ) {
    const h = recoveryFixture();
    const destination = 'https://support.mozilla.org/questions/fictional';
    h.state.tab.url = destination;
    if ( path === 'request' ) {
        h.hooks.filterInspectionRequest({ ...h.request('main_frame'), url: destination },
            { requestId: 'protected-redirect' });
    } else {
        h.handlers.committed({ tabId: 1, frameId: 0, url: destination });
    }
    await h.clock.advance(0);
    assert.equal(h.results[0].reasons[0].kind, 'firefox_restricted');
    assert.equal(h.results[0].final_url, destination);
    assert.equal(h.state.scripts.length, 0, 'Protected redirects stop before probes and the 90-second timeout');
}


for ( const phase of [ 'readiness', 'commerce', 'capture' ] ) {
    const h = recoveryFixture();
    h.job.captureDocument = true;
    h.job.xRobotsTags = [];
    const readyAt = h.job.contentReadyAt;
    const property = phase === 'readiness' ? 'readiness' : phase;
    const fresh = () => phase === 'commerce' ? undefined : phase === 'capture'
        ? [ structuredClone({ ...capturedDocument, url: h.state.tab.url }) ]
        : [ { url: h.state.tab.url, complete: true, content: true } ];
    let release;
    h.state[property] = () => new Promise(resolve => { release = resolve; });
    const pending = h.hooks.completed(h.job, 1);
    while ( release === undefined ) { await Promise.resolve(); }
    h.state.sectionIDs.add('apps');
    h.state.tab.url = `${url}#apps`;
    await h.handlers.updated(1, { url: h.state.tab.url });
    release(phase === 'commerce' ? { kind: 'shopping_signals', shopping_signals: true,
        reasons: [ { kind: 'commercial_store' } ] } : phase === 'capture'
        ? [ structuredClone({ ...capturedDocument, url }) ] : [ { url, complete: true, content: true } ]);
    await pending;
    assert.equal(h.results.length, 0, `${phase}: old-URL results cannot finish inspection`);
    assert.equal(h.job.contentReadyAt, readyAt, `${phase}: retry does not restart observation`);
    h.state[property] = fresh;
    h.state.readiness = () => [ { url: h.state.tab.url, complete: true, content: true } ];
    h.state.capture = () => [ structuredClone({ ...capturedDocument, url: h.state.tab.url }) ];
    await h.clock.advance(0);
    assert.equal(h.results[0].verdict, 'candidate', phase);
    assert.equal(h.results[0].final_url, `${url}#apps`, phase);
}

for ( const restoredURL of [ url, 'https://reddit.com/restored' ] ) {
    const { clock, handlers, hooks, job, results, state } = recoveryFixture();
    job.rootHeaders = { server: 'old-document' };
    job.challengeProvider = 'aws';
    job.xRobotsTags = [ 'noindex' ];
    job.shoppingSignals = true;
    job.shoppingEvidence = { software: true, product_offer: true, purchase: true };
    job.requestHosts.add('old.example');
    job.requests.add('old-request');
    state.tab.url = restoredURL;
    handlers.committed({ tabId: 1, frameId: 0, url: restoredURL });
    if ( communityDomainFromHostname(new URL(restoredURL).hostname) ) {
        await clock.advance(0);
        assert.equal(results[0].verdict, 'uninspected');
        assert.equal(state.scrolls, 0);
        continue;
    }
    assert.equal(job.destinationURL, restoredURL);
    assert.equal(job.committedNavigationId, job.navigationId);
    assert.equal(job.statusCode, undefined, 'A request-less commit must not fabricate a response');
    assert.deepEqual(Object.keys(job.rootHeaders), []);
    assert.equal(Boolean(job.challengeProvider), false, 'A new destination cannot inherit AWS verification');
    assert.equal(job.xRobotsTags.length, 0);
    assert.equal(job.shoppingSignals, undefined);
    assert.equal(job.shoppingEvidence, undefined, 'A new document cannot inherit a previous store observation');
    assert.equal(job.requestHosts.size, 0);
    assert.equal(job.requests.size, 0);
    handlers.updated(1, { url: restoredURL, status: 'complete' }, state.tab);
    await hooks.completed(job, job.navigationId);
    await clock.advance(30000);
    assert.equal(results.length, 0, 'Restoration acceptance without observed root evidence stays deferred');
    assert.equal(state.scrolls, 0);
}
console.log('Passed: request-less commits update identity but cannot borrow prior response evidence or pass');

for ( const recovered of [ false, true ] ) {
    const { clock, hooks, handlers, job, state, results, request } = recoveryFixture();
    job.statusCode = undefined;
    job.scrollDone = false;
    job.timeout = clock.setTimeout(() => hooks.finish(job,
        { verdict: 'unresolved', reasons: [ { kind: 'incomplete_load' } ] }), 80000);
    const deadline = clock.timers.get(job.timeout).at;
    hooks.scheduleCompletion(job);
    await clock.advance(2999);
    assert.equal(state.reloads.length, 0, 'Normal polling leaves time for response metadata to arrive');
    await clock.advance(1);
    assert.deepEqual(state.reloads, [ { id: 1, bypassCache: true } ]);
    assert.equal(job.statusCode, undefined, 'Reloading does not invent response metadata');
    assert.equal(state.scripts.length, 0, 'Inspection waits for the actual response');
    assert.equal(clock.timers.get(job.timeout).at, deadline, 'The overall deadline is unchanged');

    const root = { ...request('main_frame'), getIPAddress: () => '' };
    const details = { requestId: 'hard-reload', frameId: 0 };
    hooks.filterInspectionRequest(root, details);
    if ( recovered ) {
        hooks.filterInspectionHeaders(root, [ { name: 'X-Robots-Tag', value: 'noindex' } ],
            [], 200, undefined, details);
    }
    handlers.committed({ tabId: 1, frameId: 0, url: state.tab.url });
    hooks.inspectionRequestFinished({ ...details, tabId: 1, type: 'main_frame', statusCode: 200 });
    await clock.advance(recovered ? 26000 : 77000);
    assert.equal(state.reloads.length, 1, 'Another response-less commit never starts a reload loop');
    assert.equal(results.length, 1);
    assert.equal(results[0].verdict, recovered ? 'candidate' : 'unresolved');
    if ( recovered ) {
        assert.equal(job.statusCode, 200);
        assert.deepEqual(Array.from(job.xRobotsTags), [ 'noindex' ], 'Fresh headers keep indexing restrictions');
        assert.equal(state.scrolls, 1, 'Recovered pages receive the normal inspection');
    } else { assert.equal(clock.Date.now(), deadline, 'An unsuccessful retry ends at the original deadline'); }
}

{
    const { hooks, job, state, fail } = recoveryFixture();
    job.statusCode = undefined;
    fail({ error: 'NS_ERROR_NET_TIMEOUT' });
    await hooks.completed(job, job.navigationId);
    assert.equal(state.reloads.length, 0, 'Known navigation failures keep their existing recovery policy');
}

for ( const stale of [ false, true ] ) {
    const { clock, hooks, handlers, job, state, results, request } = recoveryFixture();
    job.statusCode = undefined;
    const gate = Promise.withResolvers();
    const entered = Promise.withResolvers();
    state.reload = () => { entered.resolve(); return gate.promise; };
    const pending = hooks.completed(job, job.navigationId);
    await entered.promise;
    if ( stale ) {
        hooks.filterInspectionRequest(request('main_frame'), { requestId: 'new-document' });
        job.statusCode = 200;
        handlers.committed({ tabId: 1, frameId: 0, url: state.tab.url });
    }
    gate.reject(new Error('Reload failed'));
    await pending;
    if ( stale ) { assert.equal(job.recovery, undefined, 'A stale reload failure cannot reject a replacement document'); }
    else {
        assert.equal(job.recovery.reason.kind, 'navigation_failed');
        await clock.advance(30000);
        assert.equal(results[0].verdict, 'unresolved');
    }
}
console.log('Passed: missing response metadata gets one native hard reload within the original deadline; headers, normal checks and failure ownership stay intact');

{
    const { hooks, job, state } = recoveryFixture('https://personal.example/a');
    const fctxt = {
        tabId: 1, type: 'script', url: 'https://advertiser.example/ad.js',
        isRootDocument: () => false,
        duplicate() { return { ...this }; },
    };
    const response = { cancel: true };
    const forwarded = [];
    const native = {
        tabId: 1, type: 'script', requestId: 'native-seam', frameId: 8,
        documentUrl: 'https://embed.example/frame',
        frameAncestors: [ { frameId: 0, url: job.destinationURL } ],
    };
    const trafficHooks = vm.runInNewContext(
        traffic.slice(traffic.indexOf('function onBeforeRequest('), traffic.indexOf('function onBeforeRootFrameRequest(')) +
        traffic.slice(traffic.indexOf('function onHeadersReceived('), traffic.indexOf('const reMediaContentTypes')) +
        ';({ onBeforeRequest, onHeadersReceived })', {
            µb: { filteringContext: { fromWebrequestDetails: () => fctxt } },
            requestHeadersManager: { lookup: () => [] },
            isInspectionTab: tabId => tabId === 1,
            filterInspectionRequest: (...args) => {
                forwarded.push(args[1]);
                return hooks.filterInspectionRequest(...args);
            },
            filterInspectionHeaders: (...args) => {
                forwarded.push(args.at(-1));
                return hooks.filterInspectionHeaders(...args);
            },
        }
    );
    assert.equal(trafficHooks.onBeforeRequest(native), undefined);
    assert.equal(job.requests.has(native.requestId), true);
    state.advertising = true;
    const headers = { ...native, statusCode: 200, responseHeaders: [] };
    assert.deepEqual(JSON.parse(JSON.stringify(trafficHooks.onHeadersReceived(headers))), response);
    assert.equal(job.finished, true, 'Genuine nested header ads still exclude the current page');
    assert.equal(forwarded[0], native, 'The request seam preserves the original native identity object');
    assert.equal(forwarded[1], headers, 'The header seam preserves the original native identity object');
}
for ( const [ from, to ] of [
    [ 'https://personal.example/a', 'https://personal.example/b' ],
    [ 'https://reddit.com/a', 'https://personal.example/b' ],
    [ 'https://personal.example/a', 'https://reddit.com/b' ],
] ) {
    for ( const nested of [ false, true ] ) {
        const { clock, hooks, job, state, results } = recoveryFixture(from);
        const ad = {
            tabId: 1, type: 'script', url: 'https://advertiser.example/ad.js',
            isRootDocument: () => false,
        };
        const native = (requestId, topURL) => ({
            tabId: 1, requestId, type: 'script', url: ad.url,
            frameId: nested ? 8 : 0,
            documentUrl: nested ? 'https://embed.example/frame' : topURL,
            frameAncestors: nested ? [
                { frameId: 4, url: 'https://embed.example/parent' },
                { frameId: 0, url: topURL },
            ] : [],
        });
        const old = native('old-ad', from);
        hooks.filterInspectionRequest(ad, old);
        const root = {
            tabId: 1, type: 'main_frame', url: to,
            isRootDocument: () => true, getIPAddress: () => '203.0.113.10',
        };
        const rootDetails = { tabId: 1, type: 'main_frame', requestId: 'new-root', frameId: 0 };
        hooks.filterInspectionRequest(root, rootDetails);
        if ( communityDomainFromHostname(new URL(to).hostname) ) {
            await clock.advance(0);
            assert.equal(results[0].verdict, 'uninspected');
            continue;
        }
        state.advertising = true;
        assert.equal(hooks.filterInspectionHeaders(ad, [], [], 200, undefined, old).cancel, true);
        assert.equal(hooks.filterInspectionRequest(ad, native('late-old-ad', from)).cancel, true);
        hooks.inspectionRequestFinished({ ...old, error: 'NS_ERROR_FAILURE' });
        hooks.inspectionRequestFinished({ ...rootDetails, requestId: 'old-root', error: 'NS_ERROR_NET_TIMEOUT' });
        assert.equal(job.finished, false, `${from} -> ${to}: old ads cannot exclude the new destination`);
        assert.equal(job.recovery, undefined, 'Old native request errors cannot start new recovery');
        assert.equal(job.requests.size, 1);
        assert.equal(job.requests.has('new-root'), true);
        assert.equal(job.requestHosts.has('advertiser.example'), false, 'Old hosts are not new-page evidence');
        const current = native('current-ad', to);
        assert.equal(hooks.filterInspectionRequest(ad, current).cancel, true);
        assert.equal(job.finished, true, 'Genuine current subframe ads still exclude ordinary destinations');
        await clock.advance(0);
        assert.equal(results[0].reasons[0].kind, 'advertising');
    }
}
for ( const sameURL of [ false, true ] ) {
    const { hooks, job, results } = recoveryFixture();
    const root = {
        tabId: 1, type: 'main_frame', url,
        isRootDocument: () => true, getIPAddress: () => '203.0.113.10',
    };
    hooks.filterInspectionRequest(root, { requestId: 'previous-root' });
    hooks.filterInspectionRequest({ ...root, url: sameURL ? url : new URL('/replacement', url).href },
        { requestId: 'current-root' });
    hooks.filterInspectionHeaders(root, [ { name: 'x-robots-tag', value: 'noindex' } ], [], 503,
        undefined, { requestId: 'previous-root' });
    assert.equal(hooks.filterInspectionHeaders(root, [ { name: 'Content-Type', value: 'application/pdf' } ], [], 200,
        undefined, { requestId: 'previous-root' }).cancel, true, 'A stale file cannot reach a viewer');
    assert.equal(job.finished, false, 'A stale file response cannot classify the current root');
    hooks.inspectionRequestFinished({ tabId: 1, type: 'main_frame', requestId: 'previous-root', error: 'NS_ERROR_FAILURE' });
    assert.equal(job.statusCode, undefined, 'Late prior-root headers do not replace the new response');
    assert.equal(job.xRobotsTags.length, 0);
    assert.equal(job.recovery, undefined);
    hooks.inspectionRequestFinished({ tabId: 1, type: 'main_frame', requestId: 'current-root', error: 'NS_ERROR_NET_TIMEOUT' });
    assert.equal(job.recovery.reason.kind, 'navigation_failed', 'The current root still gets normal error recovery');
    assert.equal(results.length, 0);
}
{
    const { hooks, handlers, job, state } = recoveryFixture();
    job.documentId = 'old-document';
    const root = { tabId: 1, type: 'main_frame', url, isRootDocument: () => true };
    hooks.filterInspectionRequest(root, { requestId: 'same-url-root' });
    state.advertising = true;
    const ad = { ...root, type: 'script', isRootDocument: () => false };
    const old = { requestId: 'old-ad', frameId: 0, documentId: 'old-document', documentUrl: url };
    assert.equal(hooks.filterInspectionRequest(ad, old).cancel, true);
    assert.equal(job.finished, false, 'An available UUID distinguishes an old same-URL top document during navigation');
    handlers.committed({ tabId: 1, frameId: 0, url, documentId: 'new-document' });
    assert.equal(hooks.filterInspectionRequest(ad, old).cancel, true);
    assert.equal(job.finished, false, 'The prior UUID also remains stale after commit');
    hooks.filterInspectionRequest(ad, { ...old, requestId: 'new-ad', documentId: 'new-document' });
    assert.equal(job.finished, true, 'The committed document UUID still allows genuine ad evidence');
}
for ( const type of [ 'script', 'sub_frame' ] ) {
    for ( const committed of [ false, true ] ) {
        const { hooks, handlers, job, state } = recoveryFixture();
        job.documentId = 'old-document';
        const root = { tabId: 1, type: 'main_frame', url, isRootDocument: () => true };
        hooks.filterInspectionRequest(root, { requestId: 'same-url-root' });
        if ( committed ) {
            handlers.committed({ tabId: 1, frameId: 0, url, documentId: 'new-document' });
        }
        state.advertising = true;
        const ad = {
            tabId: 1, type, url: 'https://advertiser.example/ad',
            isRootDocument: () => false,
        };
        const details = {
            requestId: 'old-child', frameId: 8, parentFrameId: 0,
            parentDocumentId: 'old-document',
            documentUrl: type === 'sub_frame' ? url : 'https://embed.example/frame',
            frameAncestors: [ { frameId: 0, url } ],
        };
        assert.equal(hooks.filterInspectionRequest(ad, details).cancel, true);
        assert.equal(hooks.filterInspectionHeaders(ad, [], [], 200, undefined, details).cancel, true);
        assert.equal(job.finished, false, 'An old parent UUID isolates child traffic during same-URL replacement');
        hooks.filterInspectionRequest(ad, {
            ...details, requestId: 'new-child', parentDocumentId: 'new-document',
        });
        assert.equal(job.finished, true, 'Current child evidence still excludes its own destination');
    }
}
console.log('Passed: native paths, top ancestors, available document UUIDs and request IDs isolate old evidence without bypassing ad cancellation');

for ( const replacement of [ 'identity', 'generation', 'none' ] ) {
    const clock = recoveryClock();
    const searchA = 'https://www.google.com/search?q=first';
    const source = { generation: 0, pageURL: 'https://www.google.com/search?q=second', pending: true };
    const sourceStates = new Map([[ 1, source ]]);
    const cancelled = [];
    let updated;
    let resolveLookup;
    vm.runInNewContext(
        controller.slice(controller.indexOf('function searchPageURL('), controller.indexOf('export async function inspectResults(')) +
        controller.slice(controller.indexOf('function cancelSource('), controller.indexOf('function releaseIdleProfile(')) +
        controller.slice(controller.indexOf('browser.tabs.onUpdated.addListener('),
            controller.indexOf('browser.webNavigation.onCommitted.addListener(')), {
            ...clock, URL, sourceAdmissions: new Map(), sourceStates, sourceJobs: new Map([[ 1, new Set([ 'current-job' ]) ]]),
            inspectionTabs: new Map(), maxAwaySearches: 2,
            cancelJobs: (_jobs, reason) => cancelled.push(reason),
            browser: { tabs: {
                get: () => new Promise(resolve => { resolveLookup = resolve; }),
                onUpdated: { addListener: callback => { updated = callback; } },
                sendMessage: async () => {},
            } },
        }
    );
    updated(1, { url: searchA });
    const pending = clock.advance(1000);
    assert.equal(typeof resolveLookup, 'function');
    if ( replacement === 'identity' ) { sourceStates.set(1, { ...source }); }
    if ( replacement === 'generation' ) { source.generation += 1; }
    resolveLookup({ url: searchA });
    await pending;
    assert.deepEqual(cancelled, replacement === 'none' ? [ 'source_changed' ] : [], replacement);
    assert.equal(sourceStates.has(1), replacement !== 'none');
}
console.log('Passed: awaited source lookups recheck both identity and generation; current lookups still cancel changed searches');



const checkSafetyDestination = vm.runInNewContext(
    controllerSection('function safetyExclusionReasons(', 'function searchPageURL(') + ';safetyExclusionReasons', {
        listedDomainReasons, adultDomainLists: adultLists, scamDomainLists: domainIndexData.categories.scam_domain,
    }
);
for ( const [ kind, destination ] of [
    [ 'scam', `https://${storefrontSources[0].domains[0]}/` ],
    [ 'adult_domain', 'https://i.4cdn.org/article' ],
] ) {
    for ( const path of [ 'redirect', 'commit without request' ] ) {
        for ( const advertising of [ false, true ] ) {
            const original = 'https://personal.example/article';
            const { clock, hooks, handlers, job, state, results, request, fail } = recoveryFixture(original);
            const label = `${kind}, ${path}, advertising=${advertising}`;
            state.settings = {
                excludeAdvertisingSignals: advertising, excludeCrossSiteTracking: !advertising,
                excludeShoppingSignals: !advertising, requireSingleDomain: true,
            };
            state.safety = checkSafetyDestination;
            state.record = vm.runInNewContext(controllerSection('function record(', 'function cachedRecord(') +
                ';record', { deterministicProfile: {}, now: Date.now });
            state.commerce = async () => assert.fail('Excluded pages need no commerce processing');
            if ( path === 'redirect' ) {
                const details = { requestId: 'safety-redirect' };
                assert.notEqual(hooks.filterInspectionRequest(request('main_frame'), details)?.cancel, true);
                fail({ ...details, statusCode: 302, redirectUrl: destination });
                assert.equal(results.length, 0, 'A redirect hint alone must not settle the job');
                assert.equal(hooks.filterInspectionRequest({ ...request('main_frame'), url: destination }, details).cancel,
                    true, label);
            } else {
                handlers.committed({ frameId: 0, tabId: job.tabId, url: destination });
            }
            assert.equal(results.length, 1, label);
            const [ decision ] = results;
            assert.equal(decision.verdict, 'exclude', label);
            assert.equal(decision.reasons[0].kind, kind, label);
            assert.equal(decision.original_url, original, label);
            assert.equal(decision.final_url, destination, label);
            await clock.advance(0);
            assert.deepEqual(state.scripts, [], `${label}: mandatory safety stops before page probes`);
        }
    }
}
console.log('Passed: mandatory exclusions at redirect destinations precede page probes');



for ( const failure of [ 'http', 'navigation', 'completion' ] ) {
    const { clock, hooks, job, results, state, fail } = recoveryFixture();
    if ( failure === 'http' ) { fail({ type: 'main_frame' }); }
    if ( failure === 'navigation' ) { fail({ type: 'main_frame', error: 'NS_ERROR_NET_TIMEOUT' }); }
    if ( failure === 'completion' ) {
        job.statusCode = 403;
        await hooks.completed(job, 1);
    }
    const reason = {
        http: [ 'http_error', '403' ],
        navigation: [ 'navigation_failed', 'NS_ERROR_NET_TIMEOUT' ],
        completion: [ 'http_error', '403' ],
    }[failure];
    assert.equal(job.finished, false, `${failure}: failure is deferred`);
    assert.equal(results.length, 0);
    await hooks.completed(job, 1);
    hooks.finish(job, { verdict: 'candidate' });
    assert.equal(job.finished, false, `${failure}: pending recovery cannot pass`);
    assert.equal(state.scripts.length, 0, 'A known failure must not start normal page probes');
    await clock.advance(29999);
    assert.equal(results.length, 0, `${failure}: the full thirty seconds remain available`);
    await clock.advance(1);
    assert.equal(results.length, 1);
    assert.equal(results[0].verdict, 'unresolved');
    assert.deepEqual(Array.from([ results[0].reasons[0].kind, results[0].reasons[0].detail ]), reason);
    assert.equal(job.recovery, undefined);
    assert.equal(state.cleanups, 1);
}
console.log('Passed: HTTP and navigation failures wait thirty seconds without passing');
{
    const { clock, handlers, hooks, job, request, results, state } = recoveryFixture();
    const root = { ...request('main_frame'), getIPAddress: () => '' };
    const details = { requestId: 'error-root' };
    hooks.filterInspectionRequest(root, details);
    hooks.filterInspectionHeaders(root, [], [], 404, undefined, details);
    handlers.committed({ tabId: 1, frameId: 0, url: root.url });
    const resource = { ...request(), url: 'https://resource.example/script' };
    const headerAd = { requestId: 'header-ad' };
    hooks.filterInspectionRequest(resource, headerAd);
    state.advertising = true;
    assert.equal(hooks.filterInspectionHeaders(resource, [], [], 200, undefined, headerAd).cancel, true);
    assert.equal(hooks.filterInspectionRequest(resource, { requestId: 'request-ad' }).cancel, true);
    assert.equal(await hooks.filterInspectionPopup(1, 10, 'https://resource.example/popup'), true);
    assert.equal(hooks.filterInspectionRequest({ tabId: 10 }, {}).cancel, true);
    state.advertising = false;
    hooks.inspectionRequestFinished({ tabId: 1, type: 'main_frame', statusCode: 404, ...details });
    assert.equal(job.exclusionReasons?.length ?? 0, 0, 'Error-page advertising must not label the article');
    await clock.advance(29999);
    assert.equal(results.length, 0);
    await clock.advance(1);
    assert.equal(results[0].verdict, 'unresolved');
    assert.equal(results[0].reasons[0].kind, 'http_error');
    assert.equal(results[0].reasons[0].detail, '404');
}


for ( const [ headers, status, evidence ] of [
    [ { 'cf-mitigated': 'challenge' }, 403, { challenge_provider: 'cloudflare' } ],
    [ { server: 'cloudflare' }, 403, {} ],
    [ { 'retry-after': '60' }, 429, { retry_after: '60' } ],
    [ { 'retry-after': 'Sun, 15 Nov 2026 14:00:00 GMT' }, 429,
        { retry_after: 'Sun, 15 Nov 2026 14:00:00 GMT' } ],
] ) {
    const { clock, job, results, fail } = recoveryFixture();
    job.rootHeaders = headers;
    job.challengeProvider = evidence.challenge_provider;
    fail({ statusCode: status });
    await clock.advance(30000);
    assert.deepEqual(JSON.parse(JSON.stringify(results[0].reasons[0])), {
        kind: 'http_error', detail: String(status), ...evidence,
    }, 'Response evidence clarifies the failure without changing its kind or deadline');
}

for ( const [ response, status, marker, provider ] of [
    ...[ 'html', 'pdf', 'attachment', 'late' ].map(response =>
        [ response, 200, { name: 'CF-Mitigated', value: 'challenge' }, 'cloudflare' ]),
    [ 'AWS challenge', 202, { name: 'X-Amzn-Waf-Action', value: 'challenge' }, 'aws' ],
    [ 'AWS captcha', 405, { name: 'X-Amzn-Waf-Action', value: 'captcha' }, 'aws' ],
] ) {
    const { clock, handlers, hooks, job, results, request, state } = recoveryFixture();
    job.captureDocument = true;
    vm.runInNewContext(inspectionDeadlineCode, {
        ...clock, job, inspectionTimeout: 80000, record: state.record, finish: hooks.finish,
    });
    if ( response === 'late' ) { await clock.advance(75000); }
    const details = { requestId: 'verification' };
    const root = { ...request('main_frame'), getIPAddress: () => '' };
    hooks.filterInspectionRequest(root, details);
    const cancelled = response === 'pdf' || response === 'attachment';
    const headers = [
        marker,
        { name: 'Content-Type', value: response === 'pdf' ? 'application/pdf' : 'text/html' },
    ];
    if ( response === 'attachment' ) { headers.push({ name: 'Content-Disposition', value: 'attachment' }); }
    assert.equal(hooks.filterInspectionHeaders(root, headers, [], status, undefined, details).cancel === true,
        cancelled, response);
    const recovery = job.recovery;
    const reasonKind = status === 405 ? 'http_error' : 'challenge_page';
    assert.equal(recovery?.reason.kind, reasonKind, response);
    if ( cancelled ) {
        hooks.inspectionRequestFinished({ ...details, tabId: 1, type: 'main_frame', error: 'NS_ERROR_ABORT' });
    } else {
        await clock.advance(1000);
        handlers.committed({ tabId: 1, frameId: 0, url });
        assert.equal(job.recovery, recovery, 'Committing marked content cannot restart recovery');
        await hooks.completed(job, job.navigationId);
        await hooks.candidateRecord(job, job.navigationId, url);
    }
    assert.deepEqual(state.scripts, [], 'Marked content must not be probed or captured');
    const remaining = response === 'late' ? 4000 : cancelled ? 30000 : 29000;
    await clock.advance(remaining - 1);
    assert.equal(results.length, 0, 'Marked content waits only within the original deadlines');
    await clock.advance(1);
    assert.equal(results[0].verdict, 'unresolved');
    assert.equal(results[0].reasons[0].kind, reasonKind, response);
    assert.equal(results[0].reasons[0].challenge_provider, provider, response);
    if ( status === 405 ) { assert.equal(results[0].reasons[0].detail, '405', response); }
    assert.equal(results[0].document, undefined);
}
console.log('Passed: explicitly marked responses cannot pass or capture, including files and at the overall deadline');

for ( const [ type, value ] of [ [ 'sub_frame', 'challenge' ], [ 'main_frame', 'unknown' ] ] ) {
    const { hooks, job, request } = recoveryFixture();
    const context = { ...request(type), getIPAddress: () => '' };
    const details = { requestId: 'ignored-marker' };
    hooks.filterInspectionRequest(context, details);
    hooks.filterInspectionHeaders(context, [ { name: 'X-Amzn-Waf-Action', value } ],
        [], 202, undefined, details);
    assert.equal(job.recovery, undefined, `${type}/${value}: must not start verification recovery`);
    assert.equal(Boolean(job.challengeProvider), false, `${type}/${value}: must not set a provider`);
}

for ( const signal of [ 'header', 'title' ] ) {
    const { hooks, handlers, job, results, request, state } = recoveryFixture();
    const root = { ...request('main_frame'), getIPAddress: () => '' };
    const resource = { ...request(), url: 'https://transit.example/resource' };
    const evidence = (id, documentId = 'verification') => ({ requestId: id, frameId: 0, documentId });
    const mark = { name: 'CF-Mitigated', value: 'challenge' };
    const open = (id, headers, documentId) => {
        const details = { requestId: id };
        hooks.filterInspectionRequest(root, details);
        hooks.filterInspectionHeaders(root, headers, [], 200, undefined, details);
        if ( documentId ) { handlers.committed({ tabId: 1, frameId: 0, url, documentId }); }
    };
    open('first', signal === 'header' ? [ mark ] : [], signal === 'title' ? 'verification' : undefined);
    if ( signal === 'title' ) {
        state.settings.excludeCrossSiteTracking = false;
        state.tracking = true;
        assert.equal(hooks.filterInspectionRequest(resource, evidence('early-tracker')).cancel, true);
        assert.equal(job.exclusionReasons[0].kind, 'cross_site_tracking');
        state.settings.excludeCrossSiteTracking = true;
        state.tab.title = 'Verify you are human';
        await hooks.completed(job, job.navigationId);
    }
    const attribution = details => signal === 'header' ? { requestId: details.requestId } : details;
    state.tracking = true;
    assert.equal(hooks.filterInspectionRequest(resource, attribution(evidence('tracker'))).cancel, true);
    state.tracking = false;
    state.advertising = true;
    assert.equal(hooks.filterInspectionRequest(resource, attribution(evidence('advertising'))).cancel, true);
    assert.equal(await hooks.filterInspectionPopup(1, 10, 'https://transit.example/popup'), true);
    assert.equal(hooks.filterInspectionRequest({ tabId: 10 }, {}).cancel, true, 'The popup remains blocked');
    assert.equal(results.length, 0, 'Known verification traffic does not decide the article');
    assert.equal(job.exclusionReasons?.length ?? 0, 0, 'Earlier transit tracking is not retained');
    assert.equal(job.requestHosts.size, 0, 'Transit hosts are not part of the article sample');
    state.advertising = false;
    const headerRequest = attribution(evidence('header-match'));
    hooks.filterInspectionRequest(resource, headerRequest);
    state.advertising = true;
    assert.equal(hooks.filterInspectionHeaders(resource, [], [], 200, undefined, headerRequest).cancel, true);
    assert.equal(results.length, 0, 'A blocked verification response header also leaves the article undecided');
    state.advertising = false;
    const delayed = attribution(evidence('delayed'));
    hooks.filterInspectionRequest(resource, delayed);
    const frame = Promise.withResolvers();
    state.frame = () => frame.promise;
    const popup = hooks.filterInspectionPopup(1, 11, 'https://transit.example/popup', 3);
    if ( signal === 'header' ) {
        handlers.committed({ tabId: 1, frameId: 0, url, documentId: 'verification' });
        open('article-root', [], 'article');
    } else {
        state.tab.title = 'Personal article';
        await hooks.completed(job, job.navigationId);
    }
    state.advertising = true;
    frame.resolve({ url });
    assert.equal(await popup, true, 'A delayed verification popup is still closed');
    assert.equal(hooks.filterInspectionRequest(resource, delayed, true).cancel, true);
    assert.equal(hooks.filterInspectionHeaders(resource, [], [], 200, undefined, delayed).cancel, true);
    assert.equal(results.length, 0, 'Delayed transit callbacks cannot decide the article');
    assert.equal(job.requestHosts.has('transit.example'), false);
    const article = { ...resource, url: 'https://article.example/advertising' };
    assert.equal(hooks.filterInspectionRequest(article, evidence('article-ad',
        signal === 'header' ? 'article' : 'verification')).cancel, true);
    assert.equal(results[0].reasons[0].kind, 'advertising', 'Article requests retain normal filtering and attribution');
}

for ( const kind of [ 'request', 'headers', 'popup' ] ) {
    const { hooks, results, request, state } = recoveryFixture();
    const details = { requestId: 'verification' };
    const root = { ...request('main_frame'), getIPAddress: () => '' };
    hooks.filterInspectionRequest(root, details);
    hooks.filterInspectionHeaders(root, [ { name: 'CF-Mitigated', value: 'challenge' } ],
        [], 200, undefined, details);
    const resource = { ...request(), url: 'https://resource.example/script' };
    const sub = { requestId: 'resource' };
    if ( kind === 'headers' ) { hooks.filterInspectionRequest(resource, sub); }
    state.malware = true;
    if ( kind === 'popup' ) {
        assert.equal(await hooks.filterInspectionPopup(1, 10, resource.url), true);
    } else {
        const reply = kind === 'headers'
            ? hooks.filterInspectionHeaders(resource, [], [], 200, undefined, sub)
            : hooks.filterInspectionRequest(resource, sub);
        assert.equal(reply.cancel, true);
    }
    assert.equal(results[0].reasons[0].kind, 'malware', 'Verification does not change malware precedence');
}
console.log('Passed: verification traffic is blocked without article attribution; stale traffic and malware keep their boundaries');



for ( const phase of [ 'commerce', 'capture' ] ) {
    for ( const signal of [ 'title', 'header' ] ) {
        const { clock, hooks, job, results, request, state } = recoveryFixture();
        job.captureDocument = phase === 'capture' || signal === 'header';
        const gate = Promise.withResolvers();
        const entered = Promise.withResolvers();
        const value = state[phase]();
        state[phase] = () => { entered.resolve(); return gate.promise; };
        const pending = hooks.completed(job, 1);
        await entered.promise;
        assert.equal(job.recovery, undefined, 'There has been no earlier recovery event');
        if ( signal === 'title' ) { state.tab.title = 'Verify you are human'; }
        else {
            const requestId = job.rootRequestId = 'verification';
            job.requests.add(requestId);
            const root = { ...request('main_frame'), getIPAddress: () => '' };
            hooks.filterInspectionHeaders(root, [ { name: 'CF-Mitigated', value: 'challenge' } ],
                [], 200, undefined, { requestId });
        }
        gate.resolve(await value);
        await pending;
        assert.equal(job.finished, false, `${phase}/${signal}: the final tab lookup must not pass a new challenge`);
        assert.equal(job.recovery.reason.kind, 'challenge_page');
        assert.equal(results.length, 0);
        assert.equal(state.cleanups, 0);
        await clock.advance(30000);
        assert.equal(results[0].verdict, 'unresolved');
        assert.equal(results[0].reasons[0].kind, 'challenge_page');
        assert.equal(results[0].document, undefined);
        if ( signal === 'header' && phase === 'commerce' ) {
            assert.ok(state.scripts.every(file => !file.endsWith('document-capture.js')));
        }
    }
}
console.log('Passed: challenges first detected during commerce or capture cannot yield candidates');

for ( const navigation of [ 'request', 'commit' ] ) {
    const { clock, hooks, handlers, job, results, request, fail } = recoveryFixture();
    fail();
    const oldTimer = job.recovery.timer;
    const staleCallback = clock.timers.get(oldTimer).callback;
    await clock.advance(4000);
    if ( navigation === 'request' ) {
        hooks.filterInspectionRequest(request('main_frame'), { requestId: 'replacement' });
    } else {
        handlers.committed({ tabId: 1, frameId: 0, url });
    }
    assert.equal(job.recovery, undefined, `${navigation}: a new document clears recovery`);
    assert.equal(clock.timers.has(oldTimer), false, `${navigation}: old timer is cancelled`);
    staleCallback();
    assert.equal(job.finished, false, 'A queued old callback cannot finish a document without recovery');
    fail({ error: 'NS_ERROR_NET_TIMEOUT' });
    const replacement = job.recovery;
    staleCallback();
    assert.equal(job.finished, false, 'A queued old callback cannot finish replacement recovery');
    assert.equal(job.recovery, replacement);
    await clock.advance(6000);
    assert.equal(results.length, 0, 'The old deadline does not apply to the replacement');
    await clock.advance(24000);
    assert.equal(results.length, 1);
    assert.equal(results[0].reasons[0].detail, 'NS_ERROR_NET_TIMEOUT');
}
console.log('Passed: root requests and commits cancel recovery; stale callbacks cannot finish replacements');



for ( const [ address, title ] of [
    [ url, 'Attention required for the budget vote' ],
    [ `${url}?challenge=30-days&captcha=settings`, 'Training calendar' ],
] ) {
    const { clock, hooks, job, results, state } = recoveryFixture(address);
    state.tab.title = title;
    await hooks.completed(job, 1);
    await clock.advance(0);
    assert.equal(job.recovery?.reason, undefined, 'Article titles and query parameters are not verification screens');
    assert.equal(results[0].verdict, 'candidate', 'Clean pages do not acquire an extra twenty-second delay');
    assert.equal(state.reloads.length, 0, 'Ordinary responses do not cause a second page load');
    assert.equal(clock.timers.size, 0);
    assert.equal(state.cleanups, 1);
}
for ( const title of [ 'Just a moment...', 'Attention Required! | Cloudflare' ] ) {
    const { clock, hooks, job, results, state } = recoveryFixture();
    state.tab.title = title;
    await hooks.completed(job, 1);
    const recovery = job.recovery;
    const timer = job.recovery.timer;
    assert.equal(job.recovery.reason.kind, 'challenge_page');
    assert.equal(state.scripts.length, 0, 'Challenge content is not inspected as a clean page');
    await clock.advance(3000);
    assert.equal(job.recovery.timer, timer, 'Challenge polling does not restart the grace period');
    state.tab.title = 'Personal article';
    state.tab.url = job.destinationURL = url;
    await hooks.completed(job, 1);
    assert.equal(job.recovery.reason, undefined, 'Challenge-only recovery can clear in the same document');
    assert.notEqual(job.recovery, recovery, 'Challenge clearance invalidates work from the old recovery episode');
    assert.equal(job.recovery.deadline, 130000, 'Challenge clearance retains the first deadline');
    assert.equal(clock.timers.has(timer), false);
    assert.equal(state.scrolls, 1, 'Recovered content must be scrolled again');
    assert.equal(job.contentReadyAt, undefined, 'Recovered content needs a fresh observation window');
    assert.equal(job.navigationId, 1, 'Recovery does not require a replacement document');
    await clock.advance(22999);
    assert.equal(results.length, 0, 'The normal observation window must still elapse');
    await clock.advance(1);
    assert.equal(results[0].verdict, 'candidate');
    assert.equal(clock.timers.size, 0);
}
console.log('Passed: verification clearing in place resumes scrolling and normal observation');


for ( const phase of [ 'lookup', 'readiness', 'commerce' ] ) {
    const { clock, hooks, job, results, state } = recoveryFixture();
    const gate = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const original = state[phase];
    const value = phase === 'commerce' ? { kind: 'affiliate_link' } : original();
    state[phase] = () => { entered.resolve(); return gate.promise; };
    const pending = hooks.completed(job, 1);
    await entered.promise;
    hooks.recoverBeforeFailure(job, { kind: 'challenge_page' });
    hooks.resumeAfterChallenge(job);
    state[phase] = original;
    gate.resolve(value);
    await pending;
    assert.equal(job.finished, false, `${phase}: work predating a cleared recovery must be ignored`);
    assert.equal(state.scrolls, 0, 'Stale completion must not advance the recovered page');
    assert.equal(results.length, 0, 'Stale commerce exclusions must also be ignored');
    if ( phase === 'lookup' ) { assert.equal(state.scripts.length, 0); }
    await hooks.completed(job, 1);
    await clock.advance(23000);
    assert.equal(results[0].verdict, 'candidate', 'Fresh work can pass with only a retained deadline');
}
for ( const phase of [ 'capture', 'lookup' ] ) {
    for ( const priorRecovery of [ false, true ] ) {
        const { hooks, job, state } = recoveryFixture();
        if ( priorRecovery ) {
            hooks.recoverBeforeFailure(job, { kind: 'challenge_page' });
            hooks.resumeAfterChallenge(job);
        }
        job.captureDocument = phase === 'capture';
        const gate = Promise.withResolvers();
        const entered = Promise.withResolvers();
        const value = state[phase]();
        state[phase] = () => { entered.resolve(); return gate.promise; };
        const pending = hooks.candidateRecord(job, 1, url);
        await entered.promise;
        const before = job.recovery;
        hooks.recoverBeforeFailure(job, { kind: 'challenge_page' });
        hooks.resumeAfterChallenge(job);
        assert.notEqual(job.recovery, before);
        gate.resolve(value);
        assert.equal(await pending, undefined,
            `${phase}: candidate evidence cannot cross a recovery episode, even after clearance`);
    }
}
console.log('Passed: completed and candidate snapshots reject async work crossing a cleared recovery episode');

for ( const interruption of [ 'clear', 'replacement', 'cancel', 'navigation' ] ) {
    const { clock, hooks, handlers, job, results, state, request, fail } = recoveryFixture();
    state.tab.title = 'Just a moment';
    await hooks.completed(job, 1);
    const recovery = job.recovery;
    await clock.advance(29999);
    const gate = Promise.withResolvers();
    const entered = Promise.withResolvers();
    state.lookup = () => { entered.resolve(); return gate.promise; };
    const expiring = clock.advance(1);
    await entered.promise;
    state.tab.title = 'Personal article';
    state.lookup = () => state.tab;
    if ( interruption === 'clear' ) {
        await hooks.completed(job, 1);
        assert.notEqual(job.recovery, recovery);
        assert.equal(job.recovery.reason, undefined);
    } else if ( interruption === 'replacement' ) {
        handlers.updated(1, { status: 'loading' });
        hooks.filterInspectionRequest(request('main_frame'), { requestId: 'replacement' });
        fail({ error: 'NS_ERROR_NET_TIMEOUT' });
    } else if ( interruption === 'cancel' ) {
        hooks.cancelJobs(new Set([ job ]), 'source_closed');
    } else { fail({ error: 'NS_ERROR_FAILURE' }); }
    gate.resolve({ ...state.tab, title: 'Just a moment' });
    await expiring;
    if ( interruption === 'cancel' || interruption === 'navigation' ) {
        assert.equal(results.length, 1);
        assert.equal(results[0].verdict, 'unresolved');
        assert.equal(results[0].reasons[0].kind,
            interruption === 'cancel' ? 'source_closed' : 'navigation_failed');
        assert.equal(state.cleanups, 1);
    } else {
        assert.equal(results.length, 0, 'An awaited old expiry must not emit a stale or malformed unresolved result');
        assert.equal(job.finished, false);
        if ( interruption === 'clear' ) {
            await clock.advance(23000);
            assert.equal(results[0].verdict, 'candidate');
        } else {
            await clock.advance(29999);
            assert.equal(results.length, 0, 'Replacement recovery keeps its own deadline');
            await clock.advance(1);
            assert.equal(results[0].reasons[0].detail, 'NS_ERROR_NET_TIMEOUT');
        }
    }
}
console.log('Passed: awaiting challenge expiry rechecks recovery identity and reason after clearance, navigation, cancellation or failure');


const bundledCache = new Map();
const bundledUploads = [];
let bundledFingerprint = 'first-policy';
let bundledContext = {
    URL, braveRelayURL, isGoogleRelay, needsCharacteristicChecks, normalizeShareableURL,
    sessionMalwareDecision: () => undefined, rememberMalware: () => false, settingsRevision: 0, inspectionTabGeneration: 0,
    communityDomainFromHostname, matchPersonalCategory, personalDisplayRecord,
    profileRefresh: undefined,
    mobileTabs: { android: false, initialize: async () => {} },
    inspectionTabs: new Map(), µb: { isReadyPromise: Promise.resolve() },
    setInspectionHistoryEnabled() {},
    browser: { tabs: {
        get: async id => ({ id, windowId: 1, url: 'https://www.google.com/search?q=tools' }),
        sendMessage: async () => {},
    } },
    recoverInspectionTabs() {},
    settings: () => ({ personalCategories: [], enabled: true, simultaneousInspections: 2, sourceControls: {} }),
    sourceAdmissions: new Map(), sourceStates: new Map(), sourceJobs: new Map(), policyGeneration: 0,
    cancelSourceWork() {},
    releaseIdleProfile() {},
    searchPageURL: value => value,
    loadEngine: async () => {},
    loadTrackingEngine: async () => {},
    loadMalwareEngine: async () => {},
    loadDomainIndex: async () => {},
    getMalwareGeneration: () => 0,
    malwareDecision: () => undefined, recheckMalwareResult: result => result,
    deterministicProfile: {},
    safetyExclusionReasons: () => [],
    decisionPolicyFingerprint: async () => bundledFingerprint,
    cachedRecord: (item, observation) => ({ ...item, ...observation, cached: true }),
    sharedDecisionCompatibility: async () => ({}), sharedCompatibility: {},
    profile: { version: 'a'.repeat(64) },
    getContributionEpoch: () => 1,
    sourceDecision: () => undefined,
    listedPromotionalURLReasons: () => [{ kind: 'commercial_store' }],
    decisionCache: {
        get: async (url, fingerprint) => bundledCache.get(fingerprint + url),
        getObservation: async (url, fingerprint) => {
            const verdict = await bundledContext.decisionCache.get(url, fingerprint);
            return verdict === undefined ? undefined : { verdict };
        },
        put: async (decisions, fingerprint) => {
            for ( const decision of decisions ) {
                bundledCache.set(fingerprint + decision.url, decision.verdict);
            }
        },
    },
    record: (item, verdict, reasons) => ({ id: item.id, url: item.url, verdict, reasons }),
    enqueueObservations: async decisions => { bundledUploads.push(...decisions); },
    lookupSharedObservations: async () => [],
    dispatchPaused: false, dispatch() {},
    setTimeout: () => 1, clearTimeout() {},
    profilePreparationTimeout: 90000,
};
const bundledControllerCode = controllerSection('function mobilePoolUnavailable(', 'function enqueue(') +
    controllerSection('export async function inspectResults(',
    'export function isInspectionTab(').slice('export '.length) + ';inspectResults';
let inspectBundled = vm.runInNewContext(bundledControllerCode, bundledContext);
const bundledItem = { id: 'bundled', url: 'https://store.example/item' };
let bundledBatch = 0;
const inspectBundledAgain = () => inspectBundled(
    1, [bundledItem], `bundled-batch-${++bundledBatch}`
);
{
    let releaseCache, enabled = true, queued = 0;
    const context = {
        ...bundledContext, sourceAdmissions: new Map(), sourceStates: new Map(), sourceJobs: new Map(),
        settings: () => ({ ...bundledContext.settings(), enabled }),
        decisionCache: { getObservation: () => new Promise(resolve => { releaseCache = resolve; }) },
        enqueue: () => { queued += 1; throw Error('Stale batch reached queue'); },
    };
    const inspect = vm.runInNewContext(bundledControllerCode, context);
    const pending = inspect(1, [bundledItem], 'stale-cache-read');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(typeof releaseCache, 'function');
    enabled = false;
    releaseCache(undefined);
    const [result] = await pending;
    assert.equal(result.reasons[0].kind, 'filtering_disabled');
    assert.equal(queued, 0, 'A batch disabled during its cache read cannot start inspections');
}
console.log('Passed: stale batches cannot start new inspections after an awaited cache read');
{
    const savedSettings = bundledContext.settings;
    let finishStartup;
    let reads = 0;
    bundledContext.µb.isReadyPromise = new Promise(resolve => { finishStartup = resolve; });
    bundledContext.settings = () => { reads += 1; return { enabled: false }; };
    const pending = inspectBundledAgain();
    await Promise.resolve();
    assert.equal(reads, 0, 'Batch settings are captured only after native readiness');
    finishStartup();
    assert.deepEqual(Array.from(await pending), []);
    assert.equal(reads, 1);
    bundledContext.settings = savedSettings;
    bundledContext.µb.isReadyPromise = Promise.resolve();
    bundledContext.inspectionTabs.set(1, {});
    assert.deepEqual(Array.from(await inspectBundledAgain()), [], 'Inspection tabs cannot start nested inspections');
    assert.equal(bundledUploads.length, 0);
    bundledContext.inspectionTabs.clear();
}
const firstBundled = (await inspectBundledAgain())[0];
assert.equal(firstBundled.verdict, 'exclude', JSON.stringify(firstBundled));
assert.equal(bundledUploads.length, 1);
assert.equal((await inspectBundledAgain())[0].cached, true);
assert.equal(bundledUploads.length, 1, 'Unchanged bundled exclusions must not upload repeatedly');
bundledFingerprint = 'updated-policy';
// Bundled source changes take effect in a new controller, not a live profile.
bundledContext = { ...bundledContext };
inspectBundled = vm.runInNewContext(bundledControllerCode, bundledContext);
await inspectBundledAgain();
assert.equal(bundledUploads.length, 2, 'Updated bundled lists must still publish corrections');
bundledContext.decisionCache.get = async () => {
    bundledContext.policyGeneration += 1;
    return undefined;
};
const cacheBeforeStale = bundledCache.size;
assert.equal((await inspectBundledAgain())[0].verdict, 'unresolved');
assert.equal(bundledUploads.length, 2, 'Stale cache lookups must not publish exclusions');
assert.equal(bundledCache.size, cacheBeforeStale, 'A stale batch must not suppress a future correction');
bundledContext.decisionCache.get = async () => undefined;
bundledContext.decisionCache.put = async () => { throw new Error('Storage unavailable'); };
assert.equal((await inspectBundledAgain())[0].verdict, 'exclude', 'Cache failures must not stop filtering');
bundledContext.getContributionEpoch = () => undefined;
bundledContext.decisionCache.getObservation = async () => undefined;
bundledContext.decisionCache.get = async () => { throw new Error('Non-contributors do not need this lookup'); };
assert.equal((await inspectBundledAgain())[0].verdict, 'exclude');
console.log('Passed: bundled exclusions contribute once per policy without losing corrections');
{
    const queued = [];
    bundledContext.listedPromotionalURLReasons = () => [];
    bundledContext.decisionCache.get = async () => undefined;
    bundledContext.normalizeShareableURL = () => undefined;
    let classifications = 0;
    bundledContext.sourceDecision = () => {
        classifications += 1;
        return { categories: [] };
    };
    bundledContext.enqueue = (sourceTabId, sourceWindowId, item, jobs, sharedLookup) => new Promise(resolve => {
        const job = { item, resolve, sourceTabId, sourceWindowId,
            sharedLookups: new Set(sharedLookup === undefined ? [] : [ sharedLookup ]) };
        queued.push(job);
        jobs.add(job);
    });
    const pending = inspectBundledAgain();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(queued.length, 1);
    assert.equal(classifications, 1, 'Queueing reuses the initial source classification');
    assert.deepEqual(Array.from(queued[0].item.sourceCategories), []);
    queued[0].resolve({ ...queued[0].item, verdict: 'unresolved', reasons: [ { kind: 'incomplete_load' } ] });
    const result = await pending;
    assert.equal(result[0].verdict, 'unresolved');
    assert.equal(result[0].reasons[0].kind, 'incomplete_load');
    assert.equal(await inspectBundled(1, [bundledItem], `bundled-batch-${bundledBatch}`), result);
    assert.equal(queued.length, 1, 'Returning to a completed search does not restart it');

    const tabLookups = [];
    bundledContext.browser.tabs.get = async id => {
        tabLookups.push(id);
        return { id, windowId: 23, url: 'https://www.google.com/search?q=current' };
    };
    quereeMessagingContext.inspectResults = inspectBundled;
    const sender = {
        tabId: 17, frameURL: 'https://www.google.com/search?q=sender', windowId: 99,
    };
    let messageResult;
    const request = {
        what: 'inspectResults', items: [ bundledItem ], batchId: 'sender-window-batch',
        tabId: 99, sourceTabId: 99, windowId: 99, sourceWindowId: 99,
        tabURL: 'https://spoof.example/', sourceURL: 'https://www.google.com/search?q=sender',
    };
    await quereeMessageListener(request, sender, result => { messageResult = result; });
    assert.equal(messageResult[0].reasons[0].kind, 'source_changed');
    assert.equal(queued.length, 1, 'A stale scan must not admit work for the new search');
    request.sourceURL = 'https://www.google.com/search?q=current';
    const inspection = quereeMessageListener(request, sender, result => { messageResult = result; });
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(tabLookups, [ sender.tabId, sender.tabId ]);
    assert.equal(queued.length, 2);
    assert.equal(queued[1].sourceTabId, sender.tabId);
    assert.equal(queued[1].sourceWindowId, 23, 'Inspection uses the source tab window, not a supplied window ID');
    assert.equal(bundledContext.sourceStates.get(sender.tabId).pageURL,
        request.sourceURL, 'The live tab must match the scan, not the port connection URL');
    queued[1].resolve({ ...queued[1].item, verdict: 'candidate' });
    await inspection;
    assert.equal(messageResult[0].id, bundledItem.id);
    assert.equal(messageResult[0].verdict, 'candidate');
}
console.log('Passed: actual message handler uses native tab/window identity and validates the scan URL');

{
    const f = resultPresentationFixture({ names: [ 'category-restart' ] });
    const controlsRead = [];
    const notifications = [];
    let storageChanged;
    const searchURL = 'https://www.google.com/search?q=birds';
    const context = {
        ...bundledContext,
        sourceAdmissions: new Map(), sourceStates: new Map(), sourceJobs: new Map(),
        maxSimultaneousInspections: 8,
        cancelSource() {},
        µb: { isReadyPromise: Promise.resolve(), hiddenSettings: {}, userSettings: {
            quereeEnabled: true, quereePersonalCategories: [],
            quereeExcludeAdvertisingSignals: true, quereeExcludeShoppingSignals: true,
            quereeIncludeCommercialCorporate: false,
        } },
        sourceDecision: (_url, controls) => {
            controlsRead.push(controls.commercial_corporate);
            return controls.commercial_corporate ? { categories: [ 'commercial_corporate' ] } : {
                categories: [ 'commercial_corporate' ], verdict: 'exclude',
                reasons: [ { kind: 'source_category', category: 'commercial_corporate' } ],
            };
        },
        decisionCache: { getObservation: async () => ({ verdict: 'candidate', shopping_signals: false }) },
        browser: {
            storage: { onChanged: { addListener: listener => { storageChanged = listener; } } },
            tabs: {
                get: async id => ({ id, windowId: 1, url: searchURL }),
                query: async () => [ { id: 1 } ],
                sendMessage: async (_id, message) => {
                    notifications.push(message);
                    f.onMessage(message);
                },
            },
        },
    };
    const { inspectResults: inspect, notifyEnabledChanged: notify } = vm.runInNewContext(
        controller.slice(controller.indexOf('function settings()'), controller.indexOf('async function sha256(')).replace(/^export /gm, '') +
        controller.slice(controller.indexOf('async function notifyEnabledChanged('), controller.indexOf('async function refreshProfile(')) +
        controller.slice(controller.indexOf('browser.storage.onChanged.addListener('), controller.indexOf('\nonBroadcast(message =>')) +
        controllerSection('export async function inspectResults(', 'export function isInspectionTab(')
            .replace(/^export /gm, '') + ';({ inspectResults, notifyEnabledChanged })', context);
    f.context.vAPI.messaging.send = (_channel, request) => inspect(1, request.items, request.batchId, searchURL);
    await notify(true);
    await f.scan();
    assert.equal(f.context.recorded.get(f.items[0].url).verdict, 'exclude');
    assert.equal(f.context.selectorReasons.has('#category-restart'), true);
    Object.assign(f.context, { paginationAuto: false, paginationTarget: 30, paginationNext: 'next-page', paginationSource: 'same-search' });
    context.µb.userSettings.quereeIncludeCommercialCorporate = true;
    storageChanged({ quereeIncludeCommercialCorporate: { oldValue: false, newValue: true } }, 'local');
    await new Promise(resolve => setImmediate(resolve));
    await f.context.stylesheetOperation;
    assert.equal(notifications.find(message => message.sourceControls?.commercial_corporate)?.what, 'quereeSettingsChanged');
    assert.deepEqual(controlsRead, [ false, true ], 'Restarted inspection rereads the actual controller source controls');
    assert.equal(f.context.recorded.get(f.items[0].url).verdict, 'candidate');
    assert.equal(f.styles.size, 0, 'A changed source control releases the old hide without reloading the page');
    assert.equal(f.context.paginationAuto, false, 'A source-control restart must not undo Stop loading');
    assert.equal(f.context.paginationTarget, 30);
    assert.equal(f.context.paginationNext, 'next-page');
    assert.equal(f.context.paginationSource, 'same-search');
}
console.log('Passed: actual source-control storage notifications restart classification without unpausing pagination');

const sourceCode = controller.slice(
    controller.indexOf('function sourceDecision('),
    controller.indexOf('function searchPageURL(')
);

const safetyExclusions = vm.runInNewContext(sourceCode + ';safetyExclusionReasons', {
    listedDomainReasons, adultDomainLists: adultLists,
    scamDomainLists: domainIndexData.categories.scam_domain,
});
const safetyPrepareCode = controllerSection('async function classifyItem(', 'export function isInspectionTab(');
for ( const [ url, kind ] of [
    [ 'https://goodilmp.click/article', 'scam' ],
    [ 'https://sub.goodilmp.click/article', 'scam' ],
    [ 'https://i.4cdn.org/article', 'adult_domain' ],
] ) {
    for ( const verdict of [ undefined, 'candidate', 'exclude' ] ) {
        const prepare = vm.runInNewContext(`(${safetyPrepareCode})`, {
            getContributionEpoch: () => undefined, safetyExclusionReasons: safetyExclusions,
            sharedCompatibility: {},
            malwareDecision: () => undefined, recheckMalwareResult: result => result,
            record: (item, verdict, reasons) => ({ ...item, verdict, reasons }),
            cacheFingerprint: 'policy-24',
            decisionCache: { getObservation: async () => verdict === undefined ? undefined : {
                verdict, reasons: [ { kind: 'commercial_store' } ], observed_at: new Date(1000).toISOString(),
            } },
            sourceDecision: () => assert.fail('Mandatory safety reached category/social handling'),
        });
        const prepared = await prepare({ url, sourceReasons: [ { kind: 'search_advertising' } ] });
        assert.equal(prepared.decision.verdict, 'exclude');
        assert.equal(prepared.decision.reasons[0].kind, kind,
            'Cached shopping/ad decisions cannot replace current mandatory safety');
        assert.equal(prepared.decision.cached, undefined);
        assert.equal(prepared.cacheDecision, true, 'Safety caches even with contribution disabled');
    }
}
console.log('Passed: fake stores and adult domains precede supplied reasons, categories and cached observations at startup');

let redirectMode;
let redirectDecision;
const redirectTabs = new Map();
const redirectTimers = new Map();
let nextRedirectTimer = 0;
const redirectHooks = vm.runInNewContext(
    controllerSection('function relayEngine(', 'async function inspectBatch(') +
    controller.slice(controller.indexOf('function rememberExclusion('), controller.indexOf('function malwareDecision(')) +
    recoveryHelpersCode +
    controller.slice(controller.indexOf('function scheduleCompletion('), controller.indexOf('function resetScroll(')) +
    controller.slice(controller.indexOf('function record('), controller.indexOf('function cachedRecord(')) +
    controller.slice(controller.indexOf('export function filterInspectionRequest('),
        controller.indexOf('function cancelJobs(')).replace(/^export /gm, '') +
    ';({ filterInspectionRequest, filterInspectionHeaders, scheduleCompletion, inspectionRequestFinished })', {
        inspectionTabs: redirectTabs, inspectionPopups: new Set(), sessionMalwareDecision: () => undefined,
        Date, URL, braveRelayURL, isGoogleRelay, communityDomainFromHostname, firefoxRestrictedHosts, withoutTextDirective,
        matchPersonalCategory, personalDisplayRecord, needsCharacteristicChecks, trackInspectionRedirect() {},
        settings: () => ({ personalCategories: [] }), inspectionPollInterval: 3000,
        matchMalwareRequest: () => ({ result: 0 }),
        matchMalwareHeaders: () => ({ result: 0 }),
        matchTrackingRequest: () => ({ result: 0 }),
        setTimeout: callback => { redirectTimers.set(++nextRedirectTimer, callback); return nextRedirectTimer; },
        clearTimeout: id => redirectTimers.delete(id),
        completed: () => { redirectDecision = 'completed'; },
        safetyExclusionReasons: () => [],
        resetScroll: () => {},
        now: () => new Date().toISOString(),
        profile: undefined,
        deterministicProfile: { adult_lists: [ {
            name: 'hagezi_nsfw', sha256: 'a'.repeat(64),
        } ] },
        sharedCompatibility: { adult_domain: `sha256:${'b'.repeat(64)}` },
        sourceDecision: () => undefined,
        listedPromotionalURLReasons: () => [],
        policyCommand: () => ({
            result: redirectMode === 'request-ad' || redirectMode === 'native-urlskip-block' ? 1 : 0,
            redirectURL: redirectMode.startsWith('native-urlskip')
                ? 'https://personal.example/cleaned' : undefined,
        }),
        contextDetails: () => ({}),
        advertisingReason: (fctxt, _match, url = fctxt.url) => ({ kind: 'advertising', request_url: url }),
        trackingReason: (fctxt, _match, url = fctxt.url) => ({ kind: 'cross_site_tracking', request_url: url }),
        isLANAddress: () => false,
        finish: (_job, decision) => { redirectDecision = decision; },
    }
);
const redirectSource = 'https://shortcut.example/article';


{
    redirectMode = 'socket';
    const job = {
        id: 1, url: redirectSource, observedURL: redirectSource,
        documentURLs: new Set([ redirectSource ]),
        requests: new Set(), requestHosts: new Set(), navigationId: 1,
        loaded: true, finished: false, sourceCategories: [],
    };
    redirectTabs.set(1, job);
    const request = { tabId: 1, url: 'wss://personal.example/live', type: 'websocket', isRootDocument: () => false };
    redirectHooks.scheduleCompletion(job);
    const timer = job.settleTimer;
    assert.equal(redirectHooks.filterInspectionRequest(request, { requestId: 'socket' }), undefined);
    assert.equal(job.requestHosts.has('personal.example'), true);
    redirectHooks.inspectionRequestFinished({ tabId: 1, requestId: 'socket', type: 'websocket', statusCode: 101 });
    assert.equal(job.requests.size, 0);
    assert.equal(redirectTimers.has(timer), true, 'A late socket preserves the document completion timer');
    const complete = redirectTimers.get(timer);
    redirectTimers.delete(timer);
    complete();
    assert.equal(redirectDecision, 'completed');
    redirectHooks.scheduleCompletion(job);
    const pendingTimer = job.settleTimer;
    redirectHooks.filterInspectionRequest({ ...request, type: 'xmlhttprequest' }, { requestId: 'fetch' });
    assert.equal(redirectTimers.has(pendingTimer), true, 'Background requests leave the inspection clock running');
    assert.equal(job.requests.has('fetch'), true);
    redirectHooks.inspectionRequestFinished({ tabId: 1, requestId: 'fetch', type: 'xmlhttprequest', statusCode: 200 });
    assert.equal(job.settleTimer, pendingTimer, 'Finishing a background request does not postpone inspection');
    redirectMode = 'request-ad';
    redirectDecision = undefined;
    assert.equal(redirectHooks.filterInspectionRequest(request, { requestId: 'ad-socket' }).cancel, true);
    assert.equal(redirectDecision.verdict, 'exclude', 'WebSocket advertising is still checked');
}
console.log('Passed: late WebSockets preserve completion and advertising remains checked on inspected pages');



{
    const scripts = new Map([ 'inspection-dom', 'vendor/commerce-signals', 'commerce-probe' ].map(name => [
        `/js/queree/${name}.js`, readFileSync(`${root}/src/js/queree/${name}.js`, 'utf8'),
    ]));
    function actualCommerceFixture() {
        const h = recoveryFixture('https://personal.example/article');
        Object.assign(h.job, { contentReadyAt: undefined, rootHeaders: {}, setCookies: [], xRobotsTags: [],
            captureDocument: true });
        h.job.requestHosts.add('personal.example');
        h.state.record = vm.runInNewContext(controller.slice(controller.indexOf('function record('),
            controller.indexOf('function exclusionRecord(')) + ';record', {
            deterministicProfile: {}, now: () => '2026-11-13T00:00:00.000Z',
        });
        const page = { offer: false, purchase: false, affiliate: false, fail: false, calls: 0 };
        const document = {
            defaultView: { frameElement: null },
            documentElement: { outerHTML: '<html><body>Fictional article</body></html>',
                checkVisibility: () => true },
            querySelectorAll(selector) {
                if ( selector === 'script[type="application/ld+json"]' && page.offer ) {
                    return [ { ownerDocument: document, textContent: JSON.stringify({
                        '@type': 'Product', offers: { '@type': 'Offer', price: 12 },
                    }) } ];
                }
                if ( selector.includes('[name="add-to-cart"]') && page.purchase ) {
                    return [ { ownerDocument: document, checkVisibility: () => true } ];
                }
                if ( selector === 'a[href],area[href]' && page.affiliate ) {
                    return [ { ownerDocument: document, href: 'https://affiliate.godaddy.com/one',
                        checkVisibility: () => true } ];
                }
                return [];
            },
        };
        document.documentElement.ownerDocument = document;
        const context = vm.createContext({ document, URL, wrappedJSObject: {},
            location: { get href() { return h.state.tab.url; }, origin: new URL(h.job.url).origin } });
        const observe = vm.runInNewContext(controller.slice(controller.indexOf('async function commerceDecision('),
            controller.indexOf('async function completed(')) + ';commerceDecision', {
            commerceConfidence: 50, commerceFingerprints, detect, listedAffiliateLinkReasons,
            listedSourceDomainReasons, shoppingDomainLists: domainIndexData.categories.shopping_domain,
            browser: { tabs: { executeScript: async (_tab, { file }) => {
                if ( file.endsWith('commerce-probe.js') ) {
                    page.calls++;
                    if ( page.fail ) { throw new Error('Synthetic injection failure'); }
                }
                return [ vm.runInContext(scripts.get(file), context) ];
            } } },
        });
        h.state.commerce = observe;
        return { ...h, page };
    }
    {
        const h = actualCommerceFixture();
        h.state.settings = { excludeAdvertisingSignals: true };
        h.page.affiliate = true;
        const observe = h.state.commerce;
        let release;
        let calls = 0;
        h.state.commerce = (...args) => ++calls === 1
            ? new Promise(resolve => { release = () => resolve(observe(...args)); }) : observe(...args);
        const pending = h.hooks.completed(h.job, h.job.navigationId);
        while ( release === undefined ) { await Promise.resolve(); }
        h.state.sectionIDs.add('intro');
        h.state.tab.url = `${h.job.url}#intro`;
        h.state.readiness = () => [ { url: h.state.tab.url, complete: true, content: true } ];
        await h.handlers.updated(1, { url: h.state.tab.url });
        await h.clock.advance(0);
        assert.equal(h.results.length, 1, 'A section retries an interrupted early probe without waiting 20 seconds');
        assert.equal(h.results[0].reasons[0].kind, 'affiliate_tracked_link');
        assert.equal(h.results[0].final_url, h.state.tab.url);
        release();
        await pending;
        assert.equal(h.results.length, 1, 'The old probe cannot publish a second result');
    }
    for ( const failure of [ false, true ] ) {
        const h = actualCommerceFixture();
        h.page.fail = failure;
        h.state.readiness = () => [ { url: h.state.tab.url, complete: true, content: true } ];
        await h.hooks.completed(h.job, h.job.navigationId);
        for ( const id of [ 'intro', 'pricing' ] ) {
            h.state.sectionIDs.add(id);
            h.state.tab.url = `${h.job.url}#${id}`;
            await h.handlers.updated(1, { url: h.state.tab.url });
            await h.clock.advance(0);
        }
        assert.equal(h.page.calls, 1, 'A completed early probe, including an error, remains one-shot across sections');
        h.page.fail = false;
        h.page.affiliate = true;
        await h.clock.advance(20000);
        assert.equal(h.page.calls, 2, 'The final probe still sees later evidence');
        assert.equal(h.results[0].reasons[0].kind, 'affiliate_tracked_link');
    }
    for ( const [ early, positive ] of [ [ true, false ], [ true, true ], [ false, false ] ] ) {
        const h = actualCommerceFixture();
        h.state.settings = { excludeAdvertisingSignals: early, excludeCrossSiteTracking: false,
            excludeShoppingSignals: true };
        h.page.affiliate = early;
        h.page.offer = positive;
        await h.hooks.completed(h.job, h.job.navigationId);
        if ( early === false ) {
            h.page.affiliate = true;
            await h.clock.advance(20000);
        }
        const decision = h.results[0];
        assert.equal(decision.verdict, 'exclude');
        assert.equal(decision.checks_complete, !early);
        assert.equal(decision.shopping_signals, positive ? true : early ? undefined : false,
            'Incomplete negative shopping is unknown, not false');
        const payload = contributionObservation(decision, {}).decision;
        assert.equal(payload.shopping_signals, decision.shopping_signals);
        if ( early && !positive ) {
            assert.equal(decision.shopping_evidence, undefined);
            assert.equal(payload.shopping_evidence, undefined,
                'Partial-negative evidence cannot let the receiver reconstruct shopping=false');
        } else {
            assert.equal(payload.shopping_evidence.product_offer, positive);
        }
        const storage = {};
        const cache = createDecisionCache({
            get: async () => storage, set: async entries => Object.assign(storage, entries),
            remove: async keys => { for ( const key of keys ) { delete storage[key]; } },
            keys: async () => Object.keys(storage),
        }, { now: () => Date.parse(decision.observed_at) });
        const fingerprint = 'a'.repeat(64);
        await cache.put([ decision ], fingerprint);
        const cached = await cache.getObservation(h.job.url, fingerprint);
        assert.equal(cached.shopping_signals, decision.shopping_signals);
        assert.equal(needsCharacteristicChecks(cached, {
            excludeAdvertisingSignals: false, excludeCrossSiteTracking: false, excludeShoppingSignals: true,
        }), early && !positive, 'Switching off Advertising must recheck unknown shopping, but reuse true or complete false');
    }
    for ( const [ finding, settings, early ] of [
        [ 'affiliate', {}, true ],
        [ 'store', {}, true ],
        [ 'offer', {}, false ],
        [ 'affiliate', { excludeAdvertisingSignals: false, excludeCrossSiteTracking: true }, false ],
        [ 'store', { excludeShoppingSignals: false, excludeAdvertisingSignals: true }, false ],
        [ 'affiliate', { personalCategories: [ { name: 'Allowed', enabled: true,
            entries: [ 'personal.example/*' ] } ] }, true ],
        [ 'affiliate', { excludeAdvertisingSignals: false, excludeCrossSiteTracking: false,
            excludeShoppingSignals: false }, true ],
    ] ) {
        const h = actualCommerceFixture();
        h.state.settings = { excludeAdvertisingSignals: true, excludeCrossSiteTracking: true,
            excludeShoppingSignals: true, ...settings };
        h.page.affiliate = finding === 'affiliate';
        h.page.offer = finding === 'store' || finding === 'offer';
        h.page.purchase = finding === 'store';
        await h.hooks.completed(h.job, 1);
        assert.equal(h.page.calls, 1, finding);
        assert.equal(h.results.length, early ? 1 : 0, `${finding}: ${JSON.stringify(settings)}`);
        if ( early ) {
            assert.equal(h.results[0].verdict, 'exclude');
            assert.equal(h.results[0].checks_complete, false);
            assert.equal(h.results[0].reasons[0].kind,
                finding === 'affiliate' ? 'affiliate_tracked_link' : 'commercial_store');
            continue;
        }
        await h.clock.advance(19999);
        assert.equal(h.results.length, 0, 'Nondecisive early evidence cannot waive observation');
        await h.clock.advance(1);
        assert.equal(h.page.calls, 2, 'The actual collector runs again at the deadline');
        assert.equal(h.results[0].checks_complete, true);
        assert.equal(h.results[0].verdict, finding === 'offer' ? 'candidate' : 'exclude');
        if ( finding === 'offer' ) {
            assert.equal(h.results[0].shopping_signals, true);
            assert.ok(h.results[0].document, 'Shopping alone remains eligible for document capture');
        }
    }
    for ( const failure of [ false, true ] ) {
        const h = actualCommerceFixture();
        h.page.fail = failure;
        await h.hooks.completed(h.job, 1);
        assert.equal(h.results.length, 0);
        h.page.fail = false;
        h.page.affiliate = true;
        await h.clock.advance(20000);
        assert.equal(h.page.calls, 2);
        assert.equal(h.results[0].reasons[0].kind, 'affiliate_tracked_link',
            'A negative or failed early probe cannot suppress later evidence');
    }
    {
        const h = actualCommerceFixture();
        h.state.settings = { excludeAdvertisingSignals: true, excludeCrossSiteTracking: false,
            excludeShoppingSignals: true };
        h.state.tracking = true;
        h.hooks.filterInspectionRequest(h.request(), { requestId: 'tracker' });
        assert.equal(h.results.length, 0, 'A waived tracker still needs display checks');
        h.page.offer = true;
        await h.hooks.completed(h.job, 1);
        assert.equal(h.results[0].reasons[0].kind, 'cross_site_tracking');
        assert.equal(h.results[0].shopping_signals, true,
            'Shopping settles display when a prior tracker already excludes the index');
    }
    {
        const h = actualCommerceFixture();
        h.page.offer = true;
        await h.hooks.completed(h.job, 1);
        h.page.offer = false;
        await h.clock.advance(20000);
        assert.equal(h.results[0].verdict, 'candidate');
        assert.equal(h.results[0].shopping_signals, true);
        assert.equal(h.results[0].shopping_evidence.product_offer, true,
            'A later negative must not erase early shopping evidence');
        assert.ok(h.results[0].document);
    }
    for ( const interruption of [ 'route', 'recovery' ] ) {
        const h = actualCommerceFixture();
        let resolve;
        h.state.commerce = () => new Promise(done => { resolve = done; });
        const pending = h.hooks.completed(h.job, 1);
        while ( resolve === undefined ) { await Promise.resolve(); }
        if ( interruption === 'route' ) {
            await h.handlers.history({ tabId: 1, frameId: 0, url: `${h.job.url}#next` });
        } else {
            h.job.recovery = { reason: { kind: 'challenge_page' } };
        }
        resolve({ kind: 'shopping_signals', shopping_signals: true,
            shopping_evidence: { product_offer: true, purchase: true, software: false },
            reasons: [ { kind: 'commercial_store' } ] });
        await pending;
        assert.equal(h.results.length, 0, `A stale early probe cannot finish after ${interruption}`);
        assert.equal(h.job.shoppingSignals, undefined);
    }
    for ( const kind of [ 'advertising', 'tracking' ] ) {
        const h = actualCommerceFixture();
        h.page.offer = true;
        await h.hooks.completed(h.job, 1);
        h.state[kind] = true;
        h.hooks.filterInspectionRequest(h.request(), { requestId: 'late' });
        assert.equal(h.results[0].reasons[0].kind,
            kind === 'tracking' ? 'cross_site_tracking' : 'advertising');
        assert.equal(h.results[0].shopping_signals, true, 'Early shopping evidence is retained');
    }
    {
        const h = actualCommerceFixture();
        h.page.affiliate = true;
        h.state.settings = { excludeAdvertisingSignals: false, excludeCrossSiteTracking: true,
            excludeShoppingSignals: false };
        await h.hooks.completed(h.job, 1);
        h.page.affiliate = false;
        await h.clock.advance(20000);
        assert.equal(h.results[0].reasons[0].kind, 'affiliate_tracked_link',
            'A later negative must not erase an observed index exclusion');
    }
    {
        const h = actualCommerceFixture();
        h.state.settings = { excludeAdvertisingSignals: false, excludeCrossSiteTracking: true,
            excludeShoppingSignals: false };
        h.page.affiliate = true;
        h.page.offer = true;
        await h.hooks.completed(h.job, 1);
        const requestReason = { kind: 'advertising', request_type: 'script' };
        h.job.exclusionReasons.push(requestReason);
        await h.handlers.history({ tabId: 1, frameId: 0, url: `${h.job.url}#next` });
        assert.deepEqual(Array.from(h.job.exclusionReasons), [ requestReason ],
            'A route change discards commerce findings but keeps request evidence');
        assert.equal(h.job.shoppingSignals, undefined);
        assert.equal(h.job.shoppingEvidence, undefined);
        assert.equal(h.job.earlyCommerce, false, 'The new route gets its own early probe');
    }
    console.log('Passed: early and final commerce use the real DOM probe and detector with display, index and late-evidence checks');
}



for ( const blocked of [ false, true ] ) {
    redirectMode = blocked ? 'native-urlskip-block' : 'native-urlskip';
    redirectDecision = undefined;
    redirectTabs.set(1, {
        id: 1, url: redirectSource, requests: new Set(), requestHosts: new Set(),
        navigationId: 0,
    });
    const result = redirectHooks.filterInspectionRequest({
        tabId: 1, type: 'main_frame', url: redirectSource,
        isRootDocument: () => true,
    }, { requestId: 'native-root' });
    if ( blocked ) {
        assert.equal(result.cancel, true);
        assert.equal(result.redirectUrl, undefined, 'Cancellation wins over URL cleaning');
    } else {
        assert.equal(result.redirectUrl, 'https://personal.example/cleaned');
        assert.equal(redirectDecision, undefined);
    }
}
console.log('Passed: cancellation wins over native root redirects');

{
    const script = readFileSync(root + '/src/js/queree/search-links.js', 'utf8');
    const registration = manifest.content_scripts.find(entry =>
        entry.js.includes('/js/queree/search-links.js')
    );
    assert.equal(registration.all_frames, false);
    function searchLinksPage(url, inIncognitoContext = false) {
        const body = resultElement('body');
        const cleanup = [];
        const window = new EventTarget();
        const document = {
            body,
            getElementById: id => body.querySelector(`#${id}`),
            createElement(tag) {
                const node = resultElement(tag);
                node.style = {};
                node.events = {};
                node.addEventListener = (type, callback) => { node.events[type] = callback; };
                return node;
            },
        };
        const context = vm.createContext({
            document, window, location: new URL(url), URL, URLSearchParams, browser: { extension: { inIncognitoContext } },
            vAPI: { shutdown: { add: callback => cleanup.push(callback) } },
        });
        const inject = () => vm.runInContext(script, context);
        inject();
        return { body, context, cleanup, inject };
    }
    assert.equal(searchLinksPage('https://www.bing.com/search?q=cats', true).body.children.length, 0);
    const query = 'cats & dogs + 50%';
    {
        const url = new URL('https://www.google.com/search');
        url.searchParams.set('q', query);
        const f = searchLinksPage(url.href);
        const box = f.body.children[0];
        const links = box.querySelectorAll('a');
        for ( const link of links ) {
            const target = new URL(link.href);
            const params = link.textContent === 'Quer.ee'
                ? new URLSearchParams(target.hash.slice(1)) : target.searchParams;
            assert.equal(params.get(link.textContent === 'Yandex' ? 'text' : 'q'), query);
            assert.equal(target.searchParams.has('q'), link.textContent !== 'Quer.ee' && link.textContent !== 'Yandex');
        }
        const nextQuery = 'new query after page update';
        f.context.location.searchParams.set('q', nextQuery);
        box.events.click();
        const bing = links.find(link => link.textContent === 'Bing');
        assert.equal(new URL(bing.href).searchParams.get('q'), nextQuery);
        f.inject();
        assert.equal(f.body.children.length, 1, 'Reinjection replaces the old strip');
        f.cleanup[0]();
        assert.equal(f.body.children.length, 1, 'Old cleanup cannot remove the replacement');
        f.cleanup[1]();
        assert.equal(f.body.children.length, 0);
    }
    for ( const url of [ 'https://example.com/?q=test', 'https://quer.ee/support/',
        'https://www.google.evil.example/search?q=test' ] ) {
        assert.equal(searchLinksPage(url).body.children.length, 0, url);
    }
    const search = new URL('https://www.google.com.pe/search');
    search.searchParams.set('q', query);
    for ( const continuation of [ search.href, 'https://example.com/search?q=not-the-query' ] ) {
        const challenge = new URL('/sorry/index?q=verification-token', search);
        challenge.searchParams.set('continue', continuation);
        const bing = searchLinksPage(challenge.href).body.querySelectorAll('a').find(link => link.textContent === 'Bing');
        assert.equal(new URL(bing.href).searchParams.get('q'), continuation === search.href ? query : null);
    }
    console.log('Passed: search links preserve queries and reinjection without appearing on unrelated or private pages');
}
