import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, runInContext, runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const source = read('platform/firefox/vapi-scripting.js')
    .replace(/^import .*\n/gm, '').replace(/^export /gm, '');
const url = 'https://example.test/';
const navigation = (tabId, frameId = 0, frameURL = url) => ({
    tabId, frameId, parentFrameId: frameId === 0 ? -1 : 0, url: frameURL,
});
const tabs = [
    { id: 1, url: 'https://inspection.test/' }, { id: 2, url },
    { id: 3, url: 'https://discarded.test/', discarded: true },
    { id: 4, url: 'https://unloaded.test/', status: 'unloaded' },
];
function fixture(stores, startupTabs = tabs, {
    query = async () => startupTabs,
    readMarker,
} = {}) {
    const inspections = new Set([ 1 ]);
    const injections = [];
    const registrations = [];
    const callbacks = {};
    const event = name => ({ addListener: fn => { callbacks[name] = fn; } });
    const engine = runInNewContext(source + '\n({ start, reset });', {
        URL, Promise, Date: { now: () => 1000 },
        hostnameFromURI: value => new URL(value).hostname,
        self: { crypto },
        vAPI: { webextFlavor: { major: 140 } },
        browser: {
            tabs: {
                query,
                executeScript: async (...args) => { injections.push(args); },
                onRemoved: event('removed'),
            },
            webNavigation: {
                onBeforeNavigate: event('before'), onCommitted: event('committed'),
                onCreatedNavigationTarget: event('created'),
            },
            contentScripts: { register(options) {
                const handle = { removed: false, unregister() { this.removed = true; } };
                const { promise, resolve } = Promise.withResolvers();
                registrations.push({ options, handle, resolve: () => resolve(handle) });
                return promise;
            } },
        },
    });
    const compiled = [];
    const start = guards => engine.start((value, options) => {
        compiled.push([value, options]);
        return { hostname: new URL(value).hostname, isolatedCode: 'isolated();',
            mainCode: 'main();', earlyBailoutCode: 'if (trusted) { return; }' };
    }, {
        isInspectionTab: id => inspections.has(id),
        ordinaryCookieStoreIds: () => stores,
        isOrdinaryCookieStore: id => stores?.includes(id) && id !== 'firefox-container-recovering',
        async isMarkedInspectionTab(id) {
            if ( readMarker ) { return readMarker(id); }
            await Promise.resolve();
            if ( id === 7 ) { throw new Error('Tab marker unavailable'); }
            if ( id === 8 ) { inspections.add(id); }
            if ( id === 12 ) { callbacks.committed(navigation(id)); }
            return id === 6;
        },
        ...guards,
    });
    return { start, engine, injections, registrations, callbacks, compiled };
}

{
    // Android Firefox has neither contextualIdentities nor sessions.
    globalThis.browser = {};
    const { isOrdinaryCookieStore, ordinaryCookieStoreIds } = await import('../../src/js/queree/inspection-context.js');
    const { isMarkedInspectionTab } = await import('../../src/js/queree/inspection-tab-recovery.js');
    const { start, injections, registrations } = fixture(null, [
        { id: 1, url, cookieStoreId: 'firefox-private' },
        { id: 2, url, cookieStoreId: 'firefox-default' },
        { id: 3, url, cookieStoreId: 'firefox-private' },
        { id: 4, url },
    ]);
    await start({ isOrdinaryCookieStore, ordinaryCookieStoreIds, isMarkedInspectionTab });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(injections.map(([id]) => id), [2], 'Only the ordinary Android tab gets startup filters');
    assert.equal(registrations.length, 0, 'Never register across all stores on Android');
    delete globalThis.browser;
}

for ( const stores of [ null, undefined, [] ] ) {
    const { start, injections, registrations, callbacks, compiled } = fixture(stores);
    await start();
    assert.deepEqual(compiled.map(([value]) => value), [url], 'Only eligible startup tabs compile');
    callbacks.created(navigation(1));
    callbacks.before(navigation(1));
    callbacks.committed(navigation(1));
    assert.equal(injections.length, 0, 'Inspection tabs cannot receive manual scriptlets');
    for ( const details of [navigation(2), navigation(2, 5, 'about:blank'), navigation(2)] ) {
        callbacks.before(details);
        callbacks.committed(details);
    }
    assert.equal(registrations.length, 0, 'Unscoped registration could affect inspection tabs');
    assert.deepEqual(injections.map(([id, options]) => [id, options.frameId]), [[2, 0], [2, 5], [2, 0]]);
    assert.match(injections[0][1].code, /if \(trusted\) \{ return; \}/);
}

{
    const stores = ['firefox-default', 'firefox-private'];
    const { start, engine, injections, registrations, callbacks } = fixture(stores);
    await start();
    const first = registrations.slice();
    assert.equal(first.length, 2);
    for ( const { options } of first ) {
        assert.equal(options.cookieStoreId, stores);
        assert.deepEqual(Array.from(options.matches), ['http://example.test/*', 'https://example.test/*']);
        assert.equal(options.allFrames, true);
        assert.equal(options.runAt, 'document_start');
        assert.match(options.js[0].code, /if \(trusted\) \{ return; \}/);
    }
    assert.equal(first[0].options.matchOriginAsFallback, true);
    assert.equal(first[1].options.world, 'MAIN');
    engine.reset();
    callbacks.committed(navigation(2));
    assert.equal(injections.length, 1, 'First navigation after reset receives the immediate fallback');
    const replacements = registrations.slice(first.length);
    for ( const request of replacements ) { request.resolve(); }
    for ( const request of first ) { request.resolve(); }
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(first.every(({ handle }) => handle.removed), 'Late registrations are unregistered after reset');
    assert.ok(replacements.every(({ handle }) => !handle.removed), 'Replacement registrations survive');
}

function documentWorlds(href = url, domLoading = 900, top = true, trusted = false) {
    const runs = [];
    const location = new URL(href);
    const document = {
        head: { appendChild() {} },
        createTextNode: text => text,
        createElement: tag => tag === 'div'
            ? { attachShadow: () => ({ append: script => main(script.text) }), remove() {} }
            : { appendChild(text) { this.text = text; } },
    };
    const worlds = ['main', 'isolated'].map(name => {
        const self = {};
        self.top = top ? self : {};
        const context = createContext({
            self, document, location, trusted, performance: { timing: { domLoading } },
            [name]: () => runs.push(name),
        });
        return { self, run: code => runInContext(code, context) };
    });
    const [{ self: page, run: main }, { self, run: isolated }] = worlds;
    self.wrappedJSObject = page;
    return { runs, main, isolated, globals: [page, self] };
}

{
    const stores = ['firefox-default', 'firefox-container-recovering', 'firefox-container-ordinary'];
    const startupTabs = [
        ...tabs.map(tab => ({ ...tab, cookieStoreId: 'firefox-default' })),
        { id: 5, url, cookieStoreId: 'firefox-container-ordinary' },
        ...[6, 7, 8].map(id => ({ id, url, cookieStoreId: 'firefox-default' })),
        { id: 9, url, cookieStoreId: 'firefox-container-recovering' },
        { id: 10, url, cookieStoreId: 'firefox-container-unknown' },
        { id: 11, url },
        { id: 12, url, cookieStoreId: 'firefox-default' },
    ];
    const pending = Promise.withResolvers();
    const { start, engine, injections, registrations, callbacks } = fixture(stores, startupTabs, {
        query: () => pending.promise,
    });
    const starting = start();
    callbacks.before?.(navigation(2, 0, 'https://canceled.test/')); // No commit: tab 2 is still open at url.
    pending.resolve(startupTabs);
    await starting;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(injections.map(([id, options]) => [id, options.frameId]), [[2, 0], [5, 0]],
        'Backfill both same-host tabs despite a canceled navigation; skip protected or replaced tabs');
    assert.equal(registrations.length, 2, 'Keep one normal registration per world for the hostname');
    const [, { code }] = injections[0];
    for ( const world of [documentWorlds('https://other.test/'), documentWorlds(url, 1050), documentWorlds(url, 0), documentWorlds(url, 900, false), documentWorlds(url, 900, true, true)] ) {
        world.isolated(code);
        assert.deepEqual(world.runs, [], 'Do not backfill a navigated, unverified, framed or trusted document');
    }
    const native = world => {
        world.isolated(registrations[0].options.js[0].code);
        world.main(registrations[1].options.js[0].code);
    };
    for ( const startupFirst of [true, false] ) {
        const world = documentWorlds();
        if ( startupFirst ) { world.isolated(code); }
        native(world);
        world.isolated(code);
        assert.deepEqual(world.runs, ['isolated', 'main'], 'Both worlds run once regardless of injection order');
        for ( const global of world.globals ) {
            const key = Object.getOwnPropertyNames(global).find(name => /:(main|isolated)$/.test(name));
            assert.deepEqual(Object.getOwnPropertyDescriptor(global, key), {
                value: startupFirst ? 'startup' : 'navigation',
                writable: true, enumerable: false, configurable: true,
            }, 'The startup marker is non-enumerable and removable');
        }
    }
    const ordinary = documentWorlds(url, 1050);
    native(ordinary);
    native(ordinary);
    assert.deepEqual(ordinary.runs, ['isolated', 'main', 'isolated', 'main'],
        'The ordinary path still permits repeat injection');
    const restored = documentWorlds();
    restored.isolated(code);
    engine.reset();
    callbacks.committed(navigation(2));
    restored.isolated(injections.at(-1)[1].code);
    assert.deepEqual(restored.runs, ['isolated', 'main', 'isolated', 'main'],
        'The startup guard does not suppress a fresh entry after reset');
}

{
    const pending = Promise.withResolvers();
    const tab = { id: 2, url, cookieStoreId: 'firefox-default' };
    const { start, engine, injections, callbacks } = fixture(['firefox-default'], [tab], {
        readMarker: () => pending.promise,
    });
    await start();
    engine.reset();
    callbacks.committed(navigation(90)); // Rebuild the same hostname without touching tab 2.
    pending.resolve(false);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(injections.map(([id]) => id), [90], 'Reset invalidates a pending startup payload');
}

{
    const startup = read('src/js/start.js');
    const existing = { document: { readyState: 'complete' } };
    assert.equal(runInNewContext(read('src/js/scriptlets/should-inject-contentscript.js'), existing), true);
    assert.equal(existing.quereeStartup, true, 'A loaded page can predate any Q pagination metadata');
    const body = startup.slice(startup.indexOf('const initializeTabs ='), startup.indexOf('const onVersionReady ='));
    const manifest = JSON.parse(read('platform/firefox/manifest.json'));
    const scripts = [];
    const searchURL = 'https://www.google.com/search?q=test';
    const startupTabs = [...tabs, { id: 5, url: 'file:///example' },
        { id: 6, url: searchURL, incognito: true, cookieStoreId: 'firefox-private' },
        { id: 7, url }, { id: 8, url: searchURL }, { id: 9, url }];
    const inspections = new Set([1]);
    const initialize = runInNewContext(body + '\ninitializeTabs;', {
        browser: { runtime: { getManifest: () => manifest } },
        isInspectionTab: id => inspections.has(id),
        scriptletFilteringEngine: { start: async () => {} },
        µb: { tabContextManager: { commit() {} }, bindTabToPageStore() {} },
        vAPI: { tabs: {
            query: async ({ url: matches }) => {
                assert.equal(matches, '<all_urls>');
                return startupTabs;
            },
            executeScript: async (id, options) => {
                scripts.push([id, options]);
                if ( id === 9 ) { inspections.add(id); } // Adopted during the startup probe.
                if ( id === 6 && options.file.startsWith('/js/queree/') ) {
                    await runInNewContext(read(options.file.slice(1).replace(/^js\//, 'src/js/')), {
                        vAPI: {},
                        browser: { extension: { inIncognitoContext: true } },
                        get location() { assert.fail('The private guard must run before any URL checks'); },
                        get document() { assert.fail('Private search must not change the page'); },
                    });
                }
                return [id !== 7];
            },
        } },
    });
    await initialize();
    await new Promise(resolve => setImmediate(resolve));
    for ( const id of [2, 6, 7, 8, 9] ) {
        const files = scripts.filter(([tabId]) => tabId === id).map(([, options]) => options.file);
        assert.deepEqual(files, ['js/scriptlets/should-inject-contentscript.js',
            ...(id === 7 || id === 9 ? [] : ['/js/vapi.js', '/js/vapi-client.js', '/js/contentscript.js',
                '/js/queree/search-links.js', '/js/queree/search-results.js'])]);
    }
    assert.ok(scripts.every(([id]) => [2, 6, 7, 8, 9].includes(id)), 'Skip inspection, unloaded, and non-web tabs');
}

console.log('Passed: Firefox scriptlet isolation, scoped registrations, reset races and startup reinjection');
