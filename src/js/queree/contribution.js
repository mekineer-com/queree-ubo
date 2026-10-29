/*******************************************************************************

    Quer.ee optional index contribution
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

const storageKey = 'quereeContributionOutbox';
const alarmName = 'quereeContributionRetry';
const endpoint = 'https://api.quer.ee/v1/discoveries';
const ttl = 24 * 60 * 60 * 1000;
const maxEntries = 100;
const maxStoredBytes = 256 * 1024;
const maxBatchEntries = 20;
const maxBatchBytes = 32 * 1024;
const retryDelays = [ 60000, 300000, 1800000, 7200000 ];
const invalidPercent = /%(?![0-9a-f]{2})/i;
const controlOrSpace = /[\x00-\x20\x7f]/;
const hostLabel = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/i;

function bytes(value) {
    return new TextEncoder().encode(value).byteLength;
}

export function shareableContributionURL(rawURL) {
    if ( typeof rawURL !== 'string' || bytes(rawURL) > 2048 ) { return; }
    if (
        controlOrSpace.test(rawURL) || rawURL.includes('\\') ||
        invalidPercent.test(rawURL) || rawURL.includes('?') || rawURL.includes('#')
    ) { return; }
    const schemeEnd = rawURL.indexOf('://');
    if ( schemeEnd === -1 ) { return; }
    const authority = rawURL.slice(schemeEnd + 3).split('/', 1)[0];
    if ( /[^\x00-\x7f%]/.test(authority) || authority.includes('%') ) { return; }

    let url;
    try {
        url = new URL(rawURL);
    } catch {
        return;
    }
    if (
        (url.protocol !== 'http:' && url.protocol !== 'https:') ||
        url.username !== '' || url.password !== ''
    ) { return; }

    let hostname = url.hostname.toLowerCase();
    if ( hostname.endsWith('..') ) { return; }
    if ( hostname.endsWith('.') ) {
        hostname = hostname.slice(0, -1);
        url.hostname = hostname;
    }
    if (
        hostname.includes(':') || /^\d+(?:\.\d+){3}$/.test(hostname) ||
        hostname === 'localhost' || hostname === 'localhost.localdomain' ||
        hostname.endsWith('.localhost') || hostname.endsWith('.local') ||
        hostname.endsWith('.home.arpa') || !hostname.includes('.') ||
        hostname.length > 253 ||
        hostname.split('.').some(label => hostLabel.test(label) === false)
    ) { return; }

    const rawPath = rawURL.slice(schemeEnd + 3 + authority.length).split(/[?#]/, 1)[0];
    try {
        if ( rawPath.split('/').some(segment => {
            const decoded = decodeURIComponent(segment);
            return decoded === '.' || decoded === '..';
        }) ) { return; }
    } catch {
        return;
    }

    if ( url.pathname === '' ) { url.pathname = '/'; }
    if ( bytes(url.href) > 2048 ) { return; }
    return url.href;
}

function emptyState() {
    return { entries: [], discarded: 0 };
}

function sameProducer(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

export class ContributionOutbox {
    constructor({ storage, alarms, fetcher = fetch, clock = Date.now }) {
        this.storage = storage;
        this.alarms = alarms;
        this.fetcher = fetcher;
        this.clock = clock;
        this.enabled = undefined;
        this.generation = 0;
        this.sending = false;
        this.flushRequested = false;
        this.abortController = undefined;
        this.serial = Promise.resolve();
    }

    run(task) {
        const pending = this.serial.then(task, task);
        this.serial = pending.catch(( ) => { });
        return pending;
    }

    async read() {
        const stored = await this.storage.get(storageKey);
        const state = stored?.[storageKey];
        return state && Array.isArray(state.entries) ? state : emptyState();
    }

    write(state) {
        return this.storage.set({ [storageKey]: state });
    }

    prune(state, now) {
        const kept = state.entries.filter(entry => now - entry.enqueuedAt < ttl);
        state.discarded += state.entries.length - kept.length;
        state.entries = kept;
    }

    async setEnabled(enabled) {
        enabled = enabled === true;
        if ( enabled === this.enabled ) { return; }
        this.enabled = enabled;
        this.generation += 1;
        if ( enabled ) {
            this.flush();
            return;
        }
        this.abortController?.abort();
        this.flushRequested = false;
        await this.alarms.clear(alarmName);
        await this.run(( ) => this.storage.remove(storageKey));
    }

    async enqueue(rawURL, producer) {
        if ( this.enabled !== true ) { return false; }
        const url = shareableContributionURL(rawURL);
        if ( url === undefined ) { return false; }
        const now = this.clock();
        await this.run(async ( ) => {
            if ( this.enabled !== true ) { return; }
            const state = await this.read();
            this.prune(state, now);
            if ( state.entries.some(entry => entry.url === url) ) { return; }
            state.entries.push({
                url,
                producer,
                enqueuedAt: now,
                retryAt: now,
                attempts: 0,
            });
            while (
                state.entries.length > maxEntries ||
                bytes(JSON.stringify(state)) > maxStoredBytes
            ) {
                state.entries.shift();
                state.discarded += 1;
            }
            await this.write(state);
        });
        this.flush();
        return true;
    }

    async prepareBatch() {
        const now = this.clock();
        const state = await this.read();
        this.prune(state, now);
        const first = state.entries.find(entry => entry.retryAt <= now);
        if ( first === undefined ) {
            await this.write(state);
            await this.schedule(state);
            return;
        }
        const entries = [];
        for ( const entry of state.entries ) {
            if (
                entry.retryAt > now || sameProducer(entry.producer, first.producer) === false
            ) { continue; }
            const candidate = [ ...entries, entry ];
            const body = JSON.stringify({
                schema: 1,
                producer: first.producer,
                urls: candidate.map(item => item.url),
            });
            if ( candidate.length > maxBatchEntries || bytes(body) > maxBatchBytes ) {
                break;
            }
            entries.push(entry);
        }
        await this.write(state);
        if ( entries.length === 0 ) { return; }
        return {
            entries,
            body: JSON.stringify({
                schema: 1,
                producer: first.producer,
                urls: entries.map(entry => entry.url),
            }),
        };
    }

    async flush() {
        if ( this.enabled !== true ) { return; }
        if ( this.sending ) {
            this.flushRequested = true;
            return;
        }
        this.sending = true;
        this.flushRequested = false;
        const generation = this.generation;
        let batch;
        try {
            batch = await this.run(( ) => this.prepareBatch());
            if ( batch === undefined || generation !== this.generation ) { return; }
            this.abortController = new AbortController();
            let response;
            try {
                response = await this.fetcher(endpoint, {
                    method: 'POST',
                    credentials: 'omit',
                    referrerPolicy: 'no-referrer',
                    cache: 'no-store',
                    headers: { 'Content-Type': 'application/json' },
                    body: batch.body,
                    signal: this.abortController.signal,
                });
            } catch {
                if ( generation === this.generation ) {
                    await this.run(( ) => this.retry(batch));
                }
                return;
            }
            if ( generation !== this.generation ) { return; }
            if ( response.status === 429 || response.status >= 500 ) {
                await this.run(( ) => this.retry(batch, response.headers));
                return;
            }
            if ( response.ok === false ) {
                await this.run(( ) => this.remove(batch.entries));
                this.flushRequested = true;
                return;
            }
            let result;
            try {
                result = await response.json();
            } catch {
                await this.run(( ) => this.retry(batch));
                return;
            }
            const settled = new Set();
            for ( const item of result?.results || [] ) {
                if (
                    Number.isInteger(item.index) && item.index >= 0 &&
                    item.index < batch.entries.length &&
                    [ 'accepted', 'duplicate', 'invalid' ].includes(item.status)
                ) {
                    settled.add(batch.entries[item.index]);
                }
            }
            if ( settled.size !== batch.entries.length ) {
                await this.run(( ) => this.retry(batch));
                return;
            }
            await this.run(( ) => this.remove(batch.entries));
            this.flushRequested = true;
        } finally {
            const flushAgain = this.flushRequested;
            this.flushRequested = false;
            this.abortController = undefined;
            this.sending = false;
            if ( flushAgain && this.enabled ) {
                queueMicrotask(( ) => this.flush());
            }
        }
    }

    async remove(entries) {
        const state = await this.read();
        const removed = new Set(entries.map(entry => entry.url));
        state.entries = state.entries.filter(entry => removed.has(entry.url) === false);
        await this.write(state);
        await this.schedule(state);
    }

    async retry(batch, headers) {
        const state = await this.read();
        const retried = new Set(batch.entries.map(entry => entry.url));
        const now = this.clock();
        const retryHeader = headers?.get?.('Retry-After');
        let retryAfter = Number(retryHeader) * 1000;
        if ( Number.isFinite(retryAfter) === false ) {
            retryAfter = Date.parse(retryHeader) - now;
        }
        if ( Number.isFinite(retryAfter) === false || retryAfter <= 0 ) {
            retryAfter = 0;
        }
        for ( const entry of state.entries ) {
            if ( retried.has(entry.url) === false ) { continue; }
            entry.attempts += 1;
            const delay = retryDelays[Math.min(entry.attempts - 1, retryDelays.length - 1)];
            entry.retryAt = now + Math.max(delay, retryAfter);
        }
        this.prune(state, now);
        await this.write(state);
        await this.schedule(state);
    }

    async schedule(state) {
        await this.alarms.clear(alarmName);
        if ( this.enabled !== true || state.entries.length === 0 ) { return; }
        const when = Math.min(...state.entries.map(entry =>
            Math.min(entry.retryAt, entry.enqueuedAt + ttl)
        ));
        await this.alarms.create(alarmName, { when });
    }

    onAlarm(alarm) {
        if ( alarm?.name === alarmName ) { this.flush(); }
    }
}
