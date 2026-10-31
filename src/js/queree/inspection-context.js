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
const contextualIdentities = browser.contextualIdentities;
const supported =
    contextualIdentities instanceof Object &&
    typeof contextualIdentities.create === 'function' &&
    typeof contextualIdentities.get === 'function' &&
    typeof contextualIdentities.query === 'function';

let allowedCookieStoreIds = supported ? undefined : null;
let containerCreation;
let contextFailure;
let creatingContainer = false;
let inspectionCookieStoreId;
let refreshSerial = Promise.resolve();

function notify() {
    for ( const listener of listeners ) { listener(); }
}

async function refreshAllowedCookieStores() {
    try {
        const identities = await contextualIdentities.query({});
        const ids = [
            'firefox-default',
            ...identities.map(identity => identity.cookieStoreId),
        ].filter(id => id !== inspectionCookieStoreId);
        if ( await browser.extension.isAllowedIncognitoAccess() ) {
            ids.push('firefox-private');
        }
        ids.sort();
        contextFailure = undefined;
        if (
            allowedCookieStoreIds?.length === ids.length &&
            allowedCookieStoreIds.every((id, index) => id === ids[index])
        ) {
            return;
        }
        allowedCookieStoreIds = ids;
        notify();
    } catch (reason) {
        contextFailure = reason;
    }
}

function refresh() {
    if ( supported === false ) { return refreshSerial; }
    refreshSerial = refreshSerial
        .catch(( ) => { })
        .then(refreshAllowedCookieStores);
    return refreshSerial;
}

async function removeStaleTabs(cookieStoreId) {
    const tabs = await browser.tabs.query({ cookieStoreId });
    const ids = tabs.filter(tab => tab.hidden).map(tab => tab.id);
    if ( ids.length !== 0 ) { await browser.tabs.remove(ids); }
}

const ready = (async ( ) => {
    if ( supported === false ) { return; }
    const stored = await browser.storage.local.get(storageKey);
    const id = stored?.[storageKey];
    if ( typeof id === 'string' ) {
        try {
            await contextualIdentities.get(id);
            inspectionCookieStoreId = id;
            await removeStaleTabs(id).catch(( ) => { });
        } catch {
            await browser.storage.local.remove(storageKey);
        }
    }
    await refresh();
})();

export function ordinaryCookieStoreIds() {
    return Array.isArray(allowedCookieStoreIds)
        ? allowedCookieStoreIds.slice()
        : allowedCookieStoreIds;
}

export function onOrdinaryCookieStoresChanged(listener) {
    listeners.add(listener);
}

export async function getInspectionCookieStoreId() {
    await ready;
    if ( supported === false ) {
        throw new Error('Firefox container API is unavailable');
    }
    await refresh();
    if ( contextFailure !== undefined ) { throw contextFailure; }
    if ( inspectionCookieStoreId !== undefined ) {
        return inspectionCookieStoreId;
    }
    if ( containerCreation !== undefined ) { return containerCreation; }
    containerCreation = (async ( ) => {
        creatingContainer = true;
        try {
            const identity = await contextualIdentities.create({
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
        if ( contextFailure !== undefined ) { throw contextFailure; }
        return inspectionCookieStoreId;
    })();
    try {
        return await containerCreation;
    } finally {
        containerCreation = undefined;
    }
}

if ( supported ) {
    contextualIdentities.onCreated.addListener(( ) => {
        if ( creatingContainer === false ) { refresh(); }
    });
    contextualIdentities.onRemoved.addListener(details => {
        if (
            details?.contextualIdentity?.cookieStoreId === inspectionCookieStoreId
        ) {
            inspectionCookieStoreId = undefined;
            browser.storage.local.remove(storageKey).catch(( ) => { });
        }
        refresh();
    });
    contextualIdentities.onUpdated.addListener(( ) => refresh());
}
