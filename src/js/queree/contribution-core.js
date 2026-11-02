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
    if ( typeof raw !== 'string' || raw.includes('?') || raw.includes('#') ) {
        return;
    }
    let url;
    try { url = new URL(raw); } catch { return; }
    if ( /^https?:$/.test(url.protocol) === false ) { return; }
    if ( url.username || url.password ) { return; }
    if ( url.pathname.includes(';') ) { return; }
    const hostname = url.hostname.toLowerCase();
    if (
        hostname === 'localhost' ||
        hostname.endsWith('.localhost') ||
        hostname.endsWith('.local') ||
        hostname.endsWith('.home.arpa') ||
        hostname.endsWith('.internal') ||
        hostname.includes('.') === false ||
        /^\d+(?:\.\d+){3}$/.test(hostname) ||
        hostname.startsWith('[')
    ) {
        return;
    }
    const normalized = url.href;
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
    if (
        directives?.complete !== true ||
        Array.isArray(directives.meta_robots) === false ||
        Array.isArray(directives.x_robots_tag) === false ||
        directives.meta_robots.some(value => typeof value !== 'string') ||
        directives.x_robots_tag.some(value => typeof value !== 'string')
    ) { return false; }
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

export function contributionDocument(decision, producer) {
    const original = shareableDecisionURL(decision);
    const source = decision?.document;
    const url = normalizeShareableURL(source?.url);
    if (
        original === undefined || url === undefined ||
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
    const payload = { schema: 2, producer, document };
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
                typeof entry.id === 'string' &&
                typeof entry.url === 'string' &&
                Number.isFinite(entry.addedAt) &&
                entry.addedAt > now - maxAge &&
                entry.producer instanceof Object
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
            if ( entry.document !== undefined && state.outbox[index].document === undefined ) {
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
            payload: { schema: 2, producer: first.producer, document: first.document },
        };
    }
    const producerJSON = JSON.stringify(first.producer);
    const entries = [];
    for ( const entry of state.outbox ) {
        if ( entry.document !== undefined ) { continue; }
        if ( JSON.stringify(entry.producer) !== producerJSON ) { continue; }
        const candidate = [ ...entries, entry ];
        const payload = {
            schema: 1,
            producer: first.producer,
            urls: candidate.map(item => item.url),
        };
        if ( candidate.length > maxBatchEntries || bytes(payload) > maxBatchBytes ) {
            break;
        }
        entries.push(entry);
    }
    return {
        entries,
        payload: {
            schema: 1,
            producer: first.producer,
            urls: entries.map(entry => entry.url),
        },
    };
}
