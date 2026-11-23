/* SPDX-License-Identifier: GPL-3.0-or-later */

/* globals browser */

import { searchPageURL } from './controller.js';

const owned = new Map();
const helperFor = id => Array.from(owned.values()).find(page => page.helperId === id);
const current = page => owned.get(page.sourceId) === page;
const release = page => { if ( current(page) ) { owned.delete(page.sourceId); } };
const sameContext = (tab, page) => tab.incognito === false && tab.cookieStoreId === page.cookieStoreId;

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

function nextPage(raw, from) {
    const next = search(raw);
    return from && next?.key === from.key && next.offset > from.offset &&
        !next.hash && !next.challengeQuery ? next : undefined;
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

export async function openVerificationPage(sender, { url, sourceURL }) {
    const sourceId = sender.tabId;
    if ( sender.frameId !== 0 || !Number.isInteger(sourceId) || helperFor(sourceId) ) { return false; }
    const source = search(sourceURL);
    const target = nextPage(url, source);
    if ( target === undefined ) { return false; }
    const live = await browser.tabs.get(sourceId);
    if ( live.incognito || !live.active || live.url !== source.href ) { return false; }
    const existing = owned.get(sourceId);
    if ( existing ) {
        if ( existing.url !== url || existing.sourceURL !== source.href || existing.helperId === undefined ) { return false; }
        const tab = await browser.tabs.get(existing.helperId);
        if ( !current(existing) || !sameContext(tab, existing) || !helperLocation(tab.url, target) ) { return false; }
        await browser.tabs.update(tab.id, { active: true });
        return true;
    }
    const page = { sourceId, sourceURL: source.href, target, url, cookieStoreId: live.cookieStoreId };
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

export async function getVerificationURL(sender) {
    if ( sender.frameId !== 0 || !Number.isInteger(sender.tabId) ) { return; }
    if ( !helperFor(sender.tabId) ) {
        // A content script can start before tabs.create returns its tab ID.
        await Promise.allSettled(Array.from(owned.values())
            .filter(page => page.helperId === undefined && matches(sender.frameURL, page.target))
            .map(page => page.opened));
    }
    const page = helperFor(sender.tabId);
    if ( page && matches(sender.frameURL, page.target) ) { return page.url; }
}

export async function verifiedSearchPage(sender, { url, cards, next }) {
    const page = sender.frameId === 0 && Number.isInteger(sender.tabId) && helperFor(sender.tabId);
    if ( !page || url !== page.url || !matches(sender.frameURL, page.target) ||
        !Array.isArray(cards) || !cards.length ||
        cards.some(card => typeof card !== 'string') ) { return false; }
    const helper = await browser.tabs.get(page.helperId);
    if ( !sameContext(helper, page) || !matches(helper.url, page.target) || !current(page) ) { return false; }
    try {
        const source = await browser.tabs.get(page.sourceId);
        if ( !current(page) || source.url !== page.sourceURL ) { return false; }
        const imported = await browser.tabs.sendMessage(page.sourceId, {
            what: 'quereeVerifiedSearchPage', url: page.url, cards, next: nextPage(next, page.target)?.href ?? null,
        }, { frameId: 0 });
        if ( imported !== true || !current(page) ) { return false; }
        const live = await browser.tabs.get(page.helperId);
        if ( !current(page) || !sameContext(live, page) || live.url !== helper.url ) { return false; }
        if ( live.active ) {
            await browser.tabs.update(page.sourceId, { active: true });
            if ( !current(page) ) { return false; }
            const afterFocus = await browser.tabs.get(page.helperId);
            if ( !current(page) || !sameContext(afterFocus, page) || afterFocus.url !== live.url ) { return false; }
        }
        await browser.tabs.remove(page.helperId);
        return true;
    } finally {
        release(page);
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
        if ( source && url !== source.sourceURL ) { release(source); }
        if ( helper && !helperLocation(url, helper.target) ) { release(helper); }
    });
}
