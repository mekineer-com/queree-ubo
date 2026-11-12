/*******************************************************************************

    Quer.ee messaging
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

import {
    clearDecisionCache,
    getDecisionCacheState,
    getMobileInspectionState,
    inspectResults,
    prepareMobileInspections,
    toggleKeepUnresolvedTabs,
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
        return getContributionState().then(callback, ( ) => callback());
    case 'getSettings':
        return µb.isReadyPromise.then(async ( ) => callback({
            enabled: µb.userSettings.quereeEnabled === true,
            requireSingleDomain: µb.userSettings.quereeRequireSingleDomain === true,
            excludeAdvertisingSignals: µb.userSettings.quereeExcludeAdvertisingSignals === true,
            excludeShoppingSignals: µb.userSettings.quereeExcludeShoppingSignals === true,
            keepUnresolvedTabs: µb.hiddenSettings.quereeKeepUnresolvedTabs === true,
            mobileInspection: await getMobileInspectionState(),
        }));
    case 'toggleKeepUnresolvedTabs':
        return toggleKeepUnresolvedTabs().then(callback);
    case 'prepareMobileInspections':
        return prepareMobileInspections(sender.tabId).then(callback,
            reason => callback({ problem: String(reason) }));
    case 'inspectResults':
        return inspectResults(
            sender.tabId,
            request.items,
            request.batchId
        ).then(callback);
    case 'setContributionConsent':
        if ( extensionPage === false ) { return vAPI.messaging.UNHANDLED; }
        return setContributionConsent(request.consent).then(callback, ( ) => callback());
    case 'setContributionKey':
        if ( extensionPage === false ) { return vAPI.messaging.UNHANDLED; }
        return setContributionKey(request.key).then(callback, ( ) => callback());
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
