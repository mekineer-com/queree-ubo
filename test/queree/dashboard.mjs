import { defaultPersonalCategories, validatePersonalCategories } from '../../src/js/queree/personal-categories.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import vm from 'node:vm';

const html = readFileSync(new URL('../../src/queree.html', import.meta.url), 'utf8');
const script = readFileSync(new URL('../../src/js/queree.js', import.meta.url), 'utf8');
const background = readFileSync(new URL('../../src/js/background.js', import.meta.url), 'utf8');
const categoryKeys = [
    'quereeIncludePublicInterestOrganizations', 'quereeIncludeGovernmentEducation',
    'quereeIncludeProfessionalPublications',
    'quereeIncludeCommercialCorporate',
];

async function popup(saved) {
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
            assert.equal(channel, 'queree');
            if (message.what === 'getSettings') {
                return { enabled: saved };
            }
            assert.equal(message.what, 'setUserSetting');
            assert.equal(message.name, 'quereeEnabled');
            writes.push(message.value);
            saved = message.value;
            return { value: saved };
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
            assert.equal(button.disabled, false);
        }
        assert.deepEqual(writes, [!enabled, enabled]);
    }
});

async function dashboard(saved = {}, options = {}) {
    const nodes = new Map();
    const makeNode = () => {
        const classes = new Set();
        return {
            checked: false,
            disabled: false,
            value: '',
            textContent: '',
            children: [],
            classList: {
                toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); },
                contains(name) { return classes.has(name); },
            },
            events: new Map(),
            closest() { return this; },
            append(node) { this.children.push(node); },
            focus() { this.focused = true; },
        };
    };
    const get = selector => {
        if (!nodes.has(selector)) {
            nodes.set(selector, makeNode());
        }
        return nodes.get(selector);
    };
    get('#quereePersonalEditor').hidden = true;
    get('#quereePersonalControls').disabled = true;
    get('#quereePersonalRow').content = { firstElementChild: { cloneNode() {
        const row = makeNode();
        row.parts = new Map(['input', '.queree-category-name', '.queree-category-edit', '.queree-category-delete']
            .map(selector => [selector, makeNode()]));
        return row;
    } } };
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
        quereeLenientSingleDomain: false,
        quereeExcludeAdvertisingSignals: true, quereeExcludeCrossSiteTracking: true,
        quereeExcludeShoppingSignals: true,
        quereePersonalCategories: structuredClone(defaultPersonalCategories),
        ...Object.fromEntries(categoryKeys.map(name => [name, name !== 'quereeIncludeCommercialCorporate'])),
        ...saved,
    };
    const messages = [];
    const contribution = { hasKey: false, consent: false, ...options.contribution };
    const storageListeners = new Set();
    const permissionRequests = [];
    const permissionRemovals = [];
    const controls = [
        ...checkboxes,
        ...[
            '[data-setting-name="quereeSimultaneousInspections"]',
            '#quereeContribute', '#quereeInvitationKey', '#quereeSaveKey', '#quereeClearKey',
            '#quereePersonalControls', '#quereePersonalListControls', '#quereeAddCategory',
            '#quereeCategoryName', '#quereeCategoryEntries', '#quereeCancelCategory',
        ].map(get),
    ];
    const self = {};
    vm.runInNewContext(script.replace(/^import .*;$/gm, ''), {
        self,
        validatePersonalCategories,
        qs$: (node, selector) => typeof node === 'string' ? get(node) : node.parts.get(selector),
        qsa$: selector => {
            if (selector === 'input, button, textarea, fieldset') {
                return [...controls, ...get('#quereePersonalList').children.flatMap(row => [
                    row.parts.get('input'), row.parts.get('.queree-category-edit'), row.parts.get('.queree-category-delete'),
                ])];
            }
            assert.equal(selector, '[data-setting-type="bool"]');
            return checkboxes;
        },
        dom: {
            on(node, type, handler) {
                (typeof node === 'string' ? get(node) : node).events.set(type, handler);
            },
            attr(node, name, value) { node[name] = value; },
            clear(node) { node.children.length = 0; },
        },
        browser: { storage: { onChanged: { addListener(listener) { storageListeners.add(listener); } } }, permissions: {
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
                    assert.fail('Quer.ee settings must use acknowledged saves');
                }
                if (message.what === 'setUserSetting') {
                    details[message.name] = message.value;
                    return { value: message.value };
                }
                if (message.what === 'getSettings') {
                    return { personalCategories: details.quereePersonalCategories };
                }
                if (message.what === 'setPersonalCategories') {
                    details.quereePersonalCategories = validatePersonalCategories(message.categories);
                    return { categories: details.quereePersonalCategories };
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
        const node = typeof selector === 'string' ? get(selector) : selector;
        return node.events.get(type)({ target: node, preventDefault() {} });
    };
    const storageChanged = async (changes, area = 'local') => {
        for (const listener of storageListeners) listener(changes, area);
        await setImmediate();
    };
    return { get, setting, change, fire, messages, details, controls, permissionRequests, permissionRemovals,
        contribution, storageChanged };
}

test('native settings load existing choices without writes and default single-domain off', async () => {
    const { setting, messages, details } = await dashboard({
        quereeIncludeGovernmentEducation: false, quereeIncludeProfessionalPublications: false,
    });
    for (const name of categoryKeys) assert.equal(setting(name).checked, details[name]);
    assert.equal(setting('quereeRequireSingleDomain').checked, false);
    assert.equal(messages.filter(message => 'name' in message).length, 0);
});

test('Single-domain and Lenient use independent native settings', async () => {
    const { setting, change, messages, details } = await dashboard({ quereeRequireSingleDomain: true });
    assert.equal(setting('quereeRequireSingleDomain').checked, true);
    assert.equal(setting('quereeLenientSingleDomain').checked, false);
    assert.match(background, /quereeLenientSingleDomain: false/);
    assert.match(html, /<input[^>]*data-setting-name="quereeLenientSingleDomain"[^>]*aria-label="[^"]+"/);
    await change('quereeLenientSingleDomain', true);
    assert.deepEqual(messages.at(-1), {
        channel: 'queree', what: 'setUserSetting', name: 'quereeLenientSingleDomain', value: true,
    });
    for (const checked of [false, true]) {
        await change('quereeRequireSingleDomain', checked);
        assert.deepEqual(messages.at(-1), {
            channel: 'queree', what: 'setUserSetting', name: 'quereeRequireSingleDomain', value: checked,
        });
        for (const name of categoryKeys) assert.equal(setting(name).checked, details[name]);
        assert.equal(setting('quereeLenientSingleDomain').checked, true);
    }
    const reloaded = await dashboard(details);
    assert.equal(reloaded.setting('quereeLenientSingleDomain').checked, true);
});

test('settings markup keeps four builtin keys and accessible personal and corporate controls', () => {
    assert.deepEqual(Array.from(html.matchAll(/data-setting-name="(quereeInclude[^"]+)"/g), match => match[1]).sort(), [...categoryKeys].sort());
    assert.doesNotMatch(html, /quereeIncludeCommunityContributions/);
    assert.match(html, /id="quereePersonalEditor" hidden/);
    assert.match(html, /id="quereeCategoryEntries"[^>]*aria-describedby="quereePersonalStatus"/);
    assert.match(html, /id="quereeCategoryName"[^>]*aria-describedby="quereePersonalStatus"/);
    assert.match(html, /id="quereePersonalStatus"[^>]*role="status"/);
    assert.match(html, /id="quereeCorporateIndicator"[^>]*aria-label="[^"]+"/);
    assert.doesNotMatch(html, /settings-toggle/);
});

test('Characteristic toggles default on, save independently and restore on reopening', async () => {
    const names = [ 'quereeExcludeAdvertisingSignals', 'quereeExcludeCrossSiteTracking', 'quereeExcludeShoppingSignals' ];
    for (const name of names) {
        const { setting, change, messages, details } = await dashboard();
        assert.match(background, new RegExp(`${name}: true`));
        for (const key of names) assert.equal(setting(key).checked, true, key);
        await change(name, false);
        assert.deepEqual(messages.at(-1), {
            channel: 'queree', what: 'setUserSetting', name, value: false,
        });
        const reopened = await dashboard(details);
        for (const key of names) {
            assert.equal(setting(key).checked, key !== name, key);
            assert.equal(reopened.setting(key).checked, key !== name, key);
        }
    }
    assert.doesNotMatch(html, /quereeExcludeReferralSignals/);
    assert.match(html, /<input[^>]*data-setting-name="quereeExcludeCrossSiteTracking"[^>]*aria-describedby="queree-tracking-description"/);
    assert.match(html, /id="queree-tracking-description"/);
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

test('A lost write restores the confirmed setting', async () => {
    for (const name of ['quereeExcludeCrossSiteTracking', 'quereeSimultaneousInspections']) {
        const options = {};
        const ui = await dashboard({
            quereeIncludeCommercialCorporate: true, quereeCleanHistory: true,
        }, options);
        options.reply = (channel, message, reply) => {
            if (message.what !== 'setUserSetting') return reply();
            return undefined;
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
    }
});

test('Background contribution changes refresh status and consent without changing a typed key', async () => {
    const ui = await dashboard({}, { contribution: { hasKey: true, consent: true, queued: 2 } });
    const reads = () => ui.messages.filter(message => message.what === 'getContributionState').length;
    ui.get('#quereeInvitationKey').value = 'unfinished key';
    await ui.storageChanged({ anotherKey: {} });
    await ui.storageChanged({ quereeContributionState: {} }, 'sync');
    assert.equal(reads(), 1, 'Unrelated changes do not fetch contribution state');
    ui.contribution.consent = false;
    await ui.storageChanged({ quereeContributionState: {} });
    assert.equal(ui.get('#quereeContribute').checked, false, 'Revoked Firefox consent reaches the open pane');
    assert.equal(ui.get('#quereeInvitationKey').value, 'unfinished key');
    ui.contribution.hasKey = false;
    await ui.storageChanged({ quereeContributionState: {} });
    assert.equal(ui.get('#quereeContribute').disabled, true);
    assert.equal(ui.get('#quereeRequestKey').hidden, false);
});

test('A delayed contribution snapshot cannot overwrite a newer background update', async () => {
    const options = { contribution: { hasKey: true, consent: true, queued: 2 } };
    const ui = await dashboard({}, options);
    let resolveOld;
    options.reply = (_channel, message, reply) => message.what === 'getContributionState'
        ? new Promise(resolve => { resolveOld = resolve; }) : reply();
    await ui.storageChanged({ quereeContributionState: {} });
    options.reply = undefined;
    Object.assign(ui.contribution, { consent: false, queued: 0 });
    await ui.storageChanged({ quereeContributionState: {} });
    resolveOld({ hasKey: true, consent: true, queued: 2 });
    await setImmediate();
    assert.equal(ui.get('#quereeContribute').checked, false);
    assert.doesNotMatch(ui.get('#quereeContributionStatus').textContent, /waiting to send/);
});

test('contribution consent follows confirmed state without removing permissions from the pane', async () => {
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
    assert.equal(ui.permissionRemovals.length, 0);
});

test('a delayed opt-out reply cannot revoke permissions after another pane opts in', async () => {
    const options = { contribution: { hasKey: true, consent: true } };
    const ui = await dashboard({}, options);
    let deliverOptOut;
    options.reply = (channel, message, reply) => {
        const state = reply();
        if (message.what !== 'setContributionConsent') return state;
        return new Promise(resolve => { deliverOptOut = () => resolve(state); });
    };
    const checkbox = ui.get('#quereeContribute');
    checkbox.checked = false;
    const optOut = ui.fire('#quereeContribute', 'change');
    assert.equal(ui.contribution.consent, false);
    ui.contribution.consent = true;
    await ui.storageChanged({ quereeContributionState: {} });
    assert.equal(checkbox.checked, true);
    deliverOptOut();
    await optOut;
    assert.equal(checkbox.checked, true);
    assert.equal(ui.permissionRemovals.length, 0);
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
