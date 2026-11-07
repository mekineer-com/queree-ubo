import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { domainToASCII } from 'node:url';
import { runInNewContext } from 'node:vm';
import {
    eligibilityExceptions,
    initializeAdProfileAssets,
    popupAdsAsset,
    popupAdsAssetKey,
    preserveAdProfileFallbacks,
    requiredLists,
} from '../../src/js/queree/ad-profile.js';
import { FilteringContext } from '../../src/js/filtering-context.js';
import { CompiledListReader, CompiledListWriter } from '../../src/js/static-filtering-io.js';
import { AstFilterParser, utils } from '../../src/js/static-filtering-parser.js';
import staticNetFilteringEngine from '../../src/js/static-net-filtering.js';
import { LineIterator } from '../../src/js/text-utils.js';
import publicSuffixList from '../../src/lib/publicsuffixlist/publicsuffixlist.js';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const controller = read('src/js/queree/controller.js');
const assets = {
    'adguard-generic': 'assets/queree/adguard-ads.txt',
    'ublock-filters': 'dist/build/uAssets/prod/filters/filters.min.txt',
    easylist: 'dist/build/uAssets/prod/thirdparties/easylist.txt',
    'spa-0': 'test/queree/fixtures/easylist-spanish.txt',
    [popupAdsAssetKey]: 'assets/queree/popupads.txt',
};
assert.deepEqual(requiredLists, Object.keys(assets), 'All approved advertising inputs are required');
const environment = [ 'ublock', 'firefox', 'native_css_has', 'html_filtering', 'user_stylesheet' ];

publicSuffixList.parse(read(
    'dist/build/uAssets/main/thirdparties/publicsuffix.org/list/effective_tld_names.dat'
), domainToASCII);

// Mirror the controller's native network-only profile, without browser imports.
function compile(assetKey, raw) {
    const writer = new CompiledListWriter();
    writer.properties.set('name', assetKey);
    const parser = new AstFilterParser({
        trustedSource: true,
        maxTokenLength: staticNetFilteringEngine.MAX_TOKEN_LENGTH,
        nativeCssHas: true,
        canFilterResponseBody: true,
    });
    const compiler = staticNetFilteringEngine.createCompiler(parser);
    const lines = new LineIterator(utils.preparser.prune(raw, environment));
    const errors = [];
    compiler.start(writer);
    while ( lines.eot() === false ) {
        let line = lines.next();
        while ( line.endsWith(' \\') && lines.peek(4) === '    ' ) {
            line = line.slice(0, -2).trim() + lines.next().trim();
        }
        parser.parse(line);
        if ( parser.isFilter() === false ) { continue; }
        if ( parser.hasError() ) {
            if ( parser.isNetworkFilter() ) { errors.push(line.trim()); }
            continue;
        }
        if ( parser.isNetworkFilter() === false ) { continue; }
        if ( compiler.compile(parser, writer) ) { continue; }
        if ( compiler.error !== undefined ) { errors.push(compiler.error); }
    }
    compiler.finish(writer);
    parser.finish();
    // The pinned AdGuard asset has these two pre-existing invalid network rules.
    assert.deepEqual(errors, assetKey === 'adguard-generic' ? [
        '.com/aS/feedclick?s=$all,match-case',
        '||nuvid.com/NB*.js$match-case',
    ] : [], `${assetKey}: unexpected network compilation diagnostics`);
    return writer.toString();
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
    staticNetFilteringEngine.fromCompiled(new CompiledListReader(compile(
        'queree-eligibility-exceptions', eligibilityExceptions.join('\n')
    )));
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

const storage = read('src/js/storage.js');
const cached = new Map();
const broadcasts = [];
const compiled = [];
let reloads = 0;
let scheduled = 0;
const selected = Object.freeze([ 'ordinary', 'easylist' ]);
const native = {
    userSettings: { quereeEnabled: true },
    quereeFilterLists: new Set(requiredLists),
    availableFilterLists: { ordinary: {}, easylist: {}, 'spa-0': { off: true }, unused: {} },
    selectedFilterLists: selected,
    badLists: new Map(),
    hiddenSettings: { userResourcesLocation: 'unset' },
    selfieManager: { destroy() {} },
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
        preserveAdProfileFallbacks,
        io: {
            toCache: (key, content) => cached.set(key, content),
            remove: key => cached.delete(key),
        },
        broadcast: message => broadcasts.push(message),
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
for ( const key of [ popupAdsAssetKey, 'spa-0' ] ) {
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

    for ( const bad of [ false, true ] ) {
        native.badLists.set(key, bad);
        assert.equal(eligible(key), bad ? undefined : true,
            'Native bad-list severity distinguishes fetch prohibition from compile prohibition');
        update(key, 'bad');
        assert.equal(compiled.length, before + 1, 'Any bad-list entry prohibits compilation');
        assert.equal(cached.get(compiledKey), 'compiled:disabled');
    }
    native.badLists.delete(key);
    update(key, undefined);
    assert.equal(cached.has(compiledKey), false, 'Raw deletion removes native compiled cache');
    assert.equal(broadcasts.at(-1).what, 'assetUpdated');
    assert.equal(broadcasts.at(-1).cached, false);
}
assert.equal(eligible('unused'), undefined, 'Unrelated unselected lists remain unused');
for ( const enabled of [ false, true ] ) {
    native.userSettings.quereeEnabled = enabled;
    for ( const key of selected ) {
        assert.equal(eligible(key), true, 'Ordinary selection works independently of Quer.ee');
        update(key, 'ordinary');
        assert.equal(cached.get(`compiled/${key}`), 'compiled:ordinary');
        native.badLists.set(key, true);
        assert.equal(eligible(key), undefined, 'Bad lists remain forbidden when selected');
        const before = compiled.length;
        update(key, 'bad');
        assert.equal(compiled.length, before);
        native.badLists.delete(key);
        update(key, undefined);
        assert.equal(cached.has(`compiled/${key}`), false);
    }
}
native.assetObserver('after-assets-updated', { assetKeys: [ popupAdsAssetKey ] });
assert.equal(reloads, 1, 'Profile-only updates use the existing batch reload path');
assert.equal(scheduled, 1);
assert.equal(broadcasts.at(-1).what, 'assetsUpdated');
assert.deepEqual(Array.from(broadcasts.at(-1).assetKeys), [ popupAdsAssetKey ]);
assert.equal(native.selectedFilterLists, selected, 'Native observer never replaces ordinary selections');
assert.deepEqual(selected, [ 'ordinary', 'easylist' ]);
console.log('Passed: native asset observer preserves profile, selection, bad-list and deletion behavior');

{
    const nativeAssets = read('src/js/assets.js');
    const registry = {
        'assets.json': { content: 'internal' },
        'adguard-generic': { content: 'filters', off: true,
            contentURL: [ 'https://old.example/ads.txt', assets['adguard-generic'] ] },
    };
    let saves = 0;
    const refreshRegistry = runInNewContext(
        between(nativeAssets, 'function registerAssetSource(', 'const saveAssetSourceRegistry =') +
        between(nativeAssets, 'function updateAssetSourceRegistry(', 'assets.registerAssetSource =') +
        ';updateAssetSourceRegistry', {
            assetSourceRegistry: registry,
            reIsExternalPath: /^(?:[a-z-]+):\/\//,
            fireNotification: (topic, details) => native.assetObserver(topic, details),
            saveAssetSourceRegistry: () => { saves += 1; },
            assetCacheRemove: () => assert.fail('A registry refresh must not delete these sources'),
        });
    for ( const contentURL of [
        'https://new.example/ads.txt',
        [ 'https://new.example/ads.txt', 'https://mirror.example/ads.txt' ],
        [ 'https://new.example/ads.txt', assets['adguard-generic'] ],
    ] ) {
        refreshRegistry(JSON.stringify({
            'assets.json': { content: 'internal' },
            'adguard-generic': { content: 'filters', off: true, contentURL },
        }));
        const expected = [].concat(contentURL);
        if ( expected.includes(assets['adguard-generic']) === false ) {
            expected.push(assets['adguard-generic']);
        }
        assert.deepEqual(Array.from(registry['adguard-generic'].contentURL), expected);
        assert.equal(registry['adguard-generic'].hasLocalURL, true);
        assert.equal(registry['adguard-generic'].hasRemoteURL, true);
    }
    assert.equal(saves, 3);
    assert.equal(native.selectedFilterLists, selected);
}
console.log('Passed: native registry updates retain the bundled AdGuard fallback and remote URL order');

function deferred() {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
}

const registration = deferred();
const registrationStarted = deferred();
const availability = deferred();
const availabilityStarted = deferred();
const startupEvents = [];
let badListsReady = false;
const startup = {
    requiredLists, eligibilityExceptions, initializeAdProfileAssets,
    engineReady: undefined,
    profile: undefined,
    profileFailure: '',
    policyGeneration: 0,
    profileId: 'queree-ads',
    loadDomainIndex: async () => {},
    assets: { registerAssetSource(key, details) {
        assert.equal(key, popupAdsAssetKey);
        assert.equal(details, popupAdsAsset);
        assert.equal(details.contentURL[0], key, 'Native bad-list identity is the source URL');
        assert.equal(details.off, true, 'Registration must not auto-select the feed');
        assert.notEqual(details.submitter, undefined, 'Registration survives native catalog replacement');
        assert.notEqual(details.submitter, 'user', 'Registration is not an unreferenced user import');
        startupEvents.push('register');
        registrationStarted.resolve();
        return registration.promise;
    } },
    µb: {
        readyToFilter: false,
        quereeFilterLists: new Set(),
        selectedFilterLists: selected,
        getAvailableLists() {
            startupEvents.push('native-init');
            availabilityStarted.resolve();
            return availability.promise.then(() => { badListsReady = true; });
        },
        getCompiledFilterList: async key => {
            assert.equal(badListsReady, true, 'Selfie startup must initialize native bad lists first');
            assert.deepEqual(Array.from(startup.µb.quereeFilterLists), requiredLists);
            startupEvents.push(key);
            return { assetKey: key, content: 'NETWORK_FILTERS:GOOD' };
        },
        compileFilters: raw => raw,
    },
    waitForPolicyEngine: async () => 'frame',
    sha256: async () => 'profile-version',
    loadPolicyFrame: async (frame, details) => {
        assert.equal(frame, 'frame');
        assert.equal(details.compiledLists.length, requiredLists.length + 1);
        assert.equal(details.compiledLists.at(-1), eligibilityExceptions.join('\n'),
            'Controller sends the shared native exceptions to the inspection engine');
        assert.equal(details.pslSelfie, 'psl');
        return { filterCount: 1 };
    },
    publicSuffixList: { toSelfie: () => 'psl' },
};
const loadEngine = runInNewContext(
    between(controller, 'function profileCompiledLists(', 'function record(') + ';loadEngine',
    startup
);
const initializing = initializeAdProfileAssets(startup.µb, startup.assets);
await registrationStarted.promise;
assert.deepEqual(startupEvents, [ 'register' ]);
assert.equal(startup.µb.quereeFilterLists.size, 0);
registration.resolve();
await availabilityStarted.promise;
assert.deepEqual(startupEvents, [ 'register', 'native-init' ]);
assert.equal(startup.µb.quereeFilterLists.size, 0, 'Membership waits for native initialization');
availability.resolve();
await initializing;
assert.deepEqual(startupEvents, [ 'register', 'native-init' ], 'Startup initialization does not compile filters');
const startSource = read('src/js/start.js');
for ( const failed of [ false, true ] ) {
    const errors = [];
    const failure = new Error('Profile metadata unavailable');
    const state = {
        µb: { readyToFilter: false }, io: {},
        initializeAdProfileAssets: async () => { if ( failed ) { throw failure; } },
        console: { trace: error => errors.push(error) },
    };
    const stage = between(startSource,
        '// Final initialization steps after all needed assets are in memory.',
        '// Initialize internal state with maybe already existing tabs.');
    await runInNewContext(`(async () => { ${stage} })()`, state);
    assert.equal(state.µb.readyToFilter, true, 'A Quer.ee profile failure must not stop ordinary uBO startup');
    assert.deepEqual(errors, failed ? [ failure ] : []);
}
assert.ok(startSource.indexOf('µb.readyToFilter = true') < startSource.indexOf('io.addObserver('),
    'Profile metadata is ready before native observers and the updater start');
startup.µb.readyToFilter = true;
const loading = loadEngine();
assert.equal(await loading, 'frame');
assert.deepEqual(startupEvents, [ 'register', 'native-init', ...requiredLists ]);
assert.equal(startup.µb.selectedFilterLists, selected);
assert.equal(startup.profile.version, 'profile-version');
console.log('Passed: selfie-like startup awaits native registration and bad-list initialization before compiling');

const refreshCode = between(controller, 'async function refreshProfile(', 'browser.tabs.onUpdated');
function refreshContext() {
    const resets = [];
    const context = {
        engineReady: Promise.resolve('frame'),
        policyGeneration: 0,
        profile: { version: 'old' },
        requiredLists,
        µb: { getCompiledFilterList: async key => ({ assetKey: key, content: 'new' }) },
        profileCompiledLists: lists => lists.map(details => details.content),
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
console.log('Passed: profile refresh keeps identical inputs and rejects stale generation/engine races');

const assetSource = read('src/js/assets.js');
const nativeCacheSet = between(read('src/js/cachestorage.js'),
    '        async set(rawbin) {', '        remove(...args) {');
function cacheWriter(primary, auxiliary = async () => {}) {
    return runInNewContext(`({${nativeCacheSet}}).set`, {
        pendingWrite: new Map(),
        compress: async (bin, key, data) => { bin[key] = data; },
        cacheAPIs: { auxiliary: { set: auxiliary } },
        fastCache: 'auxiliary',
        extensionStorage: { set: primary },
        ubolog() {},
    });
}
const updaterCode = [
    between(assetSource, 'async function assetCacheRead(', 'async function assetCacheWrite('),
    between(assetSource, 'async function assetCacheWrite(', 'async function assetCacheGetDetails('),
    between(assetSource, 'async function assetCacheSetDetails(', 'async function assetCacheMarkAsDirty('),
    between(assetSource, 'async function getRemote(', '\n/******************************************************************************'),
    between(assetSource, 'async function diffUpdater(', '\nassets.isUpdating ='),
].join('\n');

function updaterFixture({ differential = true, failWrite = false, keys = [ 'spa-0' ] } = {}) {
    const writeStarted = deferred();
    const releaseWrite = deferred();
    const workerStarted = deferred();
    const contents = new Map(keys.flatMap(key => [
        [ `cache/${key}`, 'OLD' ], [ `cache/compiled/${key}`, '1\nOLD' ],
    ]));
    const cacheRegistry = Object.fromEntries(keys.map(key => [ key, {
        writeTime: 1, readTime: 1, resourceTime: 1,
    } ]));
    const registry = Object.fromEntries(keys.map(key => [ key, {
        content: 'filters', hasRemoteURL: true, contentURL: [ `https://filters.example/${key}` ],
    } ]));
    const events = [];
    const completions = [];
    const refreshes = [];
    const resets = [];
    const versions = [];
    const fetches = [];
    const timer = {
        scheduled: false,
        on() { this.scheduled = true; },
        off() { this.scheduled = false; },
        offon() { this.on(); },
        fire() { this.scheduled = false; this.callback(); },
    };
    const ublock = {
        ...native,
        userSettings: { quereeEnabled: true },
        quereeFilterLists: new Set(requiredLists),
        availableFilterLists: {},
        selectedFilterLists: Object.freeze([]),
        badLists: new Map(),
        readyToFilter: true,
        compiledFormatChanged: false,
        systemSettings: { compiledMagic: 1 },
        hiddenSettings: { differentialUpdate: differential, userResourcesLocation: 'unset' },
        compileFilters: raw => `1\n${raw}`,
        getAvailableLists: async () => ({}),
        loadFilterLists() { refreshes.push(context.refreshProfile({ listKeys: [] })); },
        scheduleAssetUpdater() {},
    };
    const context = {
        Blob,
        Object,
        µb: ublock,
        preserveAdProfileFallbacks,
        assets: {
            fetchFilterList: async key => { fetches.push(key); return { content: 'NEW' }; },
            registerAssetSource: async (key, details) => { Object.assign(registry[key], details); },
        },
        io: {
            fromCache: async key => contents.get(`cache/${key}`) || '',
            toCache: (key, content) => contents.set(`cache/${key}`, content),
            remove: key => contents.delete(`cache/${key}`),
        },
        cacheStorage: {
            async set(bin) {
                for ( const [ key, value ] of Object.entries(bin) ) {
                    if ( key.startsWith('cache/') === false ) { continue; }
                    events.push('write-start');
                    writeStarted.resolve();
                    await releaseWrite.promise;
                    if ( failWrite ) { throw new Error('test raw storage failure'); }
                    contents.set(key, value);
                    events.push('write-finish');
                }
            },
            get: async key => ({ [key]: contents.get(key) }),
            remove: async names => { for ( const key of names ) { contents.delete(key); } },
        },
        assetCacheRegistry: cacheRegistry,
        assetCacheRegistryStartTime: 100,
        getAssetCacheRegistry: async () => cacheRegistry,
        getAssetSourceRegistry: async () => registry,
        assetSourceGetDetails: async key => registry[key],
        assetCacheGetDetails: async key => cacheRegistry[key],
        getContentURLs: key => registry[key].contentURL,
        getAssetDiffDetails: assetKey => ({ assetKey, patchPath: 'patch.diff' }),
        computedPatchUpdateTime: () => 1,
        getWriteTime: key => cacheRegistry[key].writeTime,
        getUpdateAfterTime: () => 1000,
        extractMetadataFromList: () => ({ lastModified: 2, diffPath: 'next.diff' }),
        registerAssetSource: (key, details) => Object.assign(registry[key], details),
        saveAssetCacheRegistry() {},
        resourceIsStale: () => false,
        stringIsNotEmpty: value => typeof value === 'string' && value !== '',
        reIsExternalPath: /^https?:\/\//,
        updaterAuto: false,
        updaterStatus: undefined,
        updaterPromise: undefined,
        updaterFetched: new Set(),
        updaterUpdated: [],
        updaterAssetDelay: 100,
        updaterAssetDelayDefault: 100,
        remoteServerFriendly: false,
        requiredLists: keys,
        engineReady: Promise.resolve('frame'),
        policyGeneration: 0,
        profile: { version: keys.map(() => '1\nOLD').join('|') },
        profileCompiledLists: lists => lists.map(details => details.content),
        sha256: async lists => {
            const version = lists.join('|');
            versions.push(version);
            return version;
        },
        resetProfile: (...args) => resets.push(args),
        Worker: class {
            constructor() { workerStarted.resolve(this); }
            postMessage() {}
            terminate() { events.push('worker-stop'); }
        },
        vAPI: {
            defer: { create(callback) { timer.callback = callback; return timer; } },
            webextFlavor: { soup: new Set() },
        },
        ubolog() {},
        broadcast() {},
        fireNotification(topic, details) {
            if ( topic === 'after-assets-updated' ) {
                events.push('batch-done');
                completions.push(details);
            }
            return ublock.assetObserver(topic, details);
        },
    };
    // Real wrapper: raw cache entries rely on primary storage, not the auxiliary.
    context.cacheStorage.set = cacheWriter(context.cacheStorage.set);
    const functions = runInNewContext(
        between(storage, 'µb.getCompiledFilterList =', 'µb.extractFilterListMetadata =') +
        between(storage, 'µb.removeCompiledFilterList =', 'µb.removeFilterList =') +
        storage.slice(storage.indexOf('µb.assetObserver =')) + refreshCode + updaterCode +
        ';({ getUpdateCandidates, assetCacheRead, assetCacheWrite })', context
    );
    async function finish() {
        await context.updaterPromise;
        for ( let i = 0; timer.scheduled && i < 10; i++ ) {
            timer.fire();
            await context.updaterPromise;
        }
        assert.equal(timer.scheduled, false, 'Native update cycle is bounded');
        await Promise.all(refreshes);
    }
    return {
        context, functions, contents, cacheRegistry, events, completions, resets, versions, fetches, timer,
        writeStarted, releaseWrite, workerStarted, finish,
    };
}

for ( const mode of [ 'diff', 'broken', 'worker-error', 'diff-reject', 'full', 'full-reject', 'full-stop', 'stop', 'restart', 'faster' ] ) {
    const differential = mode.startsWith('full') === false;
    const failWrite = mode.endsWith('reject');
    const keys = [ 'broken', 'worker-error' ].includes(mode)
        ? [ 'spa-0', 'adguard-generic' ] : [ 'spa-0' ];
    const fixture = updaterFixture({ differential, failWrite, keys });
    const { context, completions, contents, events } = fixture;
    context.assets.updateStart({ auto: differential, fetchDelay: 10 });
    if ( differential ) {
        const worker = await fixture.workerStarted.promise;
        worker.onmessage({ data: { what: 'ready' } });
        worker.onmessage({ data: { status: 'updated', assetKey: 'spa-0', text: 'NEW' } });
        if ( mode === 'broken' ) { worker.onmessage({ data: { what: 'broken', error: 'test worker stop' } }); }
        if ( mode === 'worker-error' ) { worker.onerror({ message: 'test worker error' }); }
    }
    await fixture.writeStarted.promise;
    await new Promise(resolve => setImmediate(resolve));
    if ( differential === false && fixture.timer.scheduled ) {
        fixture.timer.fire();
        await new Promise(resolve => setImmediate(resolve));
    }
    assert.equal(completions.length, 0, `${mode}: raw write must precede native batch completion`);
    assert.equal(contents.get('cache/compiled/spa-0'), '1\nOLD');
    assert.ok(fixture.cacheRegistry['spa-0'].writeTime > 1,
        'Native metadata publication still precedes persistence for pending cache readers');
    let stopping;
    if ( mode === 'faster' ) {
        context.assets.updateStart({ auto: true, fetchDelay: 1 });
        fixture.timer.fire();
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(fixture.fetches.length, 0, 'Faster native timer cannot overtake differential writes');
        assert.equal(completions.length, 0);
    }
    if ( mode === 'stop' || mode === 'full-stop' || mode === 'restart' ) {
        stopping = context.assets.updateStop();
        if ( mode === 'restart' ) {
            context.assets.updateStart({ auto: false, fetchDelay: 1 });
        }
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(completions.length, 0, 'Stopping cannot announce a batch with raw writes in flight');
    }
    fixture.releaseWrite.resolve();
    if ( stopping ) { await stopping; }
    await fixture.finish();
    assert.equal(completions.length, mode === 'restart' ? 2 : 1, `${mode}: expected native completion count`);
    assert.equal(contents.get('cache/compiled/spa-0'), failWrite ? '1\nOLD' : '1\nNEW');
    assert.equal(fixture.resets.length, failWrite ? 0 : 1,
        `${mode}: batch profile refresh must see new compiled rules, not the old cache`);
    assert.deepEqual(fixture.versions, failWrite ? [] : [ keys.map(() => '1\nNEW').join('|') ],
        `${mode}: actual profile hash inputs must be the new compiled cache`);
    if ( failWrite ) {
        assert.equal(fixture.cacheRegistry['spa-0'].writeTime, 0, 'Rejected storage remains eligible for native retry');
        assert.equal(fixture.cacheRegistry['spa-0'].resourceTime, 1, 'Failed writes retain old resource metadata');
        assert.equal(completions[0].assetKeys.length, 0, 'Rejected writes are not successful updates');
    } else {
        assert.ok(events.indexOf('write-finish') < events.indexOf('batch-done'));
    }
    if ( mode === 'broken' || mode === 'worker-error' || mode === 'diff-reject' ) {
        assert.ok(fixture.fetches.length > 0, 'Differential failure retains the native full-download fallback');
    }
    const after = events.slice();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(events, after, `${mode}: no cache work remains after batch completion`);
}
console.log('Passed: native differential/full batches drain raw writes, failures, worker stops and stop/restart races');

{
    const fixture = updaterFixture({ failWrite: true });
    fixture.releaseWrite.resolve();
    assert.equal(await fixture.context.cacheStorage.set({ 'cache/derived': 'data' }), false);
    await fixture.functions.assetCacheWrite('compiled/derived', 'data');
    assert.equal(fixture.completions.length, 0, 'Derived best-effort writes do not become update batches');
    const releasePrimary = deferred();
    const primaryStarted = deferred();
    let finished = false;
    const write = cacheWriter(async () => {
        primaryStarted.resolve();
        await releasePrimary.promise;
    }, async () => { throw new Error('auxiliary storage failure'); });
    const pending = write({ 'cache/feed': 'new' }).then(result => {
        finished = true;
        return result;
    });
    await primaryStarted.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false, 'An auxiliary failure cannot finish before the primary write');
    releasePrimary.resolve();
    assert.equal(await pending, false);
    const fail = async () => { throw new Error('backend storage failure'); };
    assert.equal(await cacheWriter(fail, fail)({ 'cache/feed': 'new' }), false);
}
console.log('Passed: actual cache wrapper reports backend failures without changing derived best-effort writes');

{
    const fixture = updaterFixture({ failWrite: true });
    fixture.contents.set('cache/derived', 'NEW');
    fixture.contents.set('cache/compiled/derived', '1\nOLD');
    fixture.cacheRegistry.derived = { writeTime: 1, readTime: 1, resourceTime: 1 };
    fixture.cacheRegistry['compiled/derived'] = { writeTime: 1, readTime: 1, resourceTime: 1 };
    fixture.releaseWrite.resolve();
    await fixture.functions.assetCacheWrite('compiled/derived', '1\nNEW');
    fixture.context.io.fromCache = async key => (await fixture.functions.assetCacheRead(key)).content;
    fixture.context.io.get = key => fixture.functions.assetCacheRead(key);
    fixture.context.io.toCache = () => {};
    const result = await fixture.context.µb.getCompiledFilterList('derived');
    assert.equal(result.content, '1\nNEW', 'A failed optional cache must not return obsolete compiled rules');
}
console.log('Passed: failed derived cache writes fall back to compiling the saved source');

{
    const keys = [ 'spa-0', popupAdsAssetKey ];
    const fixture = updaterFixture({ keys });
    fixture.context.µb.quereeFilterLists.clear();
    fixture.context.engineReady = undefined;
    await initializeAdProfileAssets(fixture.context.µb, fixture.context.assets);
    const candidates = await fixture.functions.getUpdateCandidates();
    assert.deepEqual(Array.from(candidates).sort(), keys.slice().sort());
    for ( const key of keys ) {
        assert.equal(fixture.contents.get(`cache/${key}`), 'OLD', 'Enabled warm profile raw cache survives before first query');
        assert.equal(fixture.contents.get(`cache/compiled/${key}`), '1\nOLD');
    }
    assert.equal(fixture.resets.length, 0);
    assert.deepEqual(fixture.context.µb.selectedFilterLists, []);
}
console.log('Passed: native candidate sweep retains enabled warm profile caches before the first query');
