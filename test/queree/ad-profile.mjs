import * as sfp from '../../src/js/static-filtering-parser.js';

import { CompiledListReader, CompiledListWriter } from '../../src/js/static-filtering-io.js';
import {
    eligibilityExceptions,
    initializeAdProfileAssets,
    popupAdsAsset,
    popupAdsAssetKey,
    preserveAdProfileFallbacks,
    requiredLists,
    requiredMalwareLists,
} from '../../src/js/queree/ad-profile.js';
import { FilteringContext } from '../../src/js/filtering-context.js';
import { LineIterator } from '../../src/js/text-utils.js';
import assert from 'node:assert/strict';
import { domainToASCII } from 'node:url';
import { getTrustedTokens } from '../../src/js/trusted-tokens.js';
import publicSuffixList from '../../src/lib/publicsuffixlist/publicsuffixlist.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { setImmediate } from 'node:timers';
import staticNetFilteringEngine from '../../src/js/static-net-filtering.js';
import { trackingAssetKey } from '../../src/js/queree/tracking-sources.js';
import { layoutAssetKey } from '../../src/js/queree/search-layouts.js';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const controller = read('src/js/queree/controller.js');
const storage = read('src/js/storage.js');
const assets = {
    'adguard-generic': 'assets/queree/adguard-ads.txt',
    'ublock-filters': 'dist/build/uAssets/prod/filters/filters.min.txt',
    easylist: 'dist/build/uAssets/prod/thirdparties/easylist.txt',
    'spa-0': 'assets/queree/easylist-spanish.txt',
    [popupAdsAssetKey]: 'assets/queree/popupads.txt',
};
assert.deepEqual(requiredLists, Object.keys(assets), 'All approved advertising inputs are required');
assert.deepEqual(requiredMalwareLists, [ 'ublock-badware', 'urlhaus-1' ]);
const maintainedLists = [ ...requiredLists, ...requiredMalwareLists ];
const compilerAPI = { setTimeout() {} };
runInNewContext(between(read('platform/common/vapi-common.js'),
    'vAPI.webextFlavor =', 'vAPI.download ='), {
    vAPI: compilerAPI,
    navigator: { userAgent: 'Firefox/140.0' },
    browser: { runtime: {
        getManifest: () => JSON.parse(read('platform/firefox/manifest.json')),
        getURL: () => 'moz-extension://queree-test/',
    } },
    CSS: { supports: () => true },
});
const background = read('src/js/background.js');
const productionCompiler = {
    userFiltersPath: 'user-filters',
    userSettings: {},
    parsedTrustedListPrefixes: [],
    hiddenSettings: runInNewContext(between(background,
        'const hiddenSettingsDefault =', '\n};') + '\n}; hiddenSettingsDefault'),
    systemSettings: runInNewContext('({' + between(background,
        '    systemSettings: {',
        '    // https://github.com/uBlockOrigin/uBlock-issues/issues/759') + '})').systemSettings,
    canFilterResponseData: true,
};
runInNewContext(
    between(storage, 'µb.isTrustedList =', 'onBroadcast(msg =>') +
    between(storage, 'µb.compileFilters =', 'µb.applyCompiledFilters =') +
    between(controller, 'function profileCompiledLists(', 'async function loadEngine()') +
    ';µb.profileCompiledLists = profileCompiledLists;', {
        µb: productionCompiler,
        vAPI: compilerAPI,
        sfp,
        CompiledListWriter, LineIterator, getTrustedTokens,
        staticNetFilteringEngine, eligibilityExceptions,
        // The profile frame loads network records only, never extended filters.
        staticExtFilteringEngine: { compile() {} },
        logger: { writeOne() {} },
    }
);

publicSuffixList.parse(read(
    'dist/build/uAssets/main/thirdparties/publicsuffix.org/list/effective_tld_names.dat'
), domainToASCII);

function compile(assetKey, raw) {
    return productionCompiler.compileFilters(raw, {
        assetKey, trustedSource: productionCompiler.isTrustedList(assetKey),
    });
}

// Synthetic known-function requests, not page visits or effectiveness estimates.
// Native results: 0 = unmatched, 1 = blocked, 2 = excepted.
const controls = [
    [ 'Georgia GA4 beacon', 'site.extension.uga.edu',
        'https://stats.g.doubleclick.net/g/collect?v=2', 'beacon', 2 ],
    [ 'GA script', 'publisher.example',
        'https://www.google-analytics.com/analytics.js', 'script', 0 ],
    [ 'GA fetch', 'publisher.example',
        'https://www.google-analytics.com/g/collect?v=2', 'xmlhttprequest', 0 ],
    [ 'GA measurement image', 'www.ondemandkorea.com',
        'https://www.google-analytics.com/collect?v=1', 'image', 2 ],
    [ 'GA object', 'publisher.example',
        'https://www.google-analytics.com/collect?v=1', 'object', 2 ],
    [ 'Twitter script', 'publisher.example',
        'https://static.ads-twitter.com/uwt.js', 'script', 2 ],
    [ 'Twitter XHR', 'publisher.example',
        'https://static.ads-twitter.com/uwt.js', 'xmlhttprequest', 2 ],
    [ 'Amazon ad-system script', 'www.howstuffworks.com',
        'https://c.amazon-adsystem.com/aax2/apstag.js', 'script', 1 ],
    [ 'YouTube ad playback', 'www.youtube.com',
        'https://rr1.googlevideo.com/initplayback?source=youtube&c=TVHTML5&oad=123',
        'xmlhttprequest', 1 ],
    [ 'DFP ad script', 'www.theweathernetwork.com',
        'https://s.twnmm.com/js/a/dfpad/b.js', 'script', 1 ],
    [ 'Adobe Audience Manager', 'www.theweathernetwork.com',
        'https://s.twnmm.com/js/a/adobe_audience_manager.js', 'script', 2 ],
    [ 'Fox News GTM script after badfilter', 'www.foxnews.com',
        'https://www.googletagmanager.com/gtm.js?id=GTM-TEST', 'script', 0 ],
    [ 'GTM object', 'publisher.example',
        'https://www.googletagmanager.com/gtm.js?id=GTM-TEST', 'object', 2 ],
    [ 'Quantserve object', 'publisher.example',
        'https://secure.quantserve.com/quant.js', 'object', 2 ],
    [ 'Ordinary image', 'publisher.example',
        'https://publisher.example/images/logo.png', 'image', 0 ],
    [ 'GA4 fetch', 'publisher.example',
        'https://stats.g.doubleclick.net/g/collect?v=2', 'xmlhttprequest', 2 ],
    [ 'Google ad request is not GA4', 'publisher.example',
        'https://securepubads.g.doubleclick.net/gampad/ads?gdfp_req=1', 'xmlhttprequest', 1 ],
    [ 'Spanish advertising path', 'publisher.example',
        'https://publisher.example/banner-publicidad-test.png', 'image', 1 ],
    [ 'Spanish scoped CDN advertising', 'pandrama.com',
        'https://alicdn.com/t/example.js', 'script', 1 ],
    [ 'Spanish CDN outside source scope', 'publisher.example',
        'https://alicdn.com/t/example.js', 'script', 0 ],
    [ 'Spanish institutional exception', 'sscc.edu.ec',
        'https://sscc.edu.ec/wp-content/banner-publicidad-test.png', 'image', 2 ],
    [ 'Spanish exception stays on its host', 'publisher.example',
        'https://publisher.example/wp-content/banner-publicidad-test.png', 'image', 1 ],
    [ 'Pop-up feed listed tenant', 'publisher.example',
        'https://add-friendso.blogspot.com/resource.js', 'script', 1 ],
    [ 'Native popup rule', 'eurogamer.net',
        'https://bit.ly/fictional', 'popup', 1 ],
    [ 'Pop-up feed listed descendant', 'publisher.example',
        'https://sub.add-friendso.blogspot.com/resource.js', 'script', 1 ],
    [ 'Pop-up feed sibling tenant', 'publisher.example',
        'https://personal-writer.blogspot.com/resource.js', 'script', 0 ],
    [ 'Pop-up feed lookalike', 'publisher.example',
        'https://add-friendso.blogspot.com.evil.test/resource.js', 'script', 0 ],
];

function assertControls(cases) {
    const context = new FilteringContext();
    for ( const [ name, host, url, type, expected ] of cases ) {
        const originURL = `https://${host}/`;
        context.fromDetails({ originURL, url, type })
            .setMethod('GET')
            .setIPAddress('')
            .setTabOrigin(originURL);
        const actual = staticNetFilteringEngine.matchRequest(context);
        const rule = actual === 0 ? '' : staticNetFilteringEngine.toLogData()?.raw;
        assert.equal(actual, expected, `${name}: ${type} ${url}; rule=${rule}`);
    }
}

staticNetFilteringEngine.reset();
try {
    for ( const assetKey of requiredLists ) {
        assert.ok(Object.hasOwn(assets, assetKey), `No pinned asset for ${assetKey}`);
        staticNetFilteringEngine.fromCompiled(new CompiledListReader(
            compile(assetKey, read(assets[assetKey]))
        ));
    }
    staticNetFilteringEngine.fromCompiled(new CompiledListReader(
        productionCompiler.profileCompiledLists([])[0]
    ));
    staticNetFilteringEngine.freeze();
    staticNetFilteringEngine.optimize();

    assertControls(controls);
    console.log(`Passed: ${controls.length} native ad-profile controls using shared configuration`);
    for ( const [ key, prefix ] of [ [ 'spa-0', 'Spanish' ], [ popupAdsAssetKey, 'Pop-up' ] ] ) {
        staticNetFilteringEngine.reset();
        staticNetFilteringEngine.fromCompiled(new CompiledListReader(compile(key, read(assets[key]))));
        staticNetFilteringEngine.freeze();
        staticNetFilteringEngine.optimize();
        assertControls(controls.filter(([ name ]) => name.startsWith(prefix)));
    }
    console.log('Passed: isolated Spanish and Pop-Up feeds retain native positive, exception and scope controls');
} finally {
    staticNetFilteringEngine.reset();
}

function between(source, start, end) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(from !== -1 && to > from, `Missing production function: ${start}`);
    return source.slice(from, to);
}

// Waterfox .1 was reported as b1 and looked for an unbundled development catalog.
for ( const [ cache, selected, expected ] of [
    [ undefined, [ 'user-filters' ], [] ],
    [ {}, [ 'user-filters' ], [ 'selectedFilterLists', 'assetSourceRegistry', 'selfie' ] ],
    [ { assetSourceRegistry: {} }, [ 'user-filters', 'custom' ], [ 'assetSourceRegistry', 'selfie' ] ],
    [ { assetSourceRegistry: { 'assets.json': {} } }, [ 'user-filters' ], [] ],
] ) {
    const removed = [];
    const remove = key => removed.push(key);
    const onVersionReady = runInNewContext(
        between(read('src/js/start.js'), 'const onVersionReady =', '\n};') + '\n}; onVersionReady', {
            vAPI: {
                app: { version: '2.2.134', intFromVersion: value => value },
                storage: { get: () => ({ selectedFilterLists: selected }), remove, set() {} },
            },
            cacheStorage: { get: () => cache, remove },
            µb: { userFiltersPath: 'user-filters', selfieManager: { destroy: () => remove('selfie') } },
            redirectEngine: { invalidateResourcesSelfie() {} }, io: {},
        });
    await onVersionReady('2.2.132b1');
    assert.deepEqual(removed, expected);
}

for ( const [ readyToFilter, options, favorLocal ] of [
    [ true, undefined, false ],
    [ true, {}, false ],
    [ true, { favorLocal: true }, true ],
    [ false, undefined, true ],
    [ false, { favorLocal: false }, false ],
] ) {
    const calls = [];
    const compiledCache = new Map();
    const state = {
        readyToFilter,
        compiledFormatChanged: false,
        systemSettings: { compiledMagic: 1 },
        badLists: new Map(),
        extractFilterListMetadata() {},
        isTrustedList: () => false,
        compileFilters: raw => `1\n${raw}`,
    };
    runInNewContext(between(storage, 'µb.getCompiledFilterList =', 'µb.extractFilterListMetadata ='), {
        µb: state,
        io: {
            fromCache: async key => compiledCache.get(key) || '',
            toCache: (key, content) => compiledCache.set(key, content),
            get: async (key, options) => {
                calls.push([ key, options.favorLocal, options.silent ]);
                return { assetKey: key, content: options.favorLocal ? 'PACKAGED' : 'REMOTE' };
            },
        },
    });
    for ( const key of maintainedLists ) {
        const result = await state.getCompiledFilterList(key, options);
        assert.equal(result.content, `1\n${favorLocal ? 'PACKAGED' : 'REMOTE'}`,
            `${key}: cold native retrieval must honor the explicit option or original default`);
        assert.equal(compiledCache.get(`compiled/${key}`), result.content);
        assert.equal((await state.getCompiledFilterList(key, options)).content, result.content,
            'Warm compiled caches remain preferred even for local-first loads');
    }
    assert.deepEqual(calls, maintainedLists.map(key => [ key, favorLocal, true ]),
        'Every cold getter forwards the read options, with no second read for a warm cache');
}
console.log('Passed: native compiled getter honors local-first opt-in, unchanged defaults and warm caches');

const cached = new Map();
const broadcasts = [];
const compiled = [];
let reloads = 0;
let scheduled = 0;
let selfiesDestroyed = 0;
let resourcesInvalidated = 0;
const selected = Object.freeze([ 'ordinary', 'easylist' ]);
const native = {
    userSettings: { quereeEnabled: true },
    quereeFilterLists: new Set(maintainedLists),
    availableFilterLists: { ordinary: {}, easylist: {}, 'spa-0': { off: true },
        'ublock-badware': { off: true }, 'urlhaus-1': { off: true }, unused: {} },
    selectedFilterLists: selected,
    badLists: new Map(),
    hiddenSettings: { userResourcesLocation: 'unset' },
    selfieManager: { destroy() { selfiesDestroyed += 1; } },
    extractFilterListMetadata() {},
    isTrustedList: () => false,
    compileFilters(raw, details) {
        compiled.push({ raw, ...details });
        return `compiled:${raw}`;
    },
    loadFilterLists() { reloads += 1; },
    scheduleAssetUpdater() { scheduled += 1; },
};
runInNewContext(
    between(storage, 'µb.removeCompiledFilterList =', 'µb.removeFilterList =') +
    storage.slice(storage.indexOf('µb.assetObserver =')),
    {
        µb: native,
        trackingAssetKey,
        layoutAssetKey,
        preserveAdProfileFallbacks,
        io: {
            toCache: (key, content) => cached.set(key, content),
            remove: key => cached.delete(key),
        },
        broadcast: message => broadcasts.push(message),
        redirectEngine: { invalidateResourcesSelfie() { resourcesInvalidated += 1; } },
        vAPI: { webextFlavor: { soup: new Set() } },
    }
);
const eligible = assetKey => native.assetObserver('before-asset-updated', {
    assetKey, type: 'filters',
});
const update = (assetKey, content) => native.assetObserver('after-asset-updated', {
    assetKey, content,
});

// The URL asset is absent from selfie metadata; the regional list is present but off.
for ( const key of [ popupAdsAssetKey, 'spa-0', ...requiredMalwareLists ] ) {
    const compiledKey = `compiled/${key}`;
    cached.set(compiledKey, 'old');
    assert.equal(eligible(key), true, 'Enabled unselected profile feed is in use');
    update(key, 'new');
    assert.equal(cached.get(compiledKey), 'compiled:new', 'Raw updates replace stale compiled data');
    assert.deepEqual(compiled.at(-1), { raw: 'new', assetKey: key, trustedSource: false });

    native.userSettings.quereeEnabled = false;
    assert.equal(eligible(key), undefined, 'Disabled profile alone does not authorize updates');
    const before = compiled.length;
    update(key, 'disabled');
    assert.equal(compiled.length, before + 1, 'Already changed raw data stays fresh while disabled');
    assert.equal(cached.get(compiledKey), 'compiled:disabled');
    native.userSettings.quereeEnabled = true;

    update(key, undefined);
    assert.equal(cached.has(compiledKey), false, 'Raw deletion removes native compiled cache');
    assert.equal(broadcasts.at(-1).what, 'assetUpdated');
    assert.equal(broadcasts.at(-1).cached, false);
}
assert.equal(eligible('unused'), undefined, 'Unrelated unselected lists remain unused');
native.hiddenSettings.userResourcesLocation = 'custom';
for ( const key of [ popupAdsAssetKey, 'spa-0', trackingAssetKey ] ) {
    const before = selfiesDestroyed;
    const previousCompiles = compiled.length;
    update(key, 'profile-only');
    if ( key === trackingAssetKey ) {
        assert.equal(compiled.length, previousCompiles, 'JSON updates do not enter the ordinary rule compiler');
    }
    assert.equal(selfiesDestroyed, before, 'Profile-only writes leave the main engine selfie valid');
    native.assetObserver('after-assets-updated', { assetKeys: [ key ] });
    assert.equal(reloads, 0, 'Profile-only batches do not reload the main engine');
    assert.equal(resourcesInvalidated, 0, 'Profile-only batches do not invalidate main engine resources');
    const notification = broadcasts.at(-2);
    assert.equal(notification.what, 'staticFilteringDataChanged');
    assert.deepEqual(Array.from(notification.listKeys), [ key ]);
}
assert.equal(scheduled, 3, 'Each profile-only batch schedules native updates');
assert.equal(eligible(layoutAssetKey), true);
native.userSettings.quereeEnabled = false;
assert.equal(eligible(layoutAssetKey), false);
native.userSettings.quereeEnabled = true;
update(layoutAssetKey, 'layout');
const noticeCount = broadcasts.length;
native.assetObserver('after-assets-updated', { assetKeys: [ layoutAssetKey ] });
assert.deepEqual(broadcasts.slice(noticeCount).map(msg => msg.what), [ 'assetsUpdated' ]);
native.assetObserver('after-assets-updated', { assetKeys: [ layoutAssetKey, trackingAssetKey ] });
assert.deepEqual(Array.from(broadcasts.at(-2).listKeys), [ trackingAssetKey ]);
assert.equal(reloads, 0);
assert.equal(scheduled, 5);
assert.equal(native.selectedFilterLists, selected, 'Native observer never replaces ordinary selections');
assert.deepEqual(selected, [ 'ordinary', 'easylist' ]);
console.log('Passed: native asset observer preserves profile, selection and deletion behavior');

for ( const enabled of [ false, true ] ) {
    const values = new Map([ 'easylist', 'ordinary', ...requiredMalwareLists ].flatMap(key => [
        [ key, 'raw' ], [ `compiled/${key}`, 'compiled' ],
    ]));
    const persisted = [];
    const state = {
        ...native,
        userSettings: { quereeEnabled: enabled },
        selectedFilterLists: [ 'easylist', 'ordinary', ...requiredMalwareLists ],
    };
    runInNewContext(
        between(storage, 'µb.saveSelectedFilterLists =', 'µb.applyFilterListSelection =') +
        between(storage, 'µb.removeCompiledFilterList =', 'µb.compileFilters ='), {
            µb: state,
            io: { remove: key => values.delete(key) },
            vAPI: { storage: { set: async bin => persisted.push(bin) } },
        }
    );
    await state.saveSelectedFilterLists([]);
    for ( const assetKey of [ 'easylist', ...requiredMalwareLists ] ) {
        for ( const key of [ assetKey, `compiled/${assetKey}` ] ) {
            assert.equal(values.has(key), enabled, 'Deselection retains caches only for an enabled profile');
        }
    }
    assert.equal(values.has('ordinary'), false);
    assert.equal(values.has('compiled/ordinary'), false);
    assert.deepEqual(Array.from(persisted[0].selectedFilterLists), []);
    await state.saveSelectedFilterLists([ 'ordinary' ], true);
    assert.deepEqual(Array.from(state.selectedFilterLists), [ 'ordinary' ]);
}
console.log('Passed: native deselection retains profile caches only while Quer.ee needs them');

const deferred = () => Promise.withResolvers();

function subscriptionFixture(enabled = true) {
    const registry = { [popupAdsAssetKey]: structuredClone(popupAdsAsset) };
    const contents = new Map();
    const settingsSaved = [];
    const fetches = [];
    const state = {
        userFiltersPath: 'user-filters',
        userSettings: { importedLists: [], quereeEnabled: enabled },
        selectedFilterLists: [], availableFilterLists: {},
        badLists: new Map([ [ 'initialized', false ] ]),
        quereeFilterLists: new Set(maintainedLists),
        compiledFormatChanged: false,
        readyToFilter: true,
        systemSettings: productionCompiler.systemSettings,
        saveUserSettings() { settingsSaved.push(Array.from(this.userSettings.importedLists)); },
        isTrustedList: () => false,
        compileFilters: productionCompiler.compileFilters.bind(productionCompiler),
    };
    const io = {
        metadata: async () => structuredClone(registry),
        isUpdating: () => false,
        fromCache: async key => contents.get(key) || '',
        toCache: (key, value) => contents.set(key, value),
        remove: key => contents.delete(key),
        extractMetadataFromList: () => ({}),
        fetchFilterList: async url => {
            fetches.push(url);
            return url === assets[popupAdsAssetKey]
                ? { content: '||popup.example^' }
                : { content: '', error: 'offline' };
        },
    };
    const nativeAssets = read('src/js/assets.js');
    runInNewContext(
        between(nativeAssets, 'function registerAssetSource(', 'const saveAssetSourceRegistry =') +
        'Object.assign(assets, { registerAssetSource, unregisterAssetSource });' +
        between(nativeAssets, 'const getContentURLs =', '/******************************************************************************/') +
        between(nativeAssets, 'assets.get =', '/******************************************************************************/') +
        between(storage, 'µb.saveSelectedFilterLists =', 'µb.saveUserFilters =') +
        between(storage, 'µb.loadBadLists =', '/******************************************************************************/') +
        between(storage, 'µb.getCompiledFilterList =', 'µb.compileFilters ='), {
            Object, µb: state, io, assets: io,
            popupAdsAsset, popupAdsAssetKey, preserveAdProfileFallbacks,
            assetSourceRegistry: registry,
            reIsExternalPath: /^(?:[a-z-]+):\/\//,
            getAssetSourceRegistry: async () => registry,
            assetCacheRead: async key => ({ content: contents.get(key) || '' }),
            assetCacheRemove: key => contents.delete(key),
            ubolog() {}, i18n$: () => 'User filters',
            vAPI: { storage: { get: async () => ({}), set: async () => {} } },
        }
    );
    const getLists = runInNewContext(between(read('src/js/messaging.js'),
        'const prepListEntries =', '// My filters') + ';getLists', {
        µb: state, io,
        cosmeticFilteringEngine: { getFilterCount: () => 0 },
        staticNetFilteringEngine: { getFilterCount: () => 0 },
    });
    return { state, io, registry, contents, settingsSaved, fetches, getLists };
}

for ( const enabled of [ false, true ] ) {
    const f = subscriptionFixture(enabled);
    const ordinaryURL = 'https://imported.example/ordinary.txt';
    f.state.availableFilterLists = await f.state.getAvailableLists();
    f.state.applyFilterListSelection({ toImport: `${popupAdsAssetKey}\n${ordinaryURL}`, merge: true });
    const imports = f.state.userSettings.importedLists;
    const selection = f.state.selectedFilterLists;
    const saves = f.settingsSaved.length;
    const badListOptions = [];
    const get = f.io.get;
    f.state.badLists.clear();
    f.io.get = (key, options) => {
        if ( key !== 'ublock-badlists' ) { return get(key, options); }
        badListOptions.push(options);
        return { content: 'https://bad.example/list remove' };
    };
    for ( let i = 0; i < 2; i++ ) {
        f.state.availableFilterLists = await f.state.getAvailableLists();
        const popup = f.registry[popupAdsAssetKey];
        assert.deepEqual(Array.from(popup.contentURL), popupAdsAsset.contentURL,
            'A native import retains the packaged popup fallback without duplicates');
        assert.equal(popup.submitter, 'user');
        assert.equal(popup.hasLocalURL, true);
        assert.equal(popup.hasRemoteURL, true);
        assert.equal(f.state.availableFilterLists[popupAdsAssetKey].off, false);
        assert.deepEqual(Array.from(f.registry[ordinaryURL].contentURL), [ ordinaryURL ]);
        assert.equal(f.state.userSettings.importedLists, imports);
        assert.equal(f.state.selectedFilterLists, selection);
        assert.equal(f.settingsSaved.length, saves, 'Unchanged imports must not be rewritten');
    }
    assert.deepEqual(badListOptions, [ undefined ], 'Native bad-list reads keep their options and reuse');
    for ( const key of [ popupAdsAssetKey, ordinaryURL ] ) {
        f.contents.set(key, 'raw');
        f.contents.set(`compiled/${key}`, `${productionCompiler.systemSettings.compiledMagic}\nOLD`);
    }
    f.state.applyFilterListSelection({ toRemove: [ popupAdsAssetKey, ordinaryURL ] });
    await f.getLists(reply => { f.state.availableFilterLists = reply.available; });
    assert.deepEqual(Array.from(f.state.userSettings.importedLists), []);
    assert.deepEqual(Array.from(f.state.selectedFilterLists), []);
    assert.equal(f.registry[ordinaryURL], undefined, 'An ordinary removed subscription is still unregistered');
    assert.equal(f.contents.has(ordinaryURL), false);
    assert.equal(f.contents.has(`compiled/${ordinaryURL}`), false);
    for ( const key of [ popupAdsAssetKey, `compiled/${popupAdsAssetKey}` ] ) {
        assert.equal(f.contents.has(key), enabled, 'Removal retains caches only while Quer.ee needs them');
    }
    assert.equal(f.registry[popupAdsAssetKey]?.submitter, 'queree',
        'Removing the custom subscription restores the required Quer.ee source');
    assert.equal(f.state.availableFilterLists[popupAdsAssetKey].off, true,
        'Keeping the required source does not select it for ordinary browsing');
    assert.deepEqual(Array.from(f.registry[popupAdsAssetKey].contentURL), popupAdsAsset.contentURL);
    await initializeAdProfileAssets(f.state, f.io);
    // Force a cold read after ordinary removal, with every remote fetch failing.
    f.contents.clear();
    const compiled = await f.state.getCompiledFilterList(popupAdsAssetKey, { favorLocal: true });
    assert.ok(compiled.content.includes('#block-start-NETWORK_FILTERS:GOOD'));
    assert.deepEqual(f.fetches, [ assets[popupAdsAssetKey] ], 'The packaged fallback works without a restart or network');
}
console.log('Passed: native popup imports retain their fallback; removal restores the required source without changing ordinary imports');

const refreshCode = between(controller, 'async function prepareProfile(', 'async function inspectBatch(') +
    between(controller, 'async function refreshProfile(', 'browser.tabs.onUpdated');
function refreshContext() {
    const resets = [];
    const context = {
        setTimeout, clearTimeout, profilePreparationTimeout: 90000,
        engineReady: Promise.resolve('frame'),
        policyGeneration: 0,
        profile: { version: 'old' },
        requiredLists,
        µb: { getCompiledFilterList: async key => ({ assetKey: key, content: 'new' }) },
        profileCompiledLists: lists => lists.map(details => details.content),
        publicSuffixList: { toSelfie: () => 'psl' },
        sha256: async () => 'new',
        resetProfile: (...args) => resets.push(args),
    };
    const refresh = runInNewContext(refreshCode + ';refreshProfile', context);
    return { context, refresh, resets };
}
{
    const { context, refresh, resets } = refreshContext();
    context.engineReady = undefined;
    await refresh({});
    assert.equal(resets.length, 0, 'Unused profile is not loaded by refresh');
    context.engineReady = Promise.resolve('frame');
    context.sha256 = async () => 'old';
    await refresh({});
    assert.equal(resets.length, 0, 'Identical native inputs retain the current profile');
    context.sha256 = async () => 'new';
    await refresh({ listKeys: requiredLists });
    assert.deepEqual(resets, [ [ 'profile_updated', JSON.stringify(requiredLists) ] ]);
}
{
    const { context, refresh, resets } = refreshContext();
    context.sha256 = async parts => parts.join('|');
    context.profile.version = [ ...requiredLists.map(() => 'new'), JSON.stringify('psl') ].join('|');
    await refresh({});
    assert.equal(resets.length, 0);
    context.publicSuffixList.toSelfie = () => 'changed-psl';
    await refresh({ listKeys: [ 'public_suffix_list.dat' ] });
    assert.equal(resets.length, 1, 'Suffix-only updates replace frames even when filters are unchanged');
}
for ( const stage of [ 'ready', 'compile', 'hash', 'identity' ] ) {
    const { context, refresh, resets } = refreshContext();
    const gate = deferred();
    const entered = deferred();
    if ( stage === 'ready' ) {
        context.engineReady = gate.promise;
    } else if ( stage === 'compile' ) {
        context.µb.getCompiledFilterList = async key => {
            entered.resolve();
            await gate.promise;
            return { assetKey: key, content: 'new' };
        };
    } else {
        context.sha256 = () => { entered.resolve(); return gate.promise; };
    }
    const refreshing = refresh({ listKeys: requiredLists });
    if ( stage !== 'ready' ) { await entered.promise; }
    if ( stage !== 'identity' ) { context.policyGeneration += 1; }
    if ( stage === 'identity' ) { context.engineReady = Promise.resolve('new-frame'); }
    context.profile = { version: 'newer-profile' };
    gate.resolve('new');
    await refreshing;
    assert.equal(resets.length, 0, `Stale ${stage} refresh must not reset a newer profile`);
}
for ( const stage of [ 'ready', 'compile', 'hash' ] ) {
    const { context, refresh, resets } = refreshContext();
    const never = new Promise(() => {});
    context.profilePreparationTimeout = 1;
    if ( stage === 'ready' ) { context.engineReady = never; }
    if ( stage === 'compile' ) { context.µb.getCompiledFilterList = () => never; }
    if ( stage === 'hash' ) { context.sha256 = () => never; }
    await refresh({});
    assert.equal(resets.length, 1, `A stuck ${stage} does not block every later batch`);
}
console.log('Passed: profile refresh keeps identical inputs and rejects stale generation/engine races');

const cacheSource = read('src/js/cachestorage.js');
function backendCache({ cache, primary = async () => {} }) {
    return runInNewContext(
        between(cacheSource, 'const STORAGE_NAME =', 'export default cacheStorage;') +
        ";fastCache = 'cacheAPI'; cacheStorage;", {
            Blob, Response,
            caches: { open: async () => cache },
            webext: { storage: { local: { set: primary } } },
            vAPI: { defer: { once: () => ({ then() {} }) } },
            µb: { hiddenSettings: {} },
            s14e: { serializeAsync: async data => data, isSerialized: () => false },
            ubolog() {},
        }
    );
}

for ( const [ sameValue, newerFirst ] of [ false, true ].flatMap(same =>
    [ [ same, false ], [ same, true ] ]
) ) {
    const started = [ deferred(), deferred() ];
    const release = [ deferred(), deferred() ];
    let writes = 0;
    let reads = 0;
    let stored = 'old';
    let primaryStored = 'old';
    let primaryWrites = 0;
    const api = backendCache({ primary: async bin => {
        const index = primaryWrites++;
        await release[index].promise;
        primaryStored = bin['cache/compiled/feed'];
    }, cache: {
        async put(url, response) {
            const index = writes++;
            started[index].resolve();
            await release[index].promise;
            if ( sameValue && index === 0 ) { throw new Error('quota exceeded'); }
            stored = await response.text();
        },
        match: async () => { reads += 1; return new Response(stored); },
    } });
    const first = api.set({ 'cache/compiled/feed': 'first' });
    await started[0].promise;
    const newest = sameValue ? 'first' : 'newest';
    const second = api.set({ 'cache/compiled/feed': newest });
    if ( newerFirst ) { release[1].resolve(); }
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(writes, 1, 'Newer same-key persistence waits for the previous write in either completion order');
    assert.equal(primaryWrites, 1, 'Primary storage follows the same ordering as the fast backend');
    assert.equal((await api.get('cache/compiled/feed'))['cache/compiled/feed'], newest,
        'Pending reads use the newest value even when it is identical');
    assert.equal(reads, 0, 'A pending read does not consult stale persisted data');
    release[0].resolve();
    assert.equal(await first, !sameValue);
    await started[1].promise;
    if ( newerFirst === false ) {
        assert.equal((await api.get('cache/compiled/feed'))['cache/compiled/feed'], newest,
            'Older completion must not remove the newer pending write');
        assert.equal(reads, 0);
    }
    release[1].resolve();
    assert.equal(await second, true, 'A failed predecessor does not reject a best-effort successor');
    assert.equal(stored, newest, 'Inverse completion cannot overwrite the newest fast-cache value');
    assert.equal(primaryStored, newest, 'Inverse completion cannot overwrite the newest primary value');
    assert.equal((await api.get('cache/compiled/feed'))['cache/compiled/feed'], newest);
    assert.equal(reads, 1, 'The owning completion clears its pending value');
}
console.log('Passed: real cache wrapper preserves newest pending/persisted values in both completion orders');

{
    const loadPolicyFrame = runInNewContext(
        read('src/js/queree/policy-frame.js').replace(/^export /gm, '') + '\n;loadPolicyFrame',
        { MessageChannel, location: { origin: 'moz-extension://fixture' }, setTimeout, clearTimeout }
    );
    const messages = [];
    const dataset = {};
    const frame = {
        document: { documentElement: { dataset } },
        postMessage(data, _origin, ports = []) {
            messages.push(structuredClone({ data, ports }, { transfer: ports }));
        },
    };
    const deliver = () => {
        const { data, ports: [ reply ] } = messages.shift();
        dataset.quereeLoadState = data.what === 'reset' ? 'reset' : 'ready';
        const result = { filterCount: data.count };
        dataset.quereeLoadResult = JSON.stringify(result);
        reply?.postMessage(result);
        reply?.close();
    };
    const original = loadPolicyFrame(frame, { count: 1 });
    frame.postMessage({ what: 'reset' });
    let replacementResult;
    const replacement = loadPolicyFrame(frame, { count: 2 }).then(result => {
        replacementResult = result;
    });
    deliver();
    assert.equal((await original).filterCount, 1);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(replacementResult, undefined, 'Old ready must not complete the replacement');
    deliver();
    deliver();
    await replacement;
    assert.equal(replacementResult.filterCount, 2);
}
console.log('Passed: same-frame replacement accepts only its own load result');
