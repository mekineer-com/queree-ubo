/* SPDX-License-Identifier: GPL-3.0-or-later */

/* globals browser */

const owned = new Map();
const helperFor = id => Array.from(owned.values()).find(page => page.helperId === id);
const current = page => owned.get(page.sourceId) === page;
const release = page => { if ( current(page) ) { owned.delete(page.sourceId); } };
const sameContext = (tab, page) => tab.incognito === false && tab.cookieStoreId === page.cookieStoreId;

function search(raw) {
    if ( typeof raw !== 'string' ) { return; }
    let url;
    try { url = new URL(raw); } catch { return; }
    const query = url.searchParams.getAll('q');
    const pages = url.searchParams.getAll('p');
    const offset = Number(pages[0] ?? 0);
    if ( url.origin !== 'https://www.ecosia.org' || url.pathname !== '/search' ||
        url.username || url.password || query.length !== 1 || !query[0].trim() ||
        pages.length > 1 || (pages.length && !/^\d+$/.test(pages[0])) ||
        !Number.isSafeInteger(offset) ) { return; }
    return { href: url.href, offset, key: JSON.stringify([ query[0].trim(), url.searchParams.getAll('freshness') ]) };
}

function matches(raw, target) {
    const page = search(raw);
    return page?.key === target.key && page.offset === target.offset;
}

export async function openVerificationPage(sender, { url, sourceURL }) {
    const sourceId = sender.tabId;
    if ( sender.frameId !== 0 || !Number.isInteger(sourceId) || helperFor(sourceId) ) { return false; }
    const source = search(sourceURL);
    const target = search(url);
    if ( !source || target?.key !== source.key || target.offset <= source.offset ) { return false; }
    const live = await browser.tabs.get(sourceId);
    if ( live.incognito || !live.active || live.url !== source.href ) { return false; }
    const existing = owned.get(sourceId);
    if ( existing ) {
        if ( existing.url !== url || existing.sourceURL !== source.href || existing.helperId === undefined ) { return false; }
        const tab = await browser.tabs.get(existing.helperId);
        if ( !current(existing) || !sameContext(tab, existing) || !matches(tab.url, target) ) { return false; }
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
    if ( !page || !matches(url, page.target) || !Array.isArray(cards) || !cards.length ||
        cards.some(card => typeof card !== 'string') ) { return false; }
    const helper = await browser.tabs.get(page.helperId);
    if ( !sameContext(helper, page) || helper.url !== search(url).href || !current(page) ) { return false; }
    try {
        const source = await browser.tabs.get(page.sourceId);
        if ( !current(page) || source.url !== page.sourceURL ) { return false; }
        const imported = await browser.tabs.sendMessage(page.sourceId, {
            what: 'quereeVerifiedSearchPage', url: page.url, cards, next,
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
        if ( helper && !matches(url, helper.target) ) { release(helper); }
    });
}
