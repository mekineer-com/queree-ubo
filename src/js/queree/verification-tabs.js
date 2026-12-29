/* SPDX-License-Identifier: GPL-3.0-or-later */

/* globals browser */

import { searchPageURL } from './controller.js';

const owned = new Map();
const helperFor = id => Array.from(owned.values()).find(page => page.helperId === id);
const current = page => owned.get(page.sourceId) === page;
const release = page => { if ( current(page) ) { owned.delete(page.sourceId); } };
const sameContext = (tab, page) => tab.incognito === false && tab.cookieStoreId === page.cookieStoreId;
const sourceLocation = (tab, page) => sameContext(tab, page) && matches(tab.url, page.source);

const routes = new Map([
    [ 'https://www.google.com', { offset: 'start', challenge: /^\/sorry(?:\/|$)/ } ],
    [ 'https://www.google.com.pe', { offset: 'start', challenge: /^\/sorry(?:\/|$)/ } ],
    [ 'https://www.bing.com', { offset: 'first', challenge: /^\/turing(?:\/|$)/ } ],
    [ 'https://www.ecosia.org', { offset: 'p' } ],
    [ 'https://search.brave.com', { offset: 'offset', challenge: /^\/captcha(?:\/slider)?\/?$/ } ],
]);
function parseURL(raw) {
    if ( typeof raw !== 'string' ) { return; }
    let url;
    try { url = new URL(raw); } catch { return; }
    if ( url.username || url.password ) { return; }
    return url;
}

function search(raw) {
    const url = parseURL(raw);
    const route = routes.get(url?.origin);
    if ( route === undefined || (url.pathname !== '/search' &&
        !(route.offset === 'first' && url.pathname === '/news/search')) ) { return; }
    if ( route.offset === 'start' && (
        url.searchParams.getAll('udm').some(value => value === '2' || value === 'imgs') ||
        url.searchParams.getAll('tbm').includes('isch')) ) { return; }
    const query = url.searchParams.getAll('q');
    const pages = url.searchParams.getAll(route.offset);
    const offset = Number(pages[0] ?? 0);
    if ( query.length !== 1 || !query[0].trim() ||
        pages.length > 1 || (pages.length && !/^\d+$/.test(pages[0])) ||
        !Number.isSafeInteger(offset) ) { return; }
    const href = url.href;
    const challengeQuery = Array.from(url.searchParams.keys()).some(name => name.startsWith('__cf_chl_'));
    url.searchParams.delete(route.offset);
    return { href, origin: url.origin, hash: url.hash, offset, key: searchPageURL(url.href),
        challenge: route.challenge, challengeQuery };
}

function nextPage(raw, from, correctedQuery) {
    const next = search(raw);
    if ( !from || !next || next.offset <= from.offset || next.hash || next.challengeQuery ) { return; }
    if ( next.key === from.key ) { return next; }
    if ( from.origin !== 'https://search.brave.com' ||
        typeof correctedQuery !== 'string' || !correctedQuery.trim() ) { return; }
    const corrected = new URL(from.key);
    corrected.searchParams.set('q', correctedQuery.trim());
    if ( next.key === corrected.href ) { return next; }
}

function matches(raw, target, allowChallengeQuery = false) {
    const page = search(raw);
    return page?.key === target.key && page.offset === target.offset &&
        (allowChallengeQuery || !page.challengeQuery);
}

function helperLocation(raw, target) {
    if ( matches(raw, target, true) ) { return true; }
    const url = parseURL(raw);
    return url?.origin === target.origin && target.challenge?.test(url.pathname) === true;
}

export async function openVerificationPage(sender, { url, sourceURL, correctedQuery, layouts }) {
    const sourceId = sender.tabId;
    if ( sender.frameId !== 0 || !Number.isInteger(sourceId) || helperFor(sourceId) ) { return false; }
    const source = search(sourceURL);
    const target = nextPage(url, source, correctedQuery);
    if ( target === undefined ) { return false; }
    let live = await browser.tabs.get(sourceId);
    if ( live.incognito || !matches(live.url, source) || helperFor(sourceId) ) { return false; }
    const existing = owned.get(sourceId);
    if ( existing ) {
        if ( !sourceLocation(live, existing) ) { return false; }
        if ( existing.helperId === undefined ) {
            return existing.url === url && await existing.opened === true && current(existing);
        }
        if ( existing.relay ) { return existing.url === url; }
        const tab = await browser.tabs.get(existing.helperId).catch(() => undefined);
        live = await browser.tabs.get(sourceId);
        if ( !current(existing) || !sourceLocation(live, existing) ) { return false; }
        if ( existing.relay ) { return existing.url === url; }
        if ( !live.active ) { return false; }
        if ( tab && sameContext(tab, existing) && helperLocation(tab.url, existing.target) ) {
            if ( existing.url !== url ) { return false; }
            await browser.tabs.update(existing.helperId, { active: true });
            return true;
        }
        release(existing);
    }
    if ( !live.active ) { return false; }
    const page = { sourceId, source, target, url, layouts, cookieStoreId: live.cookieStoreId };
    owned.set(sourceId, page);
    try {
        page.opened = browser.tabs.create({
            url, windowId: live.windowId, active: true, cookieStoreId: live.cookieStoreId,
        }).then(tab => {
            if ( !current(page) || !sameContext(tab, page) ) { return false; }
            page.helperId = tab.id;
            return true;
        });
        if ( await page.opened ) { return true; }
    } catch {
    }
    release(page);
    return false;
}

export async function getVerificationContext(sender) {
    if ( sender.frameId !== 0 || !Number.isInteger(sender.tabId) ) { return; }
    if ( !helperFor(sender.tabId) ) {
        // A content script can start before tabs.create returns its tab ID.
        await Promise.allSettled(Array.from(owned.values())
            .filter(page => page.helperId === undefined && matches(sender.frameURL, page.target))
            .map(page => page.opened));
    }
    const page = helperFor(sender.tabId);
    if ( page && matches(sender.frameURL, page.target) ) {
        return { verificationURL: page.url, layouts: page.layouts };
    }
}

export async function verifiedSearchPage(sender, { html, baseURI, next }) {
    const page = sender.frameId === 0 && Number.isInteger(sender.tabId) && helperFor(sender.tabId);
    if ( !page || !matches(sender.frameURL, page.target) ) { return false; }
    if ( html === null || html === '' ) {
        if ( next !== null ) { return false; }
    } else if ( typeof html !== 'string' || typeof baseURI !== 'string' ) { return false; }
    if ( page.relay ) { return page.relay; }
    const message = {
        what: 'quereeVerifiedSearchPage', url: page.url, html, next: nextPage(next, page.target)?.href ?? null,
        ...(html ? { baseURI } : {}),
    };
    page.relay = relayVerifiedPage(page, message);
    return page.relay;
}

async function relayVerifiedPage(page, message) {
    let sent = false;
    let accepted = false;
    try {
        const helper = await browser.tabs.get(page.helperId);
        const source = await browser.tabs.get(page.sourceId);
        if ( !current(page) || !sourceLocation(source, page) ||
            !sameContext(helper, page) || !matches(helper.url, page.target) ) { return false; }
        sent = true;
        accepted = await browser.tabs.sendMessage(page.sourceId, message, { frameId: 0 }) === true;
        if ( !accepted || message.html === null || !current(page) ) { return accepted; }
        // Keep the receiver's acknowledgement even if tab cleanup fails.
        const afterImport = await browser.tabs.get(page.sourceId);
        const live = await browser.tabs.get(page.helperId);
        if ( !current(page) || !sourceLocation(afterImport, page) ||
            !sameContext(live, page) || !matches(live.url, page.target) ) { return true; }
        if ( live.active ) {
            await browser.tabs.update(page.sourceId, { active: true });
            const afterFocus = await browser.tabs.get(page.helperId);
            if ( !current(page) || !sameContext(afterFocus, page) ||
                !matches(afterFocus.url, page.target) ) { return true; }
        }
        await browser.tabs.remove(page.helperId);
        return true;
    } catch {
        return accepted;
    } finally {
        page.relay = undefined;
        if ( sent ) { release(page); }
    }
}

export function watchVerificationTabs() {
    browser.tabs.onRemoved.addListener(id => {
        const page = owned.get(id) ?? helperFor(id);
        if ( page ) { release(page); }
    });
    browser.tabs.onUpdated.addListener((id, { url }) => {
        if ( url === undefined ) { return; }
        const source = owned.get(id);
        const helper = helperFor(id);
        if ( source && !matches(url, source.source) ) { release(source); }
        if ( helper && !helperLocation(url, helper.target) ) { release(helper); }
    });
}
