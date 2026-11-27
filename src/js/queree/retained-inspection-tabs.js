/*******************************************************************************

    Quer.ee retained Android inspection tabs
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

export function createRetainedInspectionTabs({ browser, canRestore, adopt, release, discard }) {
    const key = 'quereeRetainedInspectionTabs';
    const records = new Map();
    let queue = Promise.resolve();
    let recoveryDiscards;
    let clearPending = false;

    function reportFailure(reason) {
        console.error('Quer.ee retained inspection storage failed', reason);
    }

    function enqueue(operation, propagate = false) {
        const result = queue.then(operation);
        queue = result.catch(reportFailure);
        return propagate ? result : queue;
    }

    async function retryOnce(operation) {
        try {
            return await operation();
        } catch {
            return operation();
        }
    }

    function save() {
        return browser.storage.local.set({ [key]: Array.from(records.values()) });
    }

    async function recover() {
        const restore = await canRestore();
        // A queued debug-off clear still needs validated ownership to release the tabs.
        if ( restore === false && clearPending === false ) {
            await browser.storage.local.remove(key);
            recoveryDiscards = undefined;
            return;
        }
        const saved = (await retryOnce(() => browser.storage.local.get(key)))[key] || [];
        const tabs = saved.length === 0 ? [] : await retryOnce(() => browser.tabs.query({}));
        for ( const record of saved ) {
            if ( tabs.some(tab => tab.id === record.tabId && tab.incognito === true) === false ) { continue; }
            if ( recoveryDiscards.has(record.tabId) ) {
                discard(record.tabId);
                continue;
            }
            records.set(record.tabId, record);
            adopt(record);
        }
        const relinquished = recoveryDiscards.size !== 0;
        recoveryDiscards = undefined;
        if ( restore === false ) { return; } // The queued clear removes the metadata.
        // A save failure after adoption does not make ownership unknown.
        await (relinquished ? retryOnce(save) : save()).catch(reportFailure);
    }

    browser.runtime.onInstalled.addListener(details => {
        if ( details.reason !== 'update' ) { return; }
        recoveryDiscards ??= new Set();
        return enqueue(recover);
    });
    browser.runtime.onStartup.addListener(() => enqueue(async () => {
        records.clear();
        await browser.storage.local.remove(key);
        recoveryDiscards = undefined;
    }));

    return {
        wait: () => queue,
        async beforeDiscover() {
            await enqueue(async () => {
                if ( recoveryDiscards === undefined ) { return; }
                await recover();
            }, true);
        },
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
                if ( records.delete(tabId) ) { await retryOnce(save); }
            });
        },
        discard(tabId) {
            // Capture events even if recovery has not read the saved IDs yet.
            recoveryDiscards?.add(tabId);
            return enqueue(async () => {
                if ( records.delete(tabId) === false ) { return; }
                discard(tabId);
                await retryOnce(save);
            });
        },
        decision(tabId) {
            return enqueue(async () => {
                const record = records.get(tabId);
                if ( record === undefined ) { return; }
                delete record.reason;
                delete record.final_url;
                await save();
            });
        },
        supersede(sourceTabId, sourcePageURL, url, replacementTabId) {
            return enqueue(async () => {
                let changed = false;
                for ( const record of records.values() ) {
                    if ( record.tabId === replacementTabId || record.sourceTabId !== sourceTabId ||
                        record.sourcePageURL !== sourcePageURL || record.url !== url ||
                        record.reason === undefined ) { continue; }
                    delete record.reason;
                    delete record.final_url;
                    changed = true;
                }
                if ( changed ) { await save(); }
            });
        },
        clear() {
            clearPending = true;
            return enqueue(async () => {
                clearPending = false;
                for ( const tabId of records.keys() ) { release(tabId); }
                records.clear();
                await browser.storage.local.remove(key);
                recoveryDiscards = undefined;
            });
        },
    };
}
