/*******************************************************************************

    Quer.ee inspection cookie context
    Copyright (C) 2026-present Marcos

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

*/

/* globals browser */

const storageKey = 'quereeInspectionCookieStoreId';
const listeners = new Set();

let allowedCookieStoreIds;
let containerCreation;
let creatingContainer = false;
let inspectionCookieStoreId;
let refreshSerial = Promise.resolve();

function notify() {
    for ( const listener of listeners ) { listener(); }
}

async function refreshAllowedCookieStores() {
    const identities = await browser.contextualIdentities.query({});
    const ids = [
        'firefox-default',
        ...identities.map(identity => identity.cookieStoreId),
    ].filter(id => id !== inspectionCookieStoreId);
    if ( await browser.extension.isAllowedIncognitoAccess().catch(( ) => false) ) {
        ids.push('firefox-private');
    }
    allowedCookieStoreIds = ids;
    notify();
}

function refresh() {
    refreshSerial = refreshSerial.then(refreshAllowedCookieStores);
    return refreshSerial;
}

async function removeStaleTabs(cookieStoreId) {
    const tabs = await browser.tabs.query({ cookieStoreId });
    const ids = tabs.map(tab => tab.id).filter(Number.isInteger);
    if ( ids.length !== 0 ) { await browser.tabs.remove(ids); }
}

const ready = (async ( ) => {
    const stored = await browser.storage.local.get(storageKey);
    const id = stored?.[storageKey];
    if ( typeof id === 'string' ) {
        try {
            await browser.contextualIdentities.get(id);
            inspectionCookieStoreId = id;
            await removeStaleTabs(id);
        } catch {
            await browser.storage.local.remove(storageKey);
        }
    }
    await refresh();
})();

export function ordinaryCookieStoreIds() {
    return allowedCookieStoreIds?.slice();
}

export function onOrdinaryCookieStoresChanged(listener) {
    listeners.add(listener);
}

export async function getInspectionCookieStoreId() {
    await ready;
    if ( inspectionCookieStoreId !== undefined ) {
        return inspectionCookieStoreId;
    }
    if ( containerCreation !== undefined ) { return containerCreation; }
    containerCreation = (async ( ) => {
        creatingContainer = true;
        try {
            const identity = await browser.contextualIdentities.create({
                name: 'Quer.ee',
                color: 'blue',
                icon: 'fingerprint',
            });
            inspectionCookieStoreId = identity.cookieStoreId;
            await browser.storage.local.set({
                [storageKey]: inspectionCookieStoreId,
            });
        } finally {
            creatingContainer = false;
        }
        await refresh();
        return inspectionCookieStoreId;
    })();
    try {
        return await containerCreation;
    } finally {
        containerCreation = undefined;
    }
}

browser.contextualIdentities.onCreated.addListener(( ) => {
    if ( creatingContainer === false ) { refresh().catch(( ) => { }); }
});

browser.contextualIdentities.onRemoved.addListener(details => {
    if (
        details?.contextualIdentity?.cookieStoreId === inspectionCookieStoreId
    ) {
        inspectionCookieStoreId = undefined;
        browser.storage.local.remove(storageKey).catch(( ) => { });
    }
    refresh().catch(( ) => { });
});

browser.contextualIdentities.onUpdated.addListener(( ) => {
    refresh().catch(( ) => { });
});
