import { domainFromHostname, hostnameFromNetworkURL, hostnameFromURI, originFromURI } from '../../src/js/uri-utils.js';
import { FilteringContext } from '../../src/js/filtering-context.js';
import assert from 'node:assert/strict';
import { communityDomainFromHostname } from '../../src/js/queree/community-domains.js';
import { domainToASCII } from 'node:url';
import { braveRelayURL, isGoogleRelay, needsCharacteristicChecks, withoutTextDirective } from '../../src/js/queree/decision-cache.js';
import { matchPersonalCategory, personalDisplayRecord } from '../../src/js/queree/personal-categories.js';
import publicSuffixList from '../../src/lib/publicsuffixlist/publicsuffixlist.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const section = (source, start, end) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from !== -1 && to > from, start);
    return source.slice(from, to);
};
const common = read('platform/common/vapi-background.js');
const firefox = read('platform/firefox/vapi-background-ext.js');
const background = read('src/js/background.js');
const traffic = read('src/js/traffic.js');
const controller = read('src/js/queree/controller.js');
publicSuffixList.parse('example\ntest\n', domainToASCII);

const pageURL = 'https://publisher.example/article?keep=1';
const aliasHost = 'ads.vendor.test';
const ip = '192.0.2.6';
const dnsRecord = cname => ({
    addresses: [ ip ],
    ...(cname ? { canonicalName: aliasHost } : {}),
});
const request = (type = 'main_frame') => ({
    tabId: 1, requestId: 'request', method: 'GET', type,
    url: type === 'main_frame' ? pageURL : 'https://metrics.publisher.example/asset?q=1',
    frameId: type === 'sub_frame' ? 2 : 0,
    parentFrameId: type === 'sub_frame' ? 0 : -1,
    ...(type === 'main_frame' ? {} : { documentUrl: pageURL }),
});

function harness(options = {}) {
    const job = {
        finished: false, navigationId: 0, destinationURL: pageURL,
        documentURLs: new Set([ pageURL ]), sourceCategories: [],
        requests: new Set(), requestHosts: new Set(),
    };
    const inspectionTabs = new Map([[ 1, job ]]);
    const state = {
        matches: [], malwareMatches: [], ordinary: [], resolutions: [], finishes: [],
    };
    const tabContexts = new Map();
    const tabContext = tabId => {
        if ( tabContexts.has(tabId) === false ) {
            tabContexts.set(tabId, {
                tabId, origin: originFromURI(pageURL), rawURL: pageURL,
                rootHostname: hostnameFromURI(pageURL),
                rootDomain: domainFromHostname(hostnameFromURI(pageURL)),
            });
        }
        return tabContexts.get(tabId);
    };
    const ordinary = (kind, context) => {
        assert.equal(inspectionTabs.has(context.tabId), false, 'Inspection reached ordinary uBO');
        state.ordinary.push([ kind, context.url ]);
    };
    const pageStore = {
        filterRequest(context) {
            ordinary('filter', context);
            return 0;
        },
        journalAddRequest(context, result) { ordinary(`journal:${result}`, context); },
        setFrameURL(details) { ordinary('frame', details); },
    };
    const ub = {
        normalizeTabURL: (_id, url) => url,
        tabContextManager: {
            mustLookup: tabContext,
            push(tabId, url) {
                tabContexts.set(tabId, {
                    tabId, rawURL: url, origin: originFromURI(url),
                    rootHostname: hostnameFromURI(url),
                    rootDomain: domainFromHostname(hostnameFromURI(url)),
                });
            },
        },
        pageStoreFromTabId: () => pageStore,
    };
    let listener;
    let now = 0;
    const api = { setDefaultIcon() {}, getURL: path => `moz-extension://test${path}` };
    const hooks = runInNewContext([
        section(common, 'vAPI.Net = class {', 'vAPI.scriptletsInjector ='),
        firefox.slice(firefox.indexOf('const dnsAPI =')),
        section(background, 'µBlock.FilteringContext =', 'self.µBlock ='),
        section(controller, 'const firefoxRestrictedHosts =', 'async function prepareProfile('),
        section(controller, 'function contextDetails(', 'export function filterInspectionHeaders('),
        section(controller, 'function relayEngine(', 'async function inspectBatch('),
        section(controller, 'function resetDestination(', 'function cancelJobs('),
        section(traffic, 'function onBeforeRequest(', 'function onBeforeRootFrameRequest('),
        'const net = new vAPI.Net();',
        'net.setSuspendableListener(onBeforeRequest);',
        '({ net });',
    ].join('\n').replace(/^export /gm, ''), {
        FilteringContext, URL, Promise, braveRelayURL, isGoogleRelay, domainFromHostname, hostnameFromURI,
        sessionMalware: new Map(), normalizeShareableURL: url => url,
        needsCharacteristicChecks, matchPersonalCategory, personalDisplayRecord, withoutTextDirective,
        settings: () => ({ personalCategories: [] }),
        hostnameFromNetworkURL, originFromURI, communityDomainFromHostname,
        Date: class extends Date { static now() { return ++now; } },
        vAPI: api, µBlock: ub, µb: ub, inspectionTabs, inspectionPopups: new Set(),
        browser: {
            dns: { resolve(hostname) {
                state.resolutions.push(hostname);
                return options.resolveDNS ? options.resolveDNS() : Promise.resolve(options.record || {});
            } },
            webRequest: {
                ResourceType: { main_frame: 'main_frame', script: 'script', sub_frame: 'sub_frame' },
                onBeforeRequest: { addListener(callback) { listener = callback; } },
            },
        },
        isInspectionTab: id => inspectionTabs.has(id),
        matchTrackingRequest: () => ({ result: 0 }),
        matchMalwareRequest(details) {
            state.malwareMatches.push(details);
            return options.malwareMatch ? options.malwareMatch(details, job) : { result: 0 };
        },
        policyCommand({ details }) {
            state.matches.push(details);
            return options.match ? options.match(details, job) : { result: 0 };
        },
        profileId: 'test-profile', safetyExclusionReasons: () => [],
        sourceDecision: () => undefined, trackInspectionRedirect() {},
        listedPromotionalURLReasons() { return []; },
        clearRecovery() {}, resetScroll() {}, clearTimeout() {},
        scheduleCompletion() {},
        record: (_job, verdict, reasons) => ({ verdict, reasons }),
        exclusionRecord: (_job, reasons) => ({ verdict: 'exclude', reasons: [ ...(_job.exclusionReasons || []), ...reasons ] }),
        finish(target, result) { target.finished = true; state.finishes.push(result); },
        logger: { enabled: false },
        patchLocalRedirectURL: url => url.startsWith('/') ? api.getURL(url) : url,
        onBeforeRootFrameRequest(context) { ordinary('root', context); return { cancel: false }; },
        onBeforeBehindTheSceneRequest(context) { ordinary('background', context); return { cancel: false }; },
    });
    return {
        ...hooks, job, state, inspectionTabs,
        dispatch: details => listener(details),
        cache(details, record) { hooks.net.dnsToCache(hostnameFromNetworkURL(details.url), record, details); },
    };
}

// Advertising exceptions cannot waive malware checks on resolved CNAME/IP data.
for ( const cached of [ false, true ] ) {
    const excepted = harness({ record: dnsRecord(true), match: () => ({ result: 2 }) });
    const details = request('script');
    if ( cached ) { excepted.cache(details, dnsRecord(true)); }
    assert.equal(await excepted.dispatch(details), undefined,
        'Safe advertising exceptions allow native DNS replay instead of an early explicit return');
    assert.equal(excepted.state.malwareMatches.at(-1).url, `https://${aliasHost}/asset?q=1`);
    assert.equal(excepted.state.malwareMatches.at(-1).ipaddress, ip);
    assert.equal(excepted.state.resolutions.length, cached ? 0 : 1);
    assert.equal(excepted.state.finishes.length, 0, 'A safe excepted resource must not exclude its page');
    assert.deepEqual(excepted.state.ordinary, [], 'Safe explicit allows never fall through to ordinary uBO');
}
for ( const cname of [ false, true ] ) {
    for ( const cached of [ false, true ] ) {
        for ( const type of [ 'main_frame', 'script', 'sub_frame' ] ) {
            const h = harness({
                record: dnsRecord(cname),
                match: () => ({ result: 2 }),
                malwareMatch: details => ({
                    result: Number(cname ? details.url.includes(aliasHost) : details.ipaddress === ip),
                    raw: 'synthetic-malware-dns-rule',
                }),
            });
            const details = request(type);
            if ( cached ) { h.cache(details, dnsRecord(cname)); }
            assert.equal((await h.dispatch(details)).cancel, true,
                `Malware ${cname ? 'CNAME' : 'IP'} survives advertising exception; ${type}, cached=${cached}`);
            assert.equal(h.state.finishes.length, 1);
            assert.equal(h.state.finishes[0].verdict, 'exclude');
            assert.equal(h.state.finishes[0].reasons[0].kind, 'malware');
            assert.equal(h.state.finishes[0].reasons[0].rule, 'synthetic-malware-dns-rule');
            assert.deepEqual(h.state.ordinary, []);
        }
    }
}

// A reused private tab can inspect the very same URL under a different job.
for ( const malware of [ false, true ] ) {
    for ( const cname of [ false, true ] ) {
        for ( const type of [ 'script', 'sub_frame' ] ) {
            let resolveDNS;
            const pendingDNS = new Promise(resolve => { resolveDNS = resolve; });
            const h = harness({
                resolveDNS: () => pendingDNS,
                [malware ? 'malwareMatch' : 'match']: details => ({
                    result: Number(cname ? details.url.includes(aliasHost) : details.ipaddress === ip),
                    raw: 'previous-job-dns-evidence',
                }),
            });
            const pending = h.dispatch(request(type));
            const replacement = {
                ...h.job, navigationId: 0, rootRequestId: undefined,
                documentId: undefined, committedNavigationId: undefined,
                requests: new Set(), requestHosts: new Set(),
            };
            h.inspectionTabs.set(1, replacement);
            const before = [ h.state.matches.length, h.state.malwareMatches.length ];
            resolveDNS(dnsRecord(cname));
            assert.equal(await pending, undefined, 'An old DNS replay belongs to neither the new job nor ordinary uBO');
            assert.deepEqual([ h.state.matches.length, h.state.malwareMatches.length ], before);
            assert.deepEqual(h.state.finishes, []);
            assert.deepEqual(h.state.ordinary, []);
            assert.equal(replacement.requests.size, 0);
            assert.equal(replacement.requestHosts.size, 0);
            assert.equal(replacement.finished, false);
        }
    }
}

{
    const h = harness({ record: dnsRecord(true) });
    h.net.dnsResolveEnabled = false;
    h.net.cnameUncloakEnabled = false;
    await h.dispatch(request());
    assert.equal(h.net.dnsDict.size, 0, 'Inspection DNS never fills the ordinary ring');
    assert.equal(h.net.inspectionDNS.size, 1);
    h.inspectionTabs.clear();
    const ordinary = request('script');
    await h.dispatch(ordinary);
    assert.equal(ordinary.ip, undefined, 'Inspection IP evidence cannot enable ordinary IP rules');
    assert.equal(ordinary.aliasURL, undefined, 'Inspection aliases cannot enable ordinary CNAME rules');
    assert.equal(h.state.resolutions.length, 1, 'Disabled ordinary DNS remains disabled after inspection');
}
console.log('Passed: native DNS replay isolates caches and rejects same-URL stale evidence');
