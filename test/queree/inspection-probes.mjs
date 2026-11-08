import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = name => readFileSync(new URL(
    `../../src/js/queree/${name}.js`, import.meta.url
), 'utf8');

const scrollSource = source('scroll');
const scroll = { scrollTop: 0, scrollHeight: 1000 };
let allowScroll = true;
const scrollContext = vm.createContext({
    document: { scrollingElement: scroll },
    window: {
        innerHeight: 100,
        scrollY: 0,
        scrollTo({ top, behavior }) {
            assert.equal(behavior, 'instant', 'Do not inherit CSS smooth scrolling');
            if ( allowScroll ) { scroll.scrollTop = top; }
        },
    },
});
let result = vm.runInContext(scrollSource, scrollContext);
assert.equal(result.moved, true);
assert.equal(result.atEnd, false);
assert.equal(scroll.scrollTop, 90);
allowScroll = false;
result = vm.runInContext(scrollSource, scrollContext);
assert.equal(result.moved, false, 'A canceled scroll is not reported as progress');
assert.equal(result.atEnd, false);
allowScroll = true;
scroll.scrollTop = 880;
result = vm.runInContext(scrollSource, scrollContext);
assert.equal(result.moved, true);
assert.equal(result.atEnd, true);
result = vm.runInContext(scrollSource, scrollContext);
assert.equal(result.moved, false);
assert.equal(result.atEnd, true);

console.log('Passed: inspection scrolling measures actual movement');

const rootsSource = source('inspection-dom');
const readinessSource = source('readiness');
const makeElement = (doc, localName = 'div') => ({
    ownerDocument: doc,
    localName,
    shown: true,
    busy: false,
    checkVisibility: function() { return this.shown; },
    closest: () => null,
    matches: function() { return this.busy; },
    querySelectorAll: () => [],
});
const makeScope = (doc, host) => {
    const scope = {
        ownerDocument: doc,
        host,
        elements: [],
        text: [],
        media: [],
        busy: false,
        visits: 0,
        querySelector: function() { return this.busy ? {} : null; },
        querySelectorAll(selector) {
            if ( selector === '*' ) { this.visits += 1; return this.elements; }
            if ( selector === 'img, svg, video' ) { return this.media; }
            return [];
        },
    };
    if ( doc === undefined ) {
        scope.readyState = 'complete';
        scope.defaultView = { frameElement: null };
        scope.body = makeElement(scope, 'body');
        scope.body.querySelectorAll = selector => scope.querySelectorAll(selector);
        scope.createTreeWalker = container => {
            const nodes = (container === scope.body ? scope : container).text;
            let index = 0;
            return {
                nextNode() {
                    if ( index === nodes.length ) { return false; }
                    this.currentNode = nodes[index++];
                    return true;
                },
            };
        };
    }
    return scope;
};
let now = 1000;
let observer;
const top = makeScope();
const closedHost = makeElement(top);
const closed = makeScope(top, closedHost);
closedHost.shadowRoot = null;
closedHost.openOrClosedShadowRoot = closed;
const frameElement = makeElement(top, 'iframe');
const frame = makeScope();
frame.defaultView.frameElement = frameElement;
frameElement.contentDocument = frame;
const nestedHost = makeElement(frame);
const nested = makeScope(frame, nestedHost);
nestedHost.openOrClosedShadowRoot = nested;
const nestedFrameElement = makeElement(frame, 'frame');
const nestedFrame = makeScope();
nestedFrame.defaultView.frameElement = nestedFrameElement;
nestedFrameElement.contentDocument = nestedFrame;
const inaccessibleFrame = makeElement(top, 'iframe');
Object.defineProperty(inaccessibleFrame, 'contentDocument', {
    get() { throw new Error('Cross-origin access denied'); },
});
const opaqueFrame = { ...makeElement(top, 'iframe'), contentDocument: null };
top.elements = [ closedHost, inaccessibleFrame, opaqueFrame ];
closed.elements = [ frameElement ];
frame.elements = [ nestedHost ];
nested.elements = [ nestedFrameElement ];
// Repeated exposure must not duplicate a scope or recurse forever.
nestedFrame.elements = [ { localName: 'frame', contentDocument: top } ];
const context = vm.createContext({
    document: top,
    location: { href: 'https://personal.example/top' },
    NodeFilter: { SHOW_TEXT: 4 },
    Date: { now: () => now },
    MutationObserver: class {
        constructor(callback) { observer = this; this.callback = callback; this.targets = new Map(); }
        disconnect() { this.targets.clear(); }
        observe(root, options) { this.targets.set(root, options); }
        mutate(root, attributeName) {
            const options = this.targets.get(root);
            if ( options && (!attributeName || options.attributeFilter.includes(attributeName)) ) {
                this.callback();
            }
        }
    },
});
assert.throws(() => vm.runInContext(readinessSource, context), /__quereeInspectionRoots/,
    'Readiness also requires the shared helper');
assert.equal(vm.runInContext(rootsSource, context), undefined,
    'Initializer must not return a function or DOM object through Firefox executeScript');
const scopes = Array.from(context.__quereeInspectionRoots());
assert.deepEqual(scopes, [ top, closed, frame, nested, nestedFrame ]);
assert.equal(scopes.every(root => root.visits === 1), true, 'Visit each reachable scope once');
result = vm.runInContext(readinessSource, context);
assert.equal(result.url, context.location.href);
assert.equal(result.complete, true, 'Inaccessible frames do not force DOM readiness unresolved');
assert.equal(result.content, false, 'An empty shadow/frame tree is not content');
assert.equal(result.quietFor, 0);
assert.deepEqual(Array.from(observer.targets.keys()), scopes);
now += 100;
result = vm.runInContext(readinessSource, context);
assert.equal(result.quietFor, 100, 'An unchanged root set does not reset quiet time');

// Text directly under a shadow root has no parentElement.
closed.text = [ { textContent: 'Shadow-only article', parentElement: null } ];
assert.equal(vm.runInContext(readinessSource, context).content, true);
closedHost.shown = false;
assert.equal(vm.runInContext(readinessSource, context).content, false,
    'A hidden shadow host cannot establish visible content');
closedHost.shown = true;
closed.text = [];
nestedFrame.text = [ { textContent: 'Nested frame article', parentElement: nestedFrame.body } ];
assert.equal(vm.runInContext(readinessSource, context).content, true);
frameElement.shown = false;
assert.equal(vm.runInContext(readinessSource, context).content, false,
    'Frame content must be visible through every embedding frame');
frameElement.shown = true;
frame.readyState = 'loading';
assert.equal(vm.runInContext(readinessSource, context).complete, false);
frame.readyState = 'complete';
for ( const root of scopes ) {
    root.busy = true;
    assert.equal(vm.runInContext(readinessSource, context).busy, true);
    root.busy = false;
}
closedHost.busy = true;
assert.equal(vm.runInContext(readinessSource, context).busy, true);
closedHost.busy = false;
for ( const root of scopes ) {
    now += 100;
    observer.mutate(root);
    assert.equal(vm.runInContext(readinessSource, context).quietFor, 0,
        'Mutations in every scope reset quiet time');
    for ( const name of [ 'href', 'rel' ] ) {
        now += 100;
        observer.mutate(root, name);
        assert.equal(vm.runInContext(readinessSource, context).quietFor, 0,
            `${name} changes in every scope reset quiet time`);
    }
}

const laterHost = makeElement(frame);
const later = makeScope(frame, laterHost);
laterHost.openOrClosedShadowRoot = later;
frame.elements.push(laterHost);
now += 100;
assert.equal(vm.runInContext(readinessSource, context).quietFor, 0,
    'A shadow attached without a light-DOM mutation is discovered on the next poll');
assert.equal(observer.targets.has(later), true);
const replacement = makeScope();
replacement.defaultView.frameElement = frameElement;
frameElement.contentDocument = replacement;
now += 100;
assert.equal(vm.runInContext(readinessSource, context).quietFor, 0,
    'A same-origin frame navigation replaces its observed document');
assert.equal(observer.targets.has(replacement), true);
assert.equal(observer.targets.has(frame), false);
assert.equal(observer.targets.has(later), false, 'Detached roots no longer retain observers');
assert.equal(vm.runInContext(readinessSource, context).content, false);
const image = { ...makeElement(replacement, 'img'), complete: false, naturalWidth: 10 };
replacement.media = [ image ];
assert.equal(vm.runInContext(readinessSource, context).content, false);
image.complete = true;
assert.equal(vm.runInContext(readinessSource, context).content, true,
    'Loaded media in a frame can establish visible content');
image.shown = false;
assert.equal(vm.runInContext(readinessSource, context).content, false);
top.text = [ { textContent: 'Top article still works', parentElement: top.body } ];
assert.equal(vm.runInContext(readinessSource, context).content, true);
console.log('Passed: shared shadow/frame discovery, visible readiness and quiet observation follow current roots');
