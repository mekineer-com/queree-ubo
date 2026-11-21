/*******************************************************************************

    Quer.ee retained Android inspection tabs
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

export function createRetainedInspectionTabs({ browser, canRestore, adopt, release, discard }) {
    const key = 'quereeRetainedInspectionTabs';
    const records = new Map();
    let queue = Promise.resolve();

    function enqueue(operation) {
        const result = queue.then(operation);
        queue = result.catch(reason => {
            console.error('Quer.ee retained inspection storage failed', reason);
        });
        return queue;
    }

    function save() {
        return browser.storage.local.set({ [key]: Array.from(records.values()) });
    }

    browser.runtime.onInstalled.addListener(details => {
        if ( details.reason !== 'update' ) { return; }
        return enqueue(async () => {
            if ( await canRestore() === false ) {
                await browser.storage.local.remove(key);
                return;
            }
            const saved = (await browser.storage.local.get(key))[key] || [];
            const tabs = await browser.tabs.query({});
            for ( const record of saved ) {
                if ( tabs.some(tab => tab.id === record.tabId && tab.incognito === true) === false ) { continue; }
                records.set(record.tabId, record);
                adopt(record);
            }
            await save();
        });
    });
    browser.runtime.onStartup.addListener(() => enqueue(async () => {
        records.clear();
        await browser.storage.local.remove(key);
    }));

    return {
        wait: () => queue,
        values: () => records.values(),
        add(record, owned) {
            return enqueue(async () => {
                if ( owned() === false ) { return; }
                records.set(record.tabId, record);
                await save();
            });
        },
        remove(tabId) {
            return enqueue(async () => {
                if ( records.delete(tabId) ) { await save(); }
            });
        },
        discard(tabId) {
            return enqueue(async () => {
                if ( records.delete(tabId) === false ) { return; }
                discard(tabId);
                await save();
            });
        },
        decision(tabId, reason) {
            return enqueue(async () => {
                const record = records.get(tabId);
                if ( record === undefined ) { return; }
                record.reason = reason;
                await save();
            });
        },
        retry(sourceTabId, sourcePageURL, urls) {
            return enqueue(async () => {
                let changed = false;
                for ( const record of records.values() ) {
                    if ( record.sourceTabId !== sourceTabId || record.sourcePageURL !== sourcePageURL ||
                        record.reason === undefined || urls.has(record.url) === false ) { continue; }
                    delete record.reason;
                    changed = true;
                }
                if ( changed ) { await save(); }
            });
        },
        clear() {
            return enqueue(async () => {
                for ( const tabId of records.keys() ) { release(tabId); }
                records.clear();
                await browser.storage.local.remove(key);
            });
        },
    };
}
