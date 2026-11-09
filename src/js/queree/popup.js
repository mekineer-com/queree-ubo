/*******************************************************************************

    Quer.ee popup control
    Copyright (C) 2026-present Marcos
    SPDX-License-Identifier: GPL-3.0-or-later

*/

import { i18n$ } from '../i18n.js';

const button = document.querySelector('#quereeSwitch');
let enabled;

async function readState() {
    const settings = await vAPI.messaging.send('queree', { what: 'getSettings' });
    if ( typeof settings?.enabled !== 'boolean' ) {
        throw new Error('Quer.ee settings unavailable');
    }
    return settings.enabled;
}

function render(value) {
    enabled = value;
    button.setAttribute('aria-pressed', String(value));
    button.title = i18n$(value ? 'popupQuereeTurnOff' : 'popupQuereeTurnOn');
    button.disabled = false;
}

function unavailable() {
    button.disabled = true;
    button.title = i18n$('popupQuereeUnavailable');
}

button.addEventListener('click', async ( ) => {
    button.disabled = true;
    try {
        await vAPI.messaging.send('dashboard', {
            what: 'userSettings', name: 'quereeEnabled', value: !enabled,
        });
        render(await readState());
    } catch {
        unavailable();
    }
});

readState().then(render, unavailable);
