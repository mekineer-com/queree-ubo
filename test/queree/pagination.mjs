import { Buffer } from 'node:buffer';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers';
import test from 'node:test';
import vm from 'node:vm';
import layouts from '../../src/js/queree/search-layouts-v1.json' with { type: 'json' };

const source = readFileSync(new URL('../../src/js/queree/search-results.js', import.meta.url), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
function helper(name) {
    const match = source.match(new RegExp(`^    (?:async )?function ${name}\\([\\s\\S]*?^    }`, 'm'));
    assert.ok(match, `Missing source helper: ${name}`);
    return match[0];
}

// A small DOM double for the adapter shapes, not a remote-HTML parser.
function element(tag, text = '') {
    let textNode = { textContent: text };
    return {
        tagName: tag.toUpperCase(), children: [], style: {}, dataset: {}, attributeValues: {},
        checkVisibility({ opacityProperty } = {}) {
            for ( let node = this; node; node = node.parentElement ) {
                if ( node.visible === false || (opacityProperty && node.style.opacity === '0') ) { return false; }
            }
            return true;
        },
        get sheet() { return tag === 'style' ? { cssRules: [ { cssText: text } ] } : undefined; },
        get attributes() { return Object.entries(this.attributeValues).map(([name, value]) => ({ name, value })); },
        get isConnected() { return this.closest('body') !== null; },
        get classList() {
            return {
                add: name => this.classList.toggle(name, true),
                toggle: (name, force) => {
                    const classes = new Set((this.className || '').split(' ').filter(Boolean));
                    if ( force ) { classes.add(name); } else { classes.delete(name); }
                    this.className = [...classes].join(' ');
                },
            };
        },
        get textContent() { return text + this.children.map(node => node.textContent).join(''); },
        set textContent(value) { text = value; textNode = { textContent: value }; this.children = []; },
        get firstChild() { return text ? textNode : this.children[0] || null; },
        get lastElementChild() { return this.children.at(-1) || null; },
        setAttribute(name, value) { this.attributeValues[name] = value; this[name] = value; },
        getAttribute(name) { return this.attributeValues[name] ?? this[name] ?? null; },
        hasAttribute(name) { return this.getAttribute(name) !== null; },
        removeAttribute(name) { delete this.attributeValues[name]; delete this[name]; },
        matches(selector) {
            if ( selector === '*' ) { return true; }
            const role = selector.match(/^\[role="([^"]+)"\]$/);
            if ( role !== null ) { return this.getAttribute('role') === role[1]; }
            if ( selector === '#b_results > li.b_algo h2' ) {
                return tag === 'h2' && this.closest('li.b_algo') !== null;
            }
            if ( selector === '#b_results > li.b_algo' ) { selector = 'li.b_algo'; }
            if ( selector === '#mixed-main > .snippet[data-type="web"] .search-snippet-title' ) {
                return this.matches('.search-snippet-title') &&
                    this.closest('.snippet[data-type="web"]')?.parentElement?.id === 'mixed-main';
            }
            if ( selector === '.snippet[data-type="web"]' ) {
                return this.matches('.snippet') && this.getAttribute('data-type') === 'web';
            }
            if ( selector === '.generic-snippet .content' ) {
                return this.matches('.content') && this.closest('.generic-snippet') !== null;
            }
            if ( selector === ':is(.news-card, .newscard)' ) {
                return this.matches('.news-card') || this.matches('.newscard');
            }
            if ( selector === '.news-card a.title' || selector === '.newscard a.title' ) {
                return this.matches('a.title') && this.closest(selector.split(' ')[0]) !== null;
            }
            if ( selector === '.newscard > a.cardHitLink' ) {
                return this.matches('a.cardHitLink') && this.parentElement?.matches('.newscard');
            }
            if ( selector === '.b_caption p' ) {
                return tag === 'p' && this.closest('.b_caption') !== null;
            }
            const match = selector.match(/^([a-z0-9]+)?(?:#([\w-]+))?(?:\.([\w-]+))?(\[href\])?$/i);
            return match !== null && (match[1] === undefined || match[1] === tag) &&
                (match[2] === undefined || match[2] === this.id) &&
                (match[3] === undefined || (this.className || '').split(' ').includes(match[3])) &&
                (match[4] === undefined || typeof this.href === 'string');
        },
        closest(selector) {
            const selectors = selector.startsWith(':is(') ? [ selector ] : selector.split(',');
            return selectors.some(part => this.matches(part.trim())) ? this : this.parentElement?.closest(selector) || null;
        },
        querySelectorAll(selector) {
            return this.children.flatMap(node => [
                ...(selector.split(',').some(part => node.matches(part.trim())) ? [ node ] : []),
                ...node.querySelectorAll(selector),
            ]);
        },
        querySelector(selector) {
            if ( selector === ':scope > .b_pag' ) {
                return this.children.find(node => node.matches('.b_pag')) || null;
            }
            return this.querySelectorAll(selector)[0] || null;
        },
        append(...nodes) { for ( const node of nodes ) { this.insertBefore(node, null); } },
        after(node) {
            const siblings = this.parentElement.children;
            this.parentElement.insertBefore(node, siblings[siblings.indexOf(this) + 1] || null);
        },
        replaceWith(node) {
            this.parentElement.insertBefore(node, this);
            this.remove();
        },
        insertBefore(node, before) {
            node.remove();
            node.parentElement = this;
            this.children.splice(before === null ? this.children.length : this.children.indexOf(before), 0, node);
        },
        remove() {
            if ( !this.parentElement ) { return; }
            const siblings = this.parentElement.children;
            siblings.splice(siblings.indexOf(this), 1);
            this.parentElement = null;
        },
        cloneNode(deep) {
            const clone = Object.assign(element(tag, text), { className: this.className, href: this.href });
            for ( const [ name, value ] of Object.entries(this.attributeValues) ) { clone.setAttribute(name, value); }
            if ( deep ) { clone.append(...this.children.map(node => node.cloneNode(true))); }
            return clone;
        },
        addEventListener(type, callback) { this[type] = callback; },
    };
}

function fixture(engine = 'Google', previous, layoutSet = layouts) {
    const news = engine === 'Bing News';
    const bing = engine.startsWith('Bing');
    const brave = engine === 'Brave';
    const origin = engine === 'Ecosia' ? 'https://www.ecosia.org' :
        brave ? 'https://search.brave.com' : `https://www.${bing ? 'bing' : 'google'}.com`;
    const location = new URL(previous?.state.location.href || `${origin}/${news ? 'news/' : ''}search?q=pond`);
    const body = previous?.body || element('body');
    const panelRoot = previous?.panelRoot || element('div');
    panelRoot.id = news ? 'contentid' : bing ? 'b_content' : 'search';
    const root = previous?.root || element(bing && !news ? 'ol' : 'div');
    root.id = news ? 'algocore' : bing ? 'b_results' : brave ? 'mixed-main' : 'rso';
    if ( previous === undefined ) { body.append(panelRoot); panelRoot.append(root); }
    const timers = new Map();
    const frames = [];
    const imports = [];
    let timerId = 0;
    let now = 0;
    const panel = element('aside');
    const actions = element('div');
    actions.className = 'queree-actions';
    panel.append(actions);
    const state = {
        layouts: layoutSet,
        URL, TextDecoder, Uint8Array, atob, location, Date: { now: () => now },
        enabled: true, running: false, generation: 1, simultaneousInspections: 6, processed: new WeakMap(),
        settingsRevision: -1, sourceControls: undefined,
        activeBatches: new Set(), activeItems: new Map(),
        paginationTarget: 8, paginationAuto: true, paginationComplete: false, paginationLoading: false,
        paginationRetry: false, pageInHistory: false,
        paginationNext: undefined, paginationCancel: undefined, paginationButton: undefined,
        paginationSource: undefined, restoreOnly: false, mobileInspection: { mobile: false },
        requireSingleDomain: false, lenientSingleDomain: false, excludeAdvertisingSignals: true, excludeCrossSiteTracking: true, excludeShoppingSignals: true,
        recorded: new Map(), relayTargets: new Map(), panel, window: { innerWidth: 1000, innerHeight: 800 },
        getComputedStyle: node => ({
            getPropertyValue(name) {
                for ( let ancestor = node; ancestor; ancestor = ancestor.parentElement ) {
                    if ( ancestor.style?.[name] !== undefined ) { return ancestor.style[name]; }
                }
                return '';
            },
        }),
        ensurePanel() { state.panel ??= panel; },
        setTimeout: callback => { timers.set(++timerId, callback); return timerId; },
        clearTimeout: id => timers.delete(id), scans: 0,
        scheduleScan() { state.scans += 1; },
        document: {
            URL: location.href, readyState: 'complete', hidden: false, body, documentElement: body,
            get baseURI() { return this.URL; },
            querySelectorAll: selector => body.querySelectorAll(selector),
            querySelector: selector => body.querySelector(selector),
            importNode(node, deep) {
                imports.push({ node, deep });
                return node.cloneNode(deep);
            },
            createElement(tag) {
                const node = element(tag);
                if ( tag === 'iframe' ) {
                    node.contentDocument = { URL: 'about:blank', readyState: 'complete', querySelector: () => null };
                    frames.push(node);
                }
                return node;
            },
        },
    };
    const names = [ 'searchEngineAdapter', 'resultAnchor', 'resultContent', 'resultURL', 'resultTitle', 'resultHost',
        'reasonApplies', 'hasMalware', 'canRestoreLink', 'excludedBySettings', 'hiddenBySettings', 'searchIdentity', 'nextResultURL', 'nextResultPage',
        'singleDomain', 'restorePagination', 'externallyHidden', 'resultCounts', 'needsInspection', 'needsCharacteristicMeasurement', 'isPartialBingPage', 'hasResultAnchor',
        'loadNativeResultPage', 'loadNextResultPage', 'appendResultPage', 'renderPagination', 'maybeLoadMore',
        'onResultClick', 'onPageShow', 'onPageHide', 'collect', 'emptySourceStatus', 'acceptVerifiedPage', 'handBackVerificationPage' ];
    const api = vm.runInNewContext(names.map(helper).join('\n') +
        '\nlet adapter = searchEngineAdapter(location.hostname, location.pathname);' +
        `\n;({ ${names.join(', ')}, get adapter() { return adapter; } })`, state);
    state.restoreOnly = api.restorePagination() === true;
    state.sourceSearchIdentity = api.searchIdentity(location.href, true);
    function result(url, title = 'Search title', description = 'Search description') {
        const row = element(bing && !news ? 'li' : 'div');
        row.className = news ? 'news-card' : bing ? 'b_algo' : brave ? 'snippet' : 'MjjYud';
        const heading = element(news ? 'a' : bing ? 'h2' : brave ? 'div' : 'h3', bing ? '' : title);
        if ( brave ) {
            row.setAttribute('data-type', 'web');
            heading.className = 'search-snippet-title';
        }
        const anchor = news ? heading : element('a', bing ? title : '');
        anchor.href = url;
        if ( news ) {
            anchor.className = 'title itemlink';
            anchor.append(element('h2', title));
            row.append(anchor);
        }
        else if ( bing ) { heading.append(anchor); row.append(heading); }
        else { anchor.append(heading); row.append(anchor); }
        const caption = element('div', brave || (bing && !news) ? '' : description);
        caption.className = news ? 'snippet' : bing ? 'b_caption' : brave ? 'generic-snippet' : 'VwiC3b';
        if ( bing && !news ) { caption.append(element('p', description)); }
        if ( brave ) { caption.append(Object.assign(element('div', description), { className: 'content' })); }
        row.append(caption);
        root.append(row);
        return { row, heading, anchor };
    }
    function next(href, wrapped = false) {
        const anchor = element('a');
        anchor.href = href;
        if ( bing ) { anchor.className = 'sb_pagN'; }
        else if ( wrapped ) { const span = element('span'); span.id = 'nn'; anchor.append(span); }
        else { anchor.id = 'pnnext'; }
        body.append(anchor);
        return anchor;
    }
    function tick(ms = 250) {
        now += ms;
        const callbacks = [ ...timers.values() ];
        timers.clear();
        for ( const callback of callbacks ) { callback(); }
    }
    return { state, api, root, panelRoot, body, frames, imports, timers, result, next, tick };
}

test('A new layout restores Next without changing an open page or accepting another search', () => {
    const updated = structuredClone(layouts);
    updated.google.nextSelector += ', a#mobile-next';
    updated.google.headingSelector += ', .news-title';
    const original = fixture();
    const fresh = fixture('Google', undefined, updated);
    for ( const f of [ original, fresh ] ) {
        f.next('/search?q=other&start=10').id = 'mobile-next';
        f.next('/search?q=pond&start=10').id = 'mobile-next';
    }
    assert.equal(original.api.nextResultPage(), null);
    assert.equal(fresh.api.nextResultPage(), 'https://www.google.com/search?q=pond&start=10');
    assert.match(fresh.api.adapter.titlePath('a[href]'), /\.news-title/);
    assert.doesNotMatch(original.api.adapter.titlePath('a[href]'), /\.news-title/);
});

test('Each search engine uses the supplied layout, including Bing News hiding rules', () => {
    const updated = structuredClone(layouts);
    for ( const [ engine, key ] of [
        [ 'Google', 'google' ], [ 'Bing', 'bing' ], [ 'Bing News', 'bingNews' ],
        [ 'Brave', 'brave' ], [ 'Ecosia', 'ecosia' ],
    ] ) {
        updated[key].descriptionSelector = '.new-description';
        if ( key === 'bingNews' ) {
            updated[key].headingSelector = 'a.news-link';
            updated[key].containerSelector = '.new-card, .old-card';
        } else {
            updated[key].nextSelector = 'a.next-page';
        }
        const { adapter } = fixture(engine, undefined, updated).api;
        assert.equal(adapter.descriptionSelector, '.new-description');
        assert.equal(adapter.nextSelector, 'a.next-page');
        if ( key !== 'bingNews' ) { continue; }
        assert.equal(adapter.headingSelector, 'a.news-link');
        const [ rule ] = adapter.exclusionSelectors([ adapter.titlePath('[href]') ]);
        assert.equal(rule, ':is(.new-card, .old-card):has(:is(a.news-link)[href])');
    }
});

function presentation(f) {
    Object.assign(f.state, f.api, {
        shuttingDown: false, status: undefined, summaryTimer: undefined,
        summaryHoldDuration: 2000, progressTimer: undefined, excludedVisible: false,
        selectorsForExcludedResult: anchor => [ anchor.href ],
        async addExclusionSelectors() {},
    });
    const names = [ 'exclusionLabel', 'unresolvedLabel', 'renderInspectionTabLink', 'openInspectionTab', 'apply',
        'refreshCharacteristic', 'onMessage', 'updateStatus', 'holdStatusSummary' ];
    const api = vm.runInNewContext(names.map(helper).join('\n') + `;({ ${names.join(', ')} })`, f.state);
    Object.assign(f.state, api);
    return api;
}

test("Brave's Next can use the displayed spelling correction, but cannot drop a search filter", () => {
    const f = fixture('Brave');
    f.state.location.search = '?q=twentyone&tf=pw';
    const base = f.state.location.href, next = 'https://search.brave.com/search?q=twenty+one&offset=1&spellcheck=0&tf=pw';
    assert.equal(f.api.nextResultURL(next, base), null);
    const correction = element('a');
    correction.href = '/search?q=twenty%20one&spellcheck=0&source=alteredQuery';
    f.state.document.querySelector = selector => selector.startsWith('#altered-query ') ? correction : null;
    assert.equal(f.api.nextResultURL(next, base), next);
    assert.equal(f.api.nextResultURL(next.replace('&tf=pw', ''), base), null);
    assert.equal(f.api.nextResultURL(next.replace('twenty+one', 'other'), base), null);
});

for ( const engine of [ 'Google', 'Bing' ] ) {
    test(`${engine}: credential-bearing direct and decoded result URLs are skipped`, () => {
        const f = fixture(engine);
        for ( const url of [ 'https://user@personal.example/', 'https://:pass@personal.example/',
            'https://user:pass@personal.example/' ] ) {
            f.result(url);
            f.result(engine === 'Google'
                ? `https://www.google.com/url?q=${encodeURIComponent(url)}`
                : `https://www.bing.com/ck/a?u=a1${Buffer.from(url).toString('base64url')}`);
        }
        f.result('https://personal.example/ordinary');
        assert.deepEqual(Array.from(f.api.collect(), item => item.url), [ 'https://personal.example/ordinary' ]);
    });
}

for ( const engine of [ 'Google', 'Bing' ] ) {
    test(`${engine}: next links preserve query, origin, path and increasing offset`, () => {
        const f = fixture(engine);
        const offset = f.api.adapter.offsetParameter;
        for ( const href of [
            `https://other.example/search?q=pond&${offset}=10`,
            `http://${f.state.location.host}/search?q=pond&${offset}=10`,
            `/sorry/?q=pond&${offset}=10`, `/search?q=other&${offset}=10`,
            `/search?q=pond&${offset}=0`, `/search?q=pond&${offset}=-10`,
            '/search?q=pond', `/search?q=pond&${offset}=NaN`,
            `/search?q=pond&${offset}=nope`, `/search?q=pond&${offset}=1.5`,
            'http://[', 'javascript:alert(1)',
        ] ) { f.next(href); }
        assert.equal(f.api.nextResultPage(), null, 'Invalid next links are skipped, not thrown or followed');
        const href = `/search?q=pond&${offset}=10&engineToken=keep`;
        f.next(href, true);
        assert.equal(f.api.nextResultPage(), new URL(href, f.state.location).href);
        assert.equal(f.api.nextResultPage(f.state.document,
            `${f.state.location.href}&${offset}=10`), null, 'A fetched page cannot point backwards or to itself');
    });

    test(`${engine}: keyboard-added query padding cannot stop paging when every result is excluded`, async () => {
        const f = fixture(engine);
        f.state.location.searchParams.set('q', ' short shorts ');
        const clean = new URL(f.state.location);
        clean.searchParams.set('q', 'short shorts');
        clean.searchParams.set(f.api.adapter.offsetParameter, '10');
        f.next(clean.href);
        f.result('https://shop.example/shorts');
        f.state.recorded.set('https://shop.example/shorts', {
            verdict: 'exclude', reasons: [ { kind: 'advertising' } ],
        });
        assert.equal(f.api.resultCounts().retained, 0);
        assert.equal(f.api.nextResultPage(), clean.href);
        const loading = f.api.maybeLoadMore();
        assert.equal(f.frames.length, 1, 'Follow the native next link despite zero retained results');
        assert.equal(f.frames[0].src, clean.href);
        f.state.paginationAuto = false;
        f.state.paginationCancel();
        await loading;
        const quoted = new URL(clean);
        quoted.searchParams.set('q', '"short shorts "');
        const different = new URL(quoted);
        different.searchParams.set('q', '"short shorts"');
        assert.notEqual(f.api.searchIdentity(quoted), f.api.searchIdentity(different),
            'Spaces inside quotes remain part of the query');
    });

    test(`${engine}: append discards duplicate directives, preserves routes and source order`, () => {
        const f = fixture(engine);
        const page = fixture(engine);
        const old = f.result('https://personal.example/article');
        page.result('https://personal.example/article#:~:text=duplicate');
        const first = page.result('https://personal.example/article#chapter:~:text=highlight', '<b>Plain title</b>');
        page.result('https://personal.example/article#chapter:~:text=another');
        page.result('https://personal.example/article#other');
        page.result('javascript:alert(1)');
        for ( const tag of [ 'script', 'style', 'link', 'base', 'meta', 'template', 'animate', 'set', 'audio', 'video' ] ) {
            const active = element(tag, tag === 'style' ? 'body { display:none }' : 'remoteCode()');
            active.setAttribute('autoplay', '');
            first.row.append(active);
        }
        for ( const href of [ 'javascript:alert(1)', 'java\nscript:alert(1)', 'data:text/html,active', 'https://[invalid' ] ) {
            const link = element('a', 'Extra link');
            link.setAttribute('href', href);
            first.row.append(link);
        }
        const ordinaryLink = element('a', 'Cached page');
        ordinaryLink.setAttribute('href', 'https://personal.example/cached');
        first.row.append(ordinaryLink);
        const relativeLink = element('a', 'Relative link');
        relativeLink.setAttribute('href', '/relative');
        relativeLink.setAttribute('ping', 'https://ping.example/');
        first.row.append(relativeLink);
        const svgLink = element('a');
        svgLink.setAttribute('xlink:href', 'javascript:alert(1)');
        first.row.append(svgLink);
        first.anchor.setAttribute('onclick', 'remoteCode()');
        first.row.setAttribute('jscontroller', 'remoteController');
        const widget = element('div', 'About this result');
        widget.setAttribute('role', 'button');
        first.row.append(widget);
        first.anchor.onclick = () => assert.fail('Remote event handler was copied');
        assert.equal(f.api.appendResultPage(page.state.document, page.state.location.href), 2);
        const items = Array.from(f.api.collect());
        assert.deepEqual(items.map(item => item.url), [
            'https://personal.example/article', 'https://personal.example/article#chapter',
            'https://personal.example/article#other',
        ]);
        assert.equal(items[0].anchor, old.anchor, 'Already loaded results survive appending');
        assert.equal(items[1].result_title, '<b>Plain title</b>');
        assert.equal(items[1].result_description, 'Search description');
        assert.equal(items[1].anchor.onclick, undefined);
        const copy = items[1].anchor.closest(f.api.adapter.containerSelector);
        assert.equal(copy.getAttribute('jscontroller'), null);
        assert.equal(copy.querySelector('[role="button"]'), null);
        assert.notEqual(copy, first.row, 'Copy the display without moving the rendered page');
        assert.equal(f.imports.length, 2);
        assert.equal(f.imports[0].node, first.row, 'Foreign results must be imported into this document, not cloned in their old realm');
        assert.equal(f.imports[0].deep, true);
        assert.equal(f.root.querySelectorAll('script').length, 0);
        assert.equal(copy.querySelectorAll('style, link, base, meta, template, animate, set, audio, video').length, 0);
        const links = copy.querySelectorAll('a');
        for ( const link of links.filter(node => node.textContent === 'Extra link') ) {
            assert.equal(link.getAttribute('href'), null, 'Active or malformed secondary links lose their targets');
        }
        assert.equal(links.find(node => node.textContent === 'Cached page').href, ordinaryLink.href);
        assert.equal(links.find(node => node.textContent === 'Relative link').href,
            new URL('/relative', page.state.document.baseURI).href);
        assert.equal(links.find(node => node.textContent === 'Relative link').getAttribute('ping'), null);
        assert.ok(links.every(node => node.getAttribute('xlink:href') === null));
        assert.ok(first.row.querySelector('style'), 'Sanitizing a clone must not alter the fetched document');
        assert.equal(f.api.appendResultPage(page.state.document), 0, 'Repeating a page adds nothing');
        f.state.recorded.set(items[0].url, { verdict: 'candidate' });
        f.state.recorded.set(items[1].url, { verdict: 'candidate' });
        f.result('https://personal.example/article#chapter:~:text=duplicate');
        assert.equal(f.api.resultCounts().retained, 2, 'Counting and collection use the same normalized keys');
    });
}

test('Mobile Bing News pairs the empty article link with its visible headline, not the source link', () => {
    const f = fixture('Bing News');
    const row = element('div');
    row.className = 'newscard vr';
    const link = element('a');
    link.className = 'cardHitLink itemlink';
    link.href = 'https://example.org/article';
    const caption = element('div');
    caption.className = 'caption';
    const source = element('a', 'Publisher');
    source.href = 'https://www.bing.com/news/search?q=publisher';
    const title = element('div', 'A cat naps');
    title.className = 'title';
    caption.append(source, title);
    row.append(link, caption);
    f.root.append(row);
    const items = f.api.collect();
    assert.equal(items.length, 1);
    assert.equal(items[0].url, link.href);
    assert.equal(items[0].result_title, 'A cat naps');
    assert.equal(items[0].heading, title, 'Attach inspection labels to the headline');
});

function nativeNewsFixture() {
    const f = fixture('Bing News');
    const configuration = element('span');
    configuration.id = 'infinite-scroll-config';
    f.body.append(configuration);
    const calls = [];
    const loader = { StartAjax(force) { assert.equal(this, loader); calls.push(force); } };
    f.state.window.wrappedJSObject = { ResponsiveNewsInfiniteScroll: loader };
    f.result('https://news.example/first');
    f.state.recorded.set('https://news.example/first', { verdict: 'candidate' });
    return { ...f, configuration, calls, loader };
}

test('Bing News exposes More for its native loader without inventing a Next URL', async () => {
    const f = nativeNewsFixture();
    assert.equal(f.api.nextResultPage(), null);
    f.api.renderPagination();
    assert.equal(f.state.paginationButton.textContent, 'More results');
    assert.equal(f.state.paginationButton.disabled, false);
    assert.equal(f.calls.length, 0);
    const pending = f.api.maybeLoadMore();
    assert.deepEqual(f.calls, [ true ], 'Force Bing to load without scrolling the reader');
    assert.equal(f.frames.length, 0);
    f.result('https://news.example/next');
    f.tick();
    await pending;
    assert.equal(f.state.scans, 1, 'Native cards use the existing inspection scan');
    assert.equal(f.imports.length, 0, 'Do not copy or rebuild cards Bing already inserted');
    assert.equal(f.api.collect().length, 2);
    assert.equal(f.timers.size, 0);
});

test('Mobile Bing scrolls a hidden native page past duplicates without resetting the visible loader', async () => {
    const f = nativeNewsFixture();
    delete f.state.window.wrappedJSObject.ResponsiveNewsInfiniteScroll;
    f.state.window.wrappedJSObject.MobileNewsVerticalInfiniteScrollVNext = {
        Init() { assert.fail('Never reset the visible mobile loader'); },
    };
    f.api.collect();
    const saved = f.state.recorded.get('https://news.example/first');
    const pending = f.api.maybeLoadMore();
    const frame = f.frames[0];
    assert.equal(frame.src, f.state.location.href, 'Let Bing supply its own page offsets and requests');
    const page = fixture('Bing News');
    page.result('https://news.example/first');
    page.body.scrollHeight = 5000;
    let scrolls = 0;
    frame.contentWindow = { scrollTo(x, y) { assert.deepEqual([ x, y ], [ 0, 5000 ]); scrolls++; } };
    showPage(f, page);
    f.tick();
    assert.equal(scrolls, 1, 'Duplicate results keep the hidden scroller going');
    assert.notEqual(frame.parentElement, null);
    page.result('https://news.example/new');
    f.tick();
    await pending;
    assert.equal(frame.parentElement, null);
    assert.equal(f.state.recorded.get('https://news.example/first'), saved);
    assert.deepEqual(Array.from(f.api.collect(), item => item.url), [ 'https://news.example/new' ],
        'Existing cards and checks are not submitted for inspection again');
    assert.equal(f.calls.length, 0);
});

test('An unlinked video subheading is not a second result', () => {
    const f = fixture();
    const card = f.result('https://video.example/watch', 'Bicycle tire', 'Change a tire');
    const extra = element('div', 'En este video');
    extra.setAttribute('role', 'heading');
    card.row.append(extra);
    const [ item ] = f.api.collect();
    assert.equal(item.result_description, 'Change a tire');
    const next = fixture();
    assert.equal(next.api.appendResultPage(f.state.document), 1);
    assert.equal(next.api.collect()[0].result_description, 'Change a tire');
});

test('Google grouped videos keep individual boundaries, descriptions and retained counts', () => {
    const f = fixture();
    const wrapper = element('div');
    wrapper.className = 'MjjYud';
    f.root.append(wrapper);
    const cards = [];
    for ( let i = 0; i < 3; i++ ) {
        const result = f.result(`https://video.example/${i}`, `Video ${i}`, `Description ${i}`);
        result.row.className = '';
        const card = element('div');
        wrapper.append(card);
        card.append(result.row);
        cards.push(card);
    }
    const items = f.api.collect();
    assert.equal(items.length, 3);
    assert.equal(wrapper.className, 'MjjYud', 'Do not mark the shared batch as an individual result');
    for ( let i = 0; i < items.length; i++ ) {
        assert.equal(items[i].result_description, `Description ${i}`);
        assert.equal(cards[i].matches('.queree-result'), true);
        assert.equal(cards[i].querySelectorAll('h3').length, 1);
        f.state.recorded.set(items[i].url, { verdict: i === 0 ? 'exclude' : 'candidate' });
    }
    assert.equal(f.api.resultCounts().retained, 2, 'One excluded video leaves its neighbors');
    const [ selector ] = f.api.adapter.exclusionSelectors([ 'a[href="https://video.example/0"] h3' ]);
    assert.equal(selector, ':is(.MjjYud, .queree-result):has(a[href="https://video.example/0"] h3):not(:has(:is(.MjjYud, .queree-result) a[href="https://video.example/0"] h3))');

    const next = fixture();
    assert.equal(next.api.appendResultPage(f.state.document), 3);
    assert.equal(next.api.collect().length, 3);
    assert.ok(next.root.children.every(row => row.querySelectorAll('h3').length === 1));
});

test('Google News role headings use the normal collection, exclusion and pagination paths', async () => {
    const page = fixture();
    const wrapper = element('div');
    wrapper.className = 'MjjYud';
    page.root.append(wrapper);
    for ( let i = 0; i < 2; i++ ) {
        const card = element('div');
        const anchor = element('a');
        anchor.href = `https://news.example/article-${i}`;
        const title = element('div', `Article ${i}`);
        title.setAttribute('role', 'heading');
        title.setAttribute('aria-level', '3');
        const description = element('div', `News description ${i}`);
        description.className = 'UqSP2b';
        anchor.append(title, description);
        card.append(anchor);
        wrapper.append(card);
    }
    const dialogTitle = element('div', 'Feedback');
    dialogTitle.setAttribute('role', 'heading');
    page.body.append(dialogTitle);
    const items = page.api.collect();
    assert.equal(items.length, 2, 'Ignore headings outside actual search-result links');
    assert.equal(wrapper.querySelectorAll('.queree-result').length, 2);
    for ( let i = 0; i < items.length; i++ ) {
        assert.equal(items[i].result_title, `Article ${i}`);
        assert.equal(items[i].result_description, `News description ${i}`);
    }
    assert.match(page.api.adapter.titlePath('a[href="https://news.example/article-0"]'), /\[role="heading"\]/);
    const f = fixture();
    f.state.location.searchParams.set('tbm', 'nws');
    page.state.document.URL = 'https://www.google.com/search?q=pond&tbm=nws&start=10';
    const loaded = f.api.loadNextResultPage(page.state.document.URL);
    finishPage(f, page);
    assert.equal(await loaded, page.state.document, 'A news-only page is recognized when it finishes loading');
    assert.equal(f.api.appendResultPage(page.state.document), 2);
    assert.equal(f.api.collect().length, 2);
    assert.equal(f.api.collect().length, 0, 'Do not inspect unchanged articles twice');
});

test('Copied results retain missing native styles without restyling the original page or duplicating CSS', () => {
    const f = fixture();
    const shared = element('style', '.native-title { color: blue; }');
    f.body.append(shared);
    const css = '.chapters { display:flex; width:max-content; } .chapter { flex:none; width:120px; }';
    for ( const suffix of [ 'first', 'second' ] ) {
        const page = fixture();
        page.body.append(element('style', shared.textContent));
        const protectedStyle = element('style');
        Object.defineProperty(protectedStyle, 'sheet', { value: {
            get cssRules() { throw new DOMException('Cross-origin stylesheet', 'SecurityError'); },
        } });
        page.body.append(protectedStyle);
        const result = page.result(`https://video.example/${suffix}`);
        const nativeStyle = element('style', css);
        result.row.append(nativeStyle);
        assert.equal(f.api.appendResultPage(page.state.document), 1);
        const copied = f.root.querySelector('.queree-appended-result');
        assert.equal(copied.querySelector('style'), null, 'Raw styles must not escape their result');
        assert.equal(result.row.querySelector('style'), nativeStyle, 'The source page stays intact');
    }
    const styles = f.root.querySelectorAll('style');
    assert.equal(styles.length, 1, 'Reuse card styles across additional pages; shared first-page CSS is not copied');
    assert.equal(styles[0].textContent, `:where(.queree-appended-result) {\n${css}\n}`);
    const duplicate = fixture();
    duplicate.result('https://video.example/first');
    duplicate.body.append(element('style', '.unused { color:red; }'));
    assert.equal(f.api.appendResultPage(duplicate.state.document), 0);
    assert.equal(f.root.querySelectorAll('style').length, 1, 'A duplicate-only page adds no styles');
});

for ( const engine of [ 'Google', 'Bing' ] ) {
    test(`${engine}: next links and rendered redirects preserve filters but tolerate tracking changes`, async () => {
        const filters = engine === 'Google'
            ? [ [ 'tbs', 'qdr:w' ], [ 'udm', '14' ], [ 'safe', 'active' ] ]
            : [ [ 'filters', 'ex1:ez5_1' ], [ 'scope', 'web' ], [ 'mkt', 'es-PE' ] ];
        for ( const [ name, value ] of filters ) {
            const f = fixture(engine);
            f.state.location.searchParams.set(name, value);
            const base = f.state.location.href;
            const next = new URL(base);
            next.searchParams.set(f.api.adapter.offsetParameter, '10');
            next.searchParams.set('tracking', 'new-next-token');
            const dropped = new URL(next);
            dropped.searchParams.delete(name);
            const changed = new URL(next);
            changed.searchParams.append(name, 'different');
            for ( const invalid of [ dropped, changed ] ) {
                assert.equal(f.api.nextResultURL(invalid.href, base), null, `Do not lose or change ${name}`);
                f.next(invalid.href);
            }
            f.next(next.href);
            assert.equal(f.api.nextResultPage(), next.href, 'Only the link preserving the selected filters is followed');
            const page = resultPage(f, 'filtered');
            const rejected = f.api.loadNextResultPage(next.href);
            finishPage(f, page, dropped.href);
            assert.equal(await rejected, undefined, `A rendered redirect cannot silently drop ${name}`);
            const accepted = f.api.loadNextResultPage(next.href);
            next.searchParams.set('tracking', 'redirect-token');
            const doc = finishPage(f, page, next.href);
            assert.equal(await accepted, doc, 'Tracking-token changes do not change search identity');
        }
    });
}

for ( const [ label, decision, settings, expected ] of [
    [ 'pending', undefined, {}, 0 ],
    [ 'accepted', { verdict: 'candidate' }, {}, 1 ],
    [ 'unresolved', { verdict: 'unresolved' }, {}, 0 ],
    [ 'excluded', { verdict: 'exclude', reasons: [ { kind: 'advertising' } ] }, {}, 0 ],
    [ 'finished advertising shown', { verdict: 'exclude', checks_complete: true, shopping_signals: false, reasons: [ { kind: 'advertising' } ] }, { excludeAdvertisingSignals: false }, 1 ],
    [ 'tracking hidden', { verdict: 'exclude', reasons: [ { kind: 'cross_site_tracking' } ] }, {}, 0 ],
    [ 'finished tracking shown', { verdict: 'exclude', checks_complete: true, shopping_signals: false, reasons: [ { kind: 'cross_site_tracking' } ] }, { excludeCrossSiteTracking: false }, 1 ],
    [ 'fresh incomplete tracking does not reach target', { verdict: 'exclude', reasons: [ { kind: 'cross_site_tracking' } ] }, { excludeCrossSiteTracking: false }, 0 ],
    [ 'cached tracking awaits remaining checks', { verdict: 'exclude', cached: true, reasons: [ { kind: 'cross_site_tracking' } ] }, { excludeCrossSiteTracking: false }, 0 ],
    [ 'waived tracking with ads still hidden', { verdict: 'exclude', reasons: [ { kind: 'cross_site_tracking' }, { kind: 'advertising' } ] }, { excludeCrossSiteTracking: false }, 0 ],
    [ 'waived ads with tracking still hidden', { verdict: 'exclude', reasons: [ { kind: 'advertising' }, { kind: 'cross_site_tracking' } ] }, { excludeAdvertisingSignals: false }, 0 ],
    [ 'personal overrides tracking', { verdict: 'exclude', reasons: [ { kind: 'cross_site_tracking' } ], personal_category: { enabled: true } }, {}, 1 ],
    [ 'personal hides waived tracking', { verdict: 'exclude', reasons: [ { kind: 'cross_site_tracking' } ], personal_category: { enabled: false } }, { excludeCrossSiteTracking: false }, 0 ],
    [ 'finished shopping shown', { verdict: 'exclude', checks_complete: true, shopping_signals: true, reasons: [ { kind: 'commercial_store' } ] }, { excludeShoppingSignals: false }, 1 ],
    [ 'waived ads with shopping still hidden', { verdict: 'exclude', shopping_signals: true, reasons: [ { kind: 'advertising' } ] }, { excludeAdvertisingSignals: false }, 0 ],
    [ 'waived ads with another exclusion', { verdict: 'exclude', reasons: [ { kind: 'advertising' }, { kind: 'scam' } ] }, { excludeAdvertisingSignals: false }, 0 ],
    [ 'listed affiliate publisher hidden', { verdict: 'exclude', reasons: [ { kind: 'affiliate_publisher' } ] }, {}, 0 ],
    [ 'listed publisher shown when ads off', { verdict: 'exclude', checks_complete: true, shopping_signals: false, reasons: [ { kind: 'affiliate_publisher' } ] }, { excludeAdvertisingSignals: false }, 1 ],
    [ 'listed affiliate link hidden', { verdict: 'exclude', reasons: [ { kind: 'affiliate_tracked_link' } ] }, {}, 0 ],
    [ 'listed link shown when ads off', { verdict: 'exclude', checks_complete: true, shopping_signals: false, reasons: [ { kind: 'affiliate_tracked_link' } ] }, { excludeAdvertisingSignals: false }, 1 ],
    [ 'listed link still hidden by tracking', { verdict: 'exclude', reasons: [ { kind: 'affiliate_tracked_link' }, { kind: 'cross_site_tracking' } ] }, { excludeAdvertisingSignals: false }, 0 ],
    [ 'listed publisher still hidden by tracking', { verdict: 'exclude', reasons: [ { kind: 'affiliate_publisher' }, { kind: 'cross_site_tracking' } ] }, { excludeAdvertisingSignals: false }, 0 ],
    [ 'shopping observation', { verdict: 'candidate', shopping_signals: true }, {}, 0 ],
    [ 'shopping shown', { verdict: 'candidate', shopping_signals: true }, { excludeShoppingSignals: false }, 1 ],
    [ 'single-domain mismatch', { verdict: 'candidate', single_domain: false }, { requireSingleDomain: true }, 0 ],
    [ 'single-domain unconfirmed', { verdict: 'candidate' }, { requireSingleDomain: true }, 0 ],
    [ 'single-domain match', { verdict: 'candidate', single_domain: true }, { requireSingleDomain: true }, 1 ],
    [ 'strict positive suffices in lenient mode', { verdict: 'candidate', single_domain: true }, { requireSingleDomain: true, lenientSingleDomain: true }, 1 ],
    [ 'lenient positive counts in lenient mode', { verdict: 'candidate', single_domain: false, single_domain_lenient: true }, { requireSingleDomain: true, lenientSingleDomain: true }, 1 ],
    [ 'lenient positive does not count in strict mode', { verdict: 'candidate', single_domain: false, single_domain_lenient: true }, { requireSingleDomain: true }, 0 ],
    [ 'cached strict negative awaits lenient measurement', { verdict: 'candidate', cached: true, single_domain: false }, { requireSingleDomain: true, lenientSingleDomain: true }, 0 ],
    [ 'personal hidden', { verdict: 'candidate', personal_category: { enabled: false } }, {}, 0 ],
    [ 'personal shown without inspection', { verdict: 'uninspected', personal_category: { enabled: true } }, { requireSingleDomain: true }, 1 ],
    [ 'uninspected Social ad hidden', { verdict: 'uninspected', reasons: [ { kind: 'search_advertising' } ] }, {}, 0 ],
    [ 'uninspected Social ad shown when ads allowed', { verdict: 'uninspected', reasons: [ { kind: 'search_advertising' } ] }, { excludeAdvertisingSignals: false }, 1 ],
    [ 'file shown without inspection', { verdict: 'uninspected', domain_only: true, shopping_signals: false }, { requireSingleDomain: true }, 1 ],
    [ 'shopping-domain file hidden', { verdict: 'uninspected', domain_only: true, shopping_signals: true }, { requireSingleDomain: true, excludeShoppingSignals: true }, 0 ],
    [ 'waived file exclusion is finished', { verdict: 'exclude', domain_only: true, shopping_signals: false, reasons: [ { kind: 'advertising' } ] }, { requireSingleDomain: true, excludeAdvertisingSignals: false }, 1 ],
    [ 'personal unresolved', { verdict: 'unresolved', personal_category: { enabled: true } }, {}, 0 ],
    [ 'personal overrides observed exclusion', { verdict: 'exclude', shopping_signals: true, personal_category: { enabled: true } }, { requireSingleDomain: true }, 1 ],
] ) {
    test(`Finished retained count: ${label}`, () => {
        const f = fixture();
        const url = 'https://personal.example/article';
        f.result(url);
        f.result(`${url}#:~:text=duplicate`);
        if ( decision !== undefined ) { f.state.recorded.set(url, decision); }
        // Cached observations for results no longer in the DOM do not count.
        f.state.recorded.set('https://personal.example/gone', { verdict: 'candidate' });
        Object.assign(f.state, settings, { excludedVisible: true });
        assert.equal(f.api.resultCounts().retained, expected);
        if ( label === 'cached tracking awaits remaining checks' || label === 'cached strict negative awaits lenient measurement' ) {
            assert.equal(f.api.resultCounts().pending, 1, 'Duplicate URLs count as one pending reinspection');
        }
        if ( label === 'fresh incomplete tracking does not reach target' ) {
            assert.equal(f.api.resultCounts().pending, 0, 'A timed-out fresh inspection stays incomplete, not pending forever');
        }
    });
}

function readyToPage(engine = 'Google') {
    const f = fixture(engine);
    f.result('https://personal.example/first');
    f.state.recorded.set('https://personal.example/first', { verdict: 'candidate' });
    f.next(`${f.state.location.pathname}?q=pond&${f.api.adapter.offsetParameter}=10`);
    return f;
}

function showPage(f, page, readyState = 'complete') {
    const frame = f.frames.at(-1);
    const doc = page.state.document;
    Object.assign(doc, { URL: frame.src, readyState });
    frame.contentDocument = doc;
    return doc;
}

function resultPage(f, path = 'second', hasNext = false) {
    const page = fixture(f.api.adapter.name);
    page.result(`https://personal.example/${path}`);
    if ( hasNext ) { page.next(`/search?q=pond&${f.api.adapter.offsetParameter}=20`); }
    return page;
}

function finishPage(f, page, redirect) {
    const doc = showPage(f, page);
    if ( redirect !== undefined ) { doc.URL = redirect; }
    f.tick();
    return doc;
}

test('Ecosia distinguishes ordinary 403s from challenges across reinjection', async () => {
    const url = 'https://www.ecosia.org/search?q=pond&p=1';
    for ( const mark of [ null, 'challenge' ] ) {
        const f = fixture('Ecosia');
        f.state.paginationNext = url;
        f.state.content = { XMLHttpRequest: class {
            status = 403;
            open() {}
            send() { this.onloadend(); }
            getResponseHeader(name) { return name === 'cf-mitigated' ? mark : null; }
        } };
        f.state.recorded.set('https://personal.example/first', { verdict: 'candidate' });
        await f.api.maybeLoadMore();
        const label = mark === 'challenge' ? 'Verify to continue' : 'Next page unavailable. Retry';
        assert.equal(f.state.paginationButton.textContent, label);

        const restored = fixture('Ecosia', f);
        restored.api.renderPagination();
        assert.equal(restored.state.paginationButton.textContent, label);
        assert.equal(restored.state.paginationButton.dataset.needed, String(mark === 'challenge'));
        assert.equal(restored.state.paginationNext, url);
        if ( mark === 'challenge' ) {
            let sent;
            restored.state.vAPI = { messaging: { send: async (_, request) => { sent = request; return false; } } };
            await restored.state.paginationButton.click({ isTrusted: true });
            assert.equal(sent.layouts, restored.state.layouts, 'Verification must use the original layouts');
            assert.equal(restored.state.paginationButton.textContent, 'Next page unavailable. Retry');
            assert.equal(restored.state.paginationButton.dataset.needed, 'false');
        }
    }
});

function verificationPage(source, offset, observe = () => {}) {
    const { offsetParameter, name } = source.api.adapter;
    const page = fixture(name);
    page.state.location.searchParams.set(offsetParameter, offset);
    const url = page.state.location.href;
    Object.assign(source.state, { paginationRetry: 'challenge', paginationNext: url });
    page.state.MutationObserver = class { constructor(fn) { observe(fn); } observe() {} disconnect() {} };
    page.state.vAPI = { shutdown: { add() {} }, messaging: { send: async (_, msg) =>
        source.api.acceptVerifiedPage({ ...msg, url }) } };
    return page;
}

test('Verification waits for the reader, then distinguishes unreadable and exhausted results', async () => {
    for ( const empty of [ false, true ] ) {
        const source = readyToPage('Bing');
        let changed;
        const page = verificationPage(source, '11', fn => { changed = fn; });
        source.state.paginationAuto = false;
        const captcha = Object.assign(element('form'), { id: 'captcha-form' });
        page.body.append(captcha);
        const done = page.api.handBackVerificationPage(page.state.location.href);
        await settle();
        assert.equal(page.timers.size, 0, 'Do not time the human verification');
        captcha.remove();
        page.state.document.title = empty ? 'There are no results for pond' : 'Search';
        changed();
        if ( !empty ) { page.tick(30000); }
        assert.equal(await done, empty);
        assert.equal(source.state.paginationButton.textContent, empty ? 'No more results' : 'Next page unavailable. Retry');
        assert.equal(source.api.resultCounts().retained, 1);
    }
});

test('A verified card keeps its link base and page-level style', async () => {
    const source = readyToPage();
    const page = verificationPage(source, '10');
    const baseURI = 'https://personal.example/articles/';
    Object.defineProperty(page.state.document, 'baseURI', { value: baseURI });
    const card = page.result('https://personal.example/articles/tree');
    card.anchor.setAttribute('href', 'tree');
    card.anchor.href = new URL('tree', baseURI).href;
    const css = '.chapters { display: flex; }';
    page.state.document.documentElement.outerHTML = `<html><head><style>${css}</style></head><body><div
        class="MjjYud"><a href="tree"><h3>Search title</h3></a></div></body></html>`;
    source.state.DOMParser = class { parseFromString(html) {
        assert.equal(html, page.state.document.documentElement.outerHTML);
        const parsed = fixture();
        const doc = parsed.state.document;
        doc.head = { prepend(base) { Object.defineProperty(doc, 'baseURI', { value: base.href }); } };
        parsed.body.append(element('style', css));
        const { anchor } = parsed.result('tree');
        anchor.setAttribute('href', 'tree');
        Object.defineProperty(anchor, 'href', { get: () => new URL('tree', doc.baseURI).href });
        return doc;
    } };
    assert.equal(await page.api.handBackVerificationPage(page.state.location.href), true);
    assert.equal(source.root.lastElementChild.textContent.includes(css), true);
    const copy = source.root.querySelector('.queree-appended-result');
    assert.equal(copy.querySelector('a').href, new URL('tree', baseURI).href);
});

function lifecycle(f) {
    Object.assign(f.state, {
        restoring: undefined,
        vAPI: { messaging: { send(channel, message) {
            assert.equal(channel, 'queree');
            assert.equal(message.what, 'takeRestoredInspectionDecisions');
            assert.equal(message.sourceURL, f.state.location.href);
            return Promise.resolve([]);
        } } },
        emptyTimer: undefined, scanTimer: undefined, summaryTimer: undefined,
        observer: undefined, style: undefined, toggle: undefined, mobileQ: undefined, mobileHelp: undefined,
        stopProgress() {}, changeStylesheets() {}, appliedStylesheets: new Set(),
        selectorReasons: new Map(), exclusionStylesheets: new Map(),
        shuttingDown: false, settingEnabled: true,
        MutationObserver: class { observe() {} disconnect() {} },
        scan() {}, isSearchPage: () => true, isGoogleImages: () => false,
    });
    const names = [ 'stop', 'start', 'syncSearchMode', 'onMessage' ];
    return vm.runInNewContext(names.map(helper).join('\n') + `;({ ${names.join(', ')} })`, f.state);
}

function searchInspection(f) {
    lifecycle(f);
    presentation(f);
    const requests = [];
    Object.assign(f.state, {
        batchSequence: 0, settingsGeneration: 0, rescan: false, emptyStored: false,
        progressCompleted: 0, progressTotal: 0, progressDots: 0,
        isGoogleImages: () => false, updateStatus() {}, holdStatusSummary() {},
        personalCategories: undefined, keepUnresolvedTabs: false, renderInspectionDebugMode() {},
        paginationAuto: false,
        async addExclusionSelectors(selectors, replace = false) {
            if ( replace ) { f.state.selectorReasons.clear(); }
            for ( const [ href, label ] of selectors ) { f.state.selectorReasons.set(href, label); }
        },
    });
    const send = f.state.vAPI.messaging.send;
    f.state.vAPI.messaging.send = (channel, request) => request.what === 'inspectResults'
        ? new Promise(resolve => requests.push({ request, resolve })) : send(channel, request);
    const names = [ 'scan', 'start', 'stop', 'syncSearchMode', 'requestSnapshot', 'refreshSettings', 'startProgress', 'updateProgress',
        'stopProgress', 'animateProgress', 'mergeDecision', 'rememberDecision' ];
    const api = vm.runInNewContext(names.map(helper).join('\n') + `;({ ${names.join(', ')} })`, f.state);
    Object.assign(f.state, api);
    function progress(batch, decision, batchId = batch.request.batchId) {
        f.state.onMessage({ what: 'quereeInspectionProgress', batchId, decision });
    }
    return { ...api, requests, progress };
}

test('Google sends only unambiguous publisher hostnames alongside complete titles', async () => {
    const f = fixture();
    const h = searchInspection(f);
    const add = (url, title, ...addresses) => {
        const card = f.result(url, title);
        for ( const address of addresses ) { card.anchor.append(element('cite', address)); }
        return card;
    };
    const first = add('https://www.google.com/goto?url=1', 'Pond  plants\n and care');
    first.anchor.append(element('span', 'https://Plants.Example.org \u203a pond'));
    const label = element('span', 'Matched by title');
    label.className = 'queree-matched-by-title';
    first.heading.append(label);
    add('https://plants.example.org/direct', 'Direct', 'Plants.Example.org');
    add('https://www.google.com/url?q=https%3A%2F%2Fplants.example.org%2Fdecoded', 'Decoded', 'plants.example.org');
    add('https://plants.example.org/ambiguous', 'Ambiguous', 'plants.example.org', 'other.example.org');
    add('https://plants.example.org/long', 'a'.repeat(513), 'plants.example.org');
    add('https://plants.example.org/ellipsis', 'An incomplete title\u2026', 'plants.example.org');
    const outside = add('https://plants.example.org/outside', 'Outside');
    outside.row.append(element('cite', 'plants.example.org'));
    const inside = add('https://plants.example.org/inside', 'Inside');
    inside.heading.append(element('span', 'https://plants.example.org'));
    const ambiguous = add('https://plants.example.org/ambiguous-mobile', 'Ambiguous mobile');
    ambiguous.anchor.append(element('span', 'https://plants.example.org'), element('span', 'https://other.example.org'));
    add('https://plants.example.org/not-an-address', 'Brand name').anchor.append(element('span', 'plants.example.org'));
    const scanning = h.scan();
    await settle();
    const [ batch ] = h.requests;
    assert.deepEqual(Array.from(batch.request.items, item => item.result_host), [
        'plants.example.org', 'plants.example.org', 'plants.example.org',
        undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    ]);
    assert.equal(batch.request.items[0].result_title, 'Pond  plants\n and care');
    assert.equal(batch.request.items[2].url, 'https://plants.example.org/decoded');
    assert.equal(Object.hasOwn(batch.request.items[3], 'result_host'), false);
    batch.resolve(batch.request.items.map(({ id }) => ({ id, verdict: 'candidate' })));
    await scanning;

    const bing = fixture('Bing');
    bing.result('https://plants.example.org/').anchor.append(element('cite', 'plants.example.org'));
    assert.equal(bing.api.collect()[0].result_host, undefined);
});

test('A title match on a later page cannot turn seven distinct results into eight', async () => {
    const f = fixture();
    const target = 'https://birds.example/guide';
    const tag = 'birds-guide';
    for ( let n = 0; n < 6; n++ ) {
        const url = 'https://other.example/' + n;
        f.result(url);
        f.state.recorded.set(url, { verdict: 'candidate' });
    }
    f.result(target, 'Birds');
    f.state.recorded.set(target, { verdict: 'candidate', title_tag: tag });
    for ( const id of [ 'first', 'second' ] ) {
        const page = fixture();
        const token = 'https://www.google.com/goto?url=' + id;
        page.result(token, 'Birds');
        f.state.recorded.set(token, { verdict: 'candidate', matched_by_title: true, title_tag: tag });
        assert.equal(f.api.appendResultPage(page.state.document), 1);
        await f.api.maybeLoadMore();
        assert.equal(f.api.resultCounts().retained, 7);
        assert.equal(f.state.paginationComplete, false);
    }
    f.state.recorded.set(target, { verdict: 'exclude', title_tag: tag });
    assert.equal(f.api.resultCounts().retained, 7, 'Two title matches count once without a visible original');
    f.state.recorded.set(target, { verdict: 'candidate', title_tag: tag });
    const second = 'https://birds.example/other';
    f.result(second, 'Birds');
    f.state.recorded.set(second, { verdict: 'candidate', title_tag: tag });
    await f.api.maybeLoadMore();
    assert.equal(f.api.resultCounts().retained, 8, 'Distinct verified URLs with the same title count separately');
    assert.equal(f.state.paginationComplete, true);
    assert.equal(f.root.children.length, 10, 'Counting does not remove any cards');
});

test('Google handoff progress and final replies share one resolved identity through redraws and paging', async () => {
    const f = fixture();
    const h = searchInspection(f);
    const relay = 'https://www.google.com/goto?url=one';
    const target = 'https://publisher.example/route?edition=weekly#/article';
    const card = f.result(relay);
    const duplicate = f.result(relay);
    f.api.collect(); // An unmodified duplicate may already have a processed entry.
    f.state.processed.delete(card.anchor);
    f.result(target);
    const scanning = h.scan();
    await settle();
    const [ batch ] = h.requests;
    const [ opaque, direct ] = batch.request.items;
    const pass = { id: opaque.id, verdict: 'candidate', url: `${target}/normalized`, publisher_url: target };
    h.progress(batch, pass, `${batch.request.batchId}-old`);
    assert.equal(card.anchor.href, relay, 'A different batch cannot install a link');
    h.progress(batch, { ...pass, verdict: 'uninspected' });
    assert.equal(card.anchor.href, relay, 'An uninspected result cannot install a link');
    h.progress(batch, { ...pass, publisher_url: undefined, verdict: 'unresolved' });
    h.progress(batch, { id: direct.id, verdict: 'candidate' });
    h.progress(batch, pass);
    assert.equal(card.anchor.href, target, 'Restore the first handoff, not the inspected URL');
    assert.deepEqual([...f.state.recorded.keys()], [ target ]);
    assert.equal(f.state.progressCompleted, 1);
    assert.equal(f.state.progressTotal, 1);
    assert.equal(f.api.resultCounts().retained, 1);
    card.row.remove();
    const redraw = f.result(relay);
    await h.scan();
    assert.equal(redraw.anchor.href, target);
    assert.equal(duplicate.anchor.href, target);

    const page = fixture();
    page.result(relay);
    page.result(target);
    page.result('https://somewhere.example/another');
    assert.equal(f.api.appendResultPage(page.state.document), 1);
    batch.resolve([ pass, { id: direct.id, verdict: 'candidate' } ]);
    await scanning;
    assert.deepEqual([...f.state.recorded.keys()], [ target ]);
    assert.equal(f.api.resultCounts().retained, 1);
    assert.equal(h.requests.length, 1);
});

for ( const [ path, singleDomain ] of [ [ '#visible', true ], [ '/filtered', false ] ] ) {
    test(`Brave verified handoff ${singleDomain ? 'rewrites through redraw' : 'waits for display filters'}`, async () => {
        const f = fixture('Brave');
        const h = searchInspection(f);
        const relay = `https://search.brave.com/go/v1${path}`;
        const target = 'https://publisher.example/route?edition=weekly#/article';
        const card = f.result(relay);
        f.state.requireSingleDomain = true;
        const scanning = h.scan();
        await settle();
        const [ batch ] = h.requests;
        const [ item ] = batch.request.items;
        assert.equal(item.url, relay);
        const pass = { id: item.id, verdict: 'candidate', single_domain: singleDomain,
            publisher_url: target, url: 'https://publisher.example/final' };
        h.progress(batch, pass);
        const link = singleDomain ? target : relay;
        assert.equal(card.anchor.href, link);
        batch.resolve([ pass ]);
        await scanning;
        assert.equal(card.anchor.href, link);
        assert.equal(f.api.resultCounts().retained, Number(singleDomain));
        card.row.remove();
        const redraw = f.result(relay);
        const rescanning = h.scan();
        await settle();
        assert.equal(h.requests.length, 1, 'A redraw must not inspect the relay again');
        await rescanning;
        assert.equal(redraw.anchor.href, link);
        if ( !singleDomain ) {
            f.state.onMessage({ what: 'quereeSettingsChanged', enabled: true, revision: 1, requireSingleDomain: false });
            await settle();
            assert.equal(redraw.anchor.href, target);
            assert.equal(f.api.resultCounts().retained, 1);
        }
        assert.equal(h.requests.length, 1);
    });
}

test('Brave waits for a missing Lenient measurement before replacing the link', async () => {
    for ( const outcome of [ 'failure', 'pass', 'stop' ] ) {
        const f = fixture('Brave');
        const h = searchInspection(f);
        const relay = 'https://search.brave.com/go/v1#strict';
        const target = 'https://publisher.example/story';
        const card = f.result(relay);
        f.state.requireSingleDomain = true;
        const first = h.scan();
        await settle();
        const [ batch ] = h.requests;
        batch.resolve([ { id: batch.request.items[0].id, verdict: 'candidate', cached: true,
            single_domain: false, publisher_url: target } ]);
        await first;
        assert.equal(card.anchor.href, relay);
        f.state.onMessage({ what: 'quereeSettingsChanged', enabled: true, revision: 1,
            requireSingleDomain: true, lenientSingleDomain: true, personalCategories: [] });
        const second = h.scan();
        await settle();
        const retry = h.requests[1];
        assert.equal(retry.request.items[0].url, target);
        assert.equal(card.anchor.href, relay, 'The publisher address is known but still being checked');
        if ( outcome === 'stop' ) {
            h.stop();
            f.api.collect();
            assert.equal(card.anchor.href, relay, 'Stop must not make a pending link eligible');
        }
        retry.resolve([ { id: retry.request.items[0].id, ...(outcome === 'pass'
            ? { verdict: 'candidate', single_domain_lenient: true } : failedDuplicate) } ]);
        await second;
        assert.equal(card.anchor.href, outcome === 'pass' ? target : relay);
        if ( outcome === 'failure' ) {
            assert.equal(f.state.recorded.get(target).verdict, 'unresolved');
            f.state.onMessage({ what: 'quereeSettingsChanged', enabled: true, revision: 2,
                requireSingleDomain: true, lenientSingleDomain: true, personalCategories: [ { name: 'Other' } ] });
            await settle();
            const restart = h.requests[2];
            const [ item ] = restart.request.items;
            assert.equal(item.url, relay, 'Restart drops the target of a plain unresolved recheck');
            restart.resolve([ { id: item.id, ...failedDuplicate } ]);
            await settle();
        }
    }
});

test('An explicit Brave failure pauses paging without counting skipped links as inspected', async () => {
    const f = fixture('Brave');
    const h = searchInspection(f);
    for ( const token of [ 'bad', 'skipped', 'slow' ] ) { f.result('https://search.brave.com/go/v1#' + token); }
    const scanning = h.scan();
    await settle();
    f.state.paginationAuto = true;
    const [ batch ] = h.requests;
    const decisions = batch.request.items.map(({ id }, index) => ({ id, verdict: 'unresolved',
        reasons: [ { kind: [ 'brave_expired', 'brave_skipped', 'navigation_failed' ][index], relay: 'Brave' } ] }));
    h.progress(batch, decisions[2]);
    assert.equal(f.state.paginationAuto, true);
    h.progress(batch, decisions[1]);
    assert.equal(f.state.paginationAuto, false);
    h.progress(batch, decisions[0]);
    assert.equal(f.state.progressCompleted, 2);
    assert.equal(f.state.progressTotal, 2);
    batch.resolve(decisions);
    await scanning;
    assert.equal(f.api.resultCounts().retained, 0);
    assert.equal(f.api.resultCounts().pending, 0);
});

test('Brave leaves unresolved and excluded relays alone and does not use a matching title', async () => {
    const f = fixture('Brave');
    const h = searchInspection(f);
    const direct = f.result('https://publisher.example/article');
    const unresolved = f.result('https://search.brave.com/go/v1#unresolved');
    const excluded = f.result('https://search.brave.com/go/v1/excluded', 'Excluded article');
    const cards = [ direct, unresolved, excluded ];
    const hrefs = cards.map(card => card.anchor.href);
    for ( const card of [ direct, unresolved ] ) {
        card.anchor.append(element('span', 'https://publisher.example'));
    }
    const scanning = h.scan();
    await settle();
    const [ batch ] = h.requests;
    assert.deepEqual(Array.from(batch.request.items, item => item.url), hrefs);
    const [ first, opaque, hidden ] = batch.request.items;
    assert.equal(opaque.result_title, first.result_title);
    assert.equal(opaque.result_host, 'publisher.example');
    batch.resolve([
        { id: first.id, verdict: 'candidate' },
        { id: opaque.id, verdict: 'unresolved' },
        { id: hidden.id, verdict: 'exclude', publisher_url: 'https://publisher.example/ads',
            reasons: [ { kind: 'advertising' } ] },
    ]);
    await scanning;
    assert.deepEqual(cards.map(card => card.anchor.href), hrefs);
    assert.ok(unresolved.heading.querySelector('.queree-unresolved'));
    assert.equal(unresolved.heading.querySelector('.queree-matched-by-title'), null);
    assert.equal(f.state.selectorReasons.get(excluded.anchor.href), 'Advertising');
    assert.equal(f.api.resultCounts().retained, 1);
});

for ( const order of [ 'handoff progress first', 'malware progress first', 'final reply only' ] ) {
    test(`Google duplicate malware exclusion wins with ${order}`, async () => {
        const f = fixture();
        const h = searchInspection(f);
        const relay = 'https://www.google.com/goto?url=duplicate';
        const target = 'https://publisher.example/article';
        const direct = f.result(target);
        const opaque = f.result(relay);
        if ( order === 'final reply only' ) { f.root.insertBefore(opaque.row, direct.row); }
        const scanning = h.scan();
        await settle();
        const [ batch ] = h.requests;
        const idFor = url => batch.request.items.find(item => item.url === url).id;
        const pass = { id: idFor(relay), verdict: 'candidate', publisher_url: target };
        const malware = { id: idFor(target), verdict: 'exclude', reasons: [ { kind: 'malware' } ] };
        const assertHidden = card => assert.ok(f.state.selectorReasons.has(card.anchor.href), card.anchor.href);
        const assertExcludedOnce = () => {
            assert.deepEqual([...f.state.recorded.keys()], [ target ]);
            assert.equal(f.state.recorded.get(target).reasons?.[0]?.kind, 'malware');
            assert.equal(f.api.resultCounts().retained, 0);
            assert.equal(f.api.resultCounts().pending, 0);
            assertHidden(direct);
            assertHidden(opaque);
        };
        if ( order === 'handoff progress first' ) {
            h.progress(batch, pass);
            assert.equal(opaque.anchor.href, target);
            h.progress(batch, malware);
        } else if ( order === 'malware progress first' ) {
            h.progress(batch, malware);
            h.progress(batch, pass);
            assert.equal(opaque.anchor.href, relay);
        }
        if ( order !== 'final reply only' ) {
            assertExcludedOnce();
            assert.equal(f.state.progressCompleted, 1);
            assert.equal(f.state.progressTotal, 1);
        }
        batch.resolve(order === 'final reply only' ? [ pass, malware ] : [ malware, pass ]);
        await scanning;
        assertExcludedOnce();
        assert.equal(opaque.anchor.href, order === 'handoff progress first' ? target : relay);

        const redraw = f.result(relay);
        await h.scan();
        assert.equal(redraw.anchor.href, relay, 'Never rewrite a newly drawn relay to a known malware URL');
        assertHidden(redraw);
        const page = fixture();
        page.result(target);
        page.result(relay);
        assert.equal(f.api.appendResultPage(page.state.document), 0);

        const settings = { what: 'quereeSettingsChanged', enabled: true, revision: 1,
            personalCategories: [], excludeAdvertisingSignals: false };
        f.state.onMessage(settings);
        assertExcludedOnce();
        f.state.onMessage({ ...settings, revision: 2, personalCategories: [ { id: 'preferred', enabled: true,
            entries: [ target ] } ] });
        await settle();
        assert.equal(f.state.recorded.size, 0, 'The controller owns the malware cache after a restart');
        assert.equal(f.state.relayTargets.has(relay), false, 'Do not carry unsafe rewrites into the next run');
        assert.equal(redraw.anchor.href, relay);
        const retry = h.requests[1];
        assert.ok(retry.request.items.some(item => item.url === relay));
        const malwareCleared = order === 'final reply only';
        retry.resolve(retry.request.items.map(({ id, url }) =>
            url === relay || malwareCleared ? { ...pass, id } : { ...malware, id }));
        await settle();
        if ( malwareCleared ) {
            assert.equal(redraw.anchor.href, target, 'A new verdict can restore the link after malware is cleared');
            assert.equal(f.api.resultCounts().retained, 1);
        } else {
            assertExcludedOnce();
            assertHidden(redraw);
        }
    });
}

for ( const [ label, viaRelay, reason, cached, expected, cachedPass = false ] of [
    [ 'relay malware over a fresh pass', true, 'malware', true, 'exclude' ],
    [ 'fresh relay exclusion over a fresh pass', true, 'advertising', false, 'exclude' ],
    [ 'fresh direct exclusion over a fresh pass', false, 'advertising', false, 'exclude' ],
    [ 'fresh relay pass over a cached exclusion', false, 'advertising', true, 'candidate' ],
    [ 'fresh direct pass over a cached exclusion', true, 'advertising', true, 'candidate' ],
    [ 'cached direct exclusion over a cached pass', false, 'advertising', true, 'exclude', true ],
    [ 'cached relay exclusion over a cached pass', true, 'advertising', true, 'exclude', true ],
] ) {
    test(`Google duplicates prefer ${label} in either order`, async () => {
        for ( const relayFirst of [ true, false ] ) {
            for ( const progress of [ true, false ] ) {
                const f = fixture();
                const h = searchInspection(f);
                const target = 'https://publisher.example/article';
                const relay = 'https://www.google.com/goto?url=conflict';
                const direct = f.result(target);
                const opaque = f.result(relay);
                if ( relayFirst ) { f.root.insertBefore(opaque.row, direct.row); }
                const scanning = h.scan();
                await settle();
                const [ batch ] = h.requests;
                const decisions = batch.request.items.map(({ id, url }) => ({
                    id, publisher_url: url === relay ? target : undefined,
                    ...((url === relay) === viaRelay
                        ? { verdict: 'exclude', reasons: [ { kind: reason } ], cached }
                        : { verdict: 'candidate', cached: cachedPass }),
                }));
                const check = () => {
                    assert.deepEqual([...f.state.recorded.keys()], [ target ]);
                    assert.equal(f.state.recorded.get(target).verdict, expected);
                    assert.equal(f.api.resultCounts().retained, expected === 'candidate' ? 1 : 0);
                    for ( const { anchor } of [ direct, opaque ] ) {
                        assert.equal(f.state.selectorReasons.has(anchor.href), expected === 'exclude');
                    }
                    if ( viaRelay ) { assert.equal(opaque.anchor.href, relay); }
                };
                if ( progress ) {
                    for ( const decision of [...decisions].reverse() ) { h.progress(batch, decision); }
                    check();
                }
                batch.resolve(decisions);
                await scanning;
                check();
                if ( !progress && expected === 'exclude' ) { assert.equal(opaque.anchor.href, relay); }
                const redraw = f.result(relay);
                await h.scan();
                const restore = expected === 'candidate' && !viaRelay;
                assert.equal(redraw.anchor.href, restore ? target : relay);
                h.stop();
                const afterStop = f.result(relay);
                f.api.collect();
                assert.equal(afterStop.anchor.href, restore ? target : relay);
            }
        }
    });
}

const adExclusion = { verdict: 'exclude', reasons: [ { kind: 'advertising' } ], checks_complete: true, shopping_signals: false };
const failedDuplicate = { verdict: 'unresolved', reasons: [ { kind: 'http_error', detail: '503' } ] };
test('A saved relay pass waits for a direct duplicate before replacing a link', async () => {
    for ( const engine of [ 'Brave', 'Google' ] ) {
        for ( const twin of [
            { verdict: 'unresolved', reasons: [ { kind: 'http_error', detail: '404' } ] },
            { verdict: 'uninspected', domain_only: true },
            { verdict: 'candidate', inspection_error: { kind: 'tracking_profile_unavailable' } },
            { verdict: 'candidate', single_domain_lenient: true },
            { verdict: 'candidate' },
        ] ) {
            for ( const progress of [ false, true ] ) {
                const f = fixture(engine);
                const h = searchInspection(f);
                const relay = engine === 'Brave' ? 'https://search.brave.com/go/v1#twin' : 'https://www.google.com/goto?url=twin';
                const remeasure = twin.single_domain_lenient === true;
                if ( remeasure ) { f.state.requireSingleDomain = f.state.lenientSingleDomain = true; }
                const card = f.result(relay);
                const target = 'https://publisher.example/story';
                f.result(target);
                const scanning = h.scan();
                await settle();
                const [ batch ] = h.requests;
                const [ a, b ] = batch.request.items;
                const pass = { id: a.id, cached: true, publisher_url: target, verdict: 'candidate' };
                const direct = { id: b.id, ...twin };
                if ( progress ) {
                    h.progress(batch, pass);
                    assert.equal(card.anchor.href, relay, 'The direct check is still outstanding');
                    h.progress(batch, direct);
                    if ( remeasure ) { assert.equal(card.anchor.href, target, 'Redraw on Lenient confirmation'); }
                }
                batch.resolve([ pass, direct ]);
                await scanning;
                assert.equal(card.anchor.href, twin.verdict === 'candidate' && !twin.inspection_error ? target : relay);
            }
        }
    }
});

test('A later direct batch releases a deferred publisher link', async () => {
    for ( const twin of [ { verdict: 'candidate' }, failedDuplicate ] ) {
        const f = fixture('Brave');
        const h = searchInspection(f);
        const relay = 'https://search.brave.com/go/v1#later';
        const target = 'https://publisher.example/story';
        const card = f.result(relay);
        const first = h.scan();
        await settle();
        f.result(target);
        const second = h.scan();
        await settle();
        const [ a, b ] = h.requests;
        a.resolve([ { id: a.request.items[0].id, verdict: 'candidate', cached: true, publisher_url: target } ]);
        await first;
        assert.equal(card.anchor.href, relay);
        b.resolve([ { id: b.request.items[0].id, ...twin } ]);
        await second;
        assert.equal(card.anchor.href, target);
    }
});

for ( const kind of [ 'direct', 'relay', 'relay with restart' ] ) {
    test(`A failed ${kind} recheck preserves advertising evidence`, async () => {
        const f = fixture('Brave');
        const h = searchInspection(f);
        const relay = kind === 'direct' ? undefined : 'https://search.brave.com/go/v1#old';
        const target = 'https://publisher.example/story';
        const card = f.result(relay ?? target);
        const scanning = h.scan();
        await settle();
        const [ batch ] = h.requests;
        const ad = { ...adExclusion, publisher_url: relay ? target : undefined, checks_complete: false, cached: true };
        batch.resolve([ { id: batch.request.items[0].id, ...ad } ]);
        await scanning;
        const settings = { what: 'quereeSettingsChanged', enabled: true, personalCategories: [],
            keepUnresolvedTabs: true, inspectionTabGeneration: 2 };
        f.state.onMessage({ ...settings, revision: 1, excludeAdvertisingSignals: false });
        const checking = h.scan();
        await settle();
        const retry = h.requests[1];
        assert.equal(retry.request.items[0].url, target);
        const failure = { id: retry.request.items[0].id, ...failedDuplicate,
            inspection_tab_id: 8, inspection_tab_generation: 2 };
        h.progress(retry, failure);
        retry.resolve([ failure ]);
        await checking;
        f.state.onMessage({ ...settings, revision: 2, excludeAdvertisingSignals: false, excludeShoppingSignals: false });
        await settle();
        assert.equal(card.heading.querySelector('.queree-unresolved')?.tabIndex, 0);
        assert.equal(f.api.resultCounts().pending, 0);
        if ( kind === 'relay with restart' ) {
            f.state.onMessage({ ...settings, revision: 3, excludeAdvertisingSignals: false, excludeShoppingSignals: false,
                personalCategories: [ { name: 'Other' } ] });
            await settle();
            const restart = h.requests[2];
            const [ item ] = restart.request.items;
            assert.equal(item.url, target, 'Restart keeps the target while the failure has saved exclusion evidence');
            restart.resolve([ { id: item.id, ...adExclusion } ]);
            await settle();
            assert.equal(card.anchor.href, relay);
        } else {
            f.state.onMessage({ ...settings, revision: 3, excludeShoppingSignals: false });
            await settle();
            assert.equal(f.state.selectorReasons.get(card.anchor.href), 'Advertising');
        }
    });
}

for ( const beforeReply of [ true, false ] ) {
    test(`Shopping evidence survives a failed recheck when re-enabled ${beforeReply ? 'before' : 'after'} the reply`, async () => {
        const f = fixture();
        const h = searchInspection(f);
        const card = f.result('https://shop.example/article');
        const settings = { what: 'quereeSettingsChanged', enabled: true, excludeAdvertisingSignals: false };
        f.state.onMessage({ ...settings, revision: 1 });
        const scan = h.scan();
        await settle();
        const [ batch ] = h.requests;
        batch.resolve([ { id: batch.request.items[0].id, ...adExclusion, cached: true,
            checks_complete: false, shopping_signals: true } ]);
        await scan;
        const label = () => f.state.selectorReasons.get(card.anchor.href);
        assert.equal(label(), 'Hidden by setting: Shopping signals');
        f.state.onMessage({ ...settings, revision: 2, excludeShoppingSignals: false });
        const checking = h.scan();
        await settle();
        const retry = h.requests[1];
        const restore = () => f.state.onMessage({ ...settings, revision: 3, excludeShoppingSignals: true });
        if ( beforeReply ) { restore(); }
        retry.resolve([ { id: retry.request.items[0].id, ...failedDuplicate } ]);
        await checking;
        if ( !beforeReply ) { restore(); }
        await settle();
        assert.equal(label(), 'Hidden by setting: Shopping signals');
        assert.equal(h.requests.length, 2);
    });
}

for ( const beforeProgress of [ true, false ] ) {
    test(`Direct rechecks honor Advertising re-enabled ${beforeProgress ? 'before progress' : 'before final reply'}`, async () => {
        const f = fixture();
        const h = searchInspection(f);
        const failed = 'https://publisher.example/failed';
        const passed = 'https://publisher.example/passed';
        f.result(failed);
        f.result(passed);
        const scanning = h.scan();
        await settle();
        const [ batch ] = h.requests;
        batch.resolve(batch.request.items.map(({ id }) => ({ id, ...adExclusion, checks_complete: false, cached: true })));
        await scanning;

        const settings = { what: 'quereeSettingsChanged', enabled: true };
        f.state.onMessage({ ...settings, revision: 1, excludeAdvertisingSignals: false });
        const checking = h.scan();
        await settle();
        const retry = h.requests[1];
        const restore = () => f.state.onMessage({ ...settings, revision: 2, excludeAdvertisingSignals: true });
        if ( beforeProgress ) { restore(); }
        for ( const { id } of retry.request.items ) { h.progress(retry, { id, ...failedDuplicate }); }
        if ( !beforeProgress ) { restore(); }
        retry.resolve(retry.request.items.map(({ id, url }) => url === failed
            ? { id, ...failedDuplicate } : { id, verdict: 'candidate' }));
        await checking;

        assert.equal(f.state.recorded.get(failed).verdict, 'exclude');
        assert.equal(f.state.selectorReasons.get(failed), 'Advertising');
        assert.equal(f.state.recorded.get(passed).verdict, 'candidate');
        assert.equal(f.state.selectorReasons.has(passed), false);
        const idle = h.scan();
        await settle();
        assert.equal(h.requests.length, 2, 'Neither result is requeued');
        await idle;
    });
}

test('A verified Brave publisher recheck promotes the relay in either twin order', async () => {
    for ( const relayFirst of [ true, false ] ) {
        for ( const cached of [ true, false ] ) {
            const f = fixture('Brave');
            const h = searchInspection(f);
            const relay = 'https://search.brave.com/go/v1#twin';
            const target = 'https://publisher.example/story';
            const direct = f.result(target);
            const opaque = f.result(relay);
            if ( relayFirst ) { f.root.insertBefore(opaque.row, direct.row); }
            const settings = { what: 'quereeSettingsChanged', enabled: true, revision: 1, personalCategories: [] };
            f.state.onMessage(settings);
            const scanning = h.scan();
            await settle();
            const [ batch ] = h.requests;
            batch.resolve(batch.request.items.map(({ id, url }) => ({ id, ...adExclusion,
                publisher_url: url === relay ? target : undefined })));
            await scanning;
            assert.equal(opaque.anchor.href, relay);
            f.state.onMessage({ ...settings, revision: 2, personalCategories: [ { name: 'Other' } ] });
            await settle();
            const restart = h.requests[1];
            assert.deepEqual(Array.from(restart.request.items, item => item.url), [ target, target ]);
            assert.equal(opaque.anchor.href, relay);
            restart.resolve(restart.request.items.map(({ id }) => ({ id, verdict: 'candidate', cached })));
            await settle();
            assert.equal(opaque.anchor.href, target, `relayFirst=${relayFirst}, cached=${cached}`);
        }
    }
});

test('An excluded target needs its own verified publisher check before promotion', async () => {
    for ( const [ label, reply ] of [
        [ 'exclusion', adExclusion ],
        [ 'inspection error', { verdict: 'candidate', inspection_error: { kind: 'tracking_profile_unavailable' } } ],
        [ 'title match', { verdict: 'candidate', matched_by_title: true } ],
        [ 'same-host publisher', { verdict: 'candidate' } ],
        [ 'same-scan relay reply', { verdict: 'candidate' } ],
    ] ) {
        const f = fixture();
        const h = searchInspection(f);
        const relay = 'https://www.google.com/goto?url=opaque';
        const target = label === 'same-host publisher' ? 'https://www.google.com/about' : 'https://publisher.example/story';
        const card = f.result(relay);
        const settings = { what: 'quereeSettingsChanged', enabled: true, revision: 1, personalCategories: [] };
        f.state.onMessage(settings);
        const scanning = h.scan();
        await settle();
        const [ batch ] = h.requests;
        const { id } = batch.request.items[0];
        const exclusion = { id, ...adExclusion, publisher_url: target };
        if ( label === 'same-scan relay reply' ) {
            h.progress(batch, exclusion);
            batch.resolve([ { id, ...reply } ]);
            await scanning;
        } else {
            batch.resolve([ exclusion ]);
            await scanning;
            f.state.onMessage({ ...settings, revision: 2, personalCategories: [ { name: 'Other' } ] });
            await settle();
            const restart = h.requests[1];
            const [ item ] = restart.request.items;
            assert.equal(item.url, target);
            restart.resolve([ { id: item.id, ...reply } ]);
            await settle();
        }
        // The current decision can block rewriting even if the target was wrongly promoted.
        assert.equal(f.state.relayTargets.get(relay).candidate, false, label);
        assert.equal(card.anchor.href, relay, label);
    }
});
test('Disabling a check that failed restores the earlier evidence when sufficient', async () => {
    const f = fixture();
    const h = searchInspection(f);
    const card = f.result('https://publisher.example/story');
    const answer = async (scan, result) => {
        await settle();
        const { request, resolve } = h.requests.at(-1);
        resolve(request.items.map(({ id }) => ({ id, ...result })));
        await scan;
    };
    await answer(h.scan(), { ...adExclusion, shopping_signals: undefined, checks_complete: false, cached: true });
    const settings = { what: 'quereeSettingsChanged', enabled: true,
        excludeAdvertisingSignals: false, excludeCrossSiteTracking: false };
    f.state.onMessage({ ...settings, revision: 1 });
    await answer(h.scan(), failedDuplicate);
    assert.equal(f.state.recorded.get(card.anchor.href).verdict, 'unresolved');
    f.state.onMessage({ ...settings, revision: 2, excludeShoppingSignals: false });
    assert.equal(card.heading.querySelector('.queree-characteristic')?.textContent, 'Advertising');
    assert.equal(f.api.resultCounts().retained, 1);
    assert.equal(h.requests.length, 2);
});

test('Incomplete rechecks keep Shopping evidence even for an index candidate', () => {
    const f = fixture();
    const h = searchInspection(f);
    const saved = { verdict: 'candidate', cached: true, shopping_signals: true };
    f.state.excludeAdvertisingSignals = false;
    for ( const failure of [ failedDuplicate,
        { verdict: 'exclude', reasons: adExclusion.reasons, inspection_error: failedDuplicate.reasons[0] } ] ) {
        const progress = h.mergeDecision(saved, failure);
        const final = h.mergeDecision(progress, failure);
        assert.equal(final.verdict, failure.verdict);
        assert.equal(final.shopping_signals, true);
        assert.equal(f.api.hiddenBySettings(final), true);
        assert.equal(h.mergeDecision(final, { verdict: 'candidate', shopping_signals: false }).shopping_signals, false);
    }
});

test('Previously known advertising cannot override a new pass or block private-tab recovery', () => {
    const f = fixture('Brave');
    const h = searchInspection(f);
    f.state.excludeAdvertisingSignals = false;
    const ad = { ...adExclusion, publisher_url: 'https://publisher.example/story', checks_complete: false, cached: true };
    const pending = h.mergeDecision(ad, { verdict: 'unresolved', reasons: [ { kind: 'private_tab_needed' } ] });
    assert.equal(pending.reasons[0].kind, 'private_tab_needed');
    const failed = h.mergeDecision(ad, failedDuplicate);
    assert.equal(failed.publisher_url, ad.publisher_url);
    const clean = h.mergeDecision(failed, { verdict: 'candidate' });
    assert.equal(clean.verdict, 'candidate');
    assert.equal(clean.reasons?.length || 0, 0);
});
test('A fresh decision keeps the saved publisher only when it has no handoff of its own', () => {
    const { mergeDecision } = searchInspection(fixture('Brave'));
    const saved = { ...adExclusion, cached: true, publisher_url: 'https://publisher.example/saved' };
    for ( const publisher_url of [ undefined, 'https://publisher.example/fresh' ] ) {
        const fresh = { verdict: 'candidate', publisher_url };
        assert.equal(mergeDecision(saved, fresh).publisher_url, publisher_url ?? saved.publisher_url);
        assert.equal(mergeDecision(fresh, saved).publisher_url, publisher_url ?? saved.publisher_url);
    }
});
test('A fresh missing page still overrides a saved pass via a relay', () => {
    const { mergeDecision } = searchInspection(fixture('Brave'));
    const pass = { verdict: 'candidate', cached: true, publisher_url: 'https://publisher.example/story' };
    for ( const detail of [ '404', '410' ] ) {
        const missing = { verdict: 'unresolved', reasons: [ { kind: 'http_error', detail } ] };
        assert.equal(mergeDecision(pass, missing), missing);
        assert.equal(mergeDecision(missing, pass), missing);
    }
});
for ( const [ label, relayDecision, directDecision, settings, reasonKinds, hidden, engine = 'Google' ] of [
    [ 'saved ad exclusion and HTTP failure', { ...adExclusion, cached: true }, failedDuplicate, {}, [ 'advertising' ], true, 'Brave' ],
    [ 'saved pass and HTTP failure', { verdict: 'candidate', cached: true }, failedDuplicate, {}, [], false, 'Brave' ],
    [ 'ad exclusion and HTTP failure', adExclusion, failedDuplicate, {}, [ 'advertising' ], true ],
    [ 'fresh pass and HTTP failure', { verdict: 'candidate' }, failedDuplicate, {}, [], false ],
    [ 'independent exclusions', adExclusion,
        { ...adExclusion, reasons: [ { kind: 'cross_site_tracking' } ] },
        { excludeAdvertisingSignals: false }, [ 'advertising', 'cross_site_tracking' ], true ],
    [ 'shopping evidence', { verdict: 'candidate', shopping_signals: true },
        { verdict: 'candidate', shopping_signals: false }, {}, [], true ],
    [ 'single-domain evidence', { verdict: 'candidate', single_domain: true, single_domain_lenient: true },
        { verdict: 'candidate', single_domain: false, single_domain_lenient: false },
        { requireSingleDomain: true }, [], true ],
    [ 'cached hide and fresh retained result', { verdict: 'candidate', cached: true, personal_category: { enabled: false } },
        { verdict: 'candidate' }, {}, [], false ],
] ) {
    test(`${engine} duplicates reconcile ${label} across progress and final replay`, async () => {
        for ( const [ relayFirst, progress ] of [ [ true, true ], [ false, true ], [ true, false ], [ false, false ] ] ) {
            const f = fixture(engine);
            const h = searchInspection(f);
            Object.assign(f.state, settings);
            const target = 'https://publisher.example/story';
            const relay = engine === 'Brave' ? 'https://search.brave.com/go/v1#twin' : 'https://www.google.com/goto?url=twin';
            const direct = f.result(target);
            const opaque = f.result(relay);
            if ( relayFirst ) { f.root.insertBefore(opaque.row, direct.row); }
            const scanning = h.scan();
            await settle();
            const [ batch ] = h.requests;
            const decisions = batch.request.items.map(({ id, url }) => url === target
                ? { ...directDecision, id } : { ...relayDecision, id, publisher_url: target });
            const check = () => {
                const decision = f.state.recorded.get(target);
                assert.equal(decision.verdict, reasonKinds.length ? 'exclude' : 'candidate');
                assert.deepEqual(Array.from(decision.reasons || [], reason => reason.kind).sort(), reasonKinds);
                assert.equal(f.api.resultCounts().retained, hidden ? 0 : 1);
                for ( const card of [ direct, opaque ] ) {
                    assert.equal(f.state.selectorReasons.has(card.anchor.href), hidden);
                    assert.equal(card.heading.querySelector('.queree-unresolved'), null);
                }
            };
            if ( progress ) {
                for ( const reply of [...decisions].reverse() ) { h.progress(batch, reply); }
                check();
            }
            batch.resolve(decisions);
            await scanning;
            check();
            if ( !progress && hidden ) { assert.equal(opaque.anchor.href, relay); }
            if ( reasonKinds.length === 2 ) {
                f.state.excludeAdvertisingSignals = true;
                f.state.excludeCrossSiteTracking = false;
                await f.state.refreshCharacteristic();
                check();
            }
            if ( settings.requireSingleDomain ) {
                f.state.lenientSingleDomain = true;
                await f.state.refreshCharacteristic();
                check();
            }
        }
    });
}

test('A direct redirect to malware overrides a cached pass for the destination', async () => {
    const f = fixture();
    f.result('https://publisher.example/start');
    const article = f.result('https://article.example/story');
    const h = searchInspection(f);
    const scan = h.scan();
    await settle();
    const [ batch ] = h.requests;
    const [ start, end ] = batch.request.items;
    batch.resolve([
        { id: end.id, verdict: 'candidate', cached: true, shopping_signals: false },
        { id: start.id, verdict: 'exclude', url: article.anchor.href, reasons: [ { kind: 'malware' } ] },
    ]);
    await scan;
    assert.equal(f.state.selectorReasons.get(article.anchor.href), 'Malware');
});

test('A Google malware handoff hides the publisher and a known final article, without phantom results', async () => {
    const publisher = 'https://publisher.example/start';
    const article = 'https://article.example/story';
    const relay = 'https://www.google.com/goto?url=unsafe';
    for ( const order of [ 'active', 'recorded', 'final only', 'absent' ] ) {
        const f = fixture();
        const h = searchInspection(f);
        const cards = [ f.result(relay), f.result(publisher) ];
        if ( order !== 'absent' ) { cards.push(f.result(article)); }
        const scanning = h.scan();
        await settle();
        const [ batch ] = h.requests;
        const replies = batch.request.items.map(({ id, url }) => url === relay
            ? { id, verdict: 'exclude', reasons: [ { kind: 'malware' } ], publisher_url: publisher, url: article }
            : { id, verdict: 'candidate', url });
        const check = () => {
            assert.equal(cards[0].anchor.href, relay);
            assert.equal(f.state.recorded.size, cards.length - 1);
            assert.equal(f.state.recorded.get(article)?.publisher_url, undefined);
            assert.equal(f.api.resultCounts().retained, 0);
            assert.equal(f.api.resultCounts().pending, 0);
            for ( const { anchor } of cards ) { assert.equal(f.state.selectorReasons.get(anchor.href), 'Malware'); }
        };
        if ( order !== 'final only' ) {
            if ( order === 'recorded' ) { h.progress(batch, replies[2]); }
            h.progress(batch, replies[0]);
            check();
            if ( order === 'active' ) { h.progress(batch, replies[2]); }
            h.progress(batch, replies[1]);
            check();
        }
        batch.resolve(replies);
        await scanning;
        check();
    }
});

test('Google keeps fresh exclusion evidence and allows remeasurement under new settings', async () => {
    const f = fixture();
    const h = searchInspection(f);
    const target = 'https://publisher.example/article';
    const relay = 'https://www.google.com/goto?url=tracking';
    const opaque = f.result(relay);
    f.result(target);
    const scanning = h.scan();
    await settle();
    const [ batch ] = h.requests;
    const [ fromGoogle, direct ] = batch.request.items;
    const tracking = { id: fromGoogle.id, verdict: 'exclude', publisher_url: target,
        reasons: [ { kind: 'cross_site_tracking' } ] };
    const ad = { id: direct.id, verdict: 'exclude', cached: true, reasons: [ { kind: 'advertising' } ] };
    h.progress(batch, tracking);
    h.progress(batch, ad);
    assert.equal(f.state.recorded.get(target).reasons[0].kind, 'cross_site_tracking');
    batch.resolve([ tracking, ad ]);
    await scanning;
    assert.equal(f.state.recorded.get(target).reasons[0].kind, 'cross_site_tracking');
    f.state.onMessage({ what: 'quereeSettingsChanged', enabled: true, revision: 1, excludeCrossSiteTracking: false });
    assert.equal(f.api.resultCounts().pending, 1);
    const rechecking = h.scan();
    await settle();
    const retry = h.requests[1];
    assert.ok(retry.request.items.every(item => item.url === target));
    retry.resolve(retry.request.items.map(({ id }) => ({ id, verdict: 'candidate' })));
    await rechecking;
    assert.equal(f.api.resultCounts().retained, 1);
    assert.equal(f.state.selectorReasons.size, 0);
    assert.equal(opaque.anchor.href, relay, 'An earlier exclusion never authorizes a link change');
});

test('Google restores a pending visible candidate after Back refreshes settings', async () => {
    const f = fixture();
    const h = searchInspection(f);
    const target = 'https://publisher.example/article';
    const card = f.result('https://www.google.com/goto?url=pending');
    const scanning = h.scan();
    await settle();
    const [ batch ] = h.requests;
    f.state.vAPI.messaging.destroyPort = () => {};
    f.state.vAPI.messaging.send = async () => ({ enabled: true, revision: 1, simultaneousInspections: 4 });
    f.api.onPageHide({ isTrusted: true, persisted: true });
    await f.api.onPageShow({ persisted: true });
    const pass = { id: batch.request.items[0].id, verdict: 'candidate', publisher_url: target };
    h.progress(batch, pass);
    assert.equal(card.anchor.href, target);
    batch.resolve([ pass ]);
    await scanning;
    assert.equal(f.api.resultCounts().retained, 1);
});

test('Google leaves same-host and unusable publisher links on the original anchor', async () => {
    const f = fixture();
    const h = searchInspection(f);
    const targets = [ 'https://www.google.com/chrome/', 'https://www.google.com/goto?url=other',
        'https://user@publisher.example/', 'file:///example' ];
    const cards = targets.map((_, i) => f.result(`https://www.google.com/goto?url=${i}`));
    const decoded = f.result('https://www.google.com/url?q=' + encodeURIComponent(targets[0]));
    const anchors = [...cards, decoded].map(card => card.anchor);
    const hrefs = anchors.map(anchor => anchor.href);
    const scanning = h.scan();
    await settle();
    const [ batch ] = h.requests;
    batch.resolve(batch.request.items.map(({ id }, i) => ({ id, verdict: 'candidate', publisher_url: targets[i] })));
    await scanning;
    await f.state.refreshCharacteristic();
    assert.deepEqual(anchors.map(anchor => anchor.href), hrefs);
    assert.equal(f.api.resultCounts().retained, anchors.length - 1, 'Both Chrome cards still share one identity');
});

for ( const [ label, changed, singleDomain ] of [
    [ 'hidden by a new filter', true, false ],
    [ 'visible after a filter change', true, true ],
    [ 'hidden by an unchanged filter', false, false ],
] ) {
    test(`A Google candidate ${label} uses current visibility for restoration`, async () => {
        const f = fixture();
        const h = searchInspection(f);
        const relay = 'https://www.google.com/goto?url=domain';
        const target = 'https://publisher.example/article';
        const card = f.result(relay);
        f.state.requireSingleDomain = !changed;
        const scanning = h.scan();
        await settle();
        const [ batch ] = h.requests;
        if ( changed ) {
            f.state.onMessage({ what: 'quereeSettingsChanged', enabled: true, revision: 1, requireSingleDomain: true });
        }
        const pass = { id: batch.request.items[0].id, verdict: 'candidate',
            single_domain: singleDomain, publisher_url: target };
        h.progress(batch, pass);
        assert.equal(card.anchor.href, singleDomain ? target : relay);
        batch.resolve([ pass ]);
        await scanning;
        assert.equal(card.anchor.href, singleDomain ? target : relay);
        assert.equal(f.api.resultURL(card.anchor).href, target, 'Even a hidden card shares the publisher identity');
        assert.equal(f.api.resultCounts().retained, singleDomain ? 1 : 0);
        const redraw = f.result(relay);
        await h.scan();
        assert.equal(redraw.anchor.href, singleDomain ? target : relay);
    });
}

for ( const [ filter, evidence ] of [
    [ 'requireSingleDomain', { single_domain: false } ],
    [ 'excludeShoppingSignals', { shopping_signals: true } ],
] ) {
    test(`A publisher hidden by ${filter} skips Google after a category change`, async () => {
        const f = fixture();
        const h = searchInspection(f);
        const relay = 'https://www.google.com/goto?url=hidden';
        const target = 'https://publisher.example/article';
        const card = f.result(relay);
        const settings = { what: 'quereeSettingsChanged', enabled: true, revision: 1,
            personalCategories: [], [filter]: true };
        f.state.onMessage(settings);
        const scanning = h.scan();
        await settle();
        const [ batch ] = h.requests;
        const pass = { verdict: 'candidate', ...evidence };
        batch.resolve([ { id: batch.request.items[0].id, publisher_url: target, ...pass } ]);
        await scanning;
        assert.equal(card.anchor.href, relay);
        const show = filter === 'excludeShoppingSignals' ? { name: 'Favorites', enabled: true } : undefined;
        const personalCategories = [ show ? { ...show, entries: [ target ] } : { name: 'Other', enabled: false } ];
        f.state.onMessage({ ...settings, revision: 2, personalCategories });
        await settle();
        const retry = h.requests[1];
        const [ item ] = retry.request.items;
        assert.equal(item.url, target, 'Recheck the publisher, not the Google redirect');
        assert.equal(card.anchor.href, relay, 'A remembered address is not permission to change a hidden link');
        retry.resolve([ { id: item.id, ...pass, cached: true, personal_category: show } ]);
        await settle();
        if ( !show ) {
            assert.equal(card.anchor.href, relay);
            f.state.onMessage({ ...settings, revision: 3, personalCategories, [filter]: false });
            await settle();
        }
        assert.equal(card.anchor.href, target);
        assert.equal(h.requests.length, 2);
    });
}

test('A Google final-only handoff survives a filter restart, but stale replies cannot install links', async () => {
    const f = fixture();
    const h = searchInspection(f);
    const relay = 'https://www.google.com/goto?url=one';
    const other = 'https://www.google.com/goto?url=two';
    const target = 'https://publisher.example/article';
    const card = f.result(relay);
    const changed = f.result(other);
    const scanning = h.scan();
    await settle();
    const [ first ] = h.requests;
    const [ one, two ] = first.request.items;
    const replacement = 'https://new.example/article';
    changed.anchor.href = replacement;
    first.resolve([ { id: one.id, verdict: 'candidate', publisher_url: target },
        { id: two.id, verdict: 'candidate', publisher_url: target } ]);
    await scanning;
    assert.equal(card.anchor.href, target);
    assert.equal(changed.anchor.href, replacement, 'Do not overwrite a recycled anchor');

    const settings = { what: 'quereeSettingsChanged', enabled: true, revision: 1, personalCategories: [] };
    f.state.onMessage(settings);
    card.row.remove();
    const redraw = f.result(relay);
    const stale = f.result('https://www.google.com/goto?url=stale');
    f.state.onMessage({ ...settings, revision: 2, personalCategories: [ { id: 'hidden', enabled: false } ] });
    await settle();
    const second = h.requests[1];
    assert.equal(redraw.anchor.href, target);
    assert.ok(second.request.items.some(item => item.url === target), 'Restart checks the handoff URL');
    const pending = second.request.items.find(item => item.url === stale.anchor.href);
    const pass = { id: pending.id, verdict: 'candidate', publisher_url: target };
    h.stop();
    h.progress(second, pass);
    second.resolve([ pass ]);
    await settle();
    assert.equal(stale.anchor.href, pending.url);
    assert.equal(f.state.recorded.size, 0);

    f.state.settingEnabled = false;
    f.state.location.searchParams.set('q', 'different');
    f.state.onMessage({ what: 'quereeSearchURLChanged' });
    const onNewSearch = f.result(relay);
    assert.equal(f.api.resultURL(onNewSearch.anchor).href, relay);
});

test('Google title predictions label both outcomes without rewriting or merging their links', async () => {
    const f = fixture();
    const h = searchInspection(f);
    const kept = f.result('https://www.google.com/goto?url=kept');
    const excluded = f.result('https://www.google.com/goto?url=excluded');
    const hrefs = [ kept.anchor.href, excluded.anchor.href ];
    const scanning = h.scan();
    await settle();
    const [ batch ] = h.requests;
    const [ pass, hide ] = batch.request.items.map(({ id }, i) => ({ id,
        verdict: i === 0 ? 'candidate' : 'exclude', matched_by_title: true,
        reasons: i === 0 ? [] : [ { kind: 'advertising' } ],
    }));
    h.progress(batch, pass);
    assert.equal(kept.heading.querySelector('.queree-matched-by-title')?.textContent, 'Matched by title');
    batch.resolve([ pass, hide ]);
    await scanning;
    assert.equal(excluded.heading.querySelector('.queree-matched-by-title')?.textContent, 'Matched by title');
    assert.deepEqual([ kept.anchor.href, excluded.anchor.href ], hrefs);
    assert.deepEqual([...f.state.recorded.keys()], hrefs);
    assert.equal(f.api.resultCounts().retained, 1);
    kept.heading.querySelector('.queree-matched-by-title').remove();
    await h.scan();
    assert.equal(kept.heading.querySelector('.queree-matched-by-title')?.textContent, 'Matched by title');
    kept.anchor.href = 'https://publisher.example/now-direct';
    const recheck = h.scan();
    await settle();
    const second = h.requests[1];
    second.resolve([ { id: second.request.items[0].id, verdict: 'candidate' } ]);
    await recheck;
    assert.equal(kept.heading.querySelector('.queree-matched-by-title'), null);
});

test('One frame at a time; Stop cancels without losing results, More resumes for ten more', async () => {
    const f = readyToPage();
    const pending = f.api.maybeLoadMore();
    assert.equal(f.frames.length, 1);
    assert.equal(f.state.paginationButton.textContent, 'Stop loading');
    await f.api.maybeLoadMore();
    assert.equal(f.frames.length, 1, 'Repeated scans cannot start a second page load');
    f.state.paginationButton.click({ isTrusted: true });
    await pending;
    assert.equal(f.frames[0].parentElement, null);
    assert.equal(f.timers.size, 0);
    assert.equal(f.state.paginationCancel, undefined);
    assert.equal(f.state.paginationLoading, false);
    assert.equal(f.state.paginationAuto, false);
    assert.equal(f.state.paginationButton.textContent, 'More results');
    assert.equal(f.api.resultCounts().retained, 1);
    f.state.paginationButton.click({ isTrusted: true });
    assert.equal(f.state.paginationTarget, 11, 'Resume requests ten beyond the currently retained count');
    assert.equal(f.frames.length, 2);
    assert.equal(f.frames[1].src, f.frames[0].src, 'Resume retries the canceled page');
    finishPage(f, resultPage(f));
    await settle();
    assert.equal(f.state.scans, 1, 'Appended results go through the existing inspection scan');
    assert.equal(f.api.collect().length, 2);
    assert.equal(f.state.paginationNext, null);
    assert.equal(f.state.paginationButton.disabled, true);
    assert.equal(f.state.paginationButton.textContent, 'No more results');
    assert.equal(f.frames[1].parentElement, null);
});

for ( const engine of [ 'Google', 'Bing News' ] ) {
    test(`${engine}: following a result cancels only the fetch and Back resumes the same target`, async () => {
        const f = readyToPage(engine);
        const pending = f.api.maybeLoadMore();
        f.state.running = true;
        const anchor = f.root.querySelector('a[href]');
        f.api.onResultClick({ target: anchor, isTrusted: true, button: 0 });
        assert.equal(f.frames[0].parentElement, null, 'Cancel before the link navigates');
        await pending;
        assert.equal(f.state.paginationAuto, true, 'Navigation is not Stop');
        assert.notEqual(f.state.paginationButton.textContent, 'Next page unavailable. Retry', 'Navigation is not a fetch failure');
        assert.equal(f.state.running, true, 'Website inspections keep running');
        const target = f.state.paginationTarget;
        f.api.onPageHide({ isTrusted: true, persisted: true });
        await f.api.maybeLoadMore();
        assert.equal(f.frames.length, 1, 'Hiding a page for Back must not start a fetch');
        let resumed;
        let reconnects = 0;
        Object.assign(f.state, {
            vAPI: { messaging: { destroyPort() { reconnects += 1; } } },
            refreshSettings() { resumed = f.api.maybeLoadMore(); },
        });
        await f.api.onPageShow({ persisted: true });
        assert.equal(reconnects, 1);
        await f.api.maybeLoadMore();
        assert.equal(f.frames.length, 2, 'Back resumes once; other wakeups join that fetch');
        assert.equal(f.frames[1].src, f.frames[0].src, 'Retry the interrupted page, not the first page');
        assert.equal(f.state.paginationTarget, target, 'Back does not request ten extra results');
        f.state.paginationButton.click({ isTrusted: true });
        await resumed;
        await settle();
        await f.api.onPageShow({ persisted: true });
        assert.equal(f.state.paginationAuto, false, 'Another Back cannot undo an explicit Stop');
        assert.equal(f.frames.length, 2, 'A stopped search stays stopped');
    });
}

test('Modified, new-tab, download and cancelled clicks leave pagination running', async () => {
    const f = readyToPage();
    const pending = f.api.maybeLoadMore();
    const anchor = f.root.querySelector('a[href]');
    const click = { target: anchor, isTrusted: true, button: 0 };
    for ( const extra of [ { isTrusted: false }, { defaultPrevented: true }, { button: 1 },
        { ctrlKey: true } ] ) {
        f.api.onResultClick({ ...click, ...extra });
    }
    anchor.setAttribute('target', '_blank');
    f.api.onResultClick(click);
    anchor.removeAttribute('target');
    anchor.setAttribute('download', '');
    f.api.onResultClick(click);
    anchor.removeAttribute('download');
    anchor.href = `${f.state.location.href}#section`;
    f.api.onResultClick(click);
    assert.notEqual(f.frames[0].parentElement, null);
    f.state.paginationButton.click({ isTrusted: true });
    await pending;
});

test('Paging keeps a full queue, stops at eight, and More advances the retained target', async () => {
    const f = readyToPage();
    f.state.recorded.clear();
    await f.api.maybeLoadMore();
    assert.equal(f.frames.length, 0, 'Initial results are inspected before fetching another page');
    f.state.recorded.set('https://personal.example/first', { verdict: 'candidate' });
    for ( let i = 0; i < 6; i++ ) { f.result(`https://pending.example/${i}`); }
    f.state.running = true;
    await f.api.maybeLoadMore();
    assert.equal(f.frames.length, 0, 'Do not fetch ahead while all inspection slots have waiting work');
    for ( let i = 1; i < 8; i++ ) {
        const url = `https://personal.example/${i}`;
        f.result(url);
        f.state.recorded.set(url, { verdict: 'candidate' });
    }
    await f.api.maybeLoadMore();
    assert.equal(f.frames.length, 0);
    assert.equal(f.state.paginationComplete, true, 'Reaching the target completes this loading cycle');
    assert.equal(f.state.paginationButton.textContent, 'More results');
    for ( let i = 0; i < 6; i++ ) {
        f.state.recorded.set(`https://pending.example/${i}`, { verdict: 'exclude', reasons: [ { kind: 'advertising' } ] });
    }
    f.state.paginationButton.click({ isTrusted: true });
    assert.equal(f.state.paginationTarget, 18);
    assert.equal(f.state.paginationComplete, false, 'More starts a fresh loading cycle');
    assert.equal(f.frames.length, 1);
    f.state.paginationButton.click({ isTrusted: true });
    await settle();
});

test('A slow final inspection does not hold idle slots; reaching the target cancels the next fetch', async () => {
    const f = readyToPage();
    f.state.simultaneousInspections = 4;
    f.state.running = true;
    f.result('https://slow.example/');
    const pending = f.api.maybeLoadMore();
    assert.equal(f.frames.length, 1, 'Fetch the next page while the slow inspection continues');
    const page = fixture();
    const urls = Array.from({ length: 8 }, (_, i) => `https://next.example/${i}`);
    for ( const url of urls ) { page.result(url); }
    page.next('https://www.google.com/search?q=pond&start=20');
    finishPage(f, page);
    await pending;
    await f.api.maybeLoadMore();
    assert.equal(f.frames.length, 1, 'The appended page supplies enough work without more fetching');
    for ( const url of urls ) {
        f.state.recorded.set(url, { verdict: 'exclude', reasons: [ { kind: 'advertising' } ] });
    }
    const refill = f.api.maybeLoadMore();
    assert.equal(f.frames.length, 2, 'Refill again when only the slow page remains unfinished');
    for ( const url of urls ) {
        f.state.recorded.set(url, { verdict: 'candidate' });
    }
    await f.api.maybeLoadMore();
    await refill;
    assert.equal(f.state.paginationComplete, true);
    assert.equal(f.frames[1].parentElement, null, 'Reaching the target releases the unneeded search frame');
    assert.equal(f.state.running, true, 'The slow inspection is not canceled');
    assert.equal(f.state.paginationAuto, true, 'Completion is not recorded as a failed fetch or explicit Stop');
    assert.equal(f.state.paginationRetry, false);
    await f.api.maybeLoadMore();
    assert.equal(f.frames.length, 2, 'A finished cycle does not restart on redraw');
});

for ( const characteristic of [ 'requireSingleDomain', 'excludeCrossSiteTracking' ] ) {
    test(`Tightening ${characteristic} refills the existing target unless the user explicitly stopped`, async () => {
        const f = readyToPage();
        if ( characteristic === 'excludeCrossSiteTracking' ) {
            f.state.excludeCrossSiteTracking = false;
            f.state.recorded.set('https://personal.example/first', {
                verdict: 'exclude', checks_complete: true, shopping_signals: false,
                reasons: [ { kind: 'cross_site_tracking' } ],
            });
        }
        for ( let i = 1; i < 8; i++ ) {
            const url = `https://personal.example/${i}`;
            f.result(url);
            f.state.recorded.set(url, { verdict: 'candidate', single_domain: true });
        }
        await f.api.maybeLoadMore();
        assert.equal(f.frames.length, 0);
        const ui = presentation(f);
        Object.assign(f.state, { settingsGeneration: 0, personalCategories: '[]',
            renderInspectionDebugMode() {}, syncSearchMode() {} });
        ui.onMessage({ what: 'quereeSettingsChanged', enabled: true,
            personalCategories: [], requireSingleDomain: false,
            excludeAdvertisingSignals: true, excludeCrossSiteTracking: true, excludeShoppingSignals: true,
            [characteristic]: true });
        await settle();
        assert.equal(f.state.paginationComplete, false, 'A deliberate filter change permits refilling');
        assert.equal(f.api.resultCounts().retained, 7);
        const pending = f.api.maybeLoadMore();
        assert.equal(f.frames.length, 1, 'A stricter filter restarts paging without a More click');
        assert.equal(f.state.paginationTarget, 8);
        f.state.paginationButton.click({ isTrusted: true });
        await pending;
        await f.api.maybeLoadMore();
        assert.equal(f.frames.length, 1, 'The same deficit cannot undo explicit Stop');
        assert.equal(f.state.paginationAuto, false);
    });
}

test(`Google: completed eight-plus results stay complete through tab return and reinjection`, async () => {
    for ( const count of [ 8, 10 ] ) {
        const f = readyToPage();
        for ( let i = 1; i < count; i++ ) {
            const url = `https://personal.example/${i}`;
            f.result(url);
            f.state.recorded.set(url, { verdict: 'candidate' });
        }
        await f.api.maybeLoadMore();
        assert.equal(f.state.paginationComplete, true);
        assert.equal(JSON.parse(f.body.getAttribute('data-queree-pagination')).complete, true);
        f.state.document.hidden = true;
        await f.api.maybeLoadMore();
        for ( const row of f.root.children.slice(-3) ) { row.remove(); }
        f.state.document.hidden = false;
        assert.ok(f.api.resultCounts().retained < 8, 'A redraw can temporarily shrink the visible count');
        await f.api.maybeLoadMore();
        assert.equal(f.frames.length, 0, 'Returning must not refill a completed cycle');
        const fresh = fixture('Google', f);
        for ( const item of fresh.api.collect() ) {
            fresh.state.recorded.set(item.url, { verdict: 'candidate' });
        }
        await fresh.api.maybeLoadMore();
        assert.equal(fresh.frames.length, 0, 'Reinjection must preserve completion, not just the target');
        const retained = fresh.api.resultCounts().retained;
        fresh.state.paginationButton.click({ isTrusted: true });
        assert.equal(fresh.state.paginationComplete, false);
        assert.equal(fresh.state.paginationTarget, retained + 10);
        assert.equal(fresh.frames.length, 1, 'More explicitly starts another cycle');
        fresh.state.paginationButton.click({ isTrusted: true });
        await settle();
    }
});

test('Page-specific failures and exclusions keep paging toward eight retained results', async () => {
    for ( const engine of [ 'Google', 'Bing' ] ) {
        for ( const kind of [ 'firefox_restricted', 'challenge_page', 'inspection_reply_unavailable', 'advertising' ] ) {
            const f = readyToPage(engine);
            f.state.recorded.set('https://personal.example/first', {
                verdict: kind === 'advertising' ? 'exclude' : 'unresolved', reasons: [ { kind } ],
            });
            const pending = f.api.maybeLoadMore();
            assert.equal(f.frames.length, 1, `${engine}: ${kind}`);
            assert.equal(f.state.paginationAuto, true);
            assert.equal(f.state.paginationRetry, false);
            finishPage(f, resultPage(f, 'second', true));
            await pending;
            f.state.recorded.set('https://personal.example/second', {
                verdict: 'unresolved', reasons: [ { kind: 'firefox_restricted' } ],
            });
            const following = f.api.maybeLoadMore();
            assert.equal(f.frames.length, 2, 'An all-unresolved appended page is not exhaustion');
            assert.equal(f.state.paginationRetry, false);
            f.state.paginationButton.click({ isTrusted: true });
            await following;
            assert.equal(f.state.paginationAuto, false, 'Explicit Stop still stops loading');
        }
    }
});

test('Only visible results count toward the pagination target', () => {
    const f = readyToPage();
    const first = f.root.children[0];
    first.style.opacity = '0';
    assert.equal(f.api.resultCounts().retained, 0, 'Transparent cards do not count');
    first.style.opacity = '1';
    const { row, anchor } = f.result('https://native-hidden.example/');
    f.state.recorded.set(anchor.href, { verdict: 'candidate' });
    row.visible = false;
    assert.equal(f.api.resultCounts().retained, 1, 'Native-hidden cards do not count');
});

test('An all-hidden first page advances but waits for pending visible results', async () => {
    const f = fixture();
    f.state.panel = undefined;
    f.result('https://personal.example/hidden').row.visible = false;
    f.next('/search?q=pond&start=10');

    const loading = f.api.maybeLoadMore();
    assert.equal(f.frames[0]?.src, 'https://www.google.com/search?q=pond&start=10');
    finishPage(f, resultPage(f, 'new', true));
    await loading;
    assert.equal(f.api.collect()[0]?.url, 'https://personal.example/new');
    const waiting = f.api.maybeLoadMore();
    assert.equal(f.frames.length, 1, 'Do not prefetch while a visible card awaits its first verdict');
    await waiting;
});

test('Disable uses the real stop helper to cancel and release a pending frame', async () => {
    const f = readyToPage();
    const api = lifecycle(f);
    const pending = f.api.maybeLoadMore();
    api.stop();
    await pending;
    assert.equal(f.state.enabled, false);
    assert.equal(f.state.paginationCancel, undefined);
    assert.equal(f.frames[0].parentElement, null);
    assert.equal(f.timers.size, 0);
    assert.equal(f.state.scans, 0);
    assert.equal(f.root.querySelectorAll('h3').length, 1, 'Disable does not delete loaded results');
});

test('URL notifications preserve tracking changes but retire meaningful changes after early restore', () => {
    for ( const engine of [ 'Google', 'Bing' ] ) {
        for ( const changed of [ 'query', 'mode', 'offset' ] ) {
            const f = readyToPage(engine);
            const api = lifecycle(f);
            const next = new URL(f.state.location);
            next.searchParams.set(f.api.adapter.offsetParameter, '20');
            Object.assign(f.state, { paginationAuto: false, paginationTarget: 30,
                paginationNext: next.href, running: true });
            f.result('https://personal.example/appended').row.className += ' queree-appended-result';
            f.api.renderPagination();
            const marker = f.body.getAttribute('data-queree-pagination');
            const generation = f.state.generation;
            f.state.location.searchParams.set('tracking', 'new-token');
            api.onMessage({ what: 'quereeSearchURLChanged' });
            assert.equal(f.state.generation, generation, 'Tracking-only notifications do not restart inspection');
            assert.equal(f.state.running, true);
            assert.equal(f.state.recorded.size, 1);
            assert.equal(f.state.paginationNext, next.href);
            assert.equal(f.state.paginationTarget, 30);
            assert.equal(f.state.paginationAuto, false);
            assert.equal(f.body.getAttribute('data-queree-pagination'), marker);
            assert.equal(f.root.querySelectorAll('.queree-appended-result').length, 1);
            if ( changed === 'query' ) { f.state.location.searchParams.set('q', 'different'); }
            if ( changed === 'mode' ) { f.state.location.searchParams.set(engine === 'Google' ? 'udm' : 'scope', 'different'); }
            if ( changed === 'offset' ) { f.state.location.searchParams.set(f.api.adapter.offsetParameter, '10'); }
            // Pagination may notice navigation before the background notification arrives.
            f.api.restorePagination();
            f.api.renderPagination();
            api.onMessage({ what: 'quereeSearchURLChanged' });
            assert.ok(f.state.generation > generation, changed);
            assert.equal(f.state.recorded.size, 0, 'Retire decisions from the previous search');
            assert.equal(f.state.paginationAuto, true);
            assert.equal(f.state.paginationTarget, 8);
            assert.equal(f.state.paginationNext, undefined);
            assert.equal(f.body.getAttribute('data-queree-pagination'), null);
            assert.equal(f.root.querySelectorAll('.queree-appended-result').length, 0);
            assert.equal(f.root.querySelectorAll(f.api.adapter.headingSelector).length, 1);
            const resetGeneration = f.state.generation;
            api.onMessage({ what: 'quereeSearchURLChanged' });
            assert.equal(f.state.generation, resetGeneration, 'Duplicate notifications cannot reset twice');
        }
    }
});

test('Brave preserves the boundary between original and appended pages in one scan', async () => {
    const f = fixture('Brave');
    const page = fixture('Brave');
    f.result('https://search.brave.com/go/v1#first');
    page.result('https://search.brave.com/go/v1#second');
    page.state.document.URL += '&offset=1';
    assert.equal(f.api.appendResultPage(page.state.document), 1);
    const h = searchInspection(f);
    const scan = h.scan();
    await settle();
    const [ batch ] = h.requests;
    const [ first, second ] = batch.request.items;
    assert.notEqual(first.bravePage, second.bravePage);
    batch.resolve([]);
    await scan;
});

test('A native Bing News replacement gets its answer before the batch ends', async () => {
    const f = fixture('Bing News');
    const url = 'https://news.example/article';
    const copy = f.result(url);
    copy.row.classList.add('queree-appended-result');
    f.result('https://news.example/other');
    const h = searchInspection(f);
    const pending = h.scan();
    await settle();
    const [ batch ] = h.requests;
    const native = f.result(url);
    await h.scan();
    const failed = { id: batch.request.items[0].id, ...failedDuplicate };
    h.progress(batch, failed);
    assert.equal(native.heading.querySelector('.queree-unresolved')?.textContent, 'Site returned HTTP 503');
    assert.equal(h.requests.length, 1);
    batch.resolve([failed, { id: batch.request.items[1].id, verdict: 'candidate' }]);
    await pending;
});

test('Bing News keeps an unresolved result labelled when a native card replaces a restored copy', async () => {
    const f = fixture('Bing News');
    const url = 'https://news.example/article';
    const copy = f.result(url);
    copy.row.classList.add('queree-appended-result');
    const label = element('span', 'Original reason');
    label.className = 'queree-unresolved';
    copy.heading.append(label);
    const h = searchInspection(f);
    f.state.restoreOnly = true;
    const restore = h.scan();
    await settle();
    const [ lookup ] = h.requests;
    assert.equal(lookup?.request.restoreOnly, true);
    lookup.resolve([ { id: lookup.request.items[0].id, verdict: 'uninspected', restored: true } ]);
    await restore;
    assert.equal(label.textContent, 'Original reason');
    const native = f.result(url);
    await h.scan();
    assert.deepEqual(f.root.children, [native.row]);
    assert.equal(native.heading.querySelector('.queree-unresolved')?.textContent, 'Original reason');
    assert.equal(h.requests.length, 1);
});

test('Bing replacing a hidden copy before restoration preserves hiding on a cache miss', async () => {
    const f = fixture('Bing News');
    const copy = f.result('https://news.example/old');
    copy.row.classList.add('queree-appended-result');
    copy.heading.dataset.quereeHidden = copy.anchor.href;
    const native = f.result(copy.anchor.href);
    const h = searchInspection(f);
    f.state.restoreOnly = true;
    const scan = h.scan();
    await settle();
    const [ lookup ] = h.requests;
    lookup.resolve([ { id: lookup.request.items[0].id, verdict: 'uninspected', restored: true } ]);
    await scan;
    assert.ok(f.state.selectorReasons.has(native.anchor.href));
});

test('A filter change supersedes a late restore, including a failed lookup', async () => {
    const f = fixture();
    const card = f.result('https://publisher.example/article');
    card.heading.dataset.quereeHidden = card.anchor.href;
    const h = searchInspection(f);
    f.state.restoreOnly = true;
    const restore = h.scan();
    await settle();
    f.state.onMessage({ what: 'quereeSettingsChanged', enabled: true, revision: 1, excludeAdvertisingSignals: false });
    await settle();
    const [ lookup ] = h.requests;
    lookup.resolve([ { id: lookup.request.items[0].id, verdict: 'unresolved', reasons: [ { kind: 'profile_unavailable' } ] } ]);
    await restore;
    assert.ok(f.state.selectorReasons.has(card.anchor.href));
    const recheck = h.scan();
    await settle();
    const live = h.requests[1];
    assert.equal(live.request.restoreOnly, false);
    live.resolve([ { id: live.request.items[0].id, verdict: 'candidate', shopping_signals: false } ]);
    await recheck;
    assert.ok(!f.state.selectorReasons.has(card.anchor.href));
});

test('A listed store stays hidden on restore even without a saved inspection', async () => {
    const f = fixture();
    const card = f.result('https://shop.example/');
    const h = searchInspection(f);
    f.state.restoreOnly = true;
    const scan = h.scan();
    await settle();
    const [ lookup ] = h.requests;
    lookup.resolve([ { id: lookup.request.items[0].id, verdict: 'uninspected', restored: true, shopping_signals: true } ]);
    await scan;
    assert.equal(f.state.selectorReasons.get(card.anchor.href), 'Hidden by setting: Shopping signals');
    f.state.onMessage({ what: 'quereeSettingsChanged', enabled: true, revision: 1, excludeAdvertisingSignals: false });
    await settle();
    const recheck = h.scan();
    await settle();
    const retry = h.requests[1];
    assert.deepEqual([ f.state.progressCompleted, f.state.progressTotal ], [ 0, 1 ]);
    retry.resolve([ { id: retry.request.items[0].id, verdict: 'unresolved', reasons: [ { kind: 'http_error' } ] } ]);
    await recheck;
    assert.ok(f.state.selectorReasons.has(card.anchor.href));
});

test('Restored hiding uses the saved reason, not a guess from Single-domain', async () => {
    const f = fixture();
    const card = f.result('https://publisher.example/article');
    card.heading.dataset.quereeHidden = card.anchor.href;
    const h = searchInspection(f);
    f.state.restoreOnly = f.state.requireSingleDomain = true;
    const restoring = h.scan();
    await settle();
    assert.equal(f.state.selectorReasons.get(card.anchor.href), 'Excluded by Quer.ee');
    const [ lookup ] = h.requests;
    lookup.resolve([ { id: lookup.request.items[0].id, ...adExclusion, cached: true } ]);
    await restoring;
    assert.equal(f.state.selectorReasons.get(card.anchor.href), 'Advertising');
});

test('Turning Q on after starting with it off checks the open search', async () => {
    const f = fixture();
    f.result('https://news.example/article');
    const h = searchInspection(f);
    f.state.enabled = false;
    f.state.restoreOnly = true;
    for ( const enabled of [ false, true ] ) {
        f.state.onMessage({ what: 'quereeSettingsChanged', enabled, revision: Number(enabled) });
    }
    await settle();
    assert.equal(h.requests[0].request.restoreOnly, false);
    h.requests[0].resolve([]);
});

test('An extension update restores filtering without visiting links or paging until More', async () => {
    const f = fixture('Brave');
    const relay = 'https://search.brave.com/go/v1#old';
    const card = f.result(relay, 'Birds');
    card.anchor.append(element('cite', 'https://birds.example \u203a count'));
    const live = searchInspection(f);
    const run = live.scan();
    await settle();
    const [ batch ] = live.requests;
    const [ item ] = batch.request.items;
    assert.equal(item.result_host, 'birds.example');
    assert.ok(!batch.request.restoreOnly);
    batch.resolve([ { id: item.id, ...adExclusion } ]);
    await run;
    const failed = f.result('https://search.brave.com/go/v1#bad');
    const label = element('span');
    label.className = 'queree-unresolved';
    label.dataset.reason = 'brave_expired';
    label.dataset.inspectionTabId = '42';
    label.setAttribute('role', 'button');
    failed.heading.append(label);
    const unknown = f.result('https://search.brave.com/go/v1#unknown');
    const known = f.result('https://known.example/');
    known.heading.dataset.quereeHidden = known.anchor.href;
    const fresh = fixture('Brave', f);
    const h = searchInspection(fresh);
    const restore = h.scan();
    await settle();
    const [ lookup ] = h.requests;
    assert.equal(lookup.request.restoreOnly, true);
    assert.equal(label.dataset.inspectionTabId, undefined);
    assert.equal(label.getAttribute('role'), null);
    assert.ok(fresh.state.selectorReasons.has(relay), 'Hide immediately, before any reply');
    assert.equal(lookup.request.items.length, 4, 'Use the same local lookup for all cards');
    lookup.resolve(lookup.request.items.map(({ id, url }) => url === known.anchor.href ? {
        id, verdict: 'exclude', reasons: [ { kind: 'source_category', category: 'commercial_corporate' } ],
    } : {
        id, verdict: 'uninspected', restored: true,
    }));
    await restore;
    assert.equal(unknown.heading.querySelector('.queree-unresolved')?.textContent, 'Not checked');
    assert.equal(card.heading.querySelector('.queree-unresolved'), null);
    assert.ok(fresh.state.selectorReasons.has(relay), 'An expired check does not unhide a filtered card');
    await h.scan();
    assert.equal(h.requests.length, 1);
    assert.equal(card.anchor.href, relay);
    fresh.state.restoreOnly = false; // More
    await fresh.state.refreshCharacteristic(false);
    assert.equal(failed.heading.querySelector('.queree-unresolved'), label);
    assert.equal(fresh.api.resultCounts().retained, 0);
    fresh.state.onMessage({ what: 'quereeSettingsChanged', enabled: true, revision: 1,
        excludeAdvertisingSignals: false });
    assert.ok(fresh.state.selectorReasons.has(known.anchor.href), 'Still excluded by Corporations');
    await settle();
    const liveCheck = h.scan();
    await settle();
    const retry = h.requests[1];
    assert.ok(!retry.request.restoreOnly, 'Explicit filter changes resume live inspections');
    assert.ok(fresh.state.selectorReasons.has(relay), 'Preserve hiding until the check finishes');
    assert.equal(retry.request.items.length, 3, 'Only the unresolved and unknown results need checking');
    retry.resolve(retry.request.items.map(({ id }) => ({ id, verdict: 'candidate', shopping_signals: false })));
    await liveCheck;
    assert.equal(fresh.state.selectorReasons.has(relay), false);
    assert.ok(fresh.state.selectorReasons.has(known.anchor.href));
});

test('A previous Not checked label does not prevent reuse on a subsequent update', async () => {
    const f = fixture();
    const card = f.result('https://example.org/news');
    for ( const hit of [ false, true ] ) {
        const fresh = fixture('Google', f);
        const h = searchInspection(fresh);
        fresh.state.restoreOnly = true;
        const scan = h.scan();
        await settle();
        const [ batch ] = h.requests;
        assert.ok(batch?.request.restoreOnly);
        const { id } = batch.request.items[0];
        batch.resolve([ hit ? { id, verdict: 'candidate', cached: true } :
            { id, verdict: 'uninspected', restored: true } ]);
        await scan;
        assert.equal(card.heading.querySelector('.queree-unresolved') === null, hit);
    }
});

test('Reinjection restores the saved frontier, target and pause while retaining appended rows', { timeout: 5000 }, async () => {
    for ( const automatic of [ true, false ] ) {
        for ( const hasNext of [ true, false ] ) {
            const f = readyToPage();
            f.state.paginationTarget = 30;
            const pending = f.api.maybeLoadMore();
            finishPage(f, resultPage(f, 'second', hasNext));
            await pending;
            if ( automatic === false ) {
                f.state.running = true;
                f.api.renderPagination();
                f.state.paginationButton.click({ isTrusted: true });
            }
            lifecycle(f).stop();
            // Browser/engine tracking changes must not invalidate the saved search.
            f.state.location.searchParams.set('ved', 'different-token');
            const fresh = fixture('Google', f);
            const next = hasNext ? 'https://www.google.com/search?q=pond&start=20' : null;
            assert.equal(fresh.state.paginationNext, next);
            assert.equal(fresh.state.paginationTarget, 12, 'Saved targets cannot exceed the visible frontier by more than one batch');
            assert.equal(fresh.state.paginationAuto, automatic);
            const items = Array.from(fresh.api.collect());
            assert.deepEqual(items.map(item => item.url), [
                'https://personal.example/first', 'https://personal.example/second',
            ]);
            for ( const item of items ) { fresh.state.recorded.set(item.url, { verdict: 'candidate', cached: true }); }
            const resumed = fresh.api.maybeLoadMore();
            await resumed;
            assert.equal(fresh.frames.length, 0);
            if ( hasNext ) {
                fresh.api.renderPagination();
                await fresh.state.paginationButton.click({ isTrusted: true });
                assert.equal(fresh.state.restoreOnly, false);
                assert.equal(fresh.frames[0].src, next, 'Resume at the frontier, not the original page-ten link');
                fresh.state.paginationButton.click({ isTrusted: true });
            }
            if ( hasNext === false ) {
                assert.equal(fresh.state.paginationButton?.textContent, 'No more results',
                    'An update must restore the exhausted paging button, not omit it');
                assert.equal(fresh.state.paginationButton.disabled, true);
            }
        }
    }
});

test('Restoration rejects a different query, offset, filter or a saved frontier that drops filters', () => {
    for ( const changed of [ 'query', 'offset', 'filter', 'frontier' ] ) {
        const f = readyToPage();
        f.state.location.searchParams.set('tbs', 'qdr:w');
        f.api.restorePagination();
        Object.assign(f.state, { paginationTarget: 30, paginationAuto: false,
            paginationNext: 'https://www.google.com/search?q=pond&tbs=qdr%3Aw&start=20' });
        f.api.renderPagination();
        if ( changed === 'query' ) { f.state.location.searchParams.set('q', 'different'); }
        if ( changed === 'offset' ) { f.state.location.searchParams.set('start', '10'); }
        if ( changed === 'filter' ) { f.state.location.searchParams.set('tbs', 'qdr:d'); }
        if ( changed === 'frontier' ) {
            const marker = JSON.parse(f.body.getAttribute('data-queree-pagination'));
            marker.next = 'https://www.google.com/search?q=pond&start=20';
            f.body.setAttribute('data-queree-pagination', JSON.stringify(marker));
        }
        const fresh = fixture('Google', f);
        assert.equal(fresh.state.paginationNext, undefined, changed);
        assert.equal(fresh.state.paginationTarget, 8, changed);
        assert.equal(fresh.state.paginationAuto, true, changed);
    }
});

for ( const engine of [ 'Google', 'Bing' ] ) {
    test(`${engine}: frame rejects results whose actual URL differs from the requested search`, async () => {
        for ( const field of [ 'origin', 'pathname', 'query', 'offset', 'missing offset' ] ) {
            const f = fixture(engine);
            const offset = f.api.adapter.offsetParameter;
            const requested = `${f.state.location.href}&${offset}=10`;
            const pending = f.api.loadNextResultPage(requested);
            const actual = new URL(requested);
            if ( field === 'origin' ) { actual.hostname = 'other.example'; }
            if ( field === 'pathname' ) { actual.pathname = '/other'; }
            if ( field === 'query' ) { actual.searchParams.set('q', 'different'); }
            if ( field === 'offset' ) { actual.searchParams.set(offset, '20'); }
            if ( field === 'missing offset' ) { actual.searchParams.delete(offset); }
            finishPage(f, resultPage(f, 'redirected'), actual.href);
            assert.equal(await pending, undefined, `${field} must match even when the document has result headings`);
            assert.equal(f.frames[0].parentElement, null);
            assert.equal(f.timers.size, 0);
        }
    });
}

for ( const firstPage of [ true, false ] ) {
    test(`Ordinary Bing finishes the partial ${firstPage ? 'first' : 'next'} page off-screen`, async () => {
        const f = firstPage ? fixture('Bing') : readyToPage('Bing');
        const marker = () => Object.assign(element('div'), { id: 'progContPlaceHolder', className: 'b_fpage' });
        if ( firstPage ) {
            f.result('https://personal.example/early');
            f.state.recorded.set('https://personal.example/early', { verdict: 'exclude' });
            f.root.append(marker());
        }
        const pending = f.api.maybeLoadMore();
        if ( firstPage ) { assert.equal(f.frames[0].src, f.state.location.href, 'No swipe or guessed Next URL'); }
        const page = fixture('Bing');
        page.result('https://personal.example/early');
        const loader = marker();
        page.root.append(loader);
        page.body.scrollHeight = 5000;
        let scrolls = 0;
        f.frames[0].contentWindow = { scrollTo(x, y) { assert.deepEqual([ x, y ], [ 0, 5000 ]); scrolls++; } };
        showPage(f, page);
        f.tick();
        assert.equal(scrolls, 1, 'A complete document can still need a hidden-frame scroll');
        assert.equal(f.imports.length, 0, 'Do not accept the partial page as the last page');
        loader.remove();
        page.result('https://personal.example/late');
        page.next('/search?q=pond&first=20').className = 'sb_halfnext';
        f.tick();
        await pending;
        assert.equal(f.imports.length, firstPage ? 1 : 2);
        assert.equal(f.state.paginationNext, 'https://www.bing.com/search?q=pond&first=20');
        const copy = f.root.lastElementChild;
        const markerAfter = element('div');
        f.root.append(markerAfter);
        const native = f.result('https://personal.example/late');
        f.api.collect();
        assert.equal(copy.isConnected, !firstPage, 'Only first-page copies are replaced on Bing web');
        assert.ok(f.root.children.at(-2) === (firstPage ? native.row : markerAfter));
    });
}

test('Only readable challenge evidence on a fetched page enables verification', async () => {
    for ( const [ engine, challenge, verified = false ] of [
        [ 'Google', '/sorry/index', true ], [ 'Bing', '/turing/challenge', true ],
        [ 'Brave', '/captcha', true ], [ 'Brave', '/captcha/slider', true ],
        [ 'Brave', '/captcha-debug' ], [ 'Brave', '/dev/captcha' ],
        [ 'Brave', 'https://other.example/captcha/slider' ],
        [ 'Google', 'form', true ], [ 'Google', 'unreadable' ], [ 'Google', 'neterror' ], [ 'Google', undefined ],
    ] ) {
        const f = readyToPage(engine);
        if ( engine === 'Brave' ) { f.state.paginationNext = f.state.location.href + '&offset=1'; }
        const retained = f.api.resultCounts().retained;
        const pending = f.api.maybeLoadMore();
        if ( challenge === 'unreadable' ) {
            Object.defineProperty(f.frames[0], 'contentDocument', { get() { throw Error('Permission denied'); } });
        } else if ( challenge === 'neterror' ) {
            showPage(f, fixture(engine)).URL = 'about:neterror?u=https://www.google.com/sorry/index';
        } else if ( challenge !== undefined ) {
            const page = fixture(engine);
            page.result('https://personal.example/not-a-usable-page');
            const doc = showPage(f, page);
            if ( challenge === 'form' ) {
                const query = doc.querySelector;
                doc.querySelector = selector => selector.includes('#captcha-form') ? element('form') : query(selector);
            } else {
                doc.URL = new URL(challenge, f.state.location).href;
            }
        }
        f.tick(verified ? 250 : 30000);
        await pending;
        const label = verified ? 'Verify to continue' : 'Next page unavailable. Retry';
        assert.equal(f.state.paginationButton.textContent, label);
        const restored = fixture(engine, f);
        restored.api.renderPagination();
        assert.equal(restored.state.paginationButton.textContent, label);
        assert.equal(f.state.paginationAuto, false);
        assert.equal(f.state.paginationLoading, false);
        assert.equal(f.frames[0].parentElement, null);
        assert.equal(f.timers.size, 0);
        await f.api.maybeLoadMore();
        assert.equal(f.frames.length, 1, 'No automatic retry loop after failure');
        assert.equal(f.api.resultCounts().retained, retained);
    }
});

test('Retry after reinjection keeps the failed page and original target', async () => {
    const f = readyToPage();
    const pending = f.api.maybeLoadMore();
    f.tick(30000);
    await pending;
    const fresh = fixture('Google', f);
    fresh.state.recorded = f.state.recorded;
    await fresh.api.maybeLoadMore();
    assert.equal(fresh.frames.length, 0);
    assert.equal(fresh.state.paginationButton.textContent, 'Next page unavailable. Retry');
    fresh.state.paginationButton.click({ isTrusted: true });
    assert.equal(fresh.state.paginationTarget, 8);
    assert.equal(fresh.frames[0].src, f.frames[0].src);
    fresh.state.paginationButton.click({ isTrusted: true });
    await settle();
});

test('Late navigation, filter or disable replies cannot append; tracking-only changes remain valid', async () => {
    for ( const changed of [ 'generation', 'enabled', 'query', 'offset', 'filter', 'tracking' ] ) {
        const f = readyToPage();
        const pending = f.api.maybeLoadMore();
        showPage(f, resultPage(f, 'stale'));
        if ( changed === 'generation' ) { f.state.generation += 1; }
        if ( changed === 'enabled' ) { f.state.enabled = false; }
        if ( changed === 'query' ) { f.state.location.searchParams.set('q', 'different'); }
        if ( changed === 'offset' ) { f.state.location.searchParams.set('start', '10'); }
        if ( changed === 'filter' ) { f.state.location.searchParams.set('tbs', 'qdr:d'); }
        if ( changed === 'tracking' ) { f.state.location.searchParams.set('ved', 'different-token'); }
        f.tick();
        await pending;
        assert.equal(f.api.collect().length, changed === 'tracking' ? 2 : 1, changed);
        assert.equal(f.state.scans, changed === 'tracking' ? 1 : 0, changed);
        assert.equal(f.frames[0].parentElement, null);
    }
});

test(`Google: Retry preserves the requested page when the insertion root disappears`, async () => {
    const f = readyToPage();
    const pending = f.api.maybeLoadMore();
    const requested = f.frames[0].src;
    const page = resultPage(f, 'second', true);
    showPage(f, page);
    f.root.remove();
    f.panelRoot.remove();
    f.body.querySelector(f.api.adapter.nextSelector).remove();
    f.tick();
    await pending;
    assert.equal(f.state.paginationNext, requested);
    assert.equal(f.state.paginationButton.textContent, 'Next page unavailable. Retry');
    assert.equal(f.state.scans, 0);
    assert.equal(f.imports.length, 0, 'Do not append outside the collectible result root');

    f.body.append(f.panelRoot);
    f.panelRoot.append(f.root);
    f.state.paginationButton.click({ isTrusted: true });
    assert.equal(f.state.paginationTarget, 8);
    assert.equal(f.frames[1].src, requested);
    finishPage(f, page);
    await settle();
    assert.deepEqual(Array.from(f.api.collect(), item => item.url),
        [ 'https://personal.example/first', 'https://personal.example/second' ]);
    assert.equal(f.state.paginationNext, new URL(page.body.querySelector(f.api.adapter.nextSelector).href, requested).href);
    assert.equal(f.state.scans, 1);
});

test('Five slow title taps toggle debug, with pauses resetting the count', () => {
    let click;
    let toggles = 0;
    assert.match(source, /bindDebugGesture\(panel\.querySelector\('strong'\)\)/);
    const bind = vm.runInNewContext(helper('bindDebugGesture') + ';bindDebugGesture', {
        vAPI: { messaging: { send(channel, message) {
            assert.equal(channel, 'queree');
            assert.equal(message.what, 'toggleKeepUnresolvedTabs');
            toggles += 1;
        } } },
    });
    bind({ addEventListener(type, callback) { assert.equal(type, 'click'); click = callback; } });
    const tap = (timeStamp, isTrusted = true) => click({ timeStamp, isTrusted });
    tap(0);
    tap(100);
    assert.equal(toggles, 0, 'A double-tap is not the debug gesture');
    for ( const time of [ 5000, 6500, 8000, 9500 ] ) { tap(time); }
    assert.equal(toggles, 0);
    tap(10000, false);
    assert.equal(toggles, 0, 'Synthetic clicks do not count');
    tap(11000);
    assert.equal(toggles, 1, 'Five taps spaced 1.5 seconds apart enable debug');
    for ( const time of [ 15000, 17000, 19000, 21000, 23000 ] ) { tap(time); }
    assert.equal(toggles, 2, 'The same slow gesture disables debug');
    for ( const time of [ 27000, 29000, 31000, 33000, 37000 ] ) { tap(time); }
    assert.equal(toggles, 2, 'A long pause starts a new gesture');
});

test('Unrelated redraws cannot postpone an unreadable-page status past its deadline', async () => {
    const f = fixture();
    const api = lifecycle(f);
    let notify, now = 0, next = 0;
    const timers = new Map();
    Object.assign(f.state, {
        enabled: false, emptyStored: false, emptyStartedAt: undefined,
        sourceSettleDelay: 5000, unknownSourceDeadline: 120000,
        Date: { now: () => now }, panel: undefined, status: {}, adapter: { name: 'Google' },
        setTimeout(fn, ms) { timers.set(++next, { fn, due: now + ms }); return next; },
        clearTimeout(id) { timers.delete(id); },
        hasResultAnchor: () => false, emptySourceStatus: () => 'unrecognized_markup',
        ensurePanel() {}, MutationObserver: class { constructor(fn) { notify = fn; } observe() {} },
    });
    f.state.scheduleEmptyResult = vm.runInNewContext(helper('scheduleEmptyResult') + ';scheduleEmptyResult', f.state);
    f.state.scan = f.state.scheduleScan = () => f.state.scheduleEmptyResult();
    api.start();
    for (now = 1000; now <= 120000; now += 1000) {
        if (now % 4000 === 0) { notify([{ target: f.body }]); }
        for (const [id, timer] of timers) {
            if (timer.due > now) { continue; }
            timers.delete(id);
            await timer.fn();
        }
    }
    assert.equal(f.state.status.textContent, 'Google results could not be read');
});

test('An open search recovers when Firefox injects Q before the background listens', async () => {
    const f = fixture();
    const startup = readFileSync(new URL('../../src/js/scriptlets/should-inject-contentscript.js', import.meta.url), 'utf8');
    const calls = [];
    const { window } = f.state;
    window.addEventListener = window.removeEventListener = () => {};
    f.state.document.addEventListener = () => {};
    f.state.browser = { extension: {}, runtime: { onMessage: { addListener() {} } } };
    f.state.vAPI = { uBO: true, shutdown: { add() {} }, messaging: {
        async send(channel, { what }) {
            calls.push(what);
            if ( calls.length === 1 ) { return null; } // uBO serializes callback() as null.
            if ( calls.length === 2 ) { return; }
            return what === 'getSearchContext' ? { layouts } : { enabled: false, revision: 1 };
        },
    } };
    const context = vm.createContext(f.state);
    const loading = vm.runInContext(source, context);
    await settle();
    assert.equal(calls.length, 2);
    assert.equal(vm.runInContext(startup, context), false, 'Do not inject uBO twice');
    await loading;
    assert.deepEqual(calls.slice(2), [ 'getSearchContext', 'getSettings' ]);
    vm.runInContext(startup, context);
    await settle();
    assert.equal(calls.length, 4, 'Only restart an unfinished initialization');
});

test('Mobile Q recovers two Backs during startup and checks the timer only on trusted taps', { timeout: 5000 }, async () => {
    const f = fixture();
    const url = 'https://www.google.com/goto?url=known';
    f.api.renderPagination();
    let card, localOnly;
    const requests = [];
    const copied = [];
    const visibility = [];
    const unchecked = { mobile: true, tabsReady: true, ready: false, background: 'unchecked' };
    let layoutRequests = 0;
    let current = { ...unchecked, revision: 1 };
    let reply;
    let onPageShow;
    const { document, window } = f.state;
    const createElement = document.createElement;
    Object.assign(document, {
        addEventListener(type, listener) { if ( type === 'visibilitychange' ) { visibility.push(listener); } },
        getElementById: id => document.querySelector(`#${id}`),
        createElement(tag) {
            const node = createElement(tag);
            if ( tag === 'aside' ) {
                Object.defineProperty(node, 'innerHTML', { set() {
                    const actions = element('div');
                    actions.className = 'queree-actions';
                    actions.append(element('button', 'Show excluded'));
                    this.append(element('strong', 'Quer.ee'), element('span'), actions);
                } });
            }
            return node;
        },
    });
    f.panelRoot.prepend = node => f.panelRoot.insertBefore(node, f.panelRoot.children[0]);
    window.addEventListener = (type, listener) => { if ( type === 'pageshow' ) { onPageShow = listener; } };
    window.removeEventListener = () => {};
    let lostReply;
    Object.assign(f.state, {
        navigator: { clipboard: { async writeText(text) { copied.push(text); } } },
        MutationObserver: class { observe() {} },
        browser: { extension: { inIncognitoContext: false }, runtime: { onMessage: { addListener() {} } } },
        vAPI: { shutdown: { add() {} }, messaging: {
            destroyPort() { lostReply?.(); },
            async send(channel, message) {
                assert.equal(channel, 'queree');
                if ( message.what === 'getSearchContext' ) {
                    if ( ++layoutRequests <= 2 ) { return new Promise(resolve => { lostReply = resolve; }); }
                    return { layouts };
                }
                if ( message.what === 'getSettings' ) {
                    card ??= f.result(url);
                    return { enabled: true, revision: 1, mobileInspection: current };
                }
                if ( message.what === 'takeRestoredInspectionDecisions' ) {
                    return [];
                }
                if ( message.what === 'inspectResults' ) {
                    localOnly = message.restoreOnly;
                    return [ { id: message.items[0].id, url, verdict: 'candidate', checks_complete: true, matched_by_title: true } ];
                }
                requests.push({ ...message });
                return current = { ...reply, revision: current.revision + 1 };
            },
        } },
    });
    const loading = vm.runInNewContext(source, f.state);
    onPageShow({ persisted: true });
    await settle();
    onPageShow({ persisted: true });
    await loading;
    assert.equal(layoutRequests, 3, 'Both lost replies must be retried before examining the document');
    await settle();
    assert.equal(localOnly, true, 'Saved search survives a redraw with temporarily missing cards');
    const panel = document.querySelector('#queree-results-control');
    const show = panel.querySelector('.queree-actions').querySelector('button');
    const prediction = card.heading.querySelector('.queree-matched-by-title');
    assert.equal(prediction.textContent, 'Matched by title');
    assert.equal(panel.querySelector('span').textContent, '0 excluded, 0 unresolved');
    const css = document.getElementById('queree-results-style').textContent;
    assert.match(css, /\.queree-matched-by-title \{ display: none; \}/);
    assert.match(css, /#queree-results-control\.queree-show-excluded\) \.queree-matched-by-title \{ display: block; \}/);
    assert.equal(panel.matches('.queree-show-excluded'), false);
    await show.click({ isTrusted: true });
    assert.equal(panel.matches('.queree-show-excluded'), true);
    assert.equal(show.textContent, 'Hide excluded');
    const q = document.querySelector('.queree-mobile-q');
    panel.remove();
    async function returnToSearch() {
        document.hidden = true;
        await Promise.all(visibility.map(listener => listener()));
        document.hidden = false;
        await Promise.all(visibility.map(listener => listener()));
        await onPageShow({ persisted: true });
        await settle();
    }
    async function tap(next) {
        reply = next;
        q.click({ isTrusted: true });
        await settle();
    }

    await returnToSearch();
    f.tick();
    await settle();
    assert.equal(document.querySelector('#queree-results-control.queree-show-excluded'), panel);
    await show.click({ isTrusted: true });
    assert.equal(panel.matches('.queree-show-excluded'), false);
    assert.equal(q.dataset.needed, 'true', 'A fresh unchecked search has an amber Q');
    q.click({ isTrusted: false });
    await settle();
    assert.deepEqual(requests, [], 'A synthesized click does not check');
    assert.deepEqual(copied, [], 'Only a trusted tap copies the settings address');

    const settingsURL = 'chrome://geckoview/content/config.xhtml?filter=dom.suspend_inactive.enabled';
    const prepare = { what: 'prepareMobileInspections' };
    await tap({ ...unchecked, background: 'paused' });
    assert.deepEqual(copied, [ settingsURL ]);
    assert.deepEqual(requests, [ prepare ]);
    await returnToSearch();
    assert.deepEqual(copied, [ settingsURL ], 'Returning does not copy again');
    assert.deepEqual(requests, [ prepare ], 'Returning does not retest');
    await tap({ ...unchecked, background: 'running', ready: true });
    assert.deepEqual(requests, [ prepare, prepare ], 'A later trusted tap explicitly retests');
});

test('Synthesized More and Stop clicks cannot request or cancel another page', async () => {
    const f = readyToPage();
    f.api.renderPagination();
    f.state.paginationButton.click({ isTrusted: false });
    assert.equal(f.frames.length, 0);
    const pending = f.api.maybeLoadMore();
    f.state.paginationButton.click({ isTrusted: false });
    assert.equal(f.state.paginationAuto, true);
    assert.notEqual(f.frames[0].parentElement, null);
    f.state.paginationButton.click({ isTrusted: true });
    await pending;
});

test('Long result lists keep every exclusion within bounded stylesheet batches', async () => {
    const changes = [];
    const context = {
        selectorReasons: new Map(), exclusionStylesheets: new Map(), excludedVisible: false,
        maxExcludedSelectors: 256, maxExclusionCSSLength: 64 * 1024,
        stylesheetOperation: Promise.resolve(), hidingUnavailable: false,
        async changeStylesheets(add, remove) { changes.push({ add, remove }); },
    };
    const names = [ 'exclusionCSS', 'exclusionMarkerCSS', 'addExclusionSelectors' ];
    const api = vm.runInNewContext(names.map(helper).join('\n') + `;({ ${names.join(', ')} })`, context);
    const entries = Array.from({ length: 1100 }, (_, index) => [ `#result-${index}`, 'Advertising' ]);
    await api.addExclusionSelectors(entries);
    assert.equal(context.hidingUnavailable, false);
    assert.equal(context.selectorReasons.size, entries.length);
    assert.equal(context.exclusionStylesheets.size, 5);
    assert.ok(changes[0].add.every(css => css.length <= context.maxExclusionCSSLength));
    for ( const [ selector ] of entries ) {
        assert.ok(changes[0].add.some(css => css.includes(`${selector},`) || css.includes(`${selector})`)));
    }
    const previous = Array.from(context.exclusionStylesheets.keys());
    await api.addExclusionSelectors([], true);
    assert.deepEqual(Array.from(changes[1].remove), previous);
    assert.equal(context.exclusionStylesheets.size, 0);
    await api.addExclusionSelectors([ ['#' + 'x'.repeat(17000), 'Advertising'],
        ['#' + 'y'.repeat(17000), 'Shopping'] ]);
    assert.equal(context.exclusionStylesheets.size, 2, 'Character limits split batches before the selector-count limit');
    assert.equal(context.hidingUnavailable, false);
    assert.ok(changes[2].add.every(css => css.length <= context.maxExclusionCSSLength));
});
