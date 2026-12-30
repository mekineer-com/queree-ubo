/*******************************************************************************

    Quer.ee inspection controller
    Copyright (C) 2026-present Marcos

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

*/

/* globals browser */

import { affiliateLinkSources, promotionSources } from './vendor/website-lists.js';
import {
    beginInspectionHistory,
    discardInspectionHistory,
    finishInspectionHistory,
    observeHistoryCommit,
    setInspectionHistoryEnabled,
    trackInspectionRedirect,
} from './inspection-history.js';
import {
    braveRelayURL,
    canonicalPageURL,
    createDecisionCache,
    decisionPolicyFingerprint,
    isGoogleRelay,
    isSearchResultsPage,
    needsCharacteristicChecks,
    sharedDecisionCompatibility,
    titleTag,
    withoutTextDirective,
} from './decision-cache.js';
import commerceFingerprints, { commerceEngineSource, commerceFingerprintsSHA256, commerceFingerprintsSource } from './vendor/commerce-fingerprints.js';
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
import { eligibilityExceptions, initializeAdProfileAssets, requiredLists, requiredMalwareLists } from './ad-profile.js';
import { enqueueObservations, getContributionEpoch, lookupSharedObservations } from './contribution.js';
import {
    getMalwareGeneration,
    loadMalwareEngine,
    matchMalwareHeaders,
    matchMalwareRequest,
    refreshMalwareEngine,
    resetMalwareEngine,
} from './malware-profile.js';
import { listedAffiliateLinkReasons, listedPromotionalURLReasons, urlPatternMatcher } from './website-lists.js';
import {
    loadPolicyFrame,
    policyCommand,
    policyFrame,
    waitForPolicyEngine,
} from './policy-frame.js';
import {
    loadTrackingEngine, matchTrackingRequest, refreshTrackingEngine, resetTrackingEngine,
} from './tracking-profile.js';
import {
    markInspectionTab,
    startInspectionTabRecovery,
} from './inspection-tab-recovery.js';
import { matchPersonalCategory, personalDisplayRecord } from './personal-categories.js';
import {
    restrictedSourceNamespaceFromHostname,
    restrictedSourceNamespaces,
} from './restricted-namespaces.js';
import { trackingAssetKey, trackingSource } from './tracking-sources.js';
import assets from '../assets.js';
import cacheStorage from '../cachestorage.js';
import { communityDomainFromHostname } from './community-domains.js';
import { createMobileInspectionTabs } from './mobile-inspection-tabs.js';
import { createRetainedInspectionTabs } from './retained-inspection-tabs.js';
import { detect } from './vendor/opentechalyzer/detect/engine.js';
import { domainFromHostname } from '../uri-utils.js';
import { isLANAddress } from '../static-net-filtering.js';
import { normalizeShareableURL } from './contribution-core.js';
import { onBroadcast } from '../broadcast.js';
import publicSuffixList from '../publicsuffix.js';
import µb from '../background.js';

export { searchPageURL };

const profileId = 'queree-ads';
const inspectionPollInterval = 3000;
const scrollInterval = 750;
const scrollLimit = 20;
const observationPeriod = 20000;
const inspectionTimeout = 80000;
const failureGrace = 30000;
const profilePreparationTimeout = 90000;
const queueStallTimeout = inspectionTimeout + 10000;
const resourceCleanupTimeout = 5000;
const maxSimultaneousInspections = 8;
const maxAwaySearches = 2;
const mobileTabs = createMobileInspectionTabs({
    browser,
    enabled: () => settings().enabled,
    limit: () => settings().simultaneousInspections,
    wake: () => dispatch(),
    beforeDiscover: () => retainedTabs.beforeDiscover(),
    changed: state => {
        mobileStateRevision = state.revision;
        queueMicrotask(() => {
            dispatch();
            browser.tabs.query({}).then(tabs => {
                if ( state.revision !== mobileStateRevision ) { return; }
                for ( const tab of tabs ) {
                    if ( tab.incognito ) { continue; }
                    browser.tabs.sendMessage(tab.id, {
                        what: 'quereeMobileInspectionState', ...state,
                    }).catch(() => {});
                }
            }).catch(() => {});
        });
    },
});

export async function getMobileInspectionState() {
    return mobileTabs.status();
}

export async function prepareMobileInspections(sourceId) {
    await µb.isReadyPromise;
    const tab = await browser.tabs.get(sourceId).catch(() => undefined);
    if ( tab?.incognito !== false || tab.active !== true ||
        /^https:\/\/(?:www\.google\.com(?:\.pe)?|www\.bing\.com(?:\/news)?|www\.ecosia\.org|search\.brave\.com)\/search(?:[?#]|$)/.test(tab.url) === false ) {
        return { problem: 'source_unavailable' };
    }
    return mobileTabs.prepare(sourceId);
}
const commerceConfidence = 50;
const challengeTitle = /^\s*(?:just a moment|attention required|verify you are human|prove your humanity)[.!\u2026]*(?:\s*\|\s*Cloudflare)?\s*$/i;
const shoppingDomainLists = domainIndexData.categories.shopping_domain;
const scamDomainLists = domainIndexData.categories.scam_domain;
const adultDomainLists = domainIndexData.categories.adult_domain;
const corporateDomainLists = domainIndexData.categories.commercial_corporate;
const governmentDomainLists = domainIndexData.categories.government_education;
const institutionalDomainLists = domainIndexData.categories.professional_publication;
const publicInterestDomainLists = domainIndexData.categories.public_interest_organization;
const deterministicProfile = {
    domain_index: {
        sha256: domainIndexData.sha256,
        byte_length: domainIndexData.byte_length,
    },
    engine: commerceEngineSource,
    fingerprints: {
        source: commerceFingerprintsSource,
        sha256: commerceFingerprintsSHA256,
    },
    malware_lists: requiredMalwareLists,
    tracking_lists: [ trackingSource ],
    shopping_lists: shoppingDomainLists.map(item => ({
        name: item.name,
        sha256: item.sha256,
    })),
    scam_lists: scamDomainLists.map(({ name, sha256 }) => ({ name, sha256 })),
    adult_lists: adultDomainLists.map(({ name, sha256 }) => ({ name, sha256 })),
    url_pattern_matcher: urlPatternMatcher,
    promotion_lists: promotionSources.map(({ name, sha256 }) => ({ name, sha256 })),
    affiliate_link_lists: affiliateLinkSources.map(({ name, sha256 }) => ({ name, sha256 })),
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

const inspectionTabs = new Map();
const { promise: retainedSettingsReady, resolve: allowRetainedRecovery } = Promise.withResolvers();
const retainedTabs = createRetainedInspectionTabs({
    browser,
    async canRestore() {
        await retainedSettingsReady;
        const { os } = await browser.runtime.getPlatformInfo();
        return os === 'android' && µb.hiddenSettings.quereeKeepUnresolvedTabs === true;
    },
    adopt(record) {
        mobileTabs.adopt(record.tabId);
        inspectionTabs.set(record.tabId, {
            tabId: record.tabId, sourceTabId: record.sourceTabId, sourcePageURL: record.sourcePageURL,
            url: record.url, mobileTab: true, finished: true, kept: true,
            started: false, requests: new Set(), restored: true,
        });
    },
    release(tabId) {
        const job = inspectionTabs.get(tabId);
        if ( job?.kept ) { releaseKeptInspection(job); }
    },
    discard(tabId) {
        const job = inspectionTabs.get(tabId);
        if ( job?.kept ) {
            job.kept = false;
            inspectionTabs.delete(tabId);
        }
        mobileTabs.forget(tabId, true);
    },
});

export function restoreRetainedInspectionsAtStartup() {
    // Full readiness includes the startup work that needs these owners.
    allowRetainedRecovery();
    return retainedTabs.wait();
}

const inspectionPopups = new Set();
const pendingJobs = [];
let queueTimer;
const sourceJobs = new Map();
const sourceStates = new Map();
const sourceAdmissions = new Map();
const sessionMalware = new Map();
let settingsRevision = 0;
// Retained-tab links must not outlive debug-off cleanup.
let inspectionTabGeneration = 0;
let mobileStateRevision;

let activeJobs = 0;
let dispatchPaused = false;
let engineReady;
let policyGeneration = 0;
let profile;
let pendingProfileUpdate;
let profileRefresh;

function now() {
    return new Date().toISOString();
}

function settings() {
    return {
        enabled: µb.userSettings.quereeEnabled === true,
        requireSingleDomain: µb.userSettings.quereeRequireSingleDomain === true,
        lenientSingleDomain: µb.userSettings.quereeLenientSingleDomain === true,
        excludeAdvertisingSignals: µb.userSettings.quereeExcludeAdvertisingSignals === true,
        excludeCrossSiteTracking: µb.userSettings.quereeExcludeCrossSiteTracking === true,
        excludeShoppingSignals: µb.userSettings.quereeExcludeShoppingSignals === true,
        cleanHistory: µb.userSettings.quereeCleanHistory === true,
        personalCategories: µb.userSettings.quereePersonalCategories,
        sourceControls: {
            commercial_corporate:
                µb.userSettings.quereeIncludeCommercialCorporate === true,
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

export function settingsSnapshot() {
    return {
        ...settings(),
        keepUnresolvedTabs: µb.hiddenSettings.quereeKeepUnresolvedTabs === true,
        inspectionTabGeneration,
        revision: settingsRevision,
    };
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
        await initializeAdProfileAssets(µb, assets);
        const frame = await waitForPolicyEngine();
        const lists = await Promise.all(requiredLists.map(key =>
            µb.getCompiledFilterList(key, { favorLocal: true })
        ));
        if ( lists.some(details =>
            typeof details.content !== 'string' ||
            details.content.includes('NETWORK_FILTERS:GOOD') === false
        ) ) {
            throw new Error('Quer.ee filter profile is incomplete');
        }
        const compiledLists = profileCompiledLists(lists);
        const pslSelfie = structuredClone(publicSuffixList.toSelfie?.() ?? null);
        const version = await sha256([ ...compiledLists, JSON.stringify(pslSelfie) ]);
        if ( generation !== policyGeneration ) {
            throw new Error('Quer.ee filter profile changed while loading');
        }
        await loadPolicyFrame(frame, {
            compiledLists,
            pslSelfie,
        });
        if ( generation !== policyGeneration ) {
            throw new Error('Quer.ee filter profile changed while loading');
        }
        profile = { id: profileId, version };
        return frame;
    })();
    const handled = promise.catch(reason => {
        if ( engineReady === handled ) { engineReady = undefined; }
        throw reason;
    });
    engineReady = handled;
    return engineReady;
}

function record(job, verdict, reasons = []) {
    const known = job.exclusionReasons || [];
    // A failed display check cannot undo an observed index exclusion.
    const incomplete = verdict === 'unresolved' && known.length !== 0 && job.cancelled !== true;
    const finalURL = incomplete ? inspectionDestinationURL(job) : job.observedURL;
    return {
        id: job.id,
        url: finalURL || job.url,
        original_url: job.url,
        final_url: finalURL,
        result_title: job.result_title,
        result_description: job.result_description,
        contribution_epoch: job.localConnection ? undefined : job.contributionEpoch,
        shared_compatibility: job.sharedCompatibility,
        verdict: incomplete ? 'exclude' : verdict,
        reasons: incomplete ? known : verdict === 'unresolved' ? reasons
            : [ ...known, ...reasons.filter(reason => known.some(item => item.kind === reason.kind) === false) ],
        ...(incomplete ? { inspection_error: reasons[0] } : {}),
        checks_complete: false,
        profile: job.profile,
        deterministic_profile: deterministicProfile,
        ...(job.shoppingEvidence !== undefined
            ? { shopping_evidence: job.shoppingEvidence } : {}),
        ...(typeof job.shoppingSignals === 'boolean'
            ? { shopping_signals: job.shoppingSignals } : {}),
        source_categories: job.sourceCategories || [],
        observed_at: now(),
    };
}

function inspectionDestinationURL(job) {
    return job.observedURL || (job.destinationURL === job.url.split('#', 1)[0]
        ? job.url : job.destinationURL);
}

function exclusionRecord(job, reasons) {
    const url = inspectionDestinationURL(job);
    return { ...record(job, 'exclude', reasons), url: url || job.url, final_url: url };
}

function cachedRecord(item, observation) {
    return {
        id: item.id,
        url: item.url,
        original_url: item.original_url || item.url,
        ...observation,
        reasons: observation.reasons || [],
        cached: true,
    };
}

// Resource delivery only. Exact hosts, never inherited by subdomains.
const lenientResourceHosts = new Set([
    'fonts.googleapis.com', 'fonts.gstatic.com', // developers.google.com/fonts/docs/getting_started
    'fonts.bunny.net', // fonts.bunny.net/faq
    'upload.wikimedia.org', // wikitech.wikimedia.org/wiki/Upload.wikimedia.org
    // Flickr photo delivery, including legacy image hosts; not combo.staticflickr.com.
    'live.staticflickr.com',
    'c1.staticflickr.com', 'c2.staticflickr.com', 'c3.staticflickr.com', 'c4.staticflickr.com',
    'c5.staticflickr.com', 'c6.staticflickr.com', 'c7.staticflickr.com', 'c8.staticflickr.com',
    'farm1.staticflickr.com', 'farm2.staticflickr.com', 'farm3.staticflickr.com',
    'farm4.staticflickr.com', 'farm5.staticflickr.com', 'farm6.staticflickr.com',
    'farm7.staticflickr.com', 'farm8.staticflickr.com', 'farm9.staticflickr.com', 'farm66.staticflickr.com',
    'static.flickr.com', 'farm1.static.flickr.com', 'farm2.static.flickr.com', 'farm3.static.flickr.com',
    'farm4.static.flickr.com', 'farm5.static.flickr.com', 'farm6.static.flickr.com',
    'farm7.static.flickr.com', 'farm8.static.flickr.com', 'farm9.static.flickr.com', 'farm66.static.flickr.com',
    'tile.openstreetmap.org', 'vector.openstreetmap.org', // operations.osmfoundation.org/policies/tiles/
    'api.iconify.design', // iconify.design/docs/api/
    'code.jquery.com', // releases.jquery.com
]);

function observedSingleDomain(job, url) {
    if ( !job.requestHosts?.size ) { return {}; }
    const hostname = new URL(url).hostname;
    const domain = domainFromHostname(hostname) || hostname;
    let outside = false;
    for ( const host of job.requestHosts ) {
        if ( (domainFromHostname(host) || host) === domain ) { continue; }
        if ( !lenientResourceHosts.has(host) ) {
            return { single_domain: false, single_domain_lenient: false };
        }
        outside = true;
    }
    if ( job.requestHosts.has(hostname) ) {
        return { single_domain: !outside, single_domain_lenient: true };
    }
    return outside ? { single_domain: false } : {};
}

function withLiveLenientFailure(job, url, observation) {
    // An unlisted host settles Lenient even before the page finishes loading.
    if ( observation && !observation.domain_only && observation.single_domain_lenient !== false &&
        observedSingleDomain(job, url).single_domain_lenient === false ) {
        return { ...observation, single_domain_lenient: false, correctedCacheVerdict: observation.verdict };
    }
    return observation;
}

function reusePreservesCharacteristics(job, url, observation) {
    // Display overrides can reveal a positive finding, but cannot erase it.
    const seen = observedSingleDomain(job, url);
    return (job.shoppingSignals !== true || observation.shopping_signals === true) &&
        (seen.single_domain !== false || observation.single_domain === false) &&
        (seen.single_domain_lenient !== false || observation.single_domain_lenient !== true);
}

async function candidateRecord(job, navigationId, url) {
    if ( job.recovery?.reason !== undefined ) { return; }
    const recovery = job.recovery;
    let document;
    let documentError;
    const capture = job.captureDocument === true && job.trackingFailure === undefined &&
        (job.relay !== 'Google' || (job.publisherURL && normalizeShareableURL(url) !== undefined)) &&
        !isSearchResultsPage(url) &&
        !job.exclusionReasons?.length &&
        job.sourceCategories?.includes('commercial_corporate') !== true;
    if ( capture && job.localConnection ) {
        documentError = 'Local-network page not captured';
    } else if ( capture ) {
        try {
            [ document ] = await browser.tabs.executeScript(job.tabId, {
                file: '/js/queree/document-capture.js',
                runAt: 'document_end',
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
    if ( challengeTitle.test(tab.title || '') ) {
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
    const result = record(job, job.exclusionReasons?.length ? 'exclude' : 'candidate');
    result.checks_complete = job.trackingFailure === undefined;
    if ( job.trackingFailure !== undefined ) {
        result.inspection_error = { kind: 'tracking_profile_unavailable', detail: job.trackingFailure };
    }
    result.shopping_signals = job.shoppingSignals === true;
    result.url = result.final_url = withoutTextDirective(tab.url);
    Object.assign(result, observedSingleDomain(job, tab.url));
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
        if ( job.slotReleased || (inspectionTabs.get(job.tabId) === job && job.kept !== true) ) { return; }
        job.slotReleased = true;
        activeJobs -= 1;
        dispatch();
    });
}

async function cleanupJobResources(job) {
    if ( job.kept === true ) {
        // The user may explore this page; stop inspection-only history tracking.
        discardInspectionHistory(job.tabId);
        if ( job.mobileTab === true ) { mobileTabs.keep(job.tabId); }
        return true;
    }
    if ( job.mobileTab === true ) {
        const cleaned = await mobileTabs.release(job.tabId);
        // The pool may already have lent this ID to the next job.
        if ( inspectionTabs.get(job.tabId) === job ) { inspectionTabs.delete(job.tabId); }
        return cleaned;
    }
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
        let tabClosed = false;
        for ( let attempt = 0; attempt < 2 && tabClosed === false; attempt++ ) {
            try {
                await browser.tabs.remove(tabId);
                tabClosed = true;
            } catch {
                try {
                    const tabs = await browser.tabs.query({});
                    tabClosed = tabs.some(tab => tab.id === tabId) === false;
                } catch {
                }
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
    job.verificationDocument = false;
    // Late DNS, header and popup callbacks still belong to verification.
    job.routeId = (job.routeId || 0) + 1;
    job.requests.clear();
    job.requestAliases?.clear();
    job.requestHosts.add(new URL(job.destinationURL).hostname);
    job.contentReadyAt = undefined;
    resetScroll(job);
}

function failureDetails(job, reason) {
    if ( job.relayDocument ) { reason = { ...reason, relay: job.relayDocument }; }
    if ( job.challengeProvider !== undefined ) {
        reason = { ...reason, challenge_provider: job.challengeProvider };
    }
    if ( reason.kind === 'http_error' && job.rootHeaders?.['retry-after'] ) {
        reason = { ...reason, retry_after: job.rootHeaders['retry-after'] };
    }
    return reason;
}

function recoverBeforeFailure(job, reason) {
    if ( job.finished ) { return; }
    const markedChallenge = job.challengeProvider !== undefined;
    if ( reason.kind === 'challenge_page' ) {
        if ( !job.verificationDocument ) {
            job.verificationDocument = true;
            job.requestHosts.clear();
            job.shoppingSignals = undefined;
            job.shoppingEvidence = undefined;
            job.exclusionReasons = job.exclusionReasons?.filter(item =>
                item.request_type === undefined ||
                (item.kind !== 'advertising' && item.kind !== 'cross_site_tracking'));
        }
        if ( markedChallenge && job.statusCode >= 400 ) {
            reason = { kind: 'http_error', detail: String(job.statusCode) };
        }
    }
    reason = failureDetails(job, reason);
    if ( job.recovery?.reason !== undefined ) {
        // Keep actual failure evidence; a challenge or relay handoff can be provisional.
        if ( (job.recovery.reason.kind === 'challenge_page' &&
                (!markedChallenge || reason.kind === 'http_error')) ||
            (job.relayDocument && job.recovery.reason.kind === 'navigation_failed' &&
                !job.recovery.reason.detail && reason.kind === 'http_error') ) {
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
                job.challengeProvider === undefined &&
                challengeTitle.test(tab.title || '') === false ) {
                resumeAfterChallenge(job);
                scheduleCompletion(job, 0);
                return;
            }
        }
        finish(job, record(job, 'unresolved', [ recovery.reason ]));
    }, Math.max(0, recovery.deadline - Date.now()));
}

function finish(job, result, sharedReuse = false) {
    if ( job.finished ) { return; }
    const failure = job.recovery?.reason;
    if ( sharedReuse && result.verdict === 'candidate' &&
        [ 404, 410 ].includes(job.statusCode ?? Number(failure?.detail)) ) { return; }
    if ( result.verdict === 'candidate' && failure !== undefined &&
        !(sharedReuse && (failure.kind === 'http_error' || job.verificationDocument)) ) { return; }
    job.finished = true;
    rememberMalware(result);
    job.kept = result.verdict === 'unresolved' && job.cancelled !== true &&
        (!job.mobileTab || (job.destinationURL !== undefined && !job.mobileHop)) &&
        inspectionTabs.get(job.tabId) === job && µb.hiddenSettings.quereeKeepUnresolvedTabs === true;
    if ( job.kept ) {
        result = { ...result, inspection_tab_id: job.tabId, inspection_tab_generation: inspectionTabGeneration };
        if ( job.mobileTab === true ) {
            const reason = result.reasons?.[0] || { kind: 'unresolved' };
            const savedReason = { kind: reason.kind };
            if ( reason.relay ) { savedReason.relay = reason.relay; }
            if ( reason.kind === 'http_error' && /^\d{3}$/.test(reason.detail) ) { savedReason.detail = reason.detail; }
            if ( savedReason.detail && reason.retry_after ) {
                savedReason.retry_after = reason.retry_after;
            }
            if ( reason.challenge_provider ) { savedReason.challenge_provider = reason.challenge_provider; }
            const saved = { tabId: job.tabId, sourceTabId: job.sourceTabId,
                sourcePageURL: job.sourcePageURL, url: job.url, reason: savedReason };
            if ( job.observedURL && !job.relayDocument && (job.publisherURL || job.relay === 'Brave') ) {
                saved.final_url = job.observedURL;
            }
            retainedTabs.add(saved, () => job.kept === true && inspectionTabs.get(job.tabId) === job);
        }
    }
    clearRecovery(job);
    clearTimeout(job.timeout);
    clearTimeout(job.settleTimer);
    detachFromSource(job);
    finalizeJobResources(job).then(cleaned => {
        if ( cleaned === false ) { console.error('Quer.ee could not clean up an inspection tab'); }
    }, reason => {
        console.error('Quer.ee inspection cleanup failed', reason);
    });
    if ( job.publisherURL && !job.localConnection ) { result.publisherURL = job.publisherURL; }
    if ( result.verdict === 'exclude' && !job.loaded ) { result.urlOnly = true; }
    job.resolve(result);
    if ( (job.started === false || job.kept) && dispatchPaused === false ) { dispatch(); }
}

function releaseKeptInspection(job) {
    job.kept = false;
    if ( job.mobileTab === true ) {
        retainedTabs.remove(job.tabId);
    }
    finalizeJobResources(job).then(cleaned => {
        if ( cleaned === false ) { console.error('Quer.ee could not release a retained inspection tab'); }
    });
}

function scheduleCompletion(job, delay = inspectionPollInterval) {
    if ( job.finished || job.loaded !== true ) { return; }
    const due = Date.now() + delay;
    if ( job.settleTimer !== undefined ) {
        // A generic wakeup must not interrupt a scheduled scroll or observation.
        if ( delay >= inspectionPollInterval || due >= job.settleDue ) { return; }
        clearTimeout(job.settleTimer);
    }
    const navigationId = job.navigationId;
    job.settleDue = due;
    job.settleTimer = setTimeout(( ) => {
        job.settleTimer = undefined;
        job.settleDue = undefined;
        return completed(job, navigationId);
    }, delay);
}

function resetScroll(job) {
    clearTimeout(job.settleTimer);
    job.settleTimer = undefined;
    job.settleDue = undefined;
    job.scrollSteps = 0;
    job.scrollEndAt = undefined;
    job.scrollDone = false;
    job.readyNavigationId = undefined;
    job.earlyCommerce = false;
}

async function advanceScroll(job, navigationId) {
    if ( job.scrollPending || job.scrollDone ) {
        scheduleCompletion(job);
        return;
    }
    job.scrollPending = true;
    const recovery = job.recovery;
    const routeId = job.routeId;
    let state;
    try {
        [ state ] = await browser.tabs.executeScript(job.tabId, {
            file: '/js/queree/scroll.js',
            runAt: 'document_end',
        });
    } catch {
        if (
            job.finished || job.navigationId !== navigationId || job.recovery !== recovery ||
            job.loaded !== true
        ) { return; }
        finish(job, record(job, 'unresolved', [ { kind: 'scroll_unavailable' } ]));
        return;
    } finally {
        job.scrollPending = false;
    }
    // Section changes invalidate URL snapshots, not successful moves in this sample.
    if (
        job.finished || (job.navigationId !== navigationId &&
            (job.routeId !== routeId || state?.moved !== true)) || job.recovery !== recovery ||
        job.loaded !== true
    ) { return; }
    if ( state?.moved === true ) {
        job.scrollSteps += 1;
        job.scrollEndAt = undefined;
        job.contentReadyAt = undefined;
        if ( job.scrollSteps >= scrollLimit ) { job.scrollDone = true; }
        scheduleCompletion(job, job.scrollDone ? 0 : scrollInterval);
        return;
    }
    if ( state?.moved !== false ) {
        finish(job, record(job, 'unresolved', [ { kind: 'scroll_unavailable' } ]));
        return;
    }
    if ( job.scrollEndAt === undefined ) {
        job.scrollEndAt = Date.now();
        scheduleCompletion(job);
        return;
    }
    const remaining = inspectionPollInterval - (Date.now() - job.scrollEndAt);
    if ( remaining > 0 ) {
        scheduleCompletion(job, remaining);
        return;
    }
    job.scrollDone = true;
    job.contentReadyAt = undefined;
    scheduleCompletion(job, 0);
}

async function commerceDecision(job, navigationId, url) {
    let state;
    try {
        await browser.tabs.executeScript(job.tabId, {
            file: '/js/queree/inspection-dom.js',
            runAt: 'document_end',
        });
        if ( job.finished || job.navigationId !== navigationId ) { return; }
        await browser.tabs.executeScript(job.tabId, {
            file: '/js/queree/vendor/commerce-signals.js',
            runAt: 'document_end',
        });
        if ( job.finished || job.navigationId !== navigationId ) { return; }
        [ state ] = await browser.tabs.executeScript(job.tabId, {
            file: '/js/queree/commerce-probe.js',
            runAt: 'document_end',
        });
    } catch {
        return { kind: 'commerce_probe_unavailable' };
    }
    if (
        job.finished || job.navigationId !== navigationId ||
        job.loaded !== true
    ) { return; }
    if ( state?.url !== url ) { return { kind: 'stale_observation' }; }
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
    const shoppingEvidence = {
        software: selectCommerceDetection(detections) !== undefined,
        ...state.shoppingEvidence,
    };
    const reasons = listedAffiliateLinkReasons(state.outboundURLs);
    if ( state.sponsoredLinks.length !== 0 ) {
        reasons.push({ kind: 'affiliate_link', relation: 'sponsored', links: state.sponsoredLinks });
    }
    if ( shoppingEvidence.product_offer && shoppingEvidence.purchase ) {
        reasons.push({ kind: 'commercial_store', rule: 'product-offer-and-purchase' });
    }
    return {
        kind: 'shopping_signals',
        shopping_signals: shoppingEvidence.software || shoppingEvidence.product_offer ||
            listedSourceDomainReasons(url, shoppingDomainLists).length !== 0,
        shopping_evidence: shoppingEvidence,
        reasons,
    };
}

function selectCommerceDetection(detections) {
    return detections.find(item =>
        item.categories.includes('ecommerce') && item.name !== 'Cart Functionality'
    );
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
        tab.url.split('#', 1)[0] !== job.destinationURL
    ) {
        return;
    }
    const url = withoutTextDirective(tab.url);
    // A tab snapshot can see a new fragment before its navigation notification.
    if ( job.observedURL !== undefined && url !== job.observedURL && finishPersonalHide(job, url) ) { return; }
    if ( job.challengeProvider !== undefined ) {
        recoverBeforeFailure(job, { kind: 'challenge_page' });
        return;
    }
    if ( challengeTitle.test(tab.title || '') ) {
        recoverBeforeFailure(job, { kind: 'challenge_page' });
        scheduleCompletion(job);
        return;
    }
    if ( job.recovery?.reason?.kind === 'challenge_page' ) {
        resumeAfterChallenge(job);
        recovery = job.recovery;
    }
    if ( job.statusCode === undefined ) {
        if ( job.responseReloaded || recovery?.reason !== undefined ) { return; }
        // A service worker can hide tab-linked response headers. Obtain a real
        // response with one native hard reload, keeping the original deadline.
        job.responseReloaded = true;
        try {
            await browser.tabs.reload(job.tabId, { bypassCache: true });
        } catch (reason) {
            if ( job.finished || job.navigationId !== navigationId || job.recovery !== recovery ) { return; }
            recoverBeforeFailure(job, { kind: 'navigation_failed', detail: String(reason) });
        }
        return;
    }
    if ( Number(job.statusCode) >= 400 ) {
        recoverBeforeFailure(job, {
            kind: 'http_error',
            detail: String(job.statusCode),
        });
        return;
    }
    if ( job.recovery?.reason !== undefined ) { return; }
    if ( job.destinationCacheNavigationId === navigationId ) {
        job.destinationCacheNavigationId = undefined;
        await finishSavedDestination(job, tab.url);
        if ( job.finished || job.navigationId !== navigationId || job.recovery !== recovery ) { return; }
    }
    // Skip the DOM walk between moves, but confirm the page is readable before
    // treating a stalled scroll as the bottom.
    if ( job.scrollDone !== true && job.scrollEndAt === undefined && job.readyNavigationId === navigationId ) {
        await advanceScroll(job, navigationId);
        return;
    }
    let state;
    try {
        await browser.tabs.executeScript(job.tabId, {
            file: '/js/queree/inspection-dom.js',
            runAt: 'document_start',
        });
        if ( job.finished || job.navigationId !== navigationId || job.recovery !== recovery ) { return; }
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
    if ( state?.content !== true ) {
        job.contentReadyAt = undefined;
    }
    if ( state?.url !== url || state.complete !== true || state.content !== true ) {
        scheduleCompletion(job);
        return;
    }
    if ( job.scrollDone !== true ) {
        job.readyNavigationId = navigationId;
        await advanceScroll(job, navigationId);
        return;
    }
    job.contentReadyAt ??= Date.now();
    let remaining = observationPeriod - (Date.now() - job.contentReadyAt);
    const early = remaining > 0;
    if ( early && job.earlyCommerce ) {
        scheduleCompletion(job, remaining);
        return;
    }
    if ( early ) { job.earlyCommerce = 'pending'; }
    const commerce = await commerceDecision(job, navigationId, url);
    if ( job.finished || job.navigationId !== navigationId || job.recovery !== recovery ||
        job.loaded !== true ) { return; }
    if ( early ) { job.earlyCommerce = true; }
    if ( commerce?.kind === 'shopping_signals' ) {
        if ( commerce.shopping_signals === true || early === false ) {
            job.shoppingSignals = job.shoppingSignals === true || commerce.shopping_signals;
        }
        if ( commerce.shopping_evidence !== undefined && (early === false ||
            commerce.shopping_evidence.software || commerce.shopping_evidence.product_offer) ) {
            job.shoppingEvidence = job.shoppingEvidence === undefined ? commerce.shopping_evidence
                : Object.fromEntries(Object.entries(commerce.shopping_evidence)
                    .map(([ key, value ]) => [ key, value || job.shoppingEvidence[key] === true ]));
        }
        if ( commerce.reasons.length !== 0 ) { rememberExclusion(job, commerce.reasons); }
        if ( early && job.exclusionReasons?.length &&
            (commerce.reasons.length !== 0 || commerce.shopping_signals === true) ) {
            if ( observeExclusion(job, []) ) { return; }
        }
    } else if ( early === false && commerce !== undefined ) {
        finish(job, record(job, 'unresolved', [ commerce ]));
        return;
    }
    if ( early ) {
        remaining = observationPeriod - (Date.now() - job.contentReadyAt);
        scheduleCompletion(job, Math.max(0, remaining));
        return;
    }
    const result = await candidateRecord(job, navigationId, url);
    if ( result !== undefined ) { finish(job, result); }
}

async function start(job) {
    job.started = true;
    activeJobs += 1;
    job.timeout = setTimeout(( ) => {
        finish(job, record(job, 'unresolved', [ job.recovery?.reason || { kind: 'incomplete_load' } ]));
    }, inspectionTimeout);
    try {
        if ( mobileTabs.android ) {
            job.mobileTab = true;
            job.tabId = mobileTabs.acquire();
            inspectionTabs.set(job.tabId, job);
            await launchMobileInspection(job.tabId, job.url);
            return;
        }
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
            kind: job.mobileTab !== true && job.tabPromise === undefined
                ? 'inspection_context_failed'
                : 'navigation_failed',
            detail: reason instanceof Error ? reason.message : String(reason),
        } ]));
    }
}

function launchMobileInspection(tabId, target) {
    return browser.tabs.update(tabId, {
        url: browser.runtime.getURL('queree-inspection.html') + '?url=' + encodeURIComponent(target),
    });
}

function dispatch() {
    if ( pendingJobs.length !== 0 && mobilePoolUnavailable() ) {
        const unavailable = [];
        for ( let i = pendingJobs.length - 1; i >= 0; i-- ) {
            if ( pendingJobs[i].finished !== true && pendingJobs[i].sharedLookups.size ) { continue; }
            const [ job ] = pendingJobs.splice(i, 1);
            if ( job.finished !== true ) { unavailable.push(job); }
        }
        if ( unavailable.length !== 0 ) { cancelJobs(unavailable, 'private_tab_needed'); }
        return;
    }
    const limit = settings().simultaneousInspections;
    const activeBefore = activeJobs;
    while ( activeJobs < limit && pendingJobs.length !== 0 ) {
        if ( mobileTabs.android && mobileTabs.available === 0 ) { break; }
        const job = pendingJobs.shift();
        if ( job.finished ) { continue; }
        start(job);
    }
    while ( pendingJobs[0]?.finished === true ) { pendingJobs.shift(); }
    const awaitingPrivateTabs = mobileTabs.android && mobileTabs.size === 0 &&
        mobileTabs.replenishing && mobileTabs.refillDeferred !== true;
    if ( activeJobs !== activeBefore || pendingJobs.length === 0 ) {
        clearTimeout(queueTimer);
        queueTimer = undefined;
    }
    // Active setup alone does not start the timer; visibility deferral still gets a deadline.
    if ( pendingJobs.length !== 0 && awaitingPrivateTabs !== true ) {
        queueTimer ??= setTimeout(( ) => {
            queueTimer = undefined;
            cancelJobs(pendingJobs.splice(0), 'inspection_queue_stalled');
        }, queueStallTimeout);
    }
}

function mobilePoolUnavailable() {
    return mobileTabs.android === true && mobileTabs.size === 0 &&
        mobileTabs.replenishing !== true && mobileTabs.refillDeferred !== true;
}

function enqueue(sourceTabId, sourceWindowId, item, batchJobs, sharedLookup) {
    let jobs = sourceJobs.get(sourceTabId);
    if ( jobs === undefined ) {
        jobs = new Set();
        sourceJobs.set(sourceTabId, jobs);
    }
    // A reload changes result IDs, not the page already being inspected.
    for ( const job of jobs ) {
        if ( job.url === item.url && job.contributionEpoch === item.contributionEpoch ) {
            batchJobs.add(job);
            job.sharedLookups.add(sharedLookup);
            return job.promise;
        }
    }
    const { promise, resolve } = Promise.withResolvers();
    const job = {
        id: item.id,
        url: item.url,
        nextURL: item.url,
        relay: item.relay,
        braveBatch: item.braveBatch,
        bravePage: item.bravePage,
        result_title: item.result_title,
        result_description: item.result_description,
        sourceTabId,
        sourceWindowId,
        sourcePageURL: item.sourcePageURL,
        promise,
        resolve,
        started: false,
        finished: false,
        requests: new Set(),
        requestHosts: new Set(),
        rootHeaders: {},
        xRobotsTags: [],
        setCookies: [],
        sourceControls: item.sourceControls,
        cleanHistory: settings().cleanHistory,
        captureDocument: item.captureDocument === true,
        trackingFailure: item.trackingFailure,
        exclusionReasons: item.exclusionReasons,
        contributionEpoch: item.contributionEpoch,
        sharedCompatibility: item.sharedCompatibility,
        profile: profile && { id: profile.id, version: profile.version },
        sourceCategories: item.sourceCategories || [],
        navigationId: 0,
        scrollSteps: 0,
        scrollDone: false,
        sharedLookups: new Set([ sharedLookup ]),
    };
    batchJobs.add(job);
    jobs.add(job);
    pendingJobs.push(job);
    dispatch();
    return promise;
}

function sourceDecision(rawURL, controls) {
    let url;
    try {
        url = new URL(rawURL);
    } catch {
        return;
    }
    const communityDomain = communityDomainFromHostname(url.hostname);
    if ( communityDomain !== undefined ) {
        const category = 'community_contribution';
        return {
            categories: [ category ],
            reasons: [ { kind: 'source_category', category, matched_hostname: communityDomain } ],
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
        [ 'government_education', governmentDomainLists ],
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

function safetyExclusionReasons(rawURL) {
    return [
        ...listedDomainReasons(rawURL, adultDomainLists, 'adult_domain'),
        ...listedDomainReasons(rawURL, scamDomainLists, 'scam'),
    ];
}

function searchPageURL(rawURL) {
    const url = new URL(rawURL);
    const bing = url.hostname === 'www.bing.com';
    const ecosia = url.hostname === 'www.ecosia.org';
    const brave = url.protocol === 'https:' && url.hostname === 'search.brave.com' && url.pathname === '/search';
    if ( bing === false && ecosia === false && brave === false && /(^|\.)google\./.test(url.hostname) === false ) {
        url.hash = '';
        return url.href;
    }
    // Keep identity keys and query normalization aligned with the content-script adapters.
    const keys = bing ? [ 'q', 'filters', 'qft', 'scope', 'cc', 'setlang', 'mkt', 'adlt' ]
        : ecosia ? [ 'q', 'freshness' ]
            : brave ? [ 'q', 'tf', 'goggles_id', 'country', 'search_lang', 'safesearch', 'show_local' ]
                : [ 'q', 'tbs', 'tbm', 'udm', 'safe', 'filter', 'nfpr', 'lr', 'cr', 'gl', 'hl',
            'as_q', 'as_epq', 'as_oq', 'as_eq', 'as_sitesearch', 'as_occt', 'as_filetype', 'as_rights' ];
    const stable = new URL(`${url.origin}${url.pathname}`);
    for ( const key of keys ) {
        for ( const value of url.searchParams.getAll(key) ) {
            stable.searchParams.append(key, key === 'q' ? value.trim() : value);
        }
    }
    const offsetKey = bing ? 'first' : ecosia ? 'p' : brave ? 'offset' : 'start';
    const offset = Number(url.searchParams.get(offsetKey));
    if ( offset !== 0 ) { stable.searchParams.set(offsetKey, String(offset)); }
    return stable.href;
}

export async function inspectResults(
    sourceTabId,
    items,
    batchId,
    sourceURL,
    restoreOnly = false
) {
    if ( inspectionTabs.has(sourceTabId) ) { return []; }
    recoverInspectionTabs();
    const admission = sourceAdmissions.get(sourceTabId) || { kind: 'source_changed', pending: 0 };
    admission.pending += 1;
    sourceAdmissions.set(sourceTabId, admission);
    let sourceTab;
    let currentSettings;
    try {
        await µb.isReadyPromise;
        if ( settings().enabled === false ) { return []; }
        await mobileTabs.initialize();
        if ( mobileTabs.android ) { await mobileTabs.status(); }
        do {
            while ( profileRefresh !== undefined ) { await profileRefresh; }
            sourceTab = await browser.tabs.get(sourceTabId).catch(( ) => undefined);
        } while ( profileRefresh !== undefined );
        if ( sourceTab?.incognito ) { return []; }
        const kind = sourceAdmissions.get(sourceTabId) !== admission ? admission.kind
            : sourceTab === undefined ? 'source_closed'
                : sourceURL !== undefined && searchPageURL(sourceTab.url) !== searchPageURL(sourceURL)
                    ? 'source_changed' : undefined;
        if ( kind !== undefined ) {
            return items.map(item => record(item, 'unresolved', [ { kind } ]));
        }
        currentSettings = settings();
        if ( currentSettings.enabled === false ) { return []; }
        setInspectionHistoryEnabled(currentSettings.cleanHistory);
    } finally {
        admission.pending -= 1;
        if ( admission.pending === 0 && sourceAdmissions.get(sourceTabId) === admission ) {
            sourceAdmissions.delete(sourceTabId);
        }
    }
    const pageURL = searchPageURL(sourceTab.url);
    const previous = sourceStates.get(sourceTabId);
    const sameSearch = previous?.pageURL === pageURL &&
        previous.policyGeneration === policyGeneration &&
        previous.malwareGeneration === getMalwareGeneration();
    if ( sameSearch ) {
        if ( previous.batchId === batchId ) { return previous.promise; }
        const pending = previous.batches.get(batchId);
        if ( pending !== undefined ) { return pending; }
    }
    let source = previous;
    if ( sameSearch === false || previous.pending === false ) {
        cancelSourceWork(sourceTabId, 'source_changed');
        source = {
            generation: 0, pageURL, policyGeneration,
            malwareGeneration: getMalwareGeneration(), batches: new Map(),
        };
        sourceStates.set(sourceTabId, source);
    }
    source.batchId = batchId;
    source.pending = true;
    source.promise = inspectBatch(sourceTab, items, batchId, source, currentSettings, restoreOnly)
        .catch(reason => items.map(item => record(item, 'unresolved', [ {
            kind: 'inspection_failed', detail: String(reason),
        } ])))
        .then(results => results.map(result => personalDisplayRecord(
            mobileTabs.android && µb.hiddenSettings?.quereeKeepUnresolvedTabs === true
                ? preserveRetainedInspectionLink(sourceTabId, pageURL, result) : result,
            currentSettings.personalCategories
        )))
        .finally(( ) => {
            source.batches.delete(batchId);
            source.pending = source.batches.size !== 0;
            releaseIdleProfile();
        });
    source.batches.set(batchId, source.promise);
    return source.promise;
}

// Firefox's default extensions.webextensions.restrictedDomains. No extension API
// exposes the preference; keep in sync with modules/libpref/init/all.js upstream.
const firefoxRestrictedHosts = new Set([
    'accounts-static.cdn.mozilla.net', 'accounts.firefox.com',
    'addons.cdn.mozilla.net', 'addons.mozilla.org',
    'api.accounts.firefox.com', 'content.cdn.mozilla.net',
    'discovery.addons.mozilla.org', 'oauth.accounts.firefox.com',
    'profile.accounts.firefox.com', 'support.mozilla.org', 'sync.services.mozilla.com',
]);

async function prepareProfile(promise, deadline) {
    let timer;
    try {
        return await Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Filter profile preparation timed out')),
                    Math.max(0, deadline - Date.now()));
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

// The deterministic profile is fixed for this controller's lifetime.
let cacheFingerprintPromise;
let sharedCompatibilityPromise;

function relayEngine(rawURL, relay) {
    if ( braveRelayURL.test(rawURL) ) { return 'Brave'; }
    if ( relay === 'Google' && isGoogleRelay(new URL(rawURL)) ) { return 'Google'; }
}

async function inspectBatch(sourceTab, allItems, batchId, source, currentSettings, restoreOnly = false) {
    const batchStartedAt = Date.now();
    const sourceTabId = sourceTab.id;
    // Brave results can reuse and populate the local cache, but never contribute.
    const sourceHost = new URL(sourceTab.url).hostname;
    const brave = sourceHost === 'search.brave.com';
    const google = sourceHost === 'www.google.com' || sourceHost === 'www.google.com.pe';
    const sourceGeneration = source.generation;
    const expectedPolicyGeneration = policyGeneration;
    const expectedMalwareGeneration = getMalwareGeneration();
    const staleBatchReason = ( ) => {
        if ( source.generation !== sourceGeneration ) { return 'source_changed'; }
        if ( settings().enabled === false ) { return 'filtering_disabled'; }
        if ( policyGeneration !== expectedPolicyGeneration ||
            getMalwareGeneration() !== expectedMalwareGeneration ) {
            return 'profile_updated';
        }
    };
    const cacheFingerprint = await (cacheFingerprintPromise ??=
        decisionPolicyFingerprint(deterministicProfile));
    let completed = 0;
    const report = result => {
        completed += 1;
        if ( source.generation !== sourceGeneration ) { return result; }
        if ( mobileTabs.android === true && µb.hiddenSettings?.quereeKeepUnresolvedTabs === true ) {
            if ( staleBatchReason() === undefined &&
                (result.verdict !== 'unresolved' || result.inspection_tab_id !== undefined) ) {
                retainedTabs.supersede(sourceTabId, source.pageURL, result.original_url || result.url, result.inspection_tab_id);
            }
            result = preserveRetainedInspectionLink(sourceTabId, source.pageURL, result);
        }
        browser.tabs.sendMessage(sourceTabId, {
            what: 'quereeInspectionProgress',
            batchId,
            completed,
            total: allItems.length,
            decision: {
                id: result.id,
                verdict: result.verdict,
                reasons: result.reasons,
                single_domain: result.single_domain,
                single_domain_lenient: result.single_domain_lenient,
                shopping_signals: result.shopping_signals,
                domain_only: result.domain_only,
                checks_complete: result.checks_complete,
                inspection_error: result.inspection_error,
                inspection_tab_id: result.inspection_tab_id,
                inspection_tab_generation: result.inspection_tab_generation,
                cached: result.cached,
                publisher_url: result.publisher_url,
                // A direct result can also point to the unsafe page after a publisher redirect.
                url: result.reasons?.some(reason => reason.kind === 'malware') ? result.url : undefined,
                matched_by_title: result.matched_by_title,
                title_tag: result.title_tag,
                personal_category: personalDisplayRecord(result, currentSettings.personalCategories).personal_category,
            },
        }).catch(( ) => { });
        return result;
    };
    const unavailable = (item, kind, detail) => record(item, 'unresolved',
        [ detail === undefined ? { kind } : { kind, detail } ]);
    const tags = new Set();
    if ( brave || google ) {
        allItems = await Promise.all(allItems.map(async item => {
            const url = URL.parse(item.url);
            if ( !url ) { return item; }
            const relay = brave ? relayEngine(item.url) : isGoogleRelay(url) ? 'Google' : undefined;
            const host = item.result_host;
            if ( !host || !item.result_title || item.sourceReasons?.length ||
                (!relay && host !== url.hostname) ) {
                return relay ? { ...item, relay } : item;
            }
            const tag = await titleTag(host, item.result_title);
            // A live Brave search can still obtain a usable link, unlike an old open page.
            if ( relay && (google || restoreOnly) ) { tags.add(tag); }
            return { ...item, relay, tag };
        }));
        // Two results can share a title even before we know both addresses.
        const seen = new Set();
        for ( const item of allItems ) {
            if ( !item.relay || seen.has(item.tag) ) { tags.delete(item.tag); }
            seen.add(item.tag);
        }
    }
    // A write or clear during a slower sibling read can invalidate the batch's saved answers.
    let saved, readGeneration;
    do {
        readGeneration = decisionCache.writeGeneration;
        const pairs = tags.size ? await decisionCache.findByPairs(tags, cacheFingerprint) : undefined;
        saved = await Promise.all(allItems.map(item => savedDecision(
            item, currentSettings, cacheFingerprint, undefined, item.relay && pairs?.get(item.tag)
        )));
        if ( settings().enabled === false || source.generation !== sourceGeneration ) {
            const kind = settings().enabled === false ? 'filtering_disabled' : 'source_changed';
            return allItems.map(item => unavailable(item, kind));
        }
    } while ( readGeneration !== decisionCache.writeGeneration );
    for ( const [ i, decision ] of saved.entries() ) {
        if ( decision === undefined ) { continue; }
        // A sibling lookup can outlast an inspection that found malware.
        const item = allItems[i];
        if ( decision.matched_by_title ) {
            if ( hostHasMalware(item.result_host) ) {
                saved[i] = undefined;
                continue;
            }
        } else if ( decision.cached ) {
            const malware = sessionMalwareDecision(item.url);
            if ( malware ) { saved[i] = cachedRecord(item, malware); }
            else if ( !restoreOnly && item.tag && !decision.domain_only ) {
                decisionCache.tag(item.url, cacheFingerprint, item.tag, decision.observed_at).catch(() => {});
            }
        }
        if ( item.tag && (decision.matched_by_title || decision.cached) ) { saved[i].title_tag = item.tag; }
        if ( !restoreOnly ) { report(saved[i]); }
    }
    const items = allItems.filter((_, i) => saved[i] === undefined);
    const merge = fresh => {
        let i = 0;
        return saved.map(decision => decision ?? fresh[i++]);
    };
    if ( items.length === 0 ) { return saved; }
    const profileDeadline = Date.now() + profilePreparationTimeout;
    try {
        await prepareProfile(loadDomainIndex(), profileDeadline);
    } catch (reason) {
        return merge(items.map(item => item.sourceReasons?.length
            ? record(item, 'uninspected', item.sourceReasons)
            : unavailable(item, 'profile_unavailable', String(reason))));
    }
    const staleReason = staleBatchReason();
    if ( staleReason !== undefined ) {
        return merge(items.map(item => unavailable(item, staleReason)));
    }
    const sharedCompatibility = restoreOnly ? undefined : await (sharedCompatibilityPromise ??=
        sharedDecisionCompatibility(deterministicProfile));
    const setupStaleReason = staleBatchReason();
    if ( setupStaleReason !== undefined ) {
        return merge(items.map(item => unavailable(item, setupStaleReason)));
    }
    const batchJobs = new Set();
    const braveBatch = brave ? Symbol() : undefined;
    const listed = await Promise.all(items.map(rawItem =>
        classifyItem(rawItem, sharedCompatibility, currentSettings)
    ));
    // An update can apply our local lists, but must not revisit the results.
    if ( restoreOnly ) {
        return merge(listed.map(({ decision, item }) => decision ?? {
            id: item.id, url: item.url, verdict: 'uninspected', restored: true,
            shopping_signals: !item.relay && listedSourceDomainReasons(item.url, shoppingDomainLists).length !== 0,
        }));
    }
    const privateTabNeeded = mobilePoolUnavailable();
    const canInspectOrLookup = privateTabNeeded === false || getContributionEpoch() !== undefined;
    let malwareFailure;
    if ( canInspectOrLookup && listed.some(entry => entry.item !== undefined) ) {
        try {
            await prepareProfile(loadMalwareEngine(), profileDeadline);
        } catch (reason) {
            malwareFailure = String(reason);
        }
    }
    const prepared = listed.map(entry => {
        if ( entry.item === undefined ) { return entry; }
        if ( canInspectOrLookup === false ) {
            return { decision: unavailable(entry.item, 'private_tab_needed') };
        }
        // A missing fresh-check profile does not invalidate saved evidence.
        if ( malwareFailure !== undefined ) {
            return { ...entry, malwareFailure };
        }
        try {
            const decision = entry.item.relay || entry.item.exclusionReasons?.length
                ? undefined : malwareDecision(entry.item);
            return decision === undefined ? entry : { decision };
        } catch (reason) {
            return { ...entry, malwareFailure: String(reason) };
        }
    });
    const shared = lookupSharedObservations(
        prepared.filter(entry => entry.item && !entry.item.relay).map(entry => entry.item.url), sharedCompatibility
    ).then(hits => new Map(hits.map(hit => [ hit.url, hit ]))).catch(() => new Map());
    const sharedObservation = async (url, hit, job) => {
        let cached;
        let generation;
        do {
            generation = decisionCache.writeGeneration;
            cached = await decisionCache.getObservation(url, cacheFingerprint);
            if ( staleBatchReason() !== undefined ) { return; }
        } while ( generation !== decisionCache.writeGeneration );
        // File facts are reused by savedDecision with current domain controls, not shared checks.
        if ( cached?.domain_only === true ) { return; }
        // Work completed during this batch wins even if the server clock is ahead.
        const local = cached !== undefined && (hit === undefined ||
            Date.parse(cached.observed_at) >= batchStartedAt ||
            Date.parse(cached.observed_at) > Date.parse(hit.observed_at));
        const saved = local ? cached : hit;
        const observation = job ? withLiveLenientFailure(job, url, saved) : saved;
        if ( observation === undefined ) { return; }
        const personal = matchPersonalCategory(url, currentSettings.personalCategories);
        // Reloaded results can join this job after characteristic settings change.
        if ( (observation.verdict === 'candidate' && typeof observation.shopping_signals !== 'boolean') ||
            needsCharacteristicChecks({ ...observation, personal_category: personal }, settings()) ) { return; }
        return { ...observation, server_sourced: local === false, cached: true };
    };
    let adFailure;
    let trackingFailure;
    if ( prepared.some(entry => entry.item !== undefined && entry.malwareFailure === undefined) ) {
        try {
            await Promise.all([
                prepareProfile(loadEngine(), profileDeadline),
                prepareProfile(loadTrackingEngine(), profileDeadline).catch(reason => {
                    trackingFailure = String(reason);
                }),
            ]);
        } catch (reason) {
            adFailure = String(reason);
        }
    }
    const profileStaleReason = staleBatchReason();
    if ( profileStaleReason !== undefined ) {
        return merge(items.map(item => unavailable(item, profileStaleReason)));
    }
    shared.then(async byURL => {
        if ( staleBatchReason() !== undefined ) { return; }
        for ( const job of batchJobs ) {
            // A fallback can normalize to the same address but match a different personal rule.
            if ( job.finished || job.mobileHop ) { continue; }
            const address = normalizeShareableURL(job.url);
            if ( address === undefined ||
                (job.nextURL !== undefined && normalizeShareableURL(job.nextURL) !== address) ||
                normalizeShareableURL(job.observedURL || job.destinationURL || job.url) !== address ) { continue; }
            const hit = byURL.get(address);
            if ( hit === undefined ) { continue; }
            const observation = await sharedObservation(job.url, hit, job);
            const destination = job.observedURL || job.destinationURL || job.url;
            if ( observation === undefined || staleBatchReason() !== undefined || job.finished || job.mobileHop ||
                sessionMalwareDecision(job.url) !== undefined ||
                (job.nextURL !== undefined && normalizeShareableURL(job.nextURL) !== address) ||
                normalizeShareableURL(destination) !== address ) { continue; }
            const sharedAd = observation.server_sourced && observation.verdict === 'exclude' &&
                observation.reasons.some(reason => reason.kind === 'advertising');
            if ( !sharedAd && (job.exclusionReasons?.length ||
                !reusePreservesCharacteristics(job, destination, observation)) ) { continue; }
            const current = record(job, observation.verdict, observation.reasons || []);
            const result = { ...current, ...observation, reasons: current.reasons };
            if ( sharedAd ) {
                // An ad settles the exclusion; keep any additional evidence already seen.
                if ( job.shoppingSignals === true ) { result.shopping_signals = true; }
                if ( observedSingleDomain(job, destination).single_domain === false ) { result.single_domain = false; }
            }
            finish(job, result, true);
        }
    }).catch(( ) => { }).finally(() => {
        for ( const job of batchJobs ) {
            job.sharedLookups.delete(shared);
            if ( !mobilePoolUnavailable() || job.sharedLookups.size !== 0 ) { continue; }
            if ( job.finished ) { continue; }
            if ( job.started === false ) { job.cancelled = true; }
            finish(job, unavailable(job, 'private_tab_needed'));
        }
    });
    const results = await Promise.all(prepared.map(async entry => {
        const staleReason = staleBatchReason();
        if ( staleReason !== undefined ) {
            return record(entry.item || entry.decision, 'unresolved', [ {
                kind: staleReason,
            } ]);
        }
        if ( entry.decision ) {
            return entry.decision;
        }
        const item = entry.item;
        if ( entry.malwareFailure !== undefined || adFailure !== undefined ||
            (trackingFailure !== undefined && settings().excludeCrossSiteTracking !== false) ) {
            const byURL = await shared;
            const observation = item.relay || item.exclusionReasons?.length ? undefined
                : await sharedObservation(item.url, byURL.get(normalizeShareableURL(item.url)));
            const malware = item.relay ? undefined : sessionMalwareDecision(item.url);
            if ( malware !== undefined ) { return cachedRecord(item, malware); }
            if ( observation !== undefined ) { return cachedRecord(item, observation); }
            return entry.malwareFailure === undefined
                ? unavailable(item, 'profile_unavailable', adFailure ?? trackingFailure)
                : unavailable(item, 'malware_profile_unavailable', entry.malwareFailure);
        }
        // Keep the original permission through Google's handoff, never the relay as a contribution.
        const epoch = !brave && (item.relay === 'Google' || normalizeShareableURL(item.url) !== undefined)
            ? getContributionEpoch() : undefined;
        const pending = enqueue(sourceTabId, sourceTab.windowId, {
            ...item,
            braveBatch: item.relay === 'Brave' ? braveBatch : undefined,
            sourcePageURL: source.pageURL,
            captureDocument: epoch !== undefined,
            trackingFailure,
            contributionEpoch: epoch,
            sourceControls: currentSettings.sourceControls,
        }, batchJobs, shared);
        return pending.then(result => ({ ...result, id: item.id }));
    }).map((pending, index) => Promise.resolve(pending).then(result =>
        publishResult(result, index)
    )));
    const finalStaleReason = staleBatchReason();
    return merge(finalStaleReason === undefined ? results
        : results.map(result => result.verdict === 'unresolved'
            ? result : unavailable(result, finalStaleReason)));

    function publishResult(result, index) {
        const item = items[index];
        const relay = item.relay;
        const firstURL = relay ? result.publisherURL : item.url;
        const relayAddress = relay && relayEngine(result.url, relay);
        const urlOnly = result.urlOnly || prepared[index].cacheDecision === true || result.inspection_error !== undefined;
        delete result.publisherURL;
        delete result.urlOnly;
        if ( result.reasons?.[0]?.kind === 'manual_navigation' ) { return report(result); }
        const retainedId = result.inspection_tab_id;
        const staleReason = staleBatchReason();
        if ( staleReason !== undefined && result.verdict !== 'unresolved' ) {
            result = unavailable(result, staleReason);
        }
        if ( staleReason === undefined && prepared[index].item !== undefined &&
            !relayAddress &&
            prepared[index].malwareFailure === undefined ) {
            result = recheckMalwareResult(result);
        }
        const personalHide = result.reasons?.some(reason => reason.kind === 'personal_category') === true;
        if ( relay && firstURL && firstURL !== result.url &&
            staleReason === undefined && !personalHide && !result.reasons?.some(reason => reason.kind === 'malware') ) {
            const unsafe = sessionMalwareDecision(firstURL);
            if ( unsafe ) {
                result = cachedRecord({ id: item.id, url: firstURL, original_url: item.url }, unsafe);
            }
        }
        const knownMalware = staleReason === undefined && !relayAddress && personalHide === false
            ? sessionMalwareDecision(result.url) : undefined;
        if ( knownMalware !== undefined && result.reasons?.some(reason => reason.kind === 'malware') !== true ) {
            result = cachedRecord(result, knownMalware);
        }
        const malware = rememberMalware(result);
        if ( malware ) {
            decisionCache.remove(result.url, cacheFingerprint).catch(() => {});
        }
        const visible = { ...result };
        if ( retainedId !== undefined && inspectionTabs.get(retainedId)?.mobileTab === true &&
            (visible.verdict !== 'unresolved' || visible.inspection_tab_id !== retainedId) ) {
            retainedTabs.decision(retainedId);
        }
        delete visible.document;
        delete visible.document_error;
        delete visible.contribution_epoch;
        delete visible.correctedCacheVerdict;
        const file = visible.domain_only === true;
        // Genuine exclusions are evidence even when a clean check was impossible.
        const reusable = staleReason === undefined && !relayAddress && personalHide === false &&
            ((visible.verdict === 'candidate' && visible.inspection_error === undefined) ||
                visible.verdict === 'exclude' || (file && visible.verdict === 'uninspected')) &&
            (prepared[index].item !== undefined || prepared[index].cacheDecision === true) &&
            visible.reasons?.some(reason => reason.kind === 'malware') !== true;
        // Loaded rules stay fixed for the batch. Publish each checked completion
        // before cleanup or sibling pages can delay newer local evidence.
        const reuseLocal = visible.cached === true && visible.server_sourced !== true;
        const correctedVerdict = reuseLocal ? result.correctedCacheVerdict : undefined;
        const tag = reusable && item.tag && firstURL && !file && !result.server_sourced && !urlOnly &&
            new URL(result.url).hostname === item.result_host &&
            canonicalPageURL(firstURL) === canonicalPageURL(result.url) ? item.tag : undefined;
        if ( reusable && (!reuseLocal || correctedVerdict !== undefined) ) {
            const entry = { ...visible, title_tag: tag, url_only: urlOnly };
            decisionCache.put([ entry ], cacheFingerprint, correctedVerdict).catch(() => {});
        }
        if ( tag && reuseLocal ) {
            decisionCache.tag(result.url, cacheFingerprint, tag, result.observed_at).catch(() => {});
        }
        // Malware is a text-free index withdrawal, never a reusable saved check.
        if ( !brave && !file && (reusable || malware) && !result.cached &&
            (relay !== 'Google' || (firstURL && normalizeShareableURL(result.url) !== undefined)) ) {
            const contribution = relay === 'Google' ? { ...result, original_url: firstURL } : result;
            enqueueObservations([ contribution ]).catch(() => {});
        }
        if ( relay && firstURL && !personalHide ) {
            // Excluded twins need the same identity, not a clickable replacement.
            if ( !file && (visible.verdict === 'exclude' ||
                (visible.verdict === 'candidate' && !visible.inspection_error)) ) {
                visible.publisher_url = firstURL;
            }
            const category = matchPersonalCategory(firstURL, currentSettings.personalCategories);
            if ( category ) { visible.personal_category = { name: category.name, enabled: category.enabled }; }
        }
        if ( tag ) { visible.title_tag = tag; }
        return report(visible);
    }
}

function hostHasMalware(host) {
    for ( const [ url, entry ] of sessionMalware ) {
        if ( entry.generation === getMalwareGeneration() &&
            new URL(url).hostname.replace(/\.$/, '') === host ) { return true; }
    }
    return false;
}

async function savedDecision(item, currentSettings, cacheFingerprint, job, prediction) {
    if ( item.relay ) {
        if ( !prediction ||
            currentSettings.personalCategories.some(category => category.entries.some(entry =>
                !entry.endsWith('/*') && new URL(entry).hostname === item.result_host)) ) { return; }
    }
    // Only site-wide checks may use the displayed host. Keep the original link in the reply.
    const address = prediction ? 'https://' + item.result_host + '/' : item.url;
    try {
        if ( /^https?:$/.test(new URL(item.url).protocol) === false ) { throw new Error('Not HTTP'); }
    } catch {
        return record(item, 'unresolved', [ { kind: 'invalid_url' } ]);
    }
    const personal = (job?.publisherURL && matchPersonalCategory(job.publisherURL, currentSettings.personalCategories)) ||
        matchPersonalCategory(address, currentSettings.personalCategories);
    if ( !prediction && personal?.enabled === false ) {
        return record(item, 'exclude', [ { kind: 'personal_category', category: personal.name } ]);
    }
    const match = prediction ? { matched_by_title: true,
        personal_category: personal && { name: personal.name, enabled: personal.enabled } } : undefined;
    // Internal Social addresses never need eligibility or malware processing.
    const community = communityDomainFromHostname(new URL(address).hostname);
    if ( community !== undefined ) {
        return { ...record(item, 'uninspected', [ ...(item.sourceReasons || []), {
            kind: 'source_category', category: 'community_contribution', matched_hostname: community,
        } ]), ...match };
    }
    // Search ads are specific to this result, not to the saved destination.
    if ( item.sourceReasons?.length ) { return; }
    let malware = prediction ? undefined : sessionMalwareDecision(item.url);
    if ( malware !== undefined ) { return cachedRecord(item, malware); }
    let observation = prediction;
    if ( !prediction ) {
        observation = await decisionCache.getObservation(item.url, cacheFingerprint);
        if ( job ) { observation = withLiveLenientFailure(job, item.url, observation); }
        malware = sessionMalwareDecision(item.url);
        if ( malware !== undefined ) { return cachedRecord(item, malware); }
    }
    if ( (observation?.domain_only === true || observation?.verdict === 'exclude' ||
        (observation?.verdict === 'candidate' && typeof observation.shopping_signals === 'boolean')) &&
        needsCharacteristicChecks({ ...observation, personal_category: personal }, currentSettings) === false ) {
        if ( personal === undefined ) {
            try {
                await loadDomainIndex();
            } catch (reason) {
                return record(item, 'unresolved', [ { kind: 'profile_unavailable', detail: String(reason) } ]);
            }
            malware = prediction ? undefined : sessionMalwareDecision(item.url);
            if ( malware !== undefined ) { return cachedRecord(item, malware); }
            if ( job ) { observation = withLiveLenientFailure(job, item.url, observation); }
            if ( observation.domain_only === true ) {
                observation = { ...observation,
                    shopping_signals: listedSourceDomainReasons(item.url, shoppingDomainLists).length !== 0 };
            }
            const source = sourceDecision(address, currentSettings.sourceControls);
            if ( source?.verdict !== undefined ) {
                observation = {
                    ...observation, verdict: source.verdict,
                    reasons: [ ...(observation.reasons || []), ...source.reasons ],
                };
            }
        }
        return cachedRecord(item, match ? { ...observation, ...match } : observation);
    }
    if ( firefoxRestrictedHosts.has(new URL(item.url).hostname) ) {
        return record(item, 'unresolved', [ { kind: 'firefox_restricted' } ]);
    }
}

async function classifyItem(rawItem, sharedCompatibility, currentSettings) {
    const item = { ...rawItem, sharedCompatibility, contributionEpoch: getContributionEpoch() };
    if ( item.relay ) {
        return item.sourceReasons?.length
            ? { decision: record(item, 'exclude', item.sourceReasons) } : { item };
    }
    const adultReasons = safetyExclusionReasons(item.url);
    if ( adultReasons.length !== 0 ) {
        const decision = record(item, 'exclude', adultReasons);
        return { decision, cacheDecision: true };
    }
    const source = sourceDecision(item.url, currentSettings.sourceControls);
    const categorizedItem = {
        ...item,
        sourceCategories: source?.categories || [],
    };
    if ( item.sourceReasons?.length ) {
        // An ad result is uninspected, but known destination controls still apply.
        const reasons = [ ...item.sourceReasons ];
        if ( source?.verdict !== undefined ) { reasons.push(...source.reasons); }
        const intrinsicReasons = listedPromotionalURLReasons(item.url);
        reasons.push(...intrinsicReasons);
        if ( listedSourceDomainReasons(item.url, shoppingDomainLists).length !== 0 ) {
            categorizedItem.shoppingSignals = true;
        }
        return { decision: record(categorizedItem, 'exclude', reasons),
            cacheDecision: intrinsicReasons.length !== 0 };
    }
    const personalShow = matchPersonalCategory(item.url, currentSettings.personalCategories)?.enabled === true;
    if ( source?.verdict !== undefined && personalShow === false ) {
        return { decision: record(categorizedItem, source.verdict, source.reasons) };
    }
    const reasons = listedPromotionalURLReasons(item.url);
    if ( reasons.length !== 0 ) {
        const decision = record(categorizedItem, 'exclude', reasons);
        if ( needsCharacteristicChecks(personalDisplayRecord(decision, currentSettings.personalCategories),
            currentSettings) === false ) {
            return { decision, cacheDecision: true };
        }
        categorizedItem.exclusionReasons = reasons;
    }
    if ( personalShow && source?.categories.includes('commercial_corporate') ) {
        return { decision: record(categorizedItem, 'uninspected', source.reasons) };
    }
    return { item: categorizedItem };
}

export function isInspectionTab(tabId) {
    return inspectionTabs.has(tabId) || inspectionPopups.has(tabId);
}

function preserveRetainedInspectionLink(sourceTabId, pageURL, result) {
    if ( result.verdict !== 'unresolved' || result.inspection_tab_id !== undefined ) {
        return result;
    }
    for ( const record of retainedTabs.values() ) {
        if ( record.reason === undefined || record.sourceTabId !== sourceTabId ||
            record.sourcePageURL !== pageURL || record.url !== (result.original_url || result.url) ||
            inspectionTabs.get(record.tabId)?.kept !== true ) { continue; }
        return { ...result, inspection_tab_id: record.tabId, inspection_tab_generation: inspectionTabGeneration };
    }
    return result;
}

export async function takeRestoredInspectionDecisions(sourceTabId, sourceURL) {
    await retainedTabs.wait();
    const source = await browser.tabs.get(sourceTabId).catch(() => undefined);
    if ( source === undefined || source.incognito ||
        searchPageURL(source.url) !== searchPageURL(sourceURL) ) { return []; }
    const pageURL = searchPageURL(source.url);
    const decisions = [];
    const { personalCategories } = settings();
    for ( const record of retainedTabs.values() ) {
        if ( record.reason === undefined || record.sourceTabId !== sourceTabId || record.sourcePageURL !== pageURL ) { continue; }
        const job = inspectionTabs.get(record.tabId);
        if ( job?.kept !== true || !job.restored ) { continue; }
        const reasons = [ record.reason ];
        const { personal_category } = personalDisplayRecord({
            url: record.url, final_url: record.final_url, reasons,
        }, personalCategories);
        decisions.push({ url: record.url, verdict: 'unresolved', reasons, personal_category,
            inspection_tab_id: record.tabId, inspection_tab_generation: inspectionTabGeneration,
            recheck: job.restoredDecisionDelivered === true });
        job.restoredDecisionDelivered = true;
    }
    return decisions;
}

export async function openInspectionTab(sourceTabId, tabId) {
    const job = inspectionTabs.get(tabId);
    if ( µb.hiddenSettings.quereeKeepUnresolvedTabs !== true ||
        job?.kept !== true || job.sourceTabId !== sourceTabId ) { return false; }
    try {
        if ( job.restored ) {
            const source = await browser.tabs.get(sourceTabId);
            if ( source.incognito || searchPageURL(source.url) !== job.sourcePageURL ||
                inspectionTabs.get(tabId) !== job || job.kept !== true ) { return false; }
        }
        if ( job.mobileTab !== true ) { await browser.tabs.show(tabId); }
        await vAPI.tabs.select(tabId);
        return true;
    } catch {
        return false;
    }
}

export async function filterInspectionPopup(sourceTabId, tabId, url, sourceFrameId = 0) {
    const job = inspectionTabs.get(sourceTabId);
    if ( job?.kept ) { return false; }
    inspectionPopups.add(tabId);
    if ( job === undefined || job.finished || job.relayDocument || !url ) { return true; }
    const navigationId = job.navigationId;
    const routeId = job.routeId;
    let openerURL = job.observedURL || job.destinationURL || job.url;
    const tabOrigin = new URL(openerURL).origin;
    if ( sourceFrameId !== 0 ) {
        const frame = await browser.webNavigation.getFrame({ tabId: sourceTabId, frameId: sourceFrameId })
            .catch(() => undefined);
        if ( job.finished || job.navigationId !== navigationId || job.routeId !== routeId ) { return true; }
        // A missing opening frame cannot be replaced by the top frame's origin.
        if ( frame === undefined ) { return true; }
        openerURL = frame.url;
    }
    const origin = new URL(openerURL).origin;
    const details = { url, type: 'popup', method: 'GET', ipaddress: '',
        originURL: origin, tabOriginURL: tabOrigin };
    const attribute = !job.verificationDocument && !(job.statusCode >= 400);
    try {
        // The target is a new document; advertising uses native popup semantics.
        const malware = job.exclusionReasons?.length || /^https?:/.test(url) === false ? { result: 0 }
            : matchMalwareRequest({ ...details, type: 'main_frame',
                originURL: url, tabOriginURL: url });
        if ( malware.result === 1 ) {
            finish(job, exclusionRecord(job, [ malwareReason(url, malware, 'popup') ]));
            return true;
        }
        if ( !attribute ) { return true; } // All inspection popups are already blocked.
        const tracking = job.trackingFailure === undefined ? matchTrackingRequest(details) : undefined;
        const match = policyCommand({ what: 'matchRequest', details });
        if ( tracking?.result === 1 ) {
            const reasons = [ trackingReason(details, tracking) ];
            if ( match.result === 1 ) { reasons.push(advertisingReason(details, match)); }
            observeExclusion(job, reasons);
            return true;
        }
        if ( match.result === 1 ) { cancelAdvertisingRequest(job, details, match); }
    } catch (reason) {
        finish(job, record(job, 'unresolved', [ { kind: 'policy_engine_error', detail: String(reason) } ]));
    }
    return true;
}

export async function getDecisionCacheState() {
    return { count: await decisionCache.count() };
}

export async function clearDecisionCache() {
    sessionMalware.clear();
    await decisionCache.clear();
    return { count: 0 };
}

export async function toggleKeepUnresolvedTabs() {
    await µb.isReadyPromise;
    const keepUnresolvedTabs = µb.hiddenSettings.quereeKeepUnresolvedTabs !== true;
    µb.changeHiddenSettings({ ...µb.hiddenSettings, quereeKeepUnresolvedTabs: keepUnresolvedTabs });
    return { keepUnresolvedTabs };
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

function advertisingReason(fctxt, match, url = fctxt.url) {
    return {
        kind: 'advertising',
        list: profileId,
        rule: match.raw,
        request_url: url,
        request_type: fctxt.type,
    };
}

function trackingReason(fctxt, match, url = fctxt.url) {
    return {
        kind: 'cross_site_tracking', list: trackingSource.name,
        rule: match.raw, request_url: url, request_type: fctxt.type,
    };
}

function malwareReason(url, match, type = 'main_frame') {
    return { kind: 'malware', rule: match.raw, request_url: url, request_type: type };
}

function rememberMalware(result) {
    if ( result.reasons?.some(reason => reason.kind === 'malware') !== true ) { return false; }
    if ( isSearchResultsPage(result.url) ) { return true; } // Still exclude it for this inspection.
    sessionMalware.set(normalizeShareableURL(result.url) || result.url, {
        generation: getMalwareGeneration(),
        decision: { verdict: 'exclude', reasons: result.reasons, observed_at: result.observed_at },
    });
    return true;
}

function sessionMalwareDecision(url) {
    const key = normalizeShareableURL(url) || url;
    const entry = sessionMalware.get(key);
    if ( entry === undefined ) { return; }
    if ( entry.generation !== getMalwareGeneration() ) {
        sessionMalware.delete(key);
        return;
    }
    return entry.decision;
}

function rememberExclusion(job, reasons) {
    job.exclusionReasons ??= [];
    for ( const reason of reasons ) {
        // A route-specific URL verdict must not hide same-document request evidence.
        if ( job.exclusionReasons.some(item => item.kind === reason.kind && item.list === reason.list &&
            (item.request_type !== undefined) === (reason.request_type !== undefined)) ) { continue; }
        job.exclusionReasons.push(reason);
    }
}

function observeExclusion(job, reasons) {
    rememberExclusion(job, reasons);
    const decision = exclusionRecord(job, []);
    const currentSettings = settings();
    // A canceled document cannot finish its other checks; do not wait for its failure timer.
    const rootBlocked = reasons.some(reason => reason.request_type === 'main_frame');
    if ( rootBlocked === false &&
        needsCharacteristicChecks(personalDisplayRecord(decision, currentSettings.personalCategories),
            currentSettings) ) { return false; }
    // An early exit can prove a failure, but not that no more hosts would load.
    if ( job.observedURL !== undefined && job.committedNavigationId === job.navigationId &&
        job.statusCode >= 200 && job.statusCode < 300 && !job.relayDocument &&
        !job.verificationDocument && job.challengeProvider === undefined ) {
        const observed = observedSingleDomain(job, job.observedURL);
        if ( observed.single_domain === false ) { decision.single_domain = false; }
        if ( observed.single_domain_lenient === false ) { decision.single_domain_lenient = false; }
    }
    finish(job, decision);
    return true;
}

function malwareDecision(item, url = item.url) {
    const requestURL = url.split('#', 1)[0];
    const match = matchMalwareRequest({
        url: requestURL, type: 'main_frame', method: 'GET',
        frameId: 0, parentFrameId: -1,
        originURL: requestURL, tabOriginURL: requestURL,
    });
    if ( match.result === 1 ) {
        return { ...record(item, 'exclude', [ malwareReason(requestURL, match) ]), url, final_url: url };
    }
}

function recheckMalwareResult(result) {
    if ( result.verdict === 'uninspected' ||
        (result.verdict === 'exclude' && result.reasons?.length) ) { return result; }
    let decision;
    try {
        decision = malwareDecision(result);
        if ( decision === undefined ) { return result; }
    } catch (reason) {
        decision = record(result, 'unresolved', [ {
            kind: 'malware_profile_unavailable', detail: String(reason),
        } ]);
    }
    // This runs after cache/server replies and asynchronous tab cleanup.
    return { ...decision, contribution_epoch: result.contribution_epoch,
        shared_compatibility: result.shared_compatibility, source_categories: result.source_categories,
        shopping_signals: result.shopping_signals,
        original_url: result.original_url, final_url: result.final_url || result.url };
}

export function filterInspectionRequest(fctxt, details, replay = false) {
    if ( inspectionPopups.has(fctxt.tabId) ) { return { cancel: true }; }
    const { requestId } = details;
    const job = inspectionTabs.get(fctxt.tabId);
    if ( job === undefined ) { return; }
    if ( replay && details.quereeJob !== job ) { return; }
    if ( replay === false ) { details.quereeJob = job; }
    if ( job.finished ) { return job.kept ? {} : { cancel: true }; }
    if ( replay === false && fctxt.isRootDocument() ) {
        resetDestination(job, fctxt.url);
        job.navigationId += 1;
        job.rootRequestId = requestId;
    }
    if ( replay === false ) { details.quereeRoute = job.routeId || 0; }
    const belongs = requestFromDestination(job, fctxt, details);
    const current = belongs && !job.relayDocument;
    // Block error and verification page traffic without judging the article by it.
    const attribute = current && !job.verificationDocument && !(job.statusCode >= 400);
    if ( replay && belongs && details.aliasURL !== undefined ) {
        (job.requestAliases ??= new Map()).set(requestId, details.url);
    }
    if ( replay === false && belongs ) {
        job.requests.add(requestId);
    }
    if ( replay === false && attribute ) {
        try {
            job.requestHosts.add(new URL(fctxt.url).hostname);
        } catch {
        }
    }
    if ( replay === false && fctxt.isRootDocument() ) {
        // The network request omits the fragment from the link that started it.
        const expected = job.nextURL?.split('#', 1)[0] === job.destinationURL;
        const address = expected ? job.nextURL : fctxt.url;
        if ( job.mobileTab ) { job.redirectSource = address; }
        const url = withoutTextDirective(address);
        job.nextURL = undefined;
        // A redirect may explicitly remove a fragment. A hard reload has no nextURL.
        if ( expected && (job.mobileTab || url !== fctxt.url) ) { job.observedURL = url; }
        trackInspectionRedirect(fctxt.tabId, url);
        if ( job.relay && !job.relayDocument && job.publisherURL === undefined ) {
            // Remember the first hop only. A later route can be specific to this session.
            job.publisherURL = normalizeShareableURL(url) ? url : null;
        }
        if ( !job.relayDocument && finishKnownDestination(job, url) ) { return { cancel: true }; }
    }
    try {
        const url = replay ? details.url : fctxt.url;
        const match = job.exclusionReasons?.length ? { result: 0 }
            : matchMalwareRequest({ ...contextDetails(fctxt), url });
        if ( match.result === 1 ) {
            if ( current ) {
                finish(job, exclusionRecord(job, [ malwareReason(url, match, fctxt.type) ]));
            }
            return { cancel: true };
        }
    } catch (reason) {
        if ( current ) {
            finish(job, record(job, 'unresolved', [ {
                kind: 'malware_profile_unavailable', detail: String(reason),
            } ]));
        }
        return { cancel: true };
    }
    let match;
    let tracking;
    try {
        const request = { ...contextDetails(fctxt), url: replay ? details.url : fctxt.url };
        if ( job.trackingFailure === undefined ) { tracking = matchTrackingRequest(request); }
        match = policyCommand({
            what: 'matchRequest',
            details: request,
        });
    } catch (reason) {
        if ( attribute === false ) { return { cancel: true }; }
        finish(job, record(job, 'unresolved', [ {
            kind: 'policy_engine_error',
            detail: reason instanceof Error ? reason.message : String(reason),
        } ]));
        return { cancel: true };
    }
    if ( tracking?.result === 1 ) {
        if ( attribute ) {
            const url = replay ? details.url : fctxt.url;
            const reasons = [ trackingReason(fctxt, tracking, url) ];
            if ( match?.result === 1 ) { reasons.push(advertisingReason(fctxt, match, url)); }
            observeExclusion(job, reasons);
        }
        return { cancel: true };
    }
    if ( match?.result === 1 ) {
        if ( attribute === false ) { return { cancel: true }; }
        return cancelAdvertisingRequest(job, fctxt, match, replay ? details.url : fctxt.url);
    }
    if ( details.aliasURL === undefined && match?.redirectURL !== undefined ) {
        return { redirectUrl: match.redirectURL };
    }
}

export function filterInspectionHeaders(
    fctxt,
    responseHeaders,
    requestHeaders,
    statusCode,
    proxyInfo,
    details
) {
    const { requestId } = details;
    if ( inspectionPopups.has(fctxt.tabId) ) { return { cancel: true }; }
    const job = inspectionTabs.get(fctxt.tabId);
    if ( job === undefined ) { return; }
    if ( job.finished ) { return job.kept ? {} : { cancel: true }; }
    const belongs = requestFromDestination(job, fctxt, details) && job.requests.has(requestId);
    const current = belongs && !job.relayDocument;
    // A malware header can finish the inspection before the remaining response checks.
    if ( belongs && fctxt.isRootDocument() ) {
        job.localConnection = (!proxyInfo || proxyInfo.type === 'direct') && fctxt.getIPAddress().toLowerCase().split(/\s+/).some(address =>
            isLANAddress(address) || /^fe[89ab][0-9a-f]:/.test(address)
        );
        if ( job.localConnection && job.relay ) {
            job.publisherURL = null;
        }
    }
    const request = { ...contextDetails(fctxt), url: job.requestAliases?.get(requestId) || fctxt.url };
    try {
        const match = job.exclusionReasons?.length ? { result: 0 }
            : matchMalwareHeaders(request, responseHeaders, requestHeaders);
        if ( match.result === 1 ) {
            if ( current ) {
                finish(job, exclusionRecord(job, [ malwareReason(request.url, match, fctxt.type) ]));
            }
            return { cancel: true };
        }
    } catch (reason) {
        if ( current ) {
            finish(job, record(job, 'unresolved', [ {
                kind: 'malware_profile_unavailable', detail: String(reason),
            } ]));
        }
        return { cancel: true };
    }
    const attachment = responseHeaders.some(header => header.name.toLowerCase() === 'content-disposition' &&
        /^\s*attachment\s*(?:;|$)/i.test(header.value));
    // Even stale roots must not reach Firefox's external/download handler.
    const downloadable = (statusCode < 300 || statusCode >= 400) && (attachment ||
        (fctxt.isRootDocument() && responseHeaders.some(header => {
            if ( header.name.toLowerCase() !== 'content-type' ) { return false; }
            const value = String(header.value || '').split(';', 1)[0].trim().toLowerCase();
            return value !== '' && /^(?:(?:text|image|audio|video)\/|application\/(?:[^/]+\+(?:json|xml)|json|xml|pdf|ogg|(?:x-)?javascript)$)/.test(value) === false;
        })));
    if ( belongs && fctxt.isRootDocument() ) {
        job.statusCode = statusCode;
        job.rootHeaders = {};
        job.setCookies = [];
        for ( const header of responseHeaders ) {
            const name = header.name.toLowerCase();
            if ( name === 'x-robots-tag' ) {
                job.xRobotsTags.push(String(header.value || ''));
            }
            if ( name === 'set-cookie' ) {
                job.setCookies.push(...String(header.value || '').split(/\r?\n/).filter(Boolean));
                job.rootHeaders[name] = job.setCookies.join('\n');
                continue;
            }
            const value = header.value || '';
            job.rootHeaders[name] = job.rootHeaders[name]
                ? `${job.rootHeaders[name]}, ${value}`
                : value;
        }
        const wafAction = job.rootHeaders['x-amzn-waf-action'];
        job.challengeProvider = job.rootHeaders['cf-mitigated'] === 'challenge' ? 'cloudflare'
            : wafAction === 'challenge' || wafAction === 'captcha' ? 'aws' : undefined;
        if ( job.challengeProvider !== undefined ) {
            recoverBeforeFailure(job, { kind: 'challenge_page' });
        }
        if ( downloadable && statusCode >= 400 ) {
            const reason = { kind: 'http_error', detail: String(statusCode) };
            job.observedURL ??= fctxt.url;
            finish(job, record(job, 'unresolved', [ failureDetails(job, reason) ]));
            return { cancel: true };
        }
    }
    const attribute = current && !job.verificationDocument && !(job.statusCode >= 400);
    const contentType = responseHeaders.find(header =>
        header.name.toLowerCase() === 'content-type'
    )?.value?.split(';', 1)[0].trim().toLowerCase();
    if ( fctxt.isRootDocument() && statusCode >= 200 && statusCode < 300 && statusCode !== 204 && statusCode !== 205 &&
        (attachment || (/^[^\s/;,]+\/[^\s/;,]+$/.test(contentType || '') &&
            contentType !== 'text/html' && contentType !== 'application/xhtml+xml')) ) {
        if ( attribute ) {
            const url = job.observedURL || fctxt.url;
            job.shoppingSignals = listedSourceDomainReasons(fctxt.url, shoppingDomainLists).length !== 0;
            const result = { ...record(job, job.exclusionReasons?.length ? 'exclude' : 'uninspected'),
                url, final_url: url, domain_only: true };
            finish(job, result);
        }
        return { cancel: true };
    }
    let match;
    try {
        match = policyCommand({
            what: 'matchHeaders',
            details: request,
            responseHeaders,
            requestHeaders,
        });
    } catch (reason) {
        if ( attribute === false ) { return { cancel: true }; }
        finish(job, record(job, 'unresolved', [ {
            kind: 'policy_engine_error',
            detail: reason instanceof Error ? reason.message : String(reason),
        } ]));
        return { cancel: true };
    }
    if ( match?.result === 1 ) {
        if ( attribute === false ) { return { cancel: true }; }
        return cancelAdvertisingRequest(job, fctxt, match, request.url);
    }
    if ( downloadable ) {
        if ( attribute && fctxt.isRootDocument() ) {
            finish(job, record(job, 'unresolved', [ { kind: 'download_response' } ]));
        }
        return { cancel: true };
    }
    if ( belongs && job.mobileTab && fctxt.isRootDocument() && details.method === 'GET' ) {
        if ( statusCode === 304 && µb.hiddenSettings.quereeKeepUnresolvedTabs ) {
            console.info('Quer.ee: Android inspection received HTTP 304');
        }
        if ( [ 301, 302, 303, 307, 308 ].includes(statusCode) ) {
            return mobileRedirect(job, details, job.rootHeaders.location) || {};
        }
    }
    return {};
}

// Match Firefox Android's AppLinksInterceptor, not the site's registrable domain.
function appLinkHost(url) {
    return url.hostname.replace(/^(?:www|m|mobile|maps)\./, '');
}

function intentFallback(url) {
    if ( url.protocol !== 'intent:' || !url.hash.startsWith('#Intent;') ||
        !url.hash.endsWith(';end') || url.hash.includes(';end;') ) { return; }
    const prefix = 'S.browser_fallback_url=';
    const fields = url.hash.split(';').filter(field => field.startsWith(prefix));
    if ( fields.length !== 1 ) { return; }
    try {
        const fallback = URL.parse(decodeURIComponent(fields[0].slice(prefix.length)));
        if ( fallback && /^https?:$/.test(fallback.protocol) ) { return fallback; }
    } catch { }
}

function mobileRedirect(job, details, location) {
    if ( !location ) { return; }
    const source = new URL(job.redirectSource);
    let target = URL.parse(location, source);
    if ( !target ) { return; }
    if ( /^https?:$/.test(target.protocol) ) {
        if ( appLinkHost(source) === appLinkHost(target) ) { return; }
        if ( !target.href.includes('#') ) { target.hash = source.hash; }
    } else {
        target = intentFallback(target);
    }

    job.mobileRedirects = (job.mobileRedirects || 0) + 1;
    job.nextURL = target && !target.username && !target.password ? target.href : '';
    const hop = job.mobileHop = { navigationId: job.navigationId };
    if ( details.fromCache ) {
        // Firefox ignores redirectUrl on a cached redirect. No fresh cookies to keep.
        job.requests.delete(details.requestId);
        job.requestAliases?.delete(details.requestId);
        queueMicrotask(() => followMobileRedirect(job, hop));
        return { cancel: true };
    }
    // Canceling a fresh response would discard Set-Cookie. Wait for this exact
    // empty page to commit before launching, or it can overwrite the next load.
    hop.noop = vAPI.getURL('/web_accessible_resources/noop.html') +
        '?secret=' + vAPI.warSecret.short();
    return { redirectUrl: hop.noop };
}

function followMobileRedirect(job, hop) {
    if ( job.finished || job.mobileHop !== hop || hop.launched ) { return; }
    // Consume the commit once, but don't keep the helper as debug evidence
    // if the job ends before a real document request replaces it.
    hop.launched = true;
    const target = job.nextURL;
    if ( !target || job.mobileRedirects > 20 ) {
        finish(job, record(job, 'unresolved', [ { kind: 'navigation_failed' } ]));
        return;
    }
    if ( finishPersonalHide(job, target) ) { return; }
    launchMobileInspection(job.tabId, target).catch(() => {
        if ( job.finished || inspectionTabs.get(job.tabId) !== job ||
            job.navigationId !== hop.navigationId ) { return; }
        finish(job, record(job, 'unresolved', [ { kind: 'navigation_failed' } ]));
    });
}

function resetDestination(job, url) {
    job.mobileHop = undefined;
    job.routeId = (job.routeId || 0) + 1;
    clearRecovery(job);
    job.destinationURL = url.split('#', 1)[0];
    job.relayDocument = relayEngine(url, job.relay);
    job.verificationDocument = false;
    job.challengeProvider = undefined;
    if ( job.observedURL?.split('#', 1)[0] !== job.destinationURL ) {
        job.observedURL = undefined;
    }
    job.rootRequestId = undefined;
    job.documentURLs = new Set([ job.destinationURL ]);
    job.loaded = false;
    job.contentReadyAt = undefined;
    job.committedNavigationId = undefined;
    job.requests.clear();
    job.requestAliases?.clear();
    job.requestHosts.clear();
    job.rootHeaders = {};
    job.shoppingSignals = undefined;
    job.shoppingEvidence = undefined;
    job.exclusionReasons = undefined;
    job.xRobotsTags = [];
    job.setCookies = [];
    job.statusCode = undefined;
    job.localConnection = false;
    resetScroll(job);
}

function finishPersonalHide(job, url) {
    const personal = matchPersonalCategory(url, settings().personalCategories);
    if ( personal?.enabled !== false ) { return false; }
    url = withoutTextDirective(url);
    finish(job, { ...record(job, 'exclude'), url, final_url: url,
        reasons: [ { kind: 'personal_category', category: personal.name } ] });
    return true;
}

function finishKnownDestination(job, url) {
    if ( finishPersonalHide(job, url) ) { return true; }
    const malware = sessionMalwareDecision(url);
    if ( malware ) {
        finish(job, cachedRecord({ id: job.id, url, original_url: job.url }, malware));
        return true;
    }
    if ( firefoxRestrictedHosts.has(new URL(url).hostname) ) {
        finish(job, { ...record(job, 'unresolved', [ { kind: 'firefox_restricted' } ]),
            url, final_url: url });
        return true;
    }
    const source = sourceDecision(url, job.sourceControls);
    job.sourceCategories = source?.categories || [];
    if ( job.sourceCategories.includes('community_contribution') ) {
        finish(job, { ...record(job, 'uninspected', source.reasons), url, final_url: url });
        return true;
    }
    // Personal matching ignores opaque relays but honors ordinary result links.
    const personalShow = [ url, job.publisherURL || job.url ].some(candidate =>
        matchPersonalCategory(candidate, settings().personalCategories)?.enabled === true);
    const adultReasons = safetyExclusionReasons(url);
    const reasons = adultReasons.length !== 0 ? adultReasons
        : source?.verdict !== undefined && personalShow === false ? source.reasons
            : listedPromotionalURLReasons(url);
    if ( reasons.length !== 0 ) { return observeExclusion(job, reasons); }
    if ( personalShow && job.sourceCategories.includes('commercial_corporate') ) {
        finish(job, { ...record(job, 'uninspected', source.reasons), url, final_url: url });
        return true;
    }
    return false;
}

// Opaque result links (Brave relays, Google /goto) reveal their destination
// only in the inspection tab; a saved check of the committed page still applies.
async function finishSavedDestination(job, url) {
    const destination = canonicalPageURL(url);
    if ( destination === undefined || destination === canonicalPageURL(job.url) ) { return; }
    const navigationId = job.navigationId;
    const recovery = job.recovery;
    const readGeneration = decisionCache.writeGeneration;
    const decision = await savedDecision({ id: job.id, url, original_url: job.url },
        settings(), await cacheFingerprintPromise, job);
    if ( readGeneration !== decisionCache.writeGeneration ) { return; }
    if ( decision?.cached !== true || job.finished || job.navigationId !== navigationId ||
        job.recovery !== recovery || job.statusCode >= 400 ||
        job.challengeProvider !== undefined || job.exclusionReasons?.length ||
        !reusePreservesCharacteristics(job, url, decision) ) { return; }
    if ( decision.domain_only === true ) {
        const contentType = job.rootHeaders?.['content-type']?.split(';', 1)[0].trim().toLowerCase();
        if ( contentType === 'text/html' || contentType === 'application/xhtml+xml' ) { return; }
    }
    finish(job, decision);
}

function requestFromDestination(job, fctxt, details) {
    if ( job.documentURLs === undefined ) { return false; } // No destination request yet.
    if ( details.quereeRoute !== undefined && details.quereeRoute !== (job.routeId || 0) ) { return false; }
    if ( fctxt.isRootDocument() ) {
        return details.requestId === job.rootRequestId &&
            job.documentURLs.has(fctxt.url.split('#', 1)[0]);
    }
    const documentId = details.frameId === 0 ? details.documentId
        : details.parentFrameId === 0 ? details.parentDocumentId : undefined;
    if ( documentId && job.documentId ) {
        if ( job.committedNavigationId !== undefined ) {
            return documentId === job.documentId;
        }
        if ( documentId === job.documentId ) { return false; }
    }
    const url = details.frameId === 0 ? details.documentUrl
        : details.frameAncestors?.find(ancestor => ancestor.frameId === 0)?.url;
    // Missing identity cannot prove staleness. Ancestor URLs preserve genuine
    // subframe evidence; URLs alone cannot distinguish same-URL replacements.
    return url === undefined || job.documentURLs.has(url.split('#', 1)[0]);
}

function cancelAdvertisingRequest(job, fctxt, match, url = fctxt.url) {
    observeExclusion(job, [ advertisingReason(fctxt, match, url) ]);
    return { cancel: true };
}

export function inspectionRequestFinished(details) {
    const job = inspectionTabs.get(details.tabId);
    if ( job === undefined || job.requests.delete(details.requestId) === false ) { return; }
    job.requestAliases?.delete(details.requestId);
    if ( details.type === 'main_frame' && details.redirectUrl ) {
        // The real destination is already in nextURL. Don't replace it with noop.
        if ( job.mobileHop?.noop === details.redirectUrl.split('#', 1)[0] ) { return; }
        trackInspectionRedirect(details.tabId, details.redirectUrl);
        // The redirect target can include a fragment absent from the next request URL.
        if ( job.finished === false && details.requestId === job.rootRequestId ) {
            job.nextURL = details.redirectUrl;
            if ( finishPersonalHide(job, details.redirectUrl) ) { return; }
        }
    }
    // A failed background request isn't proof the page is incomplete.
    if ( details.type === 'main_frame' ) {
        // A canceled error response still has the HTTP status received in its headers.
        const status = details.error ? job.statusCode : details.statusCode;
        if ( status >= 400 || details.error ) {
            recoverBeforeFailure(job, status >= 400 ? { kind: 'http_error', detail: String(status) }
                : { kind: 'navigation_failed', detail: details.error });
            return;
        }
    }
    scheduleCompletion(job);
}

function cancelJobs(jobs, kind, detail = '') {
    dispatchPaused = true;
    for ( const job of Array.from(jobs) ) {
        job.cancelled = true;
        finish(job, record(job, 'unresolved', [ { kind, detail } ]));
    }
    dispatchPaused = false;
    dispatch();
}

function cancelSource(tabId, kind = 'source_closed', detail = '') {
    const admission = sourceAdmissions.get(tabId);
    if ( admission !== undefined ) {
        admission.kind = kind;
        sourceAdmissions.delete(tabId);
    }
    cancelSourceWork(tabId, kind, detail);
}

function cancelSourceWork(tabId, kind, detail = '') {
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

// Search modes can change before any result has been inspected.
const sourceLocations = new Map();

function updateSourceLocation(tabId, url) {
    const source = sourceStates.get(tabId);
    const pageURL = searchPageURL(url);
    const previousURL = source?.pageURL ?? sourceLocations.get(tabId);
    const next = new URL(url);
    const isSearch = next.hostname === 'www.bing.com'
        ? /^\/(?:news\/)?search$/.test(next.pathname)
        : next.pathname === '/search' && (next.hostname === 'www.ecosia.org' ||
            next.hostname === 'search.brave.com' && next.protocol === 'https:' ||
            /(^|\.)google\./.test(next.hostname));
    if ( isSearch ) {
        sourceLocations.set(tabId, pageURL);
    } else {
        sourceLocations.delete(tabId);
    }
    if ( pageURL === previousURL ) {
        if ( source !== undefined ) { source.awayAt = undefined; }
        return;
    }
    if ( isSearch ) {
        cancelSource(tabId, 'source_changed');
        browser.tabs.sendMessage(tabId, {
            what: 'quereeSearchURLChanged',
        }).catch(( ) => { });
        return;
    }
    if ( source === undefined ) { return; }
    source.awayAt ??= Date.now();
    const away = Array.from(sourceStates).filter(([, state]) =>
        state.pending && state.awayAt !== undefined
    ).sort((a, b) => a[1].awayAt - b[1].awayAt);
    while ( away.length > maxAwaySearches ) {
        cancelSource(away.shift()[0], 'away_search_limit');
    }
}

function releaseIdleProfile() {
    for ( const source of sourceStates.values() ) {
        if ( source.pending ) { return; }
    }
    if ( settings().enabled === false ) {
        pendingProfileUpdate = undefined;
        // The settings handler already canceled loads and released the engines.
        return;
    }
    if ( profileRefresh !== undefined || pendingProfileUpdate === undefined ) { return; }
    const message = pendingProfileUpdate;
    pendingProfileUpdate = undefined;
    // No batch can use a frame while it is being replaced.
    profileRefresh = Promise.allSettled([
        refreshProfile(message), refreshMalwareEngine(message), refreshTrackingEngine(message),
    ])
        .then(results => {
            for ( const result of results ) {
                if ( result.status === 'rejected' ) {
                    console.error('Quer.ee could not refresh inspection profiles', result.reason);
                }
            }
        }).finally(() => {
            profileRefresh = undefined;
            releaseIdleProfile();
        });
}

function cancelInspectionJobs(kind, detail = '') {
    const jobs = new Set();
    for ( const source of sourceJobs.values() ) {
        for ( const job of source ) { jobs.add(job); }
    }
    cancelJobs(jobs, kind, detail);
}

function resetProfile(kind, detail = '') {
    policyGeneration += 1;
    cancelInspectionJobs(kind, detail);
    policyFrame()?.postMessage({ what: 'reset' }, location.origin);
    engineReady = undefined;
    profile = undefined;
}

async function notifyEnabledChanged(enabled) {
    settingsRevision += 1;
    const snapshot = { ...settingsSnapshot(), enabled };
    const tabs = await browser.tabs.query({});
    if ( snapshot.revision !== settingsRevision ) { return; }
    for ( const tab of tabs ) {
        browser.tabs.sendMessage(tab.id, {
            what: 'quereeSettingsChanged',
            ...snapshot,
        }).catch(( ) => { });
    }
}

async function refreshProfile(message) {
    if ( engineReady === undefined ) { return; }
    const generation = policyGeneration;
    const ready = engineReady;
    try {
        const version = await prepareProfile((async () => {
            await ready;
            const lists = await Promise.all(requiredLists.map(key =>
                µb.getCompiledFilterList(key, { favorLocal: true })
            ));
            return sha256([
                ...profileCompiledLists(lists), JSON.stringify(publicSuffixList.toSelfie?.() ?? null),
            ]);
        })(), Date.now() + profilePreparationTimeout);
        if ( profile?.version === version ) { return; }
    } catch {
    }
    if ( generation !== policyGeneration || ready !== engineReady ) { return; }
    resetProfile(
        'profile_updated',
        JSON.stringify(message.listKeys || [])
    );
}

async function updateInspectionRoute(job, url) {
    if ( job.relayDocument ) { return; }
    const observedURL = withoutTextDirective(url);
    if ( job.committedNavigationId === undefined || job.observedURL === observedURL ) { return; }
    const pending = job.committedNavigationId !== job.navigationId;
    const previousURL = job.observedURL || job.destinationURL || job.url;
    const navigationId = ++job.navigationId;
    const recovery = job.recovery;
    job.observedURL = observedURL;
    clearTimeout(job.settleTimer);
    job.settleTimer = undefined;
    job.settleDue = undefined;
    if ( pending === false && observedURL.split('#', 1)[0] === previousURL.split('#', 1)[0] &&
        new URL(observedURL).hash !== '' ) {
        if ( finishPersonalHide(job, observedURL) ) { return; }
        let section;
        try {
            [ section ] = await browser.tabs.executeScript(job.tabId, {
                code: `(() => {
                    if ( location.href !== ${JSON.stringify(url)} ) { return false; }
                    try {
                        return document.getElementById(decodeURIComponent(${JSON.stringify(new URL(observedURL).hash.slice(1))})) !== null;
                    } catch { return false; }
                })()`,
                runAt: 'document_start',
            });
        } catch {
        }
        if ( job.finished || job.navigationId !== navigationId ) { return; }
        job.committedNavigationId = navigationId;
        if ( section === true && job.recovery === recovery ) {
            // Keep the sample and observation deadline, but retry old-URL snapshots.
            if ( job.earlyCommerce === 'pending' ) { job.earlyCommerce = false; }
            scheduleCompletion(job, 0);
            return;
        }
    }
    const previousReasons = listedPromotionalURLReasons(previousURL);
    job.exclusionReasons = job.exclusionReasons?.filter(reason => reason.request_type !== undefined ||
        ([ 'affiliate_link', 'affiliate_tracked_link', 'commercial_store' ].includes(reason.kind) === false &&
        previousReasons.some(previous => previous.kind === reason.kind && previous.list === reason.list &&
            previous.rule === reason.rule && previous.request_url === reason.request_url) === false));
    job.shoppingSignals = undefined;
    job.shoppingEvidence = undefined;
    job.destinationURL = url.split('#', 1)[0];
    job.documentURLs.add(job.destinationURL);
    job.routeId = (job.routeId || 0) + 1;
    job.requests.clear();
    job.requestAliases?.clear();
    job.committedNavigationId = navigationId;
    job.contentReadyAt = undefined;
    resetScroll(job);
    if ( finishKnownDestination(job, url) === false ) { scheduleCompletion(job); }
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
            if (
                sourceStates.get(tabId) !== source ||
                source.generation !== sourceGeneration
            ) { return; }
            updateSourceLocation(tabId, tab.url);
        }, 1000);
    } else if ( changeInfo.url ) {
        updateSourceLocation(tabId, changeInfo.url);
    }
    const job = inspectionTabs.get(tabId);
    if ( job === undefined || job.finished ) { return; }
    if ( typeof changeInfo.url === 'string' && /^https?:/.test(changeInfo.url) &&
        changeInfo.url.split('#', 1)[0] === job.destinationURL ) {
        return updateInspectionRoute(job, changeInfo.url);
    }
    // Root requests and commits own readiness; tab status can lag or wait on optional resources.
});

browser.webNavigation.onCommitted.addListener(details => {
    if ( details.frameId !== 0 ) { return; }
    const explicit = [ 'typed', 'auto_bookmark', 'keyword' ].includes(details.transitionType);
    if ( explicit ) { retainedTabs.discard(details.tabId); }
    observeHistoryCommit(details);
    updateSourceLocation(details.tabId, details.url);
    const job = inspectionTabs.get(details.tabId);
    if ( job === undefined || job.finished ) { return; }
    if ( job.mobileTab === true && explicit ) {
        job.cancelled = true;
        // The user-chosen page is not evidence about the search result.
        finish(job, record({ id: job.id, url: job.url }, 'unresolved', [ { kind: 'manual_navigation' } ]));
        return;
    }
    if ( job.mobileHop?.noop && details.url.split('#', 1)[0] === job.mobileHop.noop ) {
        followMobileRedirect(job, job.mobileHop);
        return;
    }
    if ( /^https?:/.test(details.url) === false ) { return; }
    // History restoration can commit a new document without a network request.
    const requested = job.committedNavigationId === undefined &&
        job.rootRequestId !== undefined &&
        details.url.split('#', 1)[0] === job.destinationURL;
    if ( requested === false ) {
        // Knowing the restored URL does not supply a response status or headers.
        resetDestination(job, details.url);
    } else if ( job.challengeProvider === undefined &&
        (!job.relayDocument || job.recovery?.reason?.kind !== 'http_error') ) {
        clearRecovery(job);
    }
    job.observedURL = withoutTextDirective(details.url);
    // A script navigation first reveals its fragment at commit.
    if ( requested && job.publisherURL === job.destinationURL && job.observedURL !== job.destinationURL ) {
        job.publisherURL = normalizeShareableURL(job.observedURL) ? job.observedURL : null;
    }
    if ( !job.relayDocument && finishKnownDestination(job, details.url) ) { return; }
    job.navigationId += 1;
    job.contentReadyAt = undefined;
    resetScroll(job);
    job.committedNavigationId = job.navigationId;
    job.documentId = details.documentId;
    if ( job.relayDocument ) {
        // The relay must hand off to the article. Google navigates on its own.
        recoverBeforeFailure(job, job.statusCode >= 400
            ? { kind: 'http_error', detail: String(job.statusCode) }
            : { kind: 'navigation_failed' });
        if ( job.relayDocument !== 'Brave' ) { return; }
        browser.tabs.executeScript(job.tabId, { file: '/js/queree/brave-link-check.js' }).catch(reason => {
            console.error('Quer.ee could not follow a Brave link check', reason);
        });
        return;
    }
    job.destinationCacheNavigationId = job.navigationId;
    // Optional resources need not finish before the parsed page can be inspected.
    job.loaded = true;
    scheduleCompletion(job);
});

browser.webNavigation.onHistoryStateUpdated.addListener(details => {
    if ( details.frameId !== 0 ) { return; }
    updateSourceLocation(details.tabId, details.url);
    const job = inspectionTabs.get(details.tabId);
    if ( job === undefined || job.finished ) { return; }
    return updateInspectionRoute(job, details.url);
});

browser.tabs.onRemoved.addListener(tabId => {
    retainedTabs.discard(tabId);
    inspectionPopups.delete(tabId);
    sourceLocations.delete(tabId);
    const job = inspectionTabs.get(tabId);
    if ( job !== undefined ) {
        inspectionTabs.delete(tabId);
        if ( job.kept ) { releaseKeptInspection(job); }
        else { finish(job, record(job, 'unresolved', [ { kind: 'inspection_closed' } ])); }
        releaseSlot(job);
    }
    cancelSource(tabId);
});

// Root failures arrive through inspectionRequestFinished with their native
// requestId. webNavigation errors have no requestId and can describe an old load.

browser.storage.onChanged.addListener((changes, area) => {
    if ( area !== 'local' ) { return; }
    const sourceControlsChanged = changes.quereeIncludeCommercialCorporate !== undefined ||
        changes.quereeIncludeGovernmentEducation !== undefined ||
        changes.quereeIncludeProfessionalPublications !== undefined ||
        changes.quereeIncludePublicInterestOrganizations !== undefined;
    if ( changes.quereePersonalCategories !== undefined || sourceControlsChanged ) {
        for ( const tabId of new Set([ ...sourceStates.keys(), ...sourceAdmissions.keys() ]) ) {
            cancelSource(tabId, 'source_changed');
        }
    }
    if ( changes.quereeEnabled !== undefined || changes.quereeRequireSingleDomain !== undefined ||
        changes.quereeLenientSingleDomain !== undefined ||
        changes.quereeExcludeAdvertisingSignals !== undefined ||
        changes.quereeExcludeCrossSiteTracking !== undefined ||
        changes.quereeExcludeShoppingSignals !== undefined ||
        changes.quereeSimultaneousInspections !== undefined || sourceControlsChanged ||
        changes.quereePersonalCategories !== undefined ) {
        const enabled = changes.quereeEnabled !== undefined
            ? changes.quereeEnabled.newValue !== false
            : µb.userSettings.quereeEnabled === true;
        notifyEnabledChanged(enabled);
        if ( enabled === false ) {
            resetMalwareEngine();
            resetTrackingEngine();
            resetProfile('filtering_disabled');
        }
    }
    if ( changes.quereeSimultaneousInspections !== undefined ) {
        mobileTabs.topUp();
        dispatch();
    }
    if ( changes.quereeCleanHistory !== undefined ) {
        setInspectionHistoryEnabled(changes.quereeCleanHistory.newValue !== false);
    }
});

onBroadcast(message => {
    if ( message.what === 'hiddenSettingsChanged' ) {
        if ( µb.hiddenSettings.quereeKeepUnresolvedTabs !== true ) {
            inspectionTabGeneration += 1;
            retainedTabs.clear();
            for ( const job of inspectionTabs.values() ) {
                if ( job.kept ) { releaseKeptInspection(job); }
            }
        }
        notifyEnabledChanged(settings().enabled);
    }
    const suffixUpdated = message.what === 'assetUpdated' &&
        message.key === µb.pslAssetKey && message.cached === true;
    const malwareUpdated = message.what === 'quereeMalwareProfileChanged';
    const trackingUpdated = message.what === 'assetUpdated' &&
        message.key === trackingAssetKey && message.cached === true;
    if ( message.what === 'staticFilteringDataChanged' || suffixUpdated || malwareUpdated || trackingUpdated ) {
        const update = suffixUpdated ? { listKeys: [ message.key ] }
            : malwareUpdated ? { listKeys: requiredMalwareLists } : message;
        // Coalesced notices may concern different sources; check both profiles.
        pendingProfileUpdate = pendingProfileUpdate === undefined ? update : {};
        releaseIdleProfile();
    }
});

const recoverInspectionTabs = typeof browser.tabs.hide === 'function'
    ? startInspectionTabRecovery(tabId => {
        const job = inspectionTabs.get(tabId);
        return job?.finished === false || job?.kept === true;
    })
    : () => {};

browser.runtime.onMessage.addListener((message, sender) => {
    if ( message?.what !== 'quereeBraveDestination' && message?.what !== 'quereeBraveFailed' ) { return; }
    const job = inspectionTabs.get(sender.tab?.id);
    if ( job?.relayDocument !== 'Brave' || typeof sender.url !== 'string' || job.finished || sender.frameId !== 0 ||
        job.committedNavigationId !== job.navigationId ||
        (sender.documentId && job.documentId && sender.documentId !== job.documentId) ||
        withoutTextDirective(sender.url) !== job.observedURL ) { return; }
    if ( message.what === 'quereeBraveFailed' ) {
        if ( job.recovery?.reason?.kind === 'navigation_failed' && !(job.statusCode >= 400) &&
            !job.verificationDocument ) {
            // Only Brave's explicit failure implicates other opaque links from this batch.
            if ( job.braveBatch !== undefined ) {
                cancelJobs(pendingJobs.filter(other => other.braveBatch === job.braveBatch &&
                    other.bravePage === job.bravePage), 'brave_skipped');
            }
            finish(job, record(job, 'unresolved', [ { ...job.recovery.reason, kind: 'brave_expired' } ]));
        }
        return;
    }
    if ( !/^https?:\/\//.test(message.url) ) { return; }
    const navigationId = job.navigationId;
    return Promise.resolve(trackInspectionRedirect(job.tabId, message.url)).then(() => {
        if ( job.finished || job.navigationId !== navigationId ) { return false; }
        job.nextURL = message.url;
        return true;
    });
});
