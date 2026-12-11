/*******************************************************************************

    uBlock Origin - a comprehensive, efficient content blocker
    Copyright (C) 2026-present Raymond Hill

    This program is free software: you can redistribute it and/or modify
    it under the terms of the GNU General Public License as published by
    the Free Software Foundation, either version 3 of the License, or
    (at your option) any later version.

    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    GNU General Public License for more details.

    You should have received a copy of the GNU General Public License
    along with this program.  If not, see {http://www.gnu.org/licenses/}.

    Home: https://github.com/gorhill/uBlock
*/

/* global browser */

import { hostnameFromURI } from './uri-utils.js';

/******************************************************************************/

function uBO_legacyIsolatedWorldWrapper(details) {

    (function earlyBailoutCode(){})();

    (function isolatedCode(){})();

    // Use a page world sentinel to verify that execution was successful
    if ( details.mainCode ) {
        const doc = document;
        const { sentinel } = details;
        const container = doc.createElement('div');
        const shadowRoot = container.attachShadow({ mode: 'closed' });
        try {
            (doc.head || doc.documentElement).appendChild(container);
        } catch {
            return 0;
        }
        try {
            const code = [
                `self['${sentinel}'] = true;`,
                details.mainCode,
            ].join('\n');
            const script = doc.createElement('script');
            script.appendChild(doc.createTextNode(code));
            shadowRoot.append(script);
        } catch {
        }
        if ( self.wrappedJSObject[sentinel] ) {
            container.remove();
            delete self.wrappedJSObject[sentinel];
            return 0;
        }
        // https://github.com/uBlockOrigin/uBlock-issues/issues/235
        //   Fall back to blob injection if execution through direct
        //   injection failed
        let url;
        try {
            const blob = new self.Blob(
                [ details.mainCode ],
                { type: 'text/javascript; charset=utf-8' }
            );
            url = self.URL.createObjectURL(blob);
            const script = doc.createElement('script');
            script.async = false;
            script.src = url;
            shadowRoot.append(script);
        } catch {
        }
        container.remove();
        if ( url ) {
            self.URL.revokeObjectURL(url);
        }
    }
    return 0;
}

/******************************************************************************/

function uBO_assembleLegacyCode(details, atStartup = false) {
    const { earlyBailoutCode } = details;
    const isolatedCode = uBO_assembleCode('isolated', details.isolatedCode, details, '', atStartup);
    const mainCode = uBO_assembleCode('main', details.mainCode, details, '', atStartup);
    if ( Boolean(isolatedCode) === false ) {
        if ( Boolean(mainCode) === false ) { return; }
    }
    let wrapperCode = uBO_legacyIsolatedWorldWrapper.toString();
    if ( isolatedCode ) {
        const match = /\(function isolatedCode\(\)\{\}\)\(\);/.exec(wrapperCode);
        wrapperCode = wrapperCode.slice(0, match.index) +
            isolatedCode +
            wrapperCode.slice(match.index + match[0].length);
    }
    if ( earlyBailoutCode ) {
        const match = /\(function earlyBailoutCode\(\)\{\}\)\(\);/.exec(wrapperCode);
        wrapperCode = wrapperCode.slice(0, match.index) +
            earlyBailoutCode +
            wrapperCode.slice(match.index + match[0].length);
    }
    return `// ${details.hostname}\n(${wrapperCode})(${JSON.stringify({ sentinel, mainCode })});`;
}

/******************************************************************************/

function uBO_assembleCode(world, contentScriptCode, details, earlyBailoutCode = details.earlyBailoutCode, atStartup = false) {
    if ( Boolean(contentScriptCode) === false ) { return; }
    const code = [
        `// ${details.hostname}`,
        `(function uBO_${world}WorldWrapper() {`,
    ];
    if ( earlyBailoutCode ) {
        code.push(earlyBailoutCode);
    }
    if ( details.startupKey ) {
        // Only suppress overlaps with startup injection, never ordinary repeats.
        const slot = `self[${JSON.stringify(`${details.startupKey}:${world}`)}]`;
        code.push(
            'if ( self === self.top ) {',
            `    if ( ${atStartup ? slot : `${slot} === 'startup'`} ) { return; }`,
            `    ${slot} = '${atStartup ? 'startup' : 'navigation'}';`,
            '}'
        );
    }
    code.push(contentScriptCode);
    code.push('})();');
    return code.join('\n');
}

/******************************************************************************/

const CONTENTSCRIPT_DICT_MAX_LOW = 128;
const CONTENTSCRIPT_DICT_MAX_HIGH = CONTENTSCRIPT_DICT_MAX_LOW +
    (CONTENTSCRIPT_DICT_MAX_LOW >>> 3);
const sentinel = self.crypto.randomUUID();
const reIsHTTP = /^https?:\/\//;
const tabDict = new Map();
const contentScriptDict = new Map();
let getContentScripts;
let isInspectionTab;
let ordinaryCookieStoreIds;
let startup;

function topFrame(tabId) {
    return tabDict.get(tabId)?.frameDict.get(0);
}

function getEffectiveURL(tabId, frameId) {
    const tabData = tabDict.get(tabId);
    if ( tabData === undefined ) { return; }
    const { frameDict } = tabData;
    let frameData = frameDict.get(frameId);
    for (;;) {
        if ( Boolean(frameData) === false ) { return; }
        if ( reIsHTTP.test(frameData.url) ) { break; }
        frameId = frameData.parentId;
        if ( frameId === -1 ) { break; }
        frameData = frameDict.get(frameId);
    }
    return frameData.url;
}

function getTopOrigin(tabId) {
    try {
        const url = new URL(tabDict.get(tabId)?.frameDict.get(0)?.url);
        return url.origin;
    } catch {
    }
}

function prepareContentScript(url, tabId = -1, frameId = 0) {
    const hostname = hostnameFromURI(url);
    const entry = contentScriptDict.get(hostname) ??
        { t: Date.now(), hostname };
    if ( entry.manuallyInjectedCode !== undefined ) { return entry; }
    if ( hostname !== '' ) {
        const result = getContentScripts(url, frameId !== 0
            ? { topOrigin: getTopOrigin(tabId) }
            : undefined
        );
        if ( startup && (result.isolatedCode || result.mainCode) ) {
            result.startupKey = self.crypto.randomUUID();
            startup.code.set(entry, uBO_assembleLegacyCode(result, true));
        }
        entry.manuallyInjectedCode = uBO_assembleLegacyCode(result) ?? null;
        if ( vAPI.webextFlavor.major >= 128 ) {
            entry.isolatedCode = uBO_assembleCode('isolated', result.isolatedCode, result);
            entry.mainCode = uBO_assembleCode('main', result.mainCode, result);
        }
    } else {
        entry.manuallyInjectedCode = null;
    }
    contentScriptDict.set(hostname, entry);
    return entry;
}

function registerContentScript(entry) {
    if ( entry.registered ) { return; }
    const cookieStoreId = ordinaryCookieStoreIds();
    // Without an ordinary-store allowlist, inject only into the current tab.
    if ( !cookieStoreId?.length ) { return; }
    entry.registered = true;
    if ( Boolean(entry.manuallyInjectedCode) === false ) { return; }
    const { hostname } = entry;
    if ( vAPI.webextFlavor.major >= 128 ) {
        if ( entry.isolatedCode ) {
            entry.isolatedHandle = browser.contentScripts.register({
                cookieStoreId,
                allFrames: true,
                js: [ { code: entry.isolatedCode } ],
                matchOriginAsFallback: true,
                matches: [ `http://${hostname}/*`, `https://${hostname}/*` ],
                runAt: 'document_start',
            }).then(handle => {
                entry.isolatedHandle = handle;
            }).catch(( ) => {
                entry.isolatedHandle = null;
            });
            entry.isolatedCode = null;
        }
        if ( entry.mainCode ) {
            entry.mainHandle = browser.contentScripts.register({
                cookieStoreId,
                allFrames: true,
                js: [ { code: entry.mainCode } ],
                matchOriginAsFallback: true,
                matches: [ `http://${hostname}/*`, `https://${hostname}/*` ],
                runAt: 'document_start',
                world: 'MAIN',
            }).then(handle => {
                entry.mainHandle = handle;
            }).catch(( ) => {
                entry.mainHandle = null;
            });
            entry.mainCode = null;
        }
    } else if ( entry.manuallyInjectedCode ) {
        entry.isolatedHandle = browser.contentScripts.register({
            cookieStoreId,
            allFrames: true,
            js: [ { code: entry.manuallyInjectedCode } ],
            matchAboutBlank: true,
            matches: [ `http://${hostname}/*`, `https://${hostname}/*` ],
            runAt: 'document_start',
        }).then(handle => {
            entry.isolatedHandle = handle;
        }).catch(( ) => {
            entry.isolatedHandle = null;
        });
    }
    entry.manuallyInjectedCode = null;
}

function unregisterContentScript(hostname) {
    const entry = contentScriptDict.get(hostname);
    if ( entry === undefined ) { return; }
    contentScriptDict.delete(hostname);
    startup?.code.delete(entry);
    if ( entry.mainHandle ) {
        if ( entry.mainHandle instanceof Promise ) {
            entry.mainHandle.then(( ) => entry.mainHandle?.unregister());
        } else {
            entry.mainHandle.unregister();
        }
    }
    if ( entry.isolatedHandle ) {
        if ( entry.isolatedHandle instanceof Promise ) {
            entry.isolatedHandle.then(( ) => entry.isolatedHandle?.unregister());
        } else {
            entry.isolatedHandle.unregister();
        }
    }
}

function manuallyInject(tabId, frameId, code) {
    if ( Boolean(code) === false ) { return; }
    return browser.tabs.executeScript(tabId, {
        frameId,
        matchAboutBlank: true,
        runAt: 'document_start',
        code,
    }).catch(( ) => {
    });
}

async function injectStartupScript(id, entry, code, inspection, tab, startedAt) {
    const frame = topFrame(id);
    if ( frame === undefined ) { return; }
    tab ??= await browser.tabs.get(id).catch(( ) => undefined);
    if ( tab?.url !== frame.url || tab.discarded || tab.status === 'unloaded' ) { return; }
    const { cookieStoreId, url } = tab;
    if ( inspection.isOrdinaryCookieStore(cookieStoreId) !== true ) { return; }
    if ( await inspection.isMarkedInspectionTab(id).catch(( ) => true) ) { return; }
    if ( isInspectionTab(id) || inspection.isOrdinaryCookieStore(cookieStoreId) !== true ) { return; }
    if ( topFrame(id) !== frame || contentScriptDict.get(entry.hostname) !== entry ) { return; }
    // Firefox's MV2 executeScript targets a frame, not the document we enumerated.
    const wrapped = [
        '(function uBO_startupWrapper() {',
        `    if ( self !== self.top || location.href !== ${JSON.stringify(url)} ) { return; }`,
    ];
    if ( startedAt !== undefined ) {
        wrapped.push(
            '    const loadedAt = performance.timing?.domLoading;',
            `    if ( !(loadedAt > 0 && loadedAt < ${startedAt}) ) { return; }`
        );
    }
    void manuallyInject(id, 0, wrapped.concat(code, '})();').join('\n'));
    if ( startedAt === undefined ) { registerContentScript(entry); }
}

function rememberFrame(details) {
    const { tabId } = details;
    const tabData = tabDict.get(tabId) ?? { tabId };
    if ( tabData.frameDict === undefined ) {
        tabData.frameDict = new Map();
        tabDict.set(tabId, tabData);
    }
    const { frameDict } = tabData;
    let { frameId, url } = details;
    if ( frameId === 0 ) {
        frameDict.clear();
    }
    frameDict.set(frameId, { frameId, parentId: details.parentFrameId, url });
    // Every 64 frames, we rebuild to ensure no unbound growth as there is no
    // API listener for removed frames
    // TODO: spin off frames management to be reused across all of uBO
    if ( (frameDict.size & 0b111111) !== 0 ) { return; }
    const key = self.crypto.randomUUID();
    tabData.gettingFrames = key;
    browser.webNavigation.getAllFrames({ tabId }).then(frames => {
        if ( tabData.gettingFrames !== key ) { return; }
        if ( tabDict.has(tabId) === false ) { return; }
        frameDict.clear();
        for ( const { frameId, parentFrameId, url } of frames ) {
            frameDict.set(frameId, { frameId, parentId: parentFrameId, url });
        }
    });
}

function onCreatedNavigationTarget(details) {
    onBeforeNavigate({
        tabId: details.tabId,
        frameId: 0,
        parentFrameId: -1,
        url: details.url,
    });
}

function onBeforeNavigate(details) {
    const { tabId, frameId } = details;
    if ( tabId < 0 || isInspectionTab(tabId) ) { return; }
    rememberFrame(details);
    if ( startup && frameId !== 0 ) { return; }
    let { url } = details;
    if ( frameId !== 0 && reIsHTTP.test(url) === false ) {
        url = getEffectiveURL(tabId, frameId);
        if ( url === undefined ) { return; }
    }
    if ( reIsHTTP.test(url) === false ) { return; }
    prepareContentScript(url, tabId, frameId);
}

function onCommitted(details) {
    const { tabId, frameId } = details;
    if ( tabId < 0 || isInspectionTab(tabId) ) { return; }
    rememberFrame(details);
    if ( startup && frameId !== 0 ) { return; }
    let { url } = details;
    if ( frameId !== 0 && reIsHTTP.test(url) === false ) {
        url = getEffectiveURL(tabId, frameId);
        if ( url === undefined ) { return; }
    }
    if ( reIsHTTP.test(url) === false ) { return; }
    const hostname = hostnameFromURI(url);
    if ( hostname === '' ) { return; }
    const entry = contentScriptDict.get(hostname) ??
        prepareContentScript(url, tabId, frameId);
    if ( startup ) {
        const code = startup.code.get(entry);
        if ( code ) { void injectStartupScript(tabId, entry, code, startup.inspection); }
    } else if ( entry.registered !== true ) {
        manuallyInject(tabId, frameId, entry.manuallyInjectedCode);
        registerContentScript(entry);
    }
    entry.t = Date.now();
    if ( contentScriptDict.size <= CONTENTSCRIPT_DICT_MAX_HIGH ) { return; }
    const sortedKeys = Array.from(contentScriptDict.keys()).toSorted((a, b) =>
        contentScriptDict.get(a).t - contentScriptDict.get(b).t
    ).slice(0, -CONTENTSCRIPT_DICT_MAX_LOW);
    for ( const key of sortedKeys ) {
        unregisterContentScript(key);
    }
}

function onTabRemoved(tabId) {
    tabDict.delete(tabId);
}

/******************************************************************************/

export async function start(fn, inspection) {
    const initialized = Boolean(getContentScripts);
    getContentScripts = fn;
    if ( initialized ) { return; }
    ({ isInspectionTab, ordinaryCookieStoreIds } = inspection);
    const startedAt = Date.now();
    startup = { code: new Map(), inspection };
    browser.webNavigation.onCreatedNavigationTarget.addListener(onCreatedNavigationTarget);
    browser.webNavigation.onBeforeNavigate.addListener(onBeforeNavigate);
    browser.webNavigation.onCommitted.addListener(onCommitted);
    browser.tabs.onRemoved.addListener(onTabRemoved);
    try {
        const tabs = await browser.tabs.query({ url: [ 'http://*/*', 'https://*/*' ] });
        for ( const tab of tabs ) {
            if ( isInspectionTab(tab.id) || topFrame(tab.id) ) { continue; }
            if ( tab.discarded || tab.status === 'unloaded' ) { continue; }
            rememberFrame({ tabId: tab.id, frameId: 0, parentFrameId: -1, url: tab.url });
            const entry = prepareContentScript(tab.url);
            const code = startup.code.get(entry);
            if ( code ) { void injectStartupScript(tab.id, entry, code, inspection, tab, startedAt); }
            registerContentScript(entry);
        }
    } finally {
        startup = undefined;
    }
}

export function reset() {
    for ( const hostname of contentScriptDict.keys() ) {
        unregisterContentScript(hostname);
    }
}
