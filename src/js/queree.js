/*******************************************************************************

    Quer.ee dashboard pane
    Copyright (C) 2026-present Marcos

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

*/

/* globals browser */

import { dom, qs$, qsa$ } from './dom.js';

const contributionDataPermissions = [
    'browsingActivity',
    'authenticationInfo',
    'technicalAndInteraction',
    'websiteContent',
];

function changeUserSetting(name, value) {
    return vAPI.messaging.send('dashboard', {
        what: 'userSettings',
        name,
        value,
    });
}

function updateCorporateIndicator(enabled) {
    const indicator = qs$('#quereeCorporateIndicator');
    indicator.classList.toggle('enabled', enabled);
    indicator.tabIndex = enabled ? 0 : -1;
}

function bindSettings(details) {
    for ( const checkbox of qsa$('[data-setting-type="bool"]') ) {
        const name = checkbox.dataset.settingName || '';
        if ( details[name] === undefined ) {
            dom.attr(checkbox.closest('.checkbox'), 'disabled', '');
            dom.attr(checkbox, 'disabled', '');
            continue;
        }
        checkbox.checked = details[name] === true;
        if ( name === 'quereeIncludeCommercialCorporate' ) {
            updateCorporateIndicator(checkbox.checked);
        }
        if ( name === 'quereeCleanHistory' ) { continue; }
        dom.on(checkbox, 'change', ev => {
            changeUserSetting(name, ev.target.checked);
            if ( name === 'quereeIncludeCommercialCorporate' ) {
                updateCorporateIndicator(ev.target.checked);
            }
        });
    }
    const simultaneous = qs$('[data-setting-name="quereeSimultaneousInspections"]');
    simultaneous.value = details.quereeSimultaneousInspections;
    dom.on(simultaneous, 'change', ( ) => {
        const value = Math.min(
            Math.max(Math.floor(Number.parseInt(simultaneous.value, 10) || 1), 1),
            8
        );
        simultaneous.value = value;
        changeUserSetting('quereeSimultaneousInspections', value);
    });
}

async function setupHistoryCleanup(enabled) {
    const checkbox = qs$('#quereeCleanHistory');
    const status = qs$('#quereeHistoryStatus');
    let permitted = false;
    try {
        permitted = await browser.permissions.contains({ permissions: [ 'history' ] });
    } catch {
    }
    checkbox.checked = enabled === true && permitted;
    if ( enabled === true && permitted === false ) {
        changeUserSetting('quereeCleanHistory', false);
    }
    const updateStatus = ( ) => {
        status.textContent = checkbox.checked
            ? 'History cleanup is on'
            : 'History cleanup is off';
    };
    updateStatus();
    dom.on(checkbox, 'change', ev => {
        changeUserSetting('quereeCleanHistory', ev.target.checked);
        updateStatus();
    });
}

async function refreshContribution() {
    const state = await vAPI.messaging.send('queree', {
        what: 'getContributionState',
    });
    if ( state instanceof Object === false ) { return; }
    const checkbox = qs$('#quereeContribute');
    checkbox.checked = state.hasKey && state.consent === true;
    checkbox.disabled = state.hasKey === false;
    const parts = [ state.hasKey ? 'Invitation key saved' : 'Invitation key required' ];
    if ( state.queued ) { parts.push(`${state.queued} waiting to send`); }
    if ( state.discarded ) { parts.push(`${state.discarded} discarded`); }
    if ( state.lastError ) { parts.push(`Last error: ${state.lastError}`); }
    qs$('#quereeContributionStatus').textContent = parts.join(' · ');
}

function setupContribution() {
    dom.on('#quereeContribute', 'change', async ev => {
        if ( ev.target.checked ) {
            let granted = false;
            try {
                granted = await browser.permissions.request({
                    data_collection: contributionDataPermissions,
                });
            } catch {
            }
            if ( granted === false ) {
                ev.target.checked = false;
                qs$('#quereeContributionStatus').textContent =
                    'Firefox data permission is required to contribute';
                return;
            }
        }
        await vAPI.messaging.send('queree', {
            what: 'setContributionConsent',
            consent: ev.target.checked,
        });
        if ( ev.target.checked === false ) {
            browser.permissions.remove({
                data_collection: contributionDataPermissions,
            }).catch(( ) => { });
        }
        refreshContribution();
    });
    dom.on('#quereeSaveKey', 'click', async ( ) => {
        const input = qs$('#quereeInvitationKey');
        const key = input.value.trim();
        if ( /^qk_[A-Za-z0-9_-]{43}$/.test(key) === false ) {
            qs$('#quereeContributionStatus').textContent = 'Invitation key is invalid';
            return;
        }
        await vAPI.messaging.send('queree', {
            what: 'setContributionKey', key,
        });
        input.value = '';
        refreshContribution();
    });
    dom.on('#quereeClearKey', 'click', async ( ) => {
        await vAPI.messaging.send('queree', {
            what: 'setContributionKey', key: '',
        });
        qs$('#quereeInvitationKey').value = '';
        refreshContribution();
    });
    refreshContribution();
}

self.hasUnsavedData = ( ) => false;

vAPI.messaging.send('dashboard', { what: 'userSettings' }).then(details => {
    bindSettings(details);
    setupHistoryCleanup(details.quereeCleanHistory);
    setupContribution();
});
