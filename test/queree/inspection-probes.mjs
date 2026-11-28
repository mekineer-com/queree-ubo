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
assert.equal(scroll.scrollTop, 90);
allowScroll = false;
result = vm.runInContext(scrollSource, scrollContext);
assert.equal(result.moved, false, 'A canceled scroll is not reported as progress');
allowScroll = true;
scroll.scrollTop = 880;
result = vm.runInContext(scrollSource, scrollContext);
assert.equal(result.moved, true);
result = vm.runInContext(scrollSource, scrollContext);
assert.equal(result.moved, false);

console.log('Passed: inspection scrolling measures actual movement');

const rootsSource = source('inspection-dom');
const readinessSource = source('readiness');
const makeElement = (doc, localName = 'div') => ({
    ownerDocument: doc,
    localName,
    shown: true,
    busy: false,
    style: { display: 'block', visibility: 'visible', opacity: '1', contentVisibility: 'visible' },
    getRootNode: () => doc,
    checkVisibility({ checkVisibilityCSS }) {
        const { display, visibility, opacity, contentVisibility } = this.style;
        return this.shown && display !== 'none' && opacity !== '0' &&
            contentVisibility !== 'hidden' && (!checkVisibilityCSS || visibility === 'visible');
    },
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
        scope.defaultView = {
            frameElement: null,
            getComputedStyle: element => element.style,
        };
        scope.createRange = () => ({
            selectNodeContents(node) { this.node = node; },
            getClientRects() { return this.node.rects; },
        });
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
const top = makeScope();
const closedHost = makeElement(top);
const closed = makeScope(top, closedHost);
closedHost.shadowRoot = null;
closedHost.openOrClosedShadowRoot = closed;
const frameElement = makeElement(top, 'iframe');
const frame = makeScope();
frame.defaultView.frameElement = frameElement;
frameElement.contentDocument = frame;
const inaccessibleFrame = makeElement(top, 'iframe');
Object.defineProperty(inaccessibleFrame, 'contentDocument', {
    get() { throw new Error('Cross-origin access denied'); },
});
const opaqueFrame = { ...makeElement(top, 'iframe'), contentDocument: null };
top.elements = [ closedHost, inaccessibleFrame, opaqueFrame ];
closed.elements = [ frameElement ];
const context = vm.createContext({
    document: top,
    location: { href: 'https://personal.example/top' },
    NodeFilter: { SHOW_TEXT: 4 },
});
assert.throws(() => vm.runInContext(readinessSource, context), /__quereeInspectionRoots/,
    'Readiness also requires the shared helper');
assert.equal(vm.runInContext(rootsSource, context), undefined,
    'Initializer must not return a function or DOM object through Firefox executeScript');
const scopes = Array.from(context.__quereeInspectionRoots());
assert.deepEqual(scopes, [ top, closed, frame ]);
assert.equal(scopes.every(root => root.visits === 1), true, 'Visit each reachable scope once');
result = vm.runInContext(readinessSource, context);
assert.equal(result.url, context.location.href);
assert.equal(result.complete, true, 'Inaccessible frames do not force DOM readiness unresolved');
assert.equal(result.content, false, 'An empty shadow/frame tree is not content');
// Text directly under a shadow root has no parentElement.
closed.text = [ { textContent: 'Shadow-only article', parentElement: null } ];
assert.equal(vm.runInContext(readinessSource, context).content, true);
closedHost.shown = false;
assert.equal(vm.runInContext(readinessSource, context).content, false,
    'A hidden shadow host cannot establish visible content');
closedHost.shown = true;
closed.text = [];
frame.text = [ { textContent: 'Nested frame article', parentElement: frame.body } ];
assert.equal(vm.runInContext(readinessSource, context).content, true);
frameElement.shown = false;
assert.equal(vm.runInContext(readinessSource, context).content, false,
    'Frame content must be visible through every embedding frame');
frameElement.shown = true;
frame.readyState = 'loading';
assert.equal(vm.runInContext(readinessSource, context).complete, true, 'An unfinished frame does not veto the top document');
frame.readyState = 'complete';
top.readyState = 'interactive';
assert.equal(vm.runInContext(readinessSource, context).complete, true,
    'A parsed document can be inspected while optional resources are still loading');
top.readyState = 'loading';
assert.equal(vm.runInContext(readinessSource, context).complete, false);
top.readyState = 'complete';
frame.text = [];
const content = () => vm.runInContext(readinessSource, context).content;
const wrapper = makeElement(top);
const inner = makeElement(top);
for ( const element of [ wrapper, inner ] ) {
    element.shown = false;
    element.style.display = 'contents';
}
wrapper.parentElement = top.body;
inner.parentElement = wrapper;
const text = {
    textContent: 'Text in nested boxless wrappers',
    parentElement: inner,
    rects: [ { width: 100, height: 16 } ],
};
top.text = [ text ];
assert.equal(content(), true, 'Rendered text needs no box on its parent');
inner.style.visibility = 'hidden';
assert.equal(content(), false, 'Hidden text cannot establish readiness');
inner.style.visibility = 'visible';
wrapper.style.opacity = '0';
assert.equal(content(), false, 'Opacity on a boxless ancestor still hides text');
wrapper.style.opacity = '1';
text.rects = [];
assert.equal(content(), false, 'Unrendered text cannot establish readiness');
