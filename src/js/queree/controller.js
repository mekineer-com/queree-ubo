/*******************************************************************************

    Quer.ee inspection controller
    Copyright (C) 2026-present Marcos

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

*/

/* globals browser */

import {
    beginInspectionHistory,
    discardInspectionHistory,
    finishInspectionHistory,
    observeHistoryCommit,
    setInspectionHistoryEnabled,
    trackInspectionRedirect,
} from './inspection-history.js';
import {
    createDecisionCache,
    decisionPolicyFingerprint,
    sharedDecisionCompatibility,
    withoutTextDirective,
} from './decision-cache.js';
import {
    createInspectionCookieStore,
    removeInspectionCookieStore,
} from './inspection-context.js';
import {
    domainIndexData,
    listedDomainReasons,
    listedSourceDomainReasons,
    loadDomainIndex,
} from './domain-index.js';
import { eligibilityExceptions, initializeAdProfileAssets, requiredLists } from './ad-profile.js';
import { enqueueObservations, getContributionEpoch, lookupSharedExclusions } from './contribution.js';
import { listedPromotionalURLReasons, urlPatternMatcher } from './website-lists.js';
import {
    markInspectionTab,
    startInspectionTabRecovery,
} from './inspection-tab-recovery.js';
import {
    restrictedSourceNamespaceFromHostname,
    restrictedSourceNamespaces,
} from './restricted-namespaces.js';
import { approvedPlatformFromHostname } from './platforms.js';
import assets from '../assets.js';
import cacheStorage from '../cachestorage.js';
import commerceFingerprints from './vendor/commerce-fingerprints.js';
import { detect } from './vendor/opentechalyzer/detect/engine.js';
import { domainFromHostname } from '../uri-utils.js';
import { isLANAddress } from '../static-net-filtering.js';
import { normalizeShareableURL } from './contribution-core.js';
import { onBroadcast } from '../broadcast.js';
import { promotionSources } from './vendor/website-lists.js';
import publicSuffixList from '../../lib/publicsuffixlist/publicsuffixlist.js';
import µb from '../background.js';

const profileId = 'queree-ads';
const settleDelay = 3000;
const scrollInterval = 750;
const scrollLimit = 20;
const observationPeriod = 20000;
const inspectionTimeout = 90000;
const failureGrace = 10000;
const batchTimeoutSlack = 10000;
const resourceCleanupTimeout = 5000;
const maxSimultaneousInspections = 8;
const maxAwaySearches = 2;
const commerceConfidence = 50;
const affiliateReferralThreshold = 3;
const challengeTitle = /(?:just a moment|attention required|verify you are human|prove your humanity)/i;
const challengeURL = /[?&](?:captcha|challenge)=/i;
const browserPolicyErrors = new Set([
    'NS_ERROR_TRACKING_URI',
    'NS_ERROR_FINGERPRINTING_URI',
    'NS_ERROR_CRYPTOMINING_URI',
    'NS_ERROR_SOCIALTRACKING_URI',
    'NS_ERROR_EMAILTRACKING_URI',
]);
const commercialDomainLists = domainIndexData.categories.commercial_domain;
const adultDomainLists = domainIndexData.categories.adult_domain;
const affiliateReferralLists = domainIndexData.categories.affiliate_referral;
const corporateDomainLists = domainIndexData.categories.commercial_corporate;
const institutionalDomainLists = domainIndexData.categories.professional_publication;
const publicInterestDomainLists = domainIndexData.categories.public_interest_organization;
const deterministicProfile = {
    domain_index: {
        sha256: domainIndexData.sha256,
        byte_length: domainIndexData.byte_length,
    },
    engine: 'opentechalyzer:a3d30e479c91c06732ef88867d69b7feef8f3f35',
    fingerprints: 'webappanalyzer:d91f7e510e93457041bea874e8a9ffb011e3e4fe',
    affiliate_referral_lists: affiliateReferralLists.map(item => ({
        name: item.name,
        sha256: item.sha256,
        retrieved_at: item.retrieved_at,
        excluded_sources: item.excluded_sources,
    })),
    domain_lists: commercialDomainLists.map(item => ({
        name: item.name,
        sha256: item.sha256,
    })),
    adult_lists: adultDomainLists.map(({ name, sha256 }) => ({ name, sha256 })),
    url_pattern_matcher: urlPatternMatcher,
    promotion_lists: promotionSources.map(({ name, sha256 }) => ({ name, sha256 })),
    corporate_lists: corporateDomainLists.map(item => ({
        name: item.name,
        sha256: item.sha256,
        retrieved_at: item.retrieved_at,
    })),
    institutional_lists: institutionalDomainLists.map(item => ({
        name: item.name,
        sha256: item.sha256,
    })),
    restricted_source_namespaces: restrictedSourceNamespaces,
    public_interest_lists: publicInterestDomainLists.map(item => ({
        name: item.name,
        sha256: item.sha256,
        extract_date: item.extract_date,
        retrieved_at: item.retrieved_at,
        rule: item.rule,
    })),
};
const decisionCache = createDecisionCache(cacheStorage, {
    onError: reason => console.info('Quer.ee decision cache:', reason),
});

function affiliateReferralEvidence(urls) {
    const reasons = new Map();
    let count = 0;
    for ( const url of urls ) {
        const matches = listedDomainReasons(
            url,
            affiliateReferralLists,
            'affiliate_referral'
        );
        if ( matches.length === 0 ) { continue; }
        count += 1;
        for ( const reason of matches ) {
            reasons.set(`${reason.list}:${reason.matched_hostname}`, reason);
        }
    }
    return {
        count,
        referrals: Array.from(reasons.values()).slice(0, 3),
    };
}

const inspectionTabs = new Map();
const pendingJobs = [];
const sourceJobs = new Map();
const sourceStates = new Map();

let activeJobs = 0;
let dispatchPaused = false;
let engineReady;
let policyGeneration = 0;
let profile;
let profileFailure = '';
let sharedCompatibility;

function now() {
    return new Date().toISOString();
}

function settings() {
    return {
        enabled: µb.userSettings.quereeEnabled === true,
        requireSingleDomain: µb.userSettings.quereeRequireSingleDomain === true,
        cleanHistory: µb.userSettings.quereeCleanHistory === true,
        sourceControls: {
            commercial_corporate:
                µb.userSettings.quereeIncludeCommercialCorporate === true,
            community_contribution:
                µb.userSettings.quereeIncludeCommunityContributions === true,
            government_education:
                µb.userSettings.quereeIncludeGovernmentEducation === true,
            professional_publication:
                µb.userSettings.quereeIncludeProfessionalPublications === true,
            public_interest_organization:
                µb.userSettings.quereeIncludePublicInterestOrganizations === true,
        },
        simultaneousInspections: Math.max(
            1,
            Math.min(
                maxSimultaneousInspections,
                Math.floor(Number(µb.userSettings.quereeSimultaneousInspections) || 6)
            )
        ),
    };
}

setInspectionHistoryEnabled(µb.userSettings.quereeCleanHistory === true);

function policyFrame() {
    return document.querySelector('#quereePolicyEngine')?.contentWindow;
}

async function waitForPolicyEngine() {
    let state = 'frame missing';
    for ( let i = 0; i < 200; i++ ) {
        const frame = policyFrame();
        let bootstrap;
        if ( frame !== undefined ) {
            bootstrap = frame.document.documentElement.dataset.quereeBootstrap;
            state = `${frame.location.href} (${frame.document.readyState}; ${bootstrap || 'not started'})`;
        }
        if ( bootstrap?.startsWith('error: ') ) {
            throw new Error(bootstrap.slice(7));
        }
        if ( bootstrap === 'ready' ) { return frame; }
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error(`Quer.ee policy frame did not load: ${state}`);
}

async function loadPolicyFrame(frame, details) {
    const root = frame.document.documentElement;
    root.dataset.quereeLoadState = '';
    frame.postMessage({ what: 'load', ...details }, location.origin);
    for ( let i = 0; i < 1200; i++ ) {
        const state = root.dataset.quereeLoadState;
        if ( state === 'ready' || state === 'error' ) {
            const result = JSON.parse(root.dataset.quereeLoadResult || '{}');
            if ( result.error ) { throw new Error(result.error); }
            return result;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('Quer.ee policy profile did not finish loading');
}

function policyCommand(command) {
    const frame = policyFrame();
    const root = frame.document.documentElement;
    root.dataset.quereeCommand = JSON.stringify(command);
    root.dataset.quereeResponse = '';
    const event = frame.document.createEvent('Event');
    event.initEvent('quereePolicyCommand', false, false);
    root.dispatchEvent(event);
    const response = JSON.parse(root.dataset.quereeResponse || '{}');
    if ( response.error ) { throw new Error(response.error); }
    return response;
}

async function sha256(parts) {
    const bytes = new TextEncoder().encode(parts.join('\n'));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), byte =>
        byte.toString(16).padStart(2, '0')
    ).join('');
}

function profileCompiledLists(lists) {
    return [
        ...lists.map(details => details.content),
        µb.compileFilters(
            eligibilityExceptions.join('\n'),
            { assetKey: 'queree-eligibility-exceptions', trustedSource: true }
        ),
    ];
}

async function loadEngine() {
    if ( engineReady !== undefined ) { return engineReady; }
    const generation = policyGeneration;
    const promise = (async ( ) => {
        profileFailure = '';
        await loadDomainIndex();
        if ( µb.readyToFilter !== true ) {
            await new Promise(resolve => {
                const timer = setInterval(( ) => {
                    if ( µb.readyToFilter !== true ) { return; }
                    clearInterval(timer);
                    resolve();
                }, 25);
            });
        }
        await initializeAdProfileAssets(µb, assets);
        const frame = await waitForPolicyEngine();
        const lists = await Promise.all(requiredLists.map(key =>
            µb.getCompiledFilterList(key)
        ));
        if ( lists.some(details =>
            typeof details.content !== 'string' ||
            details.content.includes('NETWORK_FILTERS:GOOD') === false
        ) ) {
            throw new Error('Quer.ee filter profile is incomplete');
        }
        const compiledLists = profileCompiledLists(lists);
        const version = await sha256(compiledLists);
        if ( generation !== policyGeneration ) {
            throw new Error('Quer.ee filter profile changed while loading');
        }
        const loaded = await loadPolicyFrame(frame, {
            compiledLists,
            pslSelfie: publicSuffixList.toSelfie(),
        });
        if ( generation !== policyGeneration ) {
            throw new Error('Quer.ee filter profile changed while loading');
        }
        profile = { id: profileId, version, filterCount: loaded.filterCount };
        return frame;
    })();
    const handled = promise.catch(reason => {
        profileFailure = reason instanceof Error ? reason.message : String(reason);
        if ( engineReady === handled ) { engineReady = undefined; }
        throw reason;
    });
    engineReady = handled;
    return engineReady;
}

function record(job, verdict, reasons = []) {
    return {
        schema: 1,
        id: job.id,
        url: job.observedURL || job.url,
        original_url: job.url,
        final_url: job.observedURL,
        result_title: job.result_title,
        result_description: job.result_description,
        contribution_epoch: job.localConnection ? undefined : job.contributionEpoch,
        shared_compatibility: sharedCompatibility,
        verdict,
        reasons,
        profile: profile && { id: profile.id, version: profile.version },
        deterministic_profile: deterministicProfile,
        source_categories: job.sourceCategories || [],
        observed_at: now(),
    };
}

function exclusionRecord(job, reasons) {
    const url = job.observedURL || (job.destinationURL === job.url.split('#', 1)[0]
        ? job.url : job.destinationURL);
    return { ...record(job, 'exclude', reasons), url: url || job.url, final_url: url };
}

function cachedRecord(item, observation) {
    return {
        schema: 1,
        id: item.id,
        url: item.url,
        original_url: item.url,
        ...observation,
        reasons: observation.reasons || [],
        cached: true,
    };
}

async function candidateRecord(job, navigationId, url) {
    if ( job.recovery?.reason !== undefined ) { return; }
    const recovery = job.recovery;
    let document;
    let documentError;
    if ( job.captureDocument === true && job.localConnection ) {
        documentError = 'Local-network page not captured';
    } else if ( job.captureDocument === true ) {
        try {
            [ document ] = await browser.tabs.executeScript(job.tabId, {
                file: '/js/queree/document-capture.js',
                runAt: 'document_idle',
            });
        } catch (reason) {
            documentError = String(
                reason instanceof Error ? reason.message : reason
            ).slice(0, 256);
        }
    }
    if (
        job.finished || job.navigationId !== navigationId || job.recovery !== recovery ||
        job.loaded !== true
    ) { return; }
    let tab;
    try {
        tab = await browser.tabs.get(job.tabId);
    } catch {
        return;
    }
    if (
        job.finished || job.navigationId !== navigationId || job.recovery !== recovery ||
        job.loaded !== true
    ) { return; }
    if ( challengeTitle.test(tab.title || '') || challengeURL.test(tab.url) ) {
        recoverBeforeFailure(job, { kind: 'challenge_page' });
        scheduleCompletion(job);
        return;
    }
    if (
        tab.url.split('#', 1)[0] !== job.destinationURL ||
        withoutTextDirective(tab.url) !== url ||
        (
            document !== undefined &&
            withoutTextDirective(document?.url || '') !== url
        )
    ) {
        return record(job, 'unresolved', [ { kind: 'stale_observation' } ]);
    }
    if ( job.platform === undefined && (
        job.requests.size !== 0 || Date.now() - job.lastNetworkActivity < settleDelay
    ) ) {
        job.contentReadyAt = undefined;
        scheduleCompletion(job);
        return;
    }
    const result = record(job, 'candidate');
    result.url = result.final_url = withoutTextDirective(tab.url);
    const hostname = new URL(tab.url).hostname;
    const domain = domainFromHostname(hostname) || hostname;
    const external = Array.from(job.requestHosts).some(host =>
        (domainFromHostname(host) || host) !== domain
    );
    if ( external || (job.platform === undefined && job.requestHosts.has(hostname)) ) {
        result.single_domain = external === false;
    }
    if ( documentError !== undefined ) { result.document_error = documentError; }
    if ( document === undefined ) { return result; }
    document.indexing_directives.complete =
        document.indexing_directives.complete === true &&
        job.xRobotsTags.length <= 8 &&
        job.xRobotsTags.every(value => value.length <= 1024);
    document.indexing_directives.x_robots_tag = job.xRobotsTags
        .slice(0, 8)
        .map(value => value.slice(0, 1024));
    result.document = document;
    return result;
}

function detachFromSource(job) {
    const jobs = sourceJobs.get(job.sourceTabId);
    if ( jobs === undefined ) { return; }
    jobs.delete(job);
    if ( jobs.size === 0 ) {
        sourceJobs.delete(job.sourceTabId);
    }
}

function releaseSlot(job, pending = Promise.resolve()) {
    if ( job.started === false ) { return; }
    Promise.resolve(pending).catch(( ) => { }).finally(( ) => {
        if ( job.slotReleased || inspectionTabs.has(job.tabId) ) { return; }
        job.slotReleased = true;
        activeJobs -= 1;
        if ( dispatchPaused === false ) { dispatch(); }
    });
}

async function cleanupJobResources(job) {
    let cookieStoreId = job.cookieStoreId;
    if ( cookieStoreId === undefined && job.contextPromise !== undefined ) {
        try {
            cookieStoreId = await job.contextPromise;
            job.cookieStoreId = cookieStoreId;
        } catch {
        }
    }
    let tabId = job.tabId;
    if ( tabId === undefined && job.tabPromise !== undefined ) {
        try {
            const tab = await job.tabPromise;
            tabId = tab.id;
            job.tabId = tabId;
        } catch {
        }
    }
    if ( tabId !== undefined ) {
        // Late tab creation still owns capacity until that tab really closes.
        inspectionTabs.set(tabId, job);
        let tabClosed = true;
        try {
            await browser.tabs.remove(tabId);
        } catch {
            try {
                const tabs = await browser.tabs.query({});
                tabClosed = tabs.some(tab => tab.id === tabId) === false;
            } catch {
                tabClosed = false;
            }
        }
        if ( tabClosed === false ) {
            discardInspectionHistory(tabId);
            if ( cookieStoreId !== undefined ) {
                removeInspectionCookieStore(cookieStoreId).catch(( ) => { });
            }
            return false;
        }
        inspectionTabs.delete(tabId);
        finishInspectionHistory(tabId).catch(( ) => { });
    }
    if ( cookieStoreId !== undefined ) {
        return removeInspectionCookieStore(cookieStoreId);
    }
    return true;
}

function finalizeJobResources(job) {
    const cleanup = cleanupJobResources(job);
    cleanup.catch(( ) => { });
    if ( job.started ) { releaseSlot(job, cleanup); }
    return new Promise(resolve => {
        const timer = setTimeout(( ) => {
            // A finished job cannot create a tab after a delayed context resolves.
            if ( job.tabPromise === undefined ) { releaseSlot(job); }
            resolve(false);
        }, resourceCleanupTimeout);
        cleanup.then(value => {
            clearTimeout(timer);
            resolve(value);
        }, ( ) => {
            clearTimeout(timer);
            resolve(false);
        });
    });
}

function clearRecovery(job) {
    clearTimeout(job.recovery?.timer);
    job.recovery = undefined;
}

function resumeAfterChallenge(job) {
    clearTimeout(job.recovery.timer);
    job.recovery = { deadline: job.recovery.deadline };
    job.contentReadyAt = undefined;
    resetScroll(job);
}

function recoverBeforeFailure(job, reason) {
    if ( job.finished ) { return; }
    if ( job.recovery?.reason !== undefined ) {
        // A failed request remains evidence even if the challenge title clears.
        if ( job.recovery.reason.kind === 'challenge_page' ) {
            job.recovery.reason = reason;
        }
        return;
    }
    // Keep the first deadline across repeated failures in this document.
    const recovery = { reason, deadline: job.recovery?.deadline ?? Date.now() + failureGrace };
    job.recovery = recovery;
    recovery.timer = setTimeout(async ( ) => {
        if ( job.finished || job.recovery !== recovery || recovery.reason === undefined ) { return; }
        if ( recovery.reason.kind === 'challenge_page' ) {
            let tab;
            try { tab = await browser.tabs.get(job.tabId); } catch { }
            if ( job.finished || job.recovery !== recovery || recovery.reason === undefined ) { return; }
            if ( recovery.reason?.kind === 'challenge_page' && tab?.status === 'complete' &&
                Number(job.statusCode) < 400 &&
                challengeTitle.test(tab.title || '') === false &&
                challengeURL.test(tab.url) === false ) {
                resumeAfterChallenge(job);
                scheduleCompletion(job, 0);
                return;
            }
        }
        finish(job, record(job, 'unresolved', [ recovery.reason ]));
    }, Math.max(0, recovery.deadline - Date.now()));
}

function finish(job, result) {
    if ( job.finished ) { return; }
    if ( result.verdict === 'candidate' && job.recovery?.reason !== undefined ) { return; }
    job.finished = true;
    clearRecovery(job);
    clearTimeout(job.timeout);
    clearTimeout(job.settleTimer);
    detachFromSource(job);
    const finalized = finalizeJobResources(job).then(cleaned => cleaned
        ? result
        : record(job, 'unresolved', [ { kind: 'inspection_cleanup_failed' } ])
    ).catch(( ) => record(
        job,
        'unresolved',
        [ { kind: 'inspection_cleanup_failed' } ]
    ));
    finalized.then(job.resolve);
    if ( job.started === false && dispatchPaused === false ) { dispatch(); }
}

function scheduleCompletion(job, delay = settleDelay) {
    clearTimeout(job.settleTimer);
    if ( job.finished || job.loaded !== true || job.requests.size !== 0 ) { return; }
    const navigationId = job.navigationId;
    job.settleTimer = setTimeout(( ) => completed(job, navigationId), delay);
}

function resetScroll(job) {
    job.scrollSteps = 0;
    job.scrollEndAt = undefined;
    job.scrollDone = false;
}

async function advanceScroll(job, navigationId) {
    const recovery = job.recovery;
    let state;
    try {
        [ state ] = await browser.tabs.executeScript(job.tabId, {
            file: '/js/queree/scroll.js',
            runAt: 'document_idle',
        });
    } catch {
        if (
            job.finished || job.navigationId !== navigationId || job.recovery !== recovery ||
            job.loaded !== true
        ) { return; }
        finish(job, record(job, 'unresolved', [ { kind: 'scroll_unavailable' } ]));
        return;
    }
    if (
        job.finished || job.navigationId !== navigationId || job.recovery !== recovery ||
        job.loaded !== true
    ) { return; }
    if ( state?.moved === true ) {
        job.scrollSteps += 1;
        job.scrollEndAt = undefined;
        job.contentReadyAt = undefined;
        if ( job.scrollSteps >= scrollLimit ) { job.scrollDone = true; }
        scheduleCompletion(job, scrollInterval);
        return;
    }
    if ( state?.atEnd !== true ) {
        finish(job, record(job, 'unresolved', [ { kind: 'scroll_unavailable' } ]));
        return;
    }
    if ( job.scrollEndAt === undefined ) {
        job.scrollEndAt = Date.now();
        scheduleCompletion(job);
        return;
    }
    const remaining = settleDelay - (Date.now() - job.scrollEndAt);
    if ( remaining > 0 ) {
        scheduleCompletion(job, remaining);
        return;
    }
    job.scrollDone = true;
    job.contentReadyAt = undefined;
    scheduleCompletion(job);
}

async function commerceDecision(job, navigationId, url) {
    let state;
    try {
        await browser.tabs.executeScript(job.tabId, {
            file: '/js/queree/vendor/commerce-signals.js',
            runAt: 'document_idle',
        });
        [ state ] = await browser.tabs.executeScript(job.tabId, {
            file: '/js/queree/commerce-probe.js',
            runAt: 'document_idle',
        });
    } catch {
        return { kind: 'commerce_probe_unavailable' };
    }
    if (
        job.finished || job.navigationId !== navigationId ||
        job.loaded !== true
    ) { return; }
    if ( state?.url !== url ) { return { kind: 'stale_observation' }; }
    if ( state.sponsoredLinks.length !== 0 ) {
        return {
            kind: 'affiliate_link',
            relation: 'sponsored',
            links: state.sponsoredLinks,
        };
    }
    const affiliate = affiliateReferralEvidence(state.outboundURLs);
    if ( affiliate.count >= affiliateReferralThreshold ) {
        return {
            kind: 'affiliate_link',
            relation: 'repeated_referral_urls',
            count: affiliate.count,
            referrals: affiliate.referrals,
        };
    }
    let detections;
    try {
        detections = detect(commerceFingerprints, {
            url: job.url,
            finalUrl: url,
            status: Number(job.statusCode),
            headers: job.rootHeaders,
            setCookies: job.setCookies,
            html: state.html,
            renderedHtml: state.html,
            scriptSrcs: state.scriptSrcs,
            scriptContents: state.scriptContents,
            stylesheetSrcs: state.stylesheetSrcs,
            cssContents: [],
            metas: state.metas,
            requestHosts: [ ...job.requestHosts ],
            jsGlobals: state.jsGlobals,
            domSelectors: new Set(state.domSelectors),
            dns: { txt: [], mx: [], cname: [], ns: [], a: [] },
            certSubdomains: [],
            npmDeps: [],
            probes: {},
            warnings: [],
            timings: {},
        }, commerceConfidence);
    } catch (reason) {
        return {
            kind: 'commerce_engine_error',
            detail: reason instanceof Error ? reason.message : String(reason),
        };
    }
    const detection = selectCommerceDetection(detections, state.activeCommerce);
    if ( detection === undefined ) { return; }
    return {
        kind: 'commercial_store',
        technology: detection.name,
        confidence: detection.confidence,
        signals: state.activeCommerce,
        evidence: detection.evidence.slice(0, 3).map(item => ({
            source: item.source,
            subject: item.subject,
        })),
    };
}

function selectCommerceDetection(detections, activeCommerce) {
    const ecommerce = detections.filter(item =>
        item.categories.includes('ecommerce')
    );
    const specific = ecommerce.find(item => item.name !== 'Cart Functionality');
    if ( specific !== undefined ) { return specific; }
    if ( activeCommerce.includes('merchant-offer') ) { return ecommerce[0]; }
}

function commerceExcludesPage(job, commerce) {
    const protectedSource = job.sourceCategories.some(category =>
        category === 'government_education' ||
        category === 'public_interest_organization'
    );
    if ( protectedSource === false ) { return true; }
    const signals = new Set(commerce.signals);
    return signals.has('merchant-offer') &&
        (signals.has('add-to-cart') || signals.has('add-to-cart-api'));
}

async function platformDecision(job, navigationId, url) {
    let state;
    try {
        [ state ] = await browser.tabs.executeScript(job.tabId, {
            file: '/js/queree/platform-probe.js',
            runAt: 'document_idle',
        });
    } catch {
        return {
            verdict: 'unresolved',
            reason: { kind: 'platform_probe_unavailable', platform: job.platform },
        };
    }
    if (
        job.finished || job.navigationId !== navigationId ||
        job.loaded !== true || state?.url !== url
    ) { return; }
    if ( state.pending === true ) { return { verdict: 'pending' }; }
    if ( state.recognized !== true ) {
        return {
            verdict: 'unresolved',
            reason: { kind: 'platform_post_unrecognized', platform: job.platform },
        };
    }
    if ( state.commercialDisclosure ) {
        return {
            verdict: 'exclude',
            reason: {
                kind: 'paid_promotion',
                platform: job.platform,
                disclosure: state.commercialDisclosure,
            },
        };
    }
    return { verdict: 'candidate' };
}

async function completed(job, navigationId) {
    if ( job.finished ) { return; }
    let recovery = job.recovery;
    let tab;
    try {
        tab = await browser.tabs.get(job.tabId);
    } catch {
        return;
    }
    if (
        job.finished || job.navigationId !== navigationId || job.recovery !== recovery ||
        job.committedNavigationId !== navigationId ||
        tab.status !== 'complete' ||
        tab.url.split('#', 1)[0] !== job.destinationURL ||
        job.statusCode === undefined
    ) {
        return;
    }
    const url = withoutTextDirective(tab.url || job.url);
    const adultReasons = listedDomainReasons(url, adultDomainLists, 'adult_domain');
    if ( adultReasons.length !== 0 ) {
        finish(job, { ...record(job, 'exclude', adultReasons), url, final_url: url });
        return;
    }
    if ( challengeTitle.test(tab.title || '') || challengeURL.test(url) ) {
        recoverBeforeFailure(job, { kind: 'challenge_page' });
        scheduleCompletion(job);
        return;
    }
    if ( Number(job.statusCode) >= 400 ) {
        recoverBeforeFailure(job, {
            kind: 'http_error',
            detail: String(job.statusCode),
        });
        return;
    }
    if ( job.recovery?.reason?.kind === 'challenge_page' ) {
        resumeAfterChallenge(job);
        recovery = job.recovery;
    }
    if ( job.recovery?.reason !== undefined ) { return; }
    let state;
    try {
        [ state ] = await browser.tabs.executeScript(job.tabId, {
            file: '/js/queree/readiness.js',
            runAt: 'document_start',
        });
    } catch {
        if (
            job.finished || job.navigationId !== navigationId || job.recovery !== recovery ||
            job.loaded !== true
        ) { return; }
        finish(job, record(job, 'unresolved', [ { kind: 'readiness_unavailable' } ]));
        return;
    }
    if (
        job.finished || job.navigationId !== navigationId || job.recovery !== recovery ||
        job.loaded !== true
    ) { return; }
    if ( job.platform !== undefined ) {
        if (
            state?.url !== url || state.complete !== true ||
            state.content !== true
        ) {
            scheduleCompletion(job);
            return;
        }
        const platform = await platformDecision(job, navigationId, url);
        if ( job.finished || job.navigationId !== navigationId || job.recovery !== recovery ) { return; }
        if ( platform === undefined ) { return; }
        if ( platform.verdict === 'pending' ) {
            scheduleCompletion(job);
            return;
        }
        if ( platform.verdict === 'candidate' ) {
            const result = await candidateRecord(job, navigationId, url);
            if ( result !== undefined ) { finish(job, result); }
            return;
        }
        finish(job, record(
            job,
            platform.verdict,
            platform.reason ? [ platform.reason ] : []
        ));
        return;
    }
    if ( state?.content !== true || state.busy ) {
        job.contentReadyAt = undefined;
    }
    const networkQuietFor = Date.now() - job.lastNetworkActivity;
    if (
        state?.url !== url || state.complete !== true || state.content !== true ||
        state.busy || state.quietFor < settleDelay ||
        job.requests.size !== 0 || networkQuietFor < settleDelay
    ) {
        scheduleCompletion(job);
        return;
    }
    if ( job.scrollDone !== true ) {
        await advanceScroll(job, navigationId);
        return;
    }
    job.contentReadyAt ??= Date.now();
    const remaining = observationPeriod - (Date.now() - job.contentReadyAt);
    if ( remaining > 0 ) {
        scheduleCompletion(job, remaining);
        return;
    }
    const commerce = await commerceDecision(job, navigationId, url);
    if ( job.finished || job.navigationId !== navigationId || job.recovery !== recovery ) { return; }
    if ( commerce?.kind === 'affiliate_link' ) {
        finish(job, record(job, 'exclude', [ commerce ]));
        return;
    }
    if ( commerce?.kind === 'commercial_store' ) {
        if ( commerceExcludesPage(job, commerce) ) {
            finish(job, record(job, 'exclude', [ commerce ]));
            return;
        }
    } else if ( commerce !== undefined ) {
        finish(job, record(job, 'unresolved', [ commerce ]));
        return;
    }
    const result = await candidateRecord(job, navigationId, url);
    if ( result !== undefined ) { finish(job, result); }
}

async function start(job) {
    job.started = true;
    activeJobs += 1;
    job.timeout = setTimeout(( ) => {
        finish(job, record(job, 'unresolved', [ { kind: 'incomplete_load' } ]));
    }, inspectionTimeout);
    try {
        job.contextPromise = createInspectionCookieStore();
        const cookieStoreId = await job.contextPromise;
        job.cookieStoreId = cookieStoreId;
        if ( job.finished ) { return; }
        job.tabPromise = browser.tabs.create({
            active: false,
            cookieStoreId,
            url: 'about:blank',
            windowId: job.sourceWindowId,
        });
        const tab = await job.tabPromise;
        job.tabId = tab.id;
        if ( job.finished ) { return; }
        inspectionTabs.set(tab.id, job);
        try {
            await markInspectionTab(tab.id);
        } catch (reason) {
            if ( job.finished ) { return; }
            finish(job, record(job, 'unresolved', [ {
                kind: 'inspection_tag_failed',
                detail: reason instanceof Error ? reason.message : String(reason),
            } ]));
            return;
        }
        if ( job.finished ) { return; }
        let hiddenTabIds;
        try {
            hiddenTabIds = await browser.tabs.hide(tab.id);
        } catch (reason) {
            if ( job.finished ) { return; }
            finish(job, record(job, 'unresolved', [ {
                kind: 'inspection_hide_failed',
                detail: reason instanceof Error ? reason.message : String(reason),
            } ]));
            return;
        }
        if ( job.finished ) { return; }
        if ( hiddenTabIds?.includes(tab.id) !== true ) {
            finish(job, record(job, 'unresolved', [ {
                kind: 'inspection_hide_failed',
            } ]));
            return;
        }
        await beginInspectionHistory(tab.id, job.url, job.cleanHistory);
        if ( job.finished ) { return; }
        await browser.tabs.update(tab.id, { url: job.url });
    } catch (reason) {
        if ( job.finished ) {
            releaseSlot(job);
            return;
        }
        finish(job, record(job, 'unresolved', [ {
            kind: job.tabPromise === undefined
                ? 'inspection_context_failed'
                : 'navigation_failed',
            detail: reason instanceof Error ? reason.message : String(reason),
        } ]));
    }
}

function dispatch() {
    const limit = settings().simultaneousInspections;
    while ( activeJobs < limit && pendingJobs.length !== 0 ) {
        const job = pendingJobs.shift();
        if ( job.finished ) { continue; }
        start(job);
    }
}

function enqueue(sourceTabId, sourceWindowId, item, batchJobs) {
    return new Promise(resolve => {
        const job = {
            id: item.id,
            url: item.url,
            result_title: item.result_title,
            result_description: item.result_description,
            sourceTabId,
            sourceWindowId,
            resolve,
            started: false,
            finished: false,
            requests: new Set(),
            requestHosts: new Set(),
            rootHeaders: {},
            xRobotsTags: [],
            setCookies: [],
            lastNetworkActivity: Date.now(),
            sourceControls: item.sourceControls,
            cleanHistory: settings().cleanHistory,
            captureDocument: item.captureDocument === true,
            contributionEpoch: item.contributionEpoch,
            sourceCategories: item.sourceCategories || [],
            platform: item.platform,
            navigationId: 0,
            scrollSteps: 0,
            scrollDone: false,
        };
        batchJobs.add(job);
        let jobs = sourceJobs.get(sourceTabId);
        if ( jobs === undefined ) {
            jobs = new Set();
            sourceJobs.set(sourceTabId, jobs);
        }
        jobs.add(job);
        pendingJobs.push(job);
        dispatch();
    });
}

function sourceDecision(rawURL, controls) {
    let url;
    try {
        url = new URL(rawURL);
    } catch {
        return;
    }
    const platform = approvedPlatformFromHostname(url.hostname);
    if ( platform !== undefined ) {
        const category = 'community_contribution';
        return {
            categories: [ category ],
            platform,
            reasons: [ { kind: 'source_category', category, platform } ],
            verdict: controls[category] ? undefined : 'exclude',
        };
    }
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    const restrictedNamespace = restrictedSourceNamespaceFromHostname(hostname);
    if ( restrictedNamespace !== undefined ) {
        const category = 'government_education';
        return {
            categories: [ category ],
            reasons: [ {
                kind: 'source_category',
                category,
                list: 'restricted_namespace',
                matched_hostname: hostname,
                namespace: restrictedNamespace.namespace,
            } ],
            verdict: controls[category] ? undefined : 'exclude',
        };
    }
    for ( const [ category, lists ] of [
        [ 'commercial_corporate', corporateDomainLists ],
        [ 'professional_publication', institutionalDomainLists ],
        [ 'public_interest_organization', publicInterestDomainLists ],
    ] ) {
        const matches = listedSourceDomainReasons(rawURL, lists, 'source_category');
        if ( matches.length === 0 ) { continue; }
        return {
            categories: [ category ],
            reasons: matches.map(reason => ({ ...reason, category })),
            verdict: controls[category] ? undefined : 'exclude',
        };
    }
}

// Hunk-port of single_domain_search/research/website_categories.mjs.
function deterministicExclusionReasons(rawURL) {
    return [
        ...listedDomainReasons(rawURL, commercialDomainLists, 'commercial_domain'),
        ...listedPromotionalURLReasons(rawURL),
    ];
}

function searchPageURL(rawURL) {
    const url = new URL(rawURL);
    if ( /(^|\.)google\./.test(url.hostname) ) {
        // Google adds this navigation token after the result page starts running.
        url.searchParams.delete('sei');
    } else if ( url.hostname === 'www.bing.com' ) {
        const stable = new URL(`${url.origin}${url.pathname}`);
        for ( const key of [
            'q', 'first', 'filters', 'qft', 'scope', 'cc', 'setlang', 'mkt',
        ] ) {
            for ( const value of url.searchParams.getAll(key) ) {
                stable.searchParams.append(key, value);
            }
        }
        return stable.href;
    }
    url.hash = '';
    return url.href;
}

export async function inspectResults(
    sourceTabId,
    items,
    sourceURL,
    batchId,
    options = {}
) {
    recoverInspectionTabs();
    const currentSettings = settings();
    if ( currentSettings.enabled === false ) { return []; }
    const sourceTab = await browser.tabs.get(sourceTabId).catch(( ) => undefined);
    if ( sourceTab === undefined || sourceTab.incognito === true ) {
        return items.map(item => record(item, 'unresolved', [ {
            kind: sourceTab === undefined
                ? 'source_closed'
                : 'private_window_unsupported',
        } ]));
    }
    const pageURL = searchPageURL(sourceURL);
    const previous = sourceStates.get(sourceTabId);
    if (
        typeof batchId === 'string' && previous?.batchId === batchId &&
        previous.pageURL === pageURL &&
        previous.policyGeneration === policyGeneration &&
        previous.captureDocuments === (options.captureDocuments === true)
    ) {
        return previous.promise;
    }
    cancelSource(sourceTabId, 'source_changed');
    const source = {
        generation: 0, pageURL, batchId, policyGeneration, pending: true,
        captureDocuments: options.captureDocuments === true,
    };
    sourceStates.set(sourceTabId, source);
    source.promise = inspectBatch(sourceTab, items, batchId, options, source, currentSettings)
        .finally(( ) => { source.pending = false; });
    return source.promise;
}

async function inspectBatch(sourceTab, items, batchId, options, source, currentSettings) {
    const sourceTabId = sourceTab.id;
    const sourceGeneration = source.generation;
    const expectedPolicyGeneration = policyGeneration;
    let timedOut = false;
    const staleBatchReason = ( ) => {
        if ( timedOut ) { return 'batch_timeout'; }
        if ( source.generation !== sourceGeneration ) { return 'source_changed'; }
        if ( policyGeneration !== expectedPolicyGeneration ) {
            return 'profile_updated';
        }
    };
    const useDecisionCache = options.captureDocuments !== true;
    try {
        await loadEngine();
    } catch {
        return items.map(item => record(item, 'unresolved', [
            { kind: 'profile_unavailable', detail: profileFailure },
        ]));
    }
    const staleReason = staleBatchReason();
    if ( settings().enabled === false || staleReason !== undefined ) {
        const kind = settings().enabled === false
            ? 'filtering_disabled'
            : staleReason;
        return items.map(item => record(item, 'unresolved', [ { kind } ]));
    }
    const cacheFingerprint = await decisionPolicyFingerprint(
        deterministicProfile,
        currentSettings.sourceControls
    );
    sharedCompatibility = await sharedDecisionCompatibility(deterministicProfile);
    const seen = new Map();
    const batchJobs = new Set();
    const waves = Math.ceil(items.length / currentSettings.simultaneousInspections);
    const batchTimer = setTimeout(( ) => {
        timedOut = true;
        cancelJobs(batchJobs, 'batch_timeout');
    }, waves * inspectionTimeout + batchTimeoutSlack);
    let results;
    let completed = 0;
    try {
        const prepared = await Promise.all(items.map(async rawItem => {
            const item = { ...rawItem, contributionEpoch: getContributionEpoch() };
            const adultReasons = listedDomainReasons(item.url, adultDomainLists, 'adult_domain');
            if ( adultReasons.length !== 0 ) {
                const decision = record(item, 'exclude', adultReasons);
                const observation = useDecisionCache
                    ? await decisionCache.getObservation(item.url, cacheFingerprint)
                    : undefined;
                if ( observation?.verdict === 'exclude' ) {
                    decision.cached = true;
                    decision.observed_at = observation.observed_at;
                }
                return { decision, cacheDecision: useDecisionCache };
            }
            if ( item.sourceReasons?.length ) {
                return { decision: record(item, 'exclude', item.sourceReasons) };
            }
            const source = sourceDecision(item.url, currentSettings.sourceControls);
            const categorizedItem = {
                ...item,
                sourceCategories: source?.categories || [],
                platform: source?.platform,
            };
            if ( source?.verdict !== undefined ) {
                return { decision: record(categorizedItem, source.verdict, source.reasons) };
            }
            if ( source?.platform === undefined ) {
                const reasons = deterministicExclusionReasons(item.url);
                if ( reasons.length !== 0 ) {
                    const decision = record(categorizedItem, 'exclude', reasons);
                    const cacheDecision = useDecisionCache && item.contributionEpoch !== undefined;
                    if ( cacheDecision && await decisionCache.get(item.url, cacheFingerprint) === 'exclude' ) {
                        decision.cached = true;
                    }
                    return { decision, cacheDecision };
                }
            }
            if ( useDecisionCache ) {
                const observation = await decisionCache.getObservation(
                    item.url,
                    cacheFingerprint
                );
                if ( observation !== undefined && (
                    observation.verdict === 'exclude' ||
                    currentSettings.requireSingleDomain === false ||
                    typeof observation.single_domain === 'boolean'
                ) ) {
                    return { decision: cachedRecord(categorizedItem, observation) };
                }
            }
            return { item: categorizedItem };
        }));
        if ( useDecisionCache ) {
            lookupSharedExclusions(prepared.filter(entry => entry.item).map(entry => entry.item.url), sharedCompatibility).then(async hits => {
                if ( staleBatchReason() !== undefined || settings().enabled === false ) { return; }
                const byURL = new Map(hits.map(hit => [ hit.url, hit ]));
                for ( const job of batchJobs ) {
                    if ( job.finished ) { continue; }
                    const hit = byURL.get(normalizeShareableURL(job.url));
                    if ( hit === undefined ) { continue; }
                    let cached;
                    let generation;
                    do {
                        // Include local completions queued while the read was awaiting.
                        generation = decisionCache.writeGeneration;
                        cached = await decisionCache.getObservation(job.url, cacheFingerprint);
                        if ( staleBatchReason() !== undefined || settings().enabled === false ) { return; }
                        if ( job.finished ) { break; }
                    } while ( generation !== decisionCache.writeGeneration );
                    if ( job.finished ) { continue; }
                    const newer = cached !== undefined &&
                        Date.parse(cached.observed_at) > Date.parse(hit.observed_at);
                    if ( newer && cached.verdict === 'candidate' &&
                        currentSettings.requireSingleDomain &&
                        typeof cached.single_domain !== 'boolean' ) { continue; }
                    const wasPaused = dispatchPaused;
                    dispatchPaused = true;
                    try {
                        finish(job, {
                            ...record(job, newer ? cached.verdict : 'exclude', newer ? [] : hit.reasons),
                            ...(newer ? cached : {}),
                            observed_at: newer ? cached.observed_at : hit.observed_at,
                            server_sourced: newer === false, cached: true,
                        });
                    } finally {
                        dispatchPaused = wasPaused;
                        if ( wasPaused === false ) { dispatch(); }
                    }
                }
            }).catch(( ) => { });
        }
        results = await Promise.all(prepared.map(async entry => {
            const staleReason = staleBatchReason();
            if ( staleReason !== undefined ) {
                return record(entry.item || entry.decision, 'unresolved', [ {
                    kind: staleReason,
                } ]);
            }
            if ( entry.decision ) {
                if ( entry.cacheDecision && entry.decision.cached !== true ) {
                    decisionCache.put([ entry.decision ], cacheFingerprint).catch(( ) => { });
                }
                return entry.decision;
            }
            const item = entry.item;
            let pending = seen.get(item.url);
            if ( pending === undefined ) {
                const epoch = normalizeShareableURL(item.url) === undefined
                    ? undefined
                    : getContributionEpoch();
                pending = enqueue(sourceTabId, sourceTab.windowId, {
                    ...item,
                    captureDocument: options.captureDocuments === true || epoch !== undefined,
                    contributionEpoch: epoch,
                    sourceControls: currentSettings.sourceControls,
                }, batchJobs);
                seen.set(item.url, pending);
                if ( useDecisionCache ) {
                    pending.then(result => decisionCache.put([ {
                        url: item.url,
                        verdict: result.verdict,
                        observed_at: result.observed_at,
                        reasons: result.reasons,
                        single_domain: result.single_domain,
                    } ], cacheFingerprint)).catch(( ) => { });
                }
            }
            return pending.then(result => ({ ...result, id: item.id }));
        }).map(pending => Promise.resolve(pending).then(result => {
            if ( result.cached !== true ) {
                enqueueObservations([ result ]).catch(( ) => { });
            }
            completed += 1;
            browser.tabs.sendMessage(sourceTabId, {
                what: 'quereeInspectionProgress',
                batchId,
                completed,
                total: items.length,
                decision: {
                    id: result.id,
                    verdict: result.verdict,
                    reasons: result.reasons,
                    single_domain: result.single_domain,
                },
            }).catch(( ) => { });
            return result;
        })));
    } finally {
        clearTimeout(batchTimer);
    }
    if ( options.captureDocuments === true ) { return results; }
    return results.map(result => {
        const visible = { ...result };
        delete visible.document;
        delete visible.document_error;
        delete visible.contribution_epoch;
        return visible;
    });
}

export function isInspectionTab(tabId) {
    return inspectionTabs.has(tabId);
}

export async function getDecisionCacheState() {
    return { count: await decisionCache.count() };
}

export async function clearDecisionCache() {
    await decisionCache.clear();
    return { count: 0 };
}

function contextDetails(fctxt) {
    return {
        ipaddress: fctxt.getIPAddress(),
        method: fctxt.getMethodName(),
        originURL: fctxt.getDocOrigin() || fctxt.getTabOrigin() || fctxt.url,
        tabOriginURL: fctxt.getTabOrigin() || fctxt.getDocOrigin() || fctxt.url,
        url: fctxt.url,
        type: fctxt.type,
    };
}

function advertisingReason(fctxt, match) {
    return {
        kind: 'advertising',
        list: profileId,
        rule: match.raw,
        request_url: fctxt.url,
        request_type: fctxt.type,
    };
}

export function filterInspectionRequest(fctxt, requestId) {
    const job = inspectionTabs.get(fctxt.tabId);
    if ( job === undefined ) { return; }
    if ( fctxt.isRootDocument() ) {
        clearRecovery(job);
        job.destinationURL = fctxt.url.split('#', 1)[0];
        if ( job.observedURL?.split('#', 1)[0] !== job.destinationURL ) {
            job.observedURL = undefined;
        }
        job.loaded = false;
        job.contentReadyAt = undefined;
        job.committedNavigationId = undefined;
        job.requests.clear();
        job.requestHosts.clear();
        job.rootHeaders = {};
        job.xRobotsTags = [];
        job.setCookies = [];
        job.navigationId += 1;
        job.statusCode = undefined;
        job.localConnection = false;
        resetScroll(job);
    }
    // A persistent socket is not an unfinished document request.
    if ( fctxt.type !== 'websocket' ) {
        job.requests.add(requestId);
        clearTimeout(job.settleTimer);
    }
    try {
        job.requestHosts.add(new URL(fctxt.url).hostname);
    } catch {
    }
    job.lastNetworkActivity = Date.now();
    if ( fctxt.isRootDocument() ) {
        const adultReasons = listedDomainReasons(fctxt.url, adultDomainLists, 'adult_domain');
        if ( adultReasons.length !== 0 ) {
            finish(job, exclusionRecord(job, adultReasons));
            return { cancel: true };
        }
        const source = sourceDecision(fctxt.url, job.sourceControls);
        job.sourceCategories = source?.categories || [];
        if ( source?.verdict !== undefined ) {
            finish(job, exclusionRecord(job, source.reasons));
            return { cancel: true };
        }
        job.platform = source?.platform;
        if ( job.platform === undefined ) {
            const reasons = deterministicExclusionReasons(fctxt.url);
            if ( reasons.length !== 0 ) {
                finish(job, exclusionRecord(job, reasons));
                return { cancel: true };
            }
        }
    }
    let match;
    try {
        match = policyCommand({
            what: 'matchRequest',
            details: contextDetails(fctxt),
        });
    } catch (reason) {
        finish(job, record(job, 'unresolved', [ {
            kind: 'policy_engine_error',
            detail: reason instanceof Error ? reason.message : String(reason),
        } ]));
        return { cancel: true };
    }
    if ( match?.result === 1 ) {
        if ( job.platform === undefined ) {
            finish(job, exclusionRecord(job, [ advertisingReason(fctxt, match) ]));
        }
        return { cancel: true };
    }
    return { cancel: false };
}

export function filterInspectionHeaders(
    fctxt,
    responseHeaders,
    requestHeaders,
    statusCode,
    proxyInfo
) {
    const job = inspectionTabs.get(fctxt.tabId);
    if ( job === undefined ) { return; }
    let downloadable = false;
    if ( fctxt.isRootDocument() ) {
        job.statusCode = statusCode;
        job.localConnection = (!proxyInfo || proxyInfo.type === 'direct') && fctxt.getIPAddress().toLowerCase().split(/\s+/).some(address =>
            isLANAddress(address) || /^fe[89ab][0-9a-f]:/.test(address)
        );
        job.rootHeaders = {};
        job.setCookies = [];
        for ( const header of responseHeaders ) {
            const name = header.name.toLowerCase();
            if (
                name === 'content-disposition' &&
                /(?:^|;)\s*attachment(?:;|$)/i.test(header.value || '')
            ) {
                downloadable = true;
            }
            if ( name === 'x-robots-tag' ) {
                job.xRobotsTags.push(String(header.value || ''));
            }
            if ( name === 'set-cookie' ) {
                job.setCookies.push(header.value || '');
                continue;
            }
            const value = header.value || '';
            job.rootHeaders[name] = job.rootHeaders[name]
                ? `${job.rootHeaders[name]}, ${value}`
                : value;
        }
        if ( downloadable ) {
            finish(job, record(job, 'unresolved', [ {
                kind: 'download_response',
            } ]));
            return { cancel: true };
        }
    }
    let match;
    try {
        match = policyCommand({
            what: 'matchHeaders',
            details: contextDetails(fctxt),
            responseHeaders,
            requestHeaders,
        });
    } catch (reason) {
        finish(job, record(job, 'unresolved', [ {
            kind: 'policy_engine_error',
            detail: reason instanceof Error ? reason.message : String(reason),
        } ]));
        return { cancel: true };
    }
    if ( match?.result === 1 ) {
        if ( job.platform === undefined ) {
            finish(job, exclusionRecord(job, [ advertisingReason(fctxt, match) ]));
        }
        return { cancel: true };
    }
    return {};
}

export function inspectionRequestFinished(details, requestHeaders = []) {
    const job = inspectionTabs.get(details.tabId);
    if ( job === undefined || job.requests.delete(details.requestId) === false ) { return; }
    if ( details.type === 'main_frame' && details.redirectUrl ) {
        trackInspectionRedirect(details.tabId, details.redirectUrl);
    }
    job.lastNetworkActivity = Date.now();
    // Firefox intentionally cancelled this after Quer.ee evaluated the request.
    if (
        details.type !== 'main_frame' &&
        browserPolicyErrors.has(details.error)
    ) {
        scheduleCompletion(job);
        return;
    }
    if (
        job.platform !== undefined &&
        details.type !== 'main_frame'
    ) {
        scheduleCompletion(job);
        return;
    }
    // Loading a future page is not required to inspect the current document.
    const prefetch = details.type !== 'main_frame' && requestHeaders.some(({ name, value }) =>
        /^(?:sec-)?purpose$/i.test(name)
            ? /(?:^|[;\s])prefetch(?:[;\s]|$)/i.test(value)
            : name.toLowerCase() === 'next-router-prefetch' && value === '1'
    );
    if ( prefetch ) {
        scheduleCompletion(job);
        return;
    }
    if (
        (details.error || details.statusCode >= 400) &&
        [ 'main_frame', 'script', 'stylesheet', 'xmlhttprequest', 'sub_frame' ].includes(details.type)
    ) {
        const kind = details.type === 'main_frame'
            ? details.error ? 'navigation_failed' : 'http_error'
            : 'resource_load_failed';
        recoverBeforeFailure(job, {
            kind,
            detail: details.error || String(details.statusCode),
        });
        return;
    }
    scheduleCompletion(job);
}

function cancelJobs(jobs, kind, detail = '') {
    dispatchPaused = true;
    for ( const job of Array.from(jobs) ) {
        finish(job, record(job, 'unresolved', [ { kind, detail } ]));
    }
    dispatchPaused = false;
    dispatch();
}

function cancelSource(tabId, kind = 'source_closed', detail = '') {
    const source = sourceStates.get(tabId);
    if ( source !== undefined ) {
        clearTimeout(source.navigationTimer);
        source.generation += 1;
        sourceStates.delete(tabId);
    }
    const jobs = sourceJobs.get(tabId);
    if ( jobs === undefined ) { return; }
    cancelJobs(jobs, kind, detail);
}

function updateSourceLocation(tabId, url) {
    const source = sourceStates.get(tabId);
    if ( source === undefined ) { return; }
    if ( searchPageURL(url) === source.pageURL ) {
        source.awayAt = undefined;
        return;
    }
    const next = new URL(url);
    if (
        next.pathname === '/search' &&
        (/(^|\.)google\./.test(next.hostname) || next.hostname === 'www.bing.com')
    ) {
        cancelSource(tabId, 'source_changed');
        return;
    }
    source.awayAt ??= Date.now();
    const away = Array.from(sourceStates).filter(([, state]) =>
        state.pending && state.awayAt !== undefined
    ).sort((a, b) => a[1].awayAt - b[1].awayAt);
    while ( away.length > maxAwaySearches ) {
        cancelSource(away.shift()[0], 'away_search_limit');
    }
}

function resetProfile(kind, detail = '') {
    policyGeneration += 1;
    const jobs = new Set();
    for ( const source of sourceJobs.values() ) {
        for ( const job of source ) { jobs.add(job); }
    }
    cancelJobs(jobs, kind, detail);
    policyFrame()?.postMessage({ what: 'reset' }, location.origin);
    engineReady = undefined;
    profile = undefined;
    profileFailure = '';
}

async function notifyEnabledChanged(enabled) {
    const tabs = await browser.tabs.query({});
    for ( const tab of tabs ) {
        browser.tabs.sendMessage(tab.id, {
            what: 'quereeSettingsChanged',
            enabled,
            requireSingleDomain: µb.userSettings.quereeRequireSingleDomain === true,
        }).catch(( ) => { });
    }
}

async function refreshProfile(message) {
    if ( engineReady === undefined ) { return; }
    const generation = policyGeneration;
    const ready = engineReady;
    try {
        await ready;
        const lists = await Promise.all(requiredLists.map(key =>
            µb.getCompiledFilterList(key)
        ));
        const version = await sha256(profileCompiledLists(lists));
        if ( profile?.version === version ) { return; }
    } catch {
    }
    if ( generation !== policyGeneration || ready !== engineReady ) { return; }
    resetProfile(
        'profile_updated',
        JSON.stringify(message.listKeys || [])
    );
}

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
    const source = sourceStates.get(tabId);
    if ( changeInfo.url && source !== undefined ) {
        clearTimeout(source.navigationTimer);
        const sourceGeneration = source.generation;
        source.navigationTimer = setTimeout(async ( ) => {
            if (
                sourceStates.get(tabId) !== source ||
                source.generation !== sourceGeneration
            ) { return; }
            let tab;
            try {
                tab = await browser.tabs.get(tabId);
            } catch {
                return;
            }
            updateSourceLocation(tabId, tab.url);
        }, 1000);
    }
    const job = inspectionTabs.get(tabId);
    if ( job === undefined ) { return; }
    if ( typeof changeInfo.url === 'string' && /^https?:/.test(changeInfo.url) ) {
        job.observedURL = withoutTextDirective(changeInfo.url);
    }
    if ( changeInfo.status === 'loading' ) {
        clearRecovery(job);
        job.loaded = false;
        clearTimeout(job.settleTimer);
        return;
    }
    if ( changeInfo.status !== 'complete' ) { return; }
    job.loaded = true;
    scheduleCompletion(job);
});

browser.webNavigation.onCommitted.addListener(details => {
    if ( details.frameId !== 0 ) { return; }
    observeHistoryCommit(details);
    updateSourceLocation(details.tabId, details.url);
    const job = inspectionTabs.get(details.tabId);
    if ( job === undefined ) { return; }
    clearRecovery(job);
    // History restoration can commit a new document without a network request.
    job.observedURL = withoutTextDirective(details.url);
    const adultReasons = listedDomainReasons(job.observedURL, adultDomainLists, 'adult_domain');
    if ( adultReasons.length !== 0 ) {
        finish(job, exclusionRecord(job, adultReasons));
        return;
    }
    if ( job.committedNavigationId !== undefined ) {
        job.statusCode = undefined;
        job.requests.clear();
    }
    job.navigationId += 1;
    job.committedNavigationId = undefined;
    job.contentReadyAt = undefined;
    resetScroll(job);
    job.lastNetworkActivity = Date.now();
    clearTimeout(job.settleTimer);
    if ( details.url.split('#', 1)[0] !== job.destinationURL ) { return; }
    job.committedNavigationId = job.navigationId;
    browser.tabs.executeScript(details.tabId, {
        file: '/js/queree/readiness.js',
        runAt: 'document_start',
    }).catch(( ) => { });
});

browser.webNavigation.onHistoryStateUpdated.addListener(details => {
    if ( details.frameId !== 0 ) { return; }
    const url = new URL(details.url);
    if (
        url.pathname !== '/search' ||
        [ 'www.google.com', 'www.google.com.pe' ].includes(url.hostname) === false
    ) { return; }
    browser.tabs.sendMessage(details.tabId, {
        what: 'quereeSearchURLChanged',
    }).catch(( ) => { });
});

browser.tabs.onRemoved.addListener(tabId => {
    const job = inspectionTabs.get(tabId);
    if ( job !== undefined ) {
        inspectionTabs.delete(tabId);
        finish(job, record(job, 'unresolved', [ { kind: 'inspection_closed' } ]));
        releaseSlot(job);
    }
    cancelSource(tabId);
});

browser.webNavigation.onErrorOccurred.addListener(details => {
    if ( details.frameId !== 0 ) { return; }
    const job = inspectionTabs.get(details.tabId);
    if ( job === undefined ) { return; }
    if (
        details.url === 'about:blank' ||
        details.error === 'Error code 2152398850' // NS_BINDING_ABORTED
    ) {
        return;
    }
    recoverBeforeFailure(job, {
        kind: 'navigation_failed',
        detail: details.error || '',
    });
});

browser.storage.onChanged.addListener((changes, area) => {
    if ( area !== 'local' ) { return; }
    if ( changes.quereeEnabled !== undefined || changes.quereeRequireSingleDomain !== undefined ) {
        const enabled = changes.quereeEnabled !== undefined
            ? changes.quereeEnabled.newValue !== false
            : µb.userSettings.quereeEnabled === true;
        notifyEnabledChanged(enabled);
    }
    if ( changes.quereeSimultaneousInspections !== undefined ) {
        dispatch();
    }
    if ( changes.quereeCleanHistory !== undefined ) {
        setInspectionHistoryEnabled(changes.quereeCleanHistory.newValue === true);
    }
});

onBroadcast(message => {
    if ( message.what === 'staticFilteringDataChanged' ) {
        refreshProfile(message);
    }
});

const recoverInspectionTabs = startInspectionTabRecovery(
    tabId => inspectionTabs.get(tabId)?.finished === false
);
