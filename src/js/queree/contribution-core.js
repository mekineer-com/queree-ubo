const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const maxEntries = 100;
export const maxOutboxBytes = 4 * 1024 * 1024;
export const maxBatchEntries = 20;
export const maxBatchBytes = 32 * 1024;
export const maxAge = 24 * 60 * 60 * 1000;

const bytes = value => encoder.encode(JSON.stringify(value)).length;

export function emptyState() {
    return {
        schema: 1,
        consent: false,
        key: '',
        outbox: [],
        discarded: 0,
        attempts: 0,
        retryAt: 0,
        lastError: '',
    };
}

export function normalizeShareableURL(raw) {
    if ( typeof raw !== 'string' ) {
        return;
    }
    let url;
    try { url = new URL(raw); } catch { return; }
    if ( /^https?:$/.test(url.protocol) === false ) { return; }
    if ( url.username || url.password ) { return; }
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    if (
        hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.home.arpa') ||
        hostname.endsWith('.internal') ||
        [ 'routerlogin.net', 'routerlogin.com', 'tplinkwifi.net' ].includes(hostname.replace(/^www\./, '')) ||
        hostname.includes('.') === false ||
        /^\d+(?:\.\d+){3}$/.test(hostname) ||
        hostname.startsWith('[')
    ) {
        return;
    }
    url.hostname = hostname;
    const normalized = canonicalPageURL(url.href);
    if ( normalized === undefined ) { return; }
    if ( encoder.encode(normalized).length > 2048 ) { return; }
    return normalized;
}

export function shareableDecisionURL(decision) {
    if ( decision?.verdict !== 'candidate' ) { return; }
    return normalizeShareableURL(decision.original_url);
}

function hasNoIndex(value) {
    return /(?:^|[\s,])(?:noindex|none)(?=$|[\s,])/i.test(value);
}

function mayIndex(directives) {
    if ( directives.meta_robots.some(hasNoIndex) ) { return false; }
    const valueDirectives = new Set([
        'max-image-preview', 'max-snippet', 'max-video-preview', 'unavailable_after',
    ]);
    for ( const header of directives.x_robots_tag ) {
        let scope;
        for ( const part of header.toLowerCase().split(',') ) {
            let directive = part.trim();
            const colon = directive.indexOf(':');
            if ( colon !== -1 ) {
                const prefix = directive.slice(0, colon).trim();
                if ( valueDirectives.has(prefix) === false ) {
                    scope = prefix;
                    directive = directive.slice(colon + 1).trim();
                }
            }
            if ( (scope === undefined || scope === 'queree') && hasNoIndex(directive) ) {
                return false;
            }
        }
    }
    return true;
}

export function contributionDocument(decision, producer, metadata = {}) {
    const original = shareableDecisionURL(decision);
    const source = decision?.document;
    const url = normalizeShareableURL(source?.url);
    if (
        (original === undefined && metadata.result === undefined) || url === undefined ||
        source?.schema !== 1 ||
        typeof source.title !== 'string' ||
        typeof source.body !== 'string' ||
        typeof source.extraction_version !== 'string' ||
        typeof source.truncated !== 'boolean' ||
        source.indexing_directives?.complete !== true ||
        Array.isArray(source.indexing_directives.meta_robots) === false ||
        Array.isArray(source.indexing_directives.x_robots_tag) === false ||
        source.indexing_directives.meta_robots.some(value => typeof value !== 'string') ||
        source.indexing_directives.x_robots_tag.some(value => typeof value !== 'string')
    ) { return; }
    const indexable = mayIndex(source.indexing_directives);
    if ( indexable && source.body === '' ) { return; }
    const document = {
        schema: 1,
        url,
        title: indexable ? decoder.decode(encoder.encode(source.title)) : '',
        body: indexable ? decoder.decode(encoder.encode(source.body)) : '',
        extraction_version: source.extraction_version,
        truncated: source.truncated,
        indexing_directives: source.indexing_directives,
    };
    const payload = { schema: 2, producer, ...metadata, document };
    if ( bytes(payload) <= maxBatchBytes ) { return document; }
    const characters = Array.from(document.body);
    let low = 0;
    let high = characters.length;
    document.truncated = true;
    while ( low < high ) {
        const middle = Math.ceil((low + high) / 2);
        document.body = characters.slice(0, middle).join('');
        if ( bytes(payload) <= maxBatchBytes ) { low = middle; }
        else { high = middle - 1; }
    }
    document.body = characters.slice(0, low).join('');
    if ( document.body === '' || bytes(payload) > maxBatchBytes ) { return; }
    return document;
}

export const sharedReasonKinds = new Set([
    'advertising', 'affiliate_link', 'paid_promotion', 'commercial_domain',
    'adult_domain',
]);

export function contributionObservation(value, producer) {
    if ( value.cached || value.server_sourced ) { return; }
    const observed = Date.parse(value.observed_at);
    if ( Number.isFinite(observed) === false ) { return; }
    const finalURL = normalizeShareableURL(value.verdict === 'exclude'
        ? value.final_url || value.url
        : value.document?.url || value.url);
    const resultURL = normalizeShareableURL(value.original_url) || finalURL;
    if ( resultURL === undefined ) { return; }
    const result = { url: resultURL };
    const decision = {
        verdict: value.verdict, observed_at: value.observed_at,
        compatibility: value.shared_compatibility || {}, reasons: [],
    };
    if ( value.verdict === 'exclude' ) {
        for ( const reason of value.reasons || [] ) {
            if ( sharedReasonKinds.has(reason.kind) === false ) { continue; }
            const clean = { kind: reason.kind };
            for ( const name of [ 'rule', 'list' ] ) {
                if ( typeof reason[name] === 'string' ) { clean[name] = reason[name].slice(0, 256); }
            }
            let host = reason.matched_hostname;
            if ( host === undefined && reason.request_url ) {
                try { host = new URL(reason.request_url).hostname; } catch { }
            }
            if ( typeof host === 'string' ) { clean.host = host.slice(0, 253); }
            decision.reasons.push(clean);
            if ( decision.reasons.length === 8 ) { break; }
        }
        if ( decision.reasons.length === 0 ) { return; }
        if ( decision.reasons.some(reason => reason.kind === 'adult_domain') ) {
            decision.sender_profile = adultSourceProfile(value.deterministic_profile);
        }
        if ( value.final_url && finalURL ) { decision.final_url = finalURL; }
        return { url: finalURL || resultURL, result, decision, producer };
    }
    if ( value.verdict !== 'candidate' ) { return; }
    if ( typeof value.single_domain === 'boolean' ) {
        decision.single_domain = value.single_domain;
    }
    if ( typeof value.shopping_signals === 'boolean' ) {
        decision.shopping_signals = value.shopping_signals;
    }
    if ( typeof value.referral_signals === 'boolean' ) {
        decision.referral_signals = value.referral_signals;
    }
    for ( const [name, field, limit] of [
        [ 'title', 'result_title', 512 ], [ 'description', 'result_description', 1024 ],
    ] ) {
        if ( typeof value[field] === 'string' && value[field] !== '' ) {
            result[name] = Array.from(value[field]).slice(0, limit).join('');
        }
    }
    const document = contributionDocument(value, producer, { result, decision });
    if ( document === undefined ) { return; }
    return { url: document.url, result, decision, document, producer };
}

export function sanitizeState(raw, now = Date.now()) {
    const state = emptyState();
    if ( raw instanceof Object ) {
        state.consent = raw.consent === true;
        state.key = typeof raw.key === 'string' ? raw.key : '';
        state.discarded = Number.isInteger(raw.discarded) ? raw.discarded : 0;
        state.attempts = Number.isInteger(raw.attempts) ? raw.attempts : 0;
        state.retryAt = Number.isFinite(raw.retryAt) ? raw.retryAt : 0;
        state.lastError = typeof raw.lastError === 'string' ? raw.lastError : '';
        if ( Array.isArray(raw.outbox) ) {
            state.outbox = raw.outbox.filter(entry =>
                entry instanceof Object &&
                typeof entry.id === 'string' && entry.id !== '' &&
                typeof entry.url === 'string' && entry.url !== '' &&
                Number.isFinite(entry.addedAt) &&
                entry.addedAt > now - maxAge &&
                [ 'extension_release', 'policy_revision', 'ad_profile_digest',
                    'deterministic_manifest_digest' ].every(name =>
                        typeof entry.producer?.[name] === 'string' && entry.producer[name] !== ''
                    ) &&
                typeof entry.result?.url === 'string' && entry.result.url !== '' &&
                typeof entry.decision?.observed_at === 'string' &&
                Number.isFinite(Date.parse(entry.decision.observed_at)) &&
                (
                    (entry.decision.verdict === 'candidate' &&
                        (entry.decision.single_domain === undefined ||
                            typeof entry.decision.single_domain === 'boolean') &&
                        (entry.decision.shopping_signals === undefined ||
                            typeof entry.decision.shopping_signals === 'boolean') &&
                        (entry.decision.referral_signals === undefined ||
                            typeof entry.decision.referral_signals === 'boolean') &&
                        entry.document?.schema === 1 && entry.document.url === entry.url &&
                        typeof entry.document.title === 'string' &&
                        typeof entry.document.body === 'string') ||
                    (entry.decision.verdict === 'exclude' && entry.document === undefined &&
                        entry.decision.single_domain === undefined &&
                        entry.decision.shopping_signals === undefined &&
                        entry.decision.referral_signals === undefined &&
                        Array.isArray(entry.decision.reasons) &&
                        entry.decision.reasons.length > 0 && entry.decision.reasons.length <= 8 &&
                        entry.decision.reasons.every(reason => sharedReasonKinds.has(reason?.kind)))
                )
            );
        }
    }
    const seen = new Set();
    state.outbox = state.outbox.filter(entry => {
        if ( seen.has(entry.url) ) { return false; }
        seen.add(entry.url);
        return true;
    });
    while (
        state.outbox.length > maxEntries ||
        bytes(state.outbox) > maxOutboxBytes
    ) {
        state.outbox.shift();
        state.discarded += 1;
    }
    return state;
}

export function enqueue(state, entries, now = Date.now()) {
    const existing = new Map(state.outbox.map((entry, index) => [ entry.url, index ]));
    for ( const entry of entries ) {
        const index = existing.get(entry.url);
        if ( index !== undefined ) {
            if (
                Date.parse(entry.decision.observed_at) >= Date.parse(state.outbox[index].decision.observed_at)
            ) {
                state.outbox[index] = { ...entry, addedAt: now };
            }
            continue;
        }
        existing.set(entry.url, state.outbox.length);
        state.outbox.push({ ...entry, addedAt: now });
    }
    return sanitizeState(state, now);
}

export function nextBatch(state) {
    const first = state.outbox[0];
    if ( first === undefined ) { return; }
    if ( first.document !== undefined ) {
        return {
            entries: [ first ],
            payload: {
                schema: 2, producer: first.producer, result: first.result,
                decision: first.decision, document: first.document,
            },
        };
    }
    const entries = [];
    for ( const entry of state.outbox ) {
        if ( entry.decision.verdict !== 'exclude' || JSON.stringify(entry.producer) !== JSON.stringify(first.producer) ) { continue; }
        const candidate = [ ...entries, entry ];
        const exclusions = candidate.map(item => ({ result: item.result, decision: item.decision }));
        if ( candidate.length > maxBatchEntries || bytes({ schema: 2, producer: first.producer, exclusions }) > maxBatchBytes ) { break; }
        entries.push(entry);
    }
    return { entries, payload: {
        schema: 2, producer: first.producer,
        exclusions: entries.map(entry => ({ result: entry.result, decision: entry.decision })),
    } };
}
import { adultSourceProfile, canonicalPageURL } from './decision-cache.js';
