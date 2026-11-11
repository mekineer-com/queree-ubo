import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../../src/queree.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../../src/js/queree.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../../src/css/queree.css', import.meta.url), 'utf8');
const categoryKeys = [
    'quereeIncludePublicInterestOrganizations', 'quereeIncludeGovernmentEducation',
    'quereeIncludeProfessionalPublications', 'quereeIncludeCommunityContributions',
    'quereeIncludeCommercialCorporate',
];

async function popup(saved, options = {}) {
    const button = {
        disabled: true,
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        addEventListener(name, handler) { this[name] = handler; },
    };
    const writes = [];
    const source = readFileSync(new URL('../../src/js/queree/popup.js', import.meta.url), 'utf8');
    vm.runInNewContext(source.replace(/^import .*;$/m, ''), {
        document: { querySelector: selector => {
            assert.equal(selector, '#quereeSwitch');
            return button;
        } },
        i18n$: key => key,
        vAPI: { messaging: { send: async (channel, message) => {
            if (options.fail) throw new Error('Disconnected');
            if (channel === 'queree') {
                assert.equal(message.what, 'getSettings');
                return { enabled: saved };
            }
            assert.equal(channel, 'dashboard');
            assert.equal(message.what, 'userSettings');
            assert.equal(message.name, 'quereeEnabled');
            writes.push(message.value);
            saved = message.value;
            return null;
        } } },
    });
    await setImmediate();
    return { button, writes };
}

test('popup Q toggles only Quer.ee and restores the saved state on reopening', async () => {
    for (const enabled of [true, false]) {
        const { button, writes } = await popup(enabled);
        assert.equal(button.attributes['aria-pressed'], String(enabled));
        assert.equal(button.disabled, false);
        assert.equal(writes.length, 0);
        for (const expected of [!enabled, enabled]) {
            const pending = button.click();
            assert.equal(button.disabled, true);
            await pending;
            assert.equal(button.attributes['aria-pressed'], String(expected));
            assert.equal(button.title, expected ? 'popupQuereeTurnOff' : 'popupQuereeTurnOn');
            assert.equal(button.disabled, false);
        }
        assert.deepEqual(writes, [!enabled, enabled]);
    }
});

test('popup cannot claim a toggle succeeded when settings are unavailable', async () => {
    const options = {};
    const { button } = await popup(true, options);
    options.fail = true;
    await button.click();
    assert.equal(button.attributes['aria-pressed'], 'true');
    assert.equal(button.disabled, true);
    assert.equal(button.title, 'popupQuereeUnavailable');
    const initial = await popup(undefined);
    assert.equal(initial.button.disabled, true);
    assert.equal(initial.button.title, 'popupQuereeUnavailable');
});

test('popup keeps a separate website link below its native keyboard-accessible Q button', () => {
    const popupHTML = readFileSync(new URL('../../src/popup-fenix.html', import.meta.url), 'utf8');
    assert.match(popupHTML, /<button id="quereeSwitch" type="button"[^>]*disabled>/);
    assert.match(popupHTML, /<a id="quereeWebsite" href="https:\/\/quer\.ee\/"[^>]*>quer\.ee<\/a>/);
    assert.ok(popupHTML.indexOf('id="quereeSwitch"') < popupHTML.indexOf('id="quereeWebsite"'));
    assert.match(popupHTML, /<script src="js\/queree\/popup.js" type="module"><\/script>/);
});

async function dashboard(saved = {}, options = {}) {
    const nodes = new Map();
    const get = selector => {
        if (!nodes.has(selector)) {
            const classes = new Set();
            nodes.set(selector, {
                checked: false,
                disabled: false,
                value: '',
                textContent: '',
                classList: {
                    toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
                    contains(name) { return classes.has(name); },
                },
                events: new Map(),
                closest() { return this; },
            });
        }
        return nodes.get(selector);
    };
    const checkboxes = Array.from(html.matchAll(/<input\b[^>]*data-setting-type="bool"[^>]*>/g), ([tag]) => {
        const name = /data-setting-name="([^"]+)"/.exec(tag)[1];
        const id = /\bid="([^"]+)"/.exec(tag)?.[1];
        const checkbox = get(id ? `#${id}` : `[data-setting-name="${name}"]`);
        checkbox.dataset = { settingName: name };
        return checkbox;
    });
    const details = {
        quereeEnabled: true, quereeCleanHistory: false,
        quereeSimultaneousInspections: 6, quereeRequireSingleDomain: false,
        quereeExcludeAdvertisingSignals: true, quereeExcludeShoppingSignals: true,
        ...Object.fromEntries(categoryKeys.map(name => [name,
            name !== 'quereeIncludeCommercialCorporate' && name !== 'quereeIncludeCommunityContributions'])),
        ...saved,
    };
    const messages = [];
    const contribution = { hasKey: false, consent: false, ...options.contribution };
    const permissionRequests = [];
    const permissionRemovals = [];
    const controls = [
        ...checkboxes,
        ...[
            '[data-setting-name="quereeSimultaneousInspections"]',
            '#quereeContribute', '#quereeInvitationKey', '#quereeSaveKey', '#quereeClearKey',
        ].map(get),
    ];
    vm.runInNewContext(script.replace(/^import .*;$/m, ''), {
        self: {},
        qs$: get,
        qsa$: selector => {
            if (selector === 'input, button') return controls;
            assert.equal(selector, '[data-setting-type="bool"]');
            return checkboxes;
        },
        dom: {
            on(node, type, handler) {
                (typeof node === 'string' ? get(node) : node).events.set(type, handler);
            },
            attr(node, name, value) { node[name] = value; },
        },
        browser: { permissions: {
            request: async permissions => {
                permissionRequests.push(permissions);
                if (options.permissionError) throw new Error('Permission unavailable');
                return options.granted !== false;
            },
            remove: async permissions => { permissionRemovals.push(permissions); },
        } },
        vAPI: { messaging: { send: (channel, message) => {
            messages.push({ channel, ...JSON.parse(JSON.stringify(message)) });
            const reply = () => {
                if (channel === 'dashboard') {
                    if (!message.name) return { ...details };
                    if (!('value' in message)) return details[message.name];
                    details[message.name] = message.value;
                    // The native producer returns undefined; messaging transports it as null.
                    return null;
                }
                if (message.what === 'setContributionKey') {
                    contribution.hasKey = message.key !== '';
                    if (!contribution.hasKey) contribution.consent = false;
                }
                if (message.what === 'setContributionConsent') contribution.consent = message.consent;
                return { ...contribution };
            };
            return Promise.resolve(options.reply ? options.reply(channel, message, reply) : reply());
        } } },
    });
    await setImmediate();
    const setting = name => checkboxes.find(item => item.dataset.settingName === name);
    const change = (name, value) => {
        const checkbox = setting(name);
        checkbox.checked = value;
        return checkbox.events.get('change')({ target: checkbox });
    };
    const fire = (selector, type = 'click') => {
        const node = get(selector);
        return node.events.get(type)({ target: node });
    };
    return { get, setting, change, fire, messages, details, controls, permissionRequests, permissionRemovals };
}

test('native settings load existing choices without writes and default single-domain off', async () => {
    const { setting, messages, details } = await dashboard({
        quereeIncludeGovernmentEducation: false, quereeIncludeProfessionalPublications: false,
    });
    for (const name of categoryKeys) assert.equal(setting(name).checked, details[name]);
    assert.equal(setting('quereeRequireSingleDomain').checked, false);
    assert.equal(messages.filter(message => 'name' in message).length, 0);
});

test('single-domain saves only its queree-prefixed native key and restores a saved true', async () => {
    const { setting, change, messages, details } = await dashboard({ quereeRequireSingleDomain: true });
    assert.equal(setting('quereeRequireSingleDomain').checked, true);
    for (const checked of [false, true]) {
        await change('quereeRequireSingleDomain', checked);
        assert.deepEqual(messages.at(-2), {
            channel: 'dashboard', what: 'userSettings', name: 'quereeRequireSingleDomain', value: checked,
        });
        for (const name of categoryKeys) assert.equal(setting(name).checked, details[name]);
    }
});

test('corporate indicator follows loaded state and checkbox changes; category save key is unchanged', async () => {
    const { get, change, messages } = await dashboard({ quereeIncludeCommercialCorporate: true });
    const mark = get('#quereeCorporateIndicator');
    assert.equal(mark.classList.contains('enabled'), true);
    assert.equal(mark.tabIndex, 0);
    for (const checked of [false, true]) {
        await change('quereeIncludeCommercialCorporate', checked);
        assert.equal(mark.classList.contains('enabled'), checked);
        assert.equal(mark.tabIndex, checked ? 0 : -1);
        assert.deepEqual(messages.at(-2), {
            channel: 'dashboard', what: 'userSettings', name: 'quereeIncludeCommercialCorporate', value: checked,
        });
    }
});

test('settings markup keeps category keys, no added gear, warning space and mobile stacking', () => {
    assert.deepEqual(Array.from(html.matchAll(/data-setting-name="(quereeInclude[^"]+)"/g), match => match[1]), categoryKeys);
    assert.match(html, /Site categories/);
    assert.match(html, /Site characteristics/);
    assert.match(html, /<span>Social platforms<\/span>/);
    assert.match(html, /<span>Corporations<\/span>/);
    assert.match(html, /aria-label="Corporate sites are included\."/);
    assert.doesNotMatch(html, /settings-toggle/);
    assert.match(css, /\.queree-corporate-indicator\s*\{[^}]*width: 1ch;[^}]*visibility: hidden;/);
    assert.match(css, /\.queree-corporate-indicator\.enabled:focus::after/);
    assert.match(css, /@media \(max-width: 760px\)\s*\{\s*\.queree-search-options\s*\{\s*grid-template-columns: minmax\(0, 1fr\)/);
});

test('Shopping signals is enabled by default and can be disabled independently', async () => {
    const { setting, change, messages } = await dashboard();
    assert.equal(setting('quereeExcludeShoppingSignals').checked, true);
    await change('quereeExcludeShoppingSignals', false);
    assert.deepEqual(messages.at(-2), {
        channel: 'dashboard', what: 'userSettings', name: 'quereeExcludeShoppingSignals', value: false,
    });
    assert.match(html, /<span>Shopping signals<\/span>/);
    assert.doesNotMatch(html, /quereeExcludeReferralSignals/);
});

test('Advertising signals defaults on, saves independently and restores the saved choice', async () => {
    const { setting, change, messages } = await dashboard();
    assert.equal(setting('quereeExcludeAdvertisingSignals').checked, true);
    await change('quereeExcludeAdvertisingSignals', false);
    assert.deepEqual(messages.at(-2), {
        channel: 'dashboard', what: 'userSettings', name: 'quereeExcludeAdvertisingSignals', value: false,
    });
    assert.equal(setting('quereeExcludeShoppingSignals').checked, true);
    assert.equal((await dashboard({ quereeExcludeAdvertisingSignals: false }))
        .setting('quereeExcludeAdvertisingSignals').checked, false);
    assert.match(html, /<span>Advertising signals<\/span>/);
    const background = readFileSync(new URL('../../src/js/background.js', import.meta.url), 'utf8');
    assert.match(background, /quereeExcludeAdvertisingSignals: true/);
});

function assertUnavailable(ui) {
    assert.equal(ui.controls.every(control => control.disabled), true);
    for (const id of ['#quereeHistoryStatus', '#quereeContributionStatus']) {
        assert.match(ui.get(id).textContent, /Settings unavailable.*could not be confirmed.*Reload/);
    }
}

test('missing and failed initial replies disable controls with accessible feedback', async () => {
    for (const failure of [undefined, null, false, new Error('Disconnected')]) {
        const ui = await dashboard({}, { reply: () => {
            if (failure instanceof Error) throw failure;
            return failure;
        } });
        assertUnavailable(ui);
        assert.equal(ui.messages.length, 1);
    }
    for (const id of ['quereeHistoryStatus', 'quereeContributionStatus']) {
        assert.match(html, new RegExp(`id="${id}"[^>]*role="status"`));
    }
});

test('native writes accept null acknowledgements and false read-backs, including history', async () => {
    const ui = await dashboard({ quereeCleanHistory: true });
    for (const name of ['quereeEnabled', 'quereeCleanHistory', 'quereeRequireSingleDomain']) {
        await ui.change(name, false);
        assert.equal(ui.setting(name).checked, false);
        assert.equal(ui.setting(name).disabled, false);
        assert.deepEqual(ui.messages.at(-1), { channel: 'dashboard', what: 'userSettings', name });
    }
    assert.equal(ui.get('#quereeHistoryStatus').textContent, 'History cleanup is off');
});

test('lost writes and read-backs restore confirmed choices, indicators and concurrency', async () => {
    for (const stage of ['write', 'read', 'throw', 'mismatch']) {
        for (const name of ['quereeIncludeCommercialCorporate', 'quereeCleanHistory', 'quereeSimultaneousInspections']) {
            const options = {};
            const ui = await dashboard({
                quereeIncludeCommercialCorporate: true, quereeCleanHistory: true,
            }, options);
            options.reply = (channel, message, reply) => {
                if (channel !== 'dashboard') return reply();
                if (stage === 'throw') throw new Error('Disconnected');
                if (stage === 'mismatch' && 'value' in message) return null;
                if (stage === ('value' in message ? 'write' : 'read')) return undefined;
                return reply();
            };
            if (name === 'quereeSimultaneousInspections') {
                const input = ui.get('[data-setting-name="quereeSimultaneousInspections"]');
                input.value = '3';
                await ui.fire('[data-setting-name="quereeSimultaneousInspections"]', 'change');
                assert.equal(input.value, 6);
            } else {
                await ui.change(name, false);
                assert.equal(ui.setting(name).checked, true);
            }
            assertUnavailable(ui);
            assert.equal(ui.get('#quereeCorporateIndicator').classList.contains('enabled'), true);
        }
    }
});

test('delayed native replies cannot announce an unconfirmed save or clear an unavailable state', async () => {
    const options = {};
    const ui = await dashboard({}, options);
    let finish;
    options.reply = (channel, message, reply) => {
        if (message.name !== 'quereeCleanHistory' || 'value' in message) return reply();
        return new Promise(resolve => { finish = resolve; });
    };
    const pending = ui.change('quereeCleanHistory', true);
    await setImmediate();
    assert.equal(ui.setting('quereeCleanHistory').disabled, true);
    assert.equal(ui.get('#quereeHistoryStatus').textContent, 'History cleanup is off');
    options.reply = () => undefined;
    ui.get('#quereeInvitationKey').value = `qk_${'a'.repeat(43)}`;
    await ui.fire('#quereeSaveKey');
    assertUnavailable(ui);
    finish(true);
    await pending;
    assertUnavailable(ui);
    assert.equal(ui.setting('quereeCleanHistory').checked, false);
    assert.notEqual(ui.get('#quereeInvitationKey').value, '');
});

test('invalid concurrency uses the established default while valid limits still clamp', async () => {
    const ui = await dashboard();
    const selector = '[data-setting-name="quereeSimultaneousInspections"]';
    for (const [input, expected] of [['', 6], ['invalid', 6], ['0', 6], ['-2', 1], ['12', 8], ['3', 3]]) {
        ui.get(selector).value = input;
        await ui.fire(selector, 'change');
        assert.equal(ui.get(selector).value, expected);
        assert.equal(ui.messages.at(-2).value, expected);
    }
    const background = readFileSync(new URL('../../src/js/background.js', import.meta.url), 'utf8');
    assert.match(background, /quereeSimultaneousInspections: 6/);
});

test('contribution refresh failures use the same unavailable state', async () => {
    for (const failure of [undefined, null, false, new Error('Disconnected')]) {
        const ui = await dashboard({}, { reply: (channel, message, reply) => {
            if (channel !== 'queree') return reply();
            if (failure instanceof Error) return Promise.reject(failure);
            return failure;
        } });
        assertUnavailable(ui);
    }
});

test('unsuccessful key saves and clears retain typed keys; successful ones clear them', async () => {
    const key = `qk_${'a'.repeat(43)}`;
    for (const selector of ['#quereeSaveKey', '#quereeClearKey']) {
        for (const failure of [undefined, null, false, new Error('Disconnected')]) {
            const options = { contribution: { hasKey: true } };
            const ui = await dashboard({}, options);
            options.reply = (channel, message, reply) => {
                if (message.what !== 'setContributionKey') return reply();
                if (failure instanceof Error) throw failure;
                return failure;
            };
            ui.get('#quereeInvitationKey').value = ` ${key} `;
            await ui.fire(selector);
            assert.equal(ui.get('#quereeInvitationKey').value, ` ${key} `);
            assertUnavailable(ui);
        }
        const ui = await dashboard();
        assert.equal(ui.get('#quereeRequestKey').hidden, false);
        ui.get('#quereeInvitationKey').value = key;
        await ui.fire(selector);
        assert.equal(ui.get('#quereeInvitationKey').value, '');
        assert.equal(ui.messages.at(-1).key, selector === '#quereeSaveKey' ? key : '');
        assert.equal(ui.get('#quereeRequestKey').hidden, selector === '#quereeSaveKey');
    }
    const ui = await dashboard();
    ui.get('#quereeInvitationKey').value = 'not a key';
    const count = ui.messages.length;
    await ui.fire('#quereeSaveKey');
    assert.equal(ui.messages.length, count);
    assert.equal(ui.get('#quereeInvitationKey').value, 'not a key');
    assert.match(ui.get('#quereeContributionStatus').textContent, /Invitation key is invalid/);
});

test('the invitation request link opens a preaddressed email', () => {
    assert.match(html, /href="mailto:support@quer\.ee\?subject=Quer\.ee%20invitation%20request">Request an invitation key<\/a>/);
});

test('contribution consent follows confirmed state and only removes permission after confirmation', async () => {
    for (const enabled of [true, false]) {
        for (const failure of [undefined, false, new Error('Disconnected')]) {
            const options = { contribution: { hasKey: true, consent: !enabled } };
            const ui = await dashboard({}, options);
            options.reply = (channel, message, reply) => {
                if (message.what !== 'setContributionConsent') return reply();
                if (failure instanceof Error) throw failure;
                return failure;
            };
            ui.get('#quereeContribute').checked = enabled;
            await ui.fire('#quereeContribute', 'change');
            assert.equal(ui.get('#quereeContribute').checked, !enabled);
            assert.equal(ui.permissionRemovals.length, 0);
            assertUnavailable(ui);
        }
    }
    const ui = await dashboard({}, { contribution: { hasKey: true } });
    for (const enabled of [true, false]) {
        ui.get('#quereeContribute').checked = enabled;
        await ui.fire('#quereeContribute', 'change');
        assert.equal(ui.get('#quereeContribute').checked, enabled);
        assert.equal(ui.get('#quereeContribute').disabled, false);
    }
    assert.equal(ui.permissionRequests.length, 1);
    assert.equal(ui.permissionRemovals.length, 1);
});

test('denied or failed Firefox permissions do not save contribution consent', async () => {
    for (const options of [{ granted: false }, { permissionError: true }]) {
        const ui = await dashboard({}, { ...options, contribution: { hasKey: true } });
        const count = ui.messages.length;
        ui.get('#quereeContribute').checked = true;
        await ui.fire('#quereeContribute', 'change');
        assert.equal(ui.get('#quereeContribute').checked, false);
        assert.equal(ui.messages.length, count);
        assert.match(ui.get('#quereeContributionStatus').textContent, /Firefox data permission is required/);
    }
});

test('contribution errors have readable explanations rather than raw codes', async () => {
    for (const [lastError, explanation] of [
        ['key_required', /invitation key is required/],
        ['authentication', /key was not accepted/],
        ['quota_exhausted', /quota is exhausted.*replacement key/],
        ['temporary', /temporarily unavailable.*retry automatically/],
        ['timeout', /did not respond in time.*retry automatically/],
        ['transport', /Could not connect.*retry automatically/],
        ['invalid_response', /unreadable reply.*retry automatically/],
        ['server_418', /rejected the upload.*retry automatically/],
        ['Some pages could not be contributed', /Some pages could not be contributed/],
    ]) {
        const ui = await dashboard({}, { contribution: { hasKey: true, queued: 2, discarded: 3, lastError } });
        const status = ui.get('#quereeContributionStatus').textContent;
        assert.match(status, explanation);
        assert.match(status, /2 waiting to send.*3 discarded/);
        assert.doesNotMatch(status, /Last error:|key_required|authentication|server_418|invalid_response/);
    }
});
