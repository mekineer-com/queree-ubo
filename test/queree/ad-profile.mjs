import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { domainToASCII } from 'node:url';
import { runInNewContext } from 'node:vm';
import {
    eligibilityExceptions,
    popupAdsAsset,
    popupAdsAssetKey,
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
    requiredLists, eligibilityExceptions, popupAdsAssetKey, popupAdsAsset,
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
        readyToFilter: true,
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
const loading = loadEngine();
await registrationStarted.promise;
assert.deepEqual(startupEvents, [ 'register' ]);
assert.equal(startup.µb.quereeFilterLists.size, 0);
registration.resolve();
await availabilityStarted.promise;
assert.deepEqual(startupEvents, [ 'register', 'native-init' ]);
assert.equal(startup.µb.quereeFilterLists.size, 0, 'Membership waits for native initialization');
availability.resolve();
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
