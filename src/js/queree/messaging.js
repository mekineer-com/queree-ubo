/*******************************************************************************

    Quer.ee messaging
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

import {
    clearDecisionCache,
    getDecisionCacheState,
    inspectResults,
} from './controller.js';
import {
    getContributionState,
    setContributionConsent,
    setContributionKey,
} from './contribution.js';
import µb from '../background.js';

const onMessage = function(request, sender, callback) {
    const extensionPage = sender.privileged === true;
    switch ( request.what ) {
    case 'clearDecisionCache':
        if ( extensionPage === false ) { return vAPI.messaging.UNHANDLED; }
        return clearDecisionCache().then(callback);
    case 'getDecisionCacheState':
        if ( extensionPage === false ) { return vAPI.messaging.UNHANDLED; }
        return getDecisionCacheState().then(callback);
    case 'getContributionState':
        if ( extensionPage === false ) { return vAPI.messaging.UNHANDLED; }
        return getContributionState().then(callback);
    case 'getSettings':
        return µb.isReadyPromise.then(( ) => callback({
            enabled: µb.userSettings.quereeEnabled === true,
            requireSingleDomain: µb.userSettings.quereeRequireSingleDomain === true,
            excludeAdvertisingSignals: µb.userSettings.quereeExcludeAdvertisingSignals === true,
            excludeShoppingSignals: µb.userSettings.quereeExcludeShoppingSignals === true,
            excludeReferralSignals: µb.userSettings.quereeExcludeReferralSignals === true,
        }));
    case 'inspectResults':
        return inspectResults(
            sender.tabId,
            request.items,
            request.batchId,
            {
                captureDocuments:
                    extensionPage && request.captureDocuments === true,
            }
        ).then(callback);
    case 'setContributionConsent':
        if ( extensionPage === false ) { return vAPI.messaging.UNHANDLED; }
        return setContributionConsent(request.consent).then(callback);
    case 'setContributionKey':
        if ( extensionPage === false ) { return vAPI.messaging.UNHANDLED; }
        return setContributionKey(request.key).then(callback);
    default:
        return vAPI.messaging.UNHANDLED;
    }
};

export function registerQuereeMessaging() {
    vAPI.messaging.listen({
        name: 'queree',
        listener: onMessage,
    });
}
