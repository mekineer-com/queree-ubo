const encoder = new TextEncoder();

export const maxEntries = 100;
export const maxOutboxBytes = 256 * 1024;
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
    const existing = new Set(state.outbox.map(entry => entry.url));
    for ( const entry of entries ) {
        if ( existing.has(entry.url) ) { continue; }
        existing.add(entry.url);
        state.outbox.push({ ...entry, addedAt: now });
    }
    return sanitizeState(state, now);
}

export function nextBatch(state) {
    const first = state.outbox[0];
    if ( first === undefined ) { return; }
    const producerJSON = JSON.stringify(first.producer);
    const entries = [];
    for ( const entry of state.outbox ) {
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
