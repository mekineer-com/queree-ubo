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

async function dashboard(saved = {}) {
    const nodes = new Map();
    const get = selector => {
        if (!nodes.has(selector)) {
            const classes = new Set();
            nodes.set(selector, {
                checked: false,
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
        quereeExcludeAdvertisingSignals: true, quereeExcludeShoppingSignals: true, quereeExcludeReferralSignals: true,
        ...Object.fromEntries(categoryKeys.map(name => [name,
            name !== 'quereeIncludeCommercialCorporate' && name !== 'quereeIncludeCommunityContributions'])),
        ...saved,
    };
    const messages = [];
    vm.runInNewContext(script.replace(/^import .*;$/m, ''), {
        self: {},
        Object,
        qs$: get,
        qsa$: selector => {
            assert.equal(selector, '[data-setting-type="bool"]');
            return checkboxes;
        },
        dom: {
            on(node, type, handler) {
                (typeof node === 'string' ? get(node) : node).events.set(type, handler);
            },
            attr(node, name, value) { node[name] = value; },
        },
        browser: { permissions: { contains: async () => true } },
        vAPI: { messaging: { send: async (channel, message) => {
            messages.push({ channel, ...JSON.parse(JSON.stringify(message)) });
            return channel === 'dashboard' ? details : { hasKey: false, consent: false };
        } } },
    });
    await setImmediate();
    const setting = name => checkboxes.find(item => item.dataset.settingName === name);
    const change = (name, value) => {
        const checkbox = setting(name);
        checkbox.checked = value;
        checkbox.events.get('change')({ target: checkbox });
    };
    return { get, setting, change, messages, details };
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
        change('quereeRequireSingleDomain', checked);
        assert.deepEqual(messages.at(-1), {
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
        change('quereeIncludeCommercialCorporate', checked);
        assert.equal(mark.classList.contains('enabled'), checked);
        assert.equal(mark.tabIndex, checked ? 0 : -1);
        assert.deepEqual(messages.at(-1), {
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
    change('quereeExcludeShoppingSignals', false);
    assert.deepEqual(messages.at(-1), {
        channel: 'dashboard', what: 'userSettings', name: 'quereeExcludeShoppingSignals', value: false,
    });
    assert.match(html, /<span>Shopping signals<\/span>/);
    assert.equal(setting('quereeExcludeReferralSignals').checked, true);
    change('quereeExcludeReferralSignals', false);
    assert.deepEqual(messages.at(-1), { channel: 'dashboard', what: 'userSettings', name: 'quereeExcludeReferralSignals', value: false });
    assert.match(html, /<span>Referral signals<\/span>/);
});

test('Advertising signals defaults on, saves independently and restores the saved choice', async () => {
    const { setting, change, messages } = await dashboard();
    assert.equal(setting('quereeExcludeAdvertisingSignals').checked, true);
    change('quereeExcludeAdvertisingSignals', false);
    assert.deepEqual(messages.at(-1), {
        channel: 'dashboard', what: 'userSettings', name: 'quereeExcludeAdvertisingSignals', value: false,
    });
    assert.equal(setting('quereeExcludeShoppingSignals').checked, true);
    assert.equal(setting('quereeExcludeReferralSignals').checked, true);
    assert.equal((await dashboard({ quereeExcludeAdvertisingSignals: false }))
        .setting('quereeExcludeAdvertisingSignals').checked, false);
    assert.match(html, /<span>Advertising signals<\/span>/);
    const background = readFileSync(new URL('../../src/js/background.js', import.meta.url), 'utf8');
    assert.match(background, /quereeExcludeAdvertisingSignals: true/);
});
