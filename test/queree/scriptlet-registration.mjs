import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const read = path => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const source = read('platform/firefox/vapi-scripting.js')
    .replace(/^import .*\n/gm, '').replace(/^export /gm, '');
const url = 'https://example.test/';
const navigation = (tabId, frameId = 0, frameURL = url) => ({
    tabId, frameId, parentFrameId: frameId === 0 ? -1 : 0, url: frameURL,
});
const tabs = [
    { id: 1, url }, { id: 2, url },
    { id: 3, url: 'https://discarded.test/', discarded: true },
    { id: 4, url: 'https://unloaded.test/', status: 'unloaded' },
];
function fixture(major, stores) {
    const inspections = new Set([ 1 ]);
    const injections = [];
    const registrations = [];
    const callbacks = {};
    const event = name => ({ addListener: fn => { callbacks[name] = fn; } });
    const engine = runInNewContext(source + '\n({ start, reset });', {
        URL, Promise,
        hostnameFromURI: value => new URL(value).hostname,
        self: { crypto },
        vAPI: { webextFlavor: { major } },
        browser: {
            tabs: {
                query: async () => tabs,
                executeScript: async (...args) => { injections.push(args); },
                onRemoved: event('removed'),
            },
            webNavigation: {
                onBeforeNavigate: event('before'), onCommitted: event('committed'),
                onCreatedNavigationTarget: event('created'),
            },
            contentScripts: { register(options) {
                const handle = { removed: false, unregister() { this.removed = true; } };
                let resolve, reject;
                const promise = new Promise((done, fail) => { resolve = done; reject = fail; });
                registrations.push({ options, handle, resolve: () => resolve(handle), reject });
                return promise;
            } },
        },
    });
    const compiled = [];
    const start = () => engine.start((value, options) => {
        compiled.push([value, options]);
        return { hostname: new URL(value).hostname, isolatedCode: 'isolated();',
            mainCode: 'main();', earlyBailoutCode: 'if (trusted) { return; }' };
    }, { isInspectionTab: id => inspections.has(id), ordinaryCookieStoreIds: () => stores });
    return { start, engine, injections, registrations, callbacks, compiled };
}

for ( const stores of [ null, undefined, [] ] ) {
    const { start, injections, registrations, callbacks, compiled } = fixture(140, stores);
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

for ( const major of [ 127, 140 ] ) {
    const stores = ['firefox-default', 'firefox-private'];
    const { start, engine, injections, registrations, callbacks } = fixture(major, stores);
    await start();
    const first = registrations.slice();
    assert.equal(first.length, major >= 128 ? 2 : 1);
    for ( const { options } of first ) {
        assert.equal(options.cookieStoreId, stores);
        assert.deepEqual(Array.from(options.matches), ['http://example.test/*', 'https://example.test/*']);
        assert.equal(options.allFrames, true);
        assert.equal(options.runAt, 'document_start');
        assert.match(options.js[0].code, /if \(trusted\) \{ return; \}/);
    }
    if ( major >= 128 ) {
        assert.equal(first[0].options.matchOriginAsFallback, true);
        assert.equal(first[1].options.world, 'MAIN');
    } else {
        assert.equal(first[0].options.matchAboutBlank, true);
    }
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

for ( const [major, rejected, siblingState] of [
    [140, 'ISOLATED', 'rejected'], [140, 'MAIN', 'resolved'],
    [140, 'ISOLATED', 'pending'], [127, 'ISOLATED'],
] ) {
    const stores = ['firefox-default'];
    const { start, injections, registrations, callbacks } = fixture(major, stores);
    await start();
    const first = registrations.slice();
    const failed = first.find(request => (request.options.world ?? 'ISOLATED') === rejected);
    const sibling = first.find(request => request !== failed);
    if ( siblingState === 'resolved' ) { sibling.resolve(); }
    failed.reject(new Error('Scoped registration failed'));
    await new Promise(resolve => setImmediate(resolve));
    if ( siblingState === 'resolved' ) {
        assert.ok(sibling.handle.removed, 'Retirement clears the registered sibling before retry');
    }
    callbacks.committed(navigation(1));
    assert.equal(injections.length, 0, 'Rejected registrations never inject into inspections');
    callbacks.committed(navigation(2));
    assert.equal(injections.length, 1, 'The next ordinary commit receives fallback code');
    const [[tabId, { code, frameId }]] = injections;
    assert.equal(tabId, 2);
    assert.equal(frameId, 0);
    assert.match(code, /isolated\(\);/);
    assert.match(code, /main\(\);/);
    assert.match(code, /if \(trusted\) \{ return; \}/);
    const replacements = registrations.slice(first.length);
    assert.equal(replacements.length, first.length, 'Ordinary navigation retries scoped registration');
    assert.ok(registrations.every(request => request.options.cookieStoreId === stores));
    for ( const request of replacements ) { request.resolve(); }
    if ( siblingState === 'pending' ) { sibling.resolve(); }
    if ( siblingState === 'rejected' ) { sibling.reject(new Error('Late scoped rejection')); }
    await new Promise(resolve => setImmediate(resolve));
    if ( siblingState === 'pending' || siblingState === 'resolved' ) {
        assert.ok(sibling.handle.removed, 'Retirement cleans up the sibling even if it resolved late');
    }
    callbacks.committed(navigation(2));
    assert.equal(injections.length, 1, 'Late outcomes cannot replace successful new registrations');
    assert.ok(replacements.every(({ handle }) => !handle.removed));
}

{
    const startup = read('src/js/start.js');
    const body = startup.slice(startup.indexOf('const initializeTabs ='), startup.indexOf('const onVersionReady ='));
    const manifest = JSON.parse(read('platform/firefox/manifest.json'));
    const scripts = [];
    const searchURL = 'https://www.google.com/search?q=test';
    const startupTabs = [...tabs, { id: 5, url: 'file:///example' },
        { id: 6, url: searchURL, incognito: true, cookieStoreId: 'firefox-private' },
        { id: 7, url }, { id: 8, url: searchURL }];
    const initialize = runInNewContext(body + '\ninitializeTabs;', {
        browser: { runtime: { getManifest: () => manifest } },
        isInspectionTab: id => id === 1,
        scriptletFilteringEngine: { start: async () => {} },
        µb: { tabContextManager: { commit() {} }, bindTabToPageStore() {} },
        vAPI: { tabs: {
            query: async ({ url: matches }) => {
                assert.equal(matches, '<all_urls>');
                return startupTabs;
            },
            executeScript: async (id, options) => {
                scripts.push([id, options]);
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
    for ( const id of [2, 6, 7, 8] ) {
        const files = scripts.filter(([tabId]) => tabId === id).map(([, options]) => options.file);
        assert.deepEqual(files, ['js/scriptlets/should-inject-contentscript.js',
            ...(id === 7 ? [] : ['/js/vapi.js', '/js/vapi-client.js', '/js/contentscript.js',
                '/js/queree/search-links.js', '/js/queree/search-results.js'])]);
    }
    assert.ok(scripts.every(([id]) => [2, 6, 7, 8].includes(id)), 'Skip inspection, unloaded, and non-web tabs');
}

console.log('Passed: Firefox scriptlet isolation, scoped registrations, reset races and startup reinjection');
