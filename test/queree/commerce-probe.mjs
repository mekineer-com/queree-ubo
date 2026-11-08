import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../src/js/queree/commerce-probe.js', import.meta.url), 'utf8');
const rootsSource = readFileSync(new URL('../../src/js/queree/inspection-dom.js', import.meta.url), 'utf8');
const document = {
    defaultView: { frameElement: null },
    documentElement: { outerHTML: '<html><body>Fictional article</body></html>' },
    querySelector: () => null,
    querySelectorAll(selector) {
        return selector.includes('[rel~="sponsored"]') ? links : [];
    },
};
const links = [ false, true, true, true, true ].map((visible, index) => ({
    ownerDocument: document,
    href: `https://merchant.example/product-${index}`,
    checkVisibility(options) {
        assert.equal(options.opacityProperty, true);
        assert.equal(options.visibilityProperty, true);
        return visible;
    },
}));
const context = vm.createContext({
    __quereeCommerceSignals: { dom: [], js: [ 'wc_add_to_cart_params' ] },
    document,
    location: { href: 'https://personal.example/article', origin: 'https://personal.example' },
    URL,
    wrappedJSObject: { wc_add_to_cart_params: {} },
});
assert.throws(() => vm.runInContext(source, context), /__quereeInspectionRoots/,
    'A missing shared helper is an injection error, not a light-DOM fallback');
vm.runInContext(rootsSource, context);
let result = vm.runInContext(source, context);
assert.deepEqual(Array.from(result.sponsoredLinks), links.slice(1, 4).map(link => link.href),
    'Hidden template links do not count or displace visible sponsored evidence');
assert.equal(result.jsGlobals.wc_add_to_cart_params, 'defined', 'Read page globals through the Xray wrapper');
assert.deepEqual(Array.from(result.activeCommerce), [ 'add-to-cart-api' ]);
context.wrappedJSObject = {};
assert.equal(vm.runInContext(source, context).jsGlobals.wc_add_to_cart_params, undefined);
Object.defineProperty(context.wrappedJSObject, 'wc_add_to_cart_params', {
    get() { throw new Error('Page getter failed'); },
});
result = vm.runInContext(source, context);
assert.equal(result.jsGlobals.wc_add_to_cart_params, undefined);
assert.equal(result.sponsoredLinks.length, 3, 'An inaccessible page global does not discard other evidence');
links.splice(1);
assert.equal(vm.runInContext(source, context).sponsoredLinks.length, 0,
    'A hidden link alone is not declared promotion evidence');
console.log('Passed: commerce collection ignores hidden sponsored links and reads page globals safely');

const purchaseSelectors = [
    '[name="add-to-cart"]', '[data-product_id]',
    '.add_to_cart_button', '[class*="add-to-cart" i]',
];
for ( const selector of [ ...purchaseSelectors, 'a[href="/cart"]', 'a[href="/checkout"]' ] ) {
    context.document.querySelector = query => query.split(',').includes(selector) ? {} : null;
    assert.deepEqual(Array.from(vm.runInContext(source, context).activeCommerce),
        purchaseSelectors.includes(selector) ? [ 'add-to-cart' ] : [], selector);
}
context.document.querySelector = () => null;

for ( const name of [ 'Handmade bowl', 'Cuenco artesanal', '\u624b\u4f5c\u308a\u306e\u5668' ] ) {
    const product = { '@type': 'Product', name, offers: { '@type': 'Offer', price: '12.00' } };
    context.document.querySelectorAll = selector => selector === 'script[type="application/ld+json"]'
        ? [ { textContent: JSON.stringify(product) } ] : [];
    result = vm.runInContext(source, context);
    assert.deepEqual(Array.from(result.activeCommerce), [ 'merchant-offer' ],
        'Product-offer markup needs neither a cart nor recognized software or English text');
}

const makeScope = (html, host) => {
    const elements = new Map();
    return {
        host,
        defaultView: { frameElement: null, wrappedJSObject: {} },
        documentElement: { outerHTML: html },
        innerHTML: html,
        elements,
        querySelector: selector => elements.get(selector)?.[0] || null,
        querySelectorAll: selector => elements.get(selector) || [],
    };
};
const top = makeScope('<html>Top article</html>');
const shadow = makeScope('<a>Closed shadow evidence</a>', {});
const frame = makeScope('<html>Same-origin frame</html>');
const nested = makeScope('<p>Frame shadow evidence</p>', {});
const frameElement = {
    localName: 'iframe', contentDocument: frame, ownerDocument: top,
    checkVisibility: () => true,
};
frame.defaultView.frameElement = frameElement;
frame.defaultView.wrappedJSObject = { wc_add_to_cart_params: {} };
top.elements.set('*', [ { openOrClosedShadowRoot: shadow } ]);
shadow.elements.set('*', [ frameElement ]);
frame.elements.set('*', [ { openOrClosedShadowRoot: nested } ]);
const link = (doc, href) => ({ ownerDocument: doc, href, checkVisibility: () => true });
const anchorSelector = 'a[href],area[href]';
const sponsoredSelector = 'a[href][rel~="sponsored"],area[href][rel~="sponsored"]';
shadow.elements.set(anchorSelector, [ link(top, 'https://referral.example/shadow#fragment') ]);
frame.elements.set(anchorSelector, [ link(frame, 'https://referral.example/frame') ]);
nested.elements.set(sponsoredSelector, [ link(frame, 'https://merchant.example/sponsored') ]);
nested.elements.set('script[type="application/ld+json"]', [ { textContent: JSON.stringify({
    '@type': 'Product', offers: { '@type': 'Offer', price: 12 },
}) } ]);
shadow.elements.set('script', [ { src: 'https://assets.example/shadow.js' } ]);
frame.elements.set('script', [ { textContent: 'frameShoppingSoftware = true;' } ]);
nested.elements.set('link[rel~="stylesheet"][href]', [ { href: 'https://assets.example/store.css' } ]);
const meta = content => ({ getAttribute: () => 'generator', content });
top.elements.set('meta[name],meta[property]', [ meta('Article generator') ]);
nested.elements.set('meta[name],meta[property]', [ meta('Frame shop generator') ]);
nested.elements.set('.shopping-widget', [ {} ]);
context.document = top;
context.__quereeCommerceSignals.dom = [ '.shopping-widget' ];
context.wrappedJSObject = {};
result = vm.runInContext(source, context);
assert.equal(result.url, context.location.href, 'Frame evidence retains the top document identity');
assert.deepEqual(Array.from(result.outboundURLs), [
    'https://referral.example/shadow', 'https://referral.example/frame',
]);
assert.deepEqual(Array.from(result.sponsoredLinks), [ 'https://merchant.example/sponsored' ]);
assert.deepEqual(Array.from(result.activeCommerce), [ 'add-to-cart-api', 'merchant-offer' ]);
assert.deepEqual(Array.from(result.domSelectors), [ '.shopping-widget' ]);
assert.equal(result.jsGlobals.wc_add_to_cart_params, 'defined');
assert.equal(result.metas.generator, 'Article generator\nFrame shop generator');
assert.deepEqual(Array.from(result.scriptSrcs), [ 'https://assets.example/shadow.js' ]);
assert.deepEqual(Array.from(result.scriptContents), [ 'frameShoppingSoftware = true;' ]);
assert.deepEqual(Array.from(result.stylesheetSrcs), [ 'https://assets.example/store.css' ]);
for ( const markup of [ top, shadow, frame, nested ] ) {
    assert.ok(result.html.includes(markup.innerHTML), 'Every reachable scope contributes HTML evidence');
}
frameElement.checkVisibility = () => false;
result = vm.runInContext(source, context);
assert.equal(result.sponsoredLinks.length, 0, 'Links in hidden frames are not visible promotion');
assert.deepEqual(Array.from(result.outboundURLs), [ 'https://referral.example/shadow' ]);
frameElement.checkVisibility = () => true;
frame.defaultView.wrappedJSObject = {};

// Collection bounds apply to the aggregate, not separately to each DOM scope.
const many = (count, create) => Array.from({ length: count }, (_, i) => create(i));
top.elements.set(sponsoredSelector, many(2, i => link(top, `https://merchant.example/top-${i}`)));
shadow.elements.set(sponsoredSelector, [ link(top, 'https://merchant.example/shadow') ]);
result = vm.runInContext(source, context);
assert.deepEqual(Array.from(result.sponsoredLinks), [
    'https://merchant.example/top-0', 'https://merchant.example/top-1',
    'https://merchant.example/shadow',
], 'The sponsored-link cap is shared across scopes');
top.elements.set(anchorSelector, many(255, i => link(top, `https://external.example/${i}`)));
result = vm.runInContext(source, context);
assert.equal(result.outboundURLs.length, 256);
assert.equal(result.outboundURLs.at(-1), 'https://referral.example/shadow');
top.elements.set(anchorSelector, many(2048, () => link(top, 'https://personal.example/internal')));
assert.equal(vm.runInContext(source, context).outboundURLs.length, 0,
    'The total anchor bound is not restarted at a shadow root');
top.elements.set('script[type="application/ld+json"]', many(32, () => ({ textContent: '{}' })));
assert.equal(vm.runInContext(source, context).activeCommerce.length, 0,
    'The total JSON-LD bound is not restarted at a frame');
top.elements.set('script', many(255, () => ({ src: 'https://assets.example/top.js' })));
top.elements.set('meta[name],meta[property]', many(256, () => meta('Top generator')));
top.elements.set('link[rel~="stylesheet"][href]', many(256, () => ({ href: 'https://assets.example/top.css' })));
result = vm.runInContext(source, context);
assert.equal(result.scriptSrcs.length, 256);
assert.equal(result.scriptSrcs.at(-1), 'https://assets.example/shadow.js');
assert.equal(result.scriptContents.length, 0, 'The total script count includes external scripts');
assert.equal(result.stylesheetSrcs.length, 256);
assert.equal(result.stylesheetSrcs.includes('https://assets.example/store.css'), false);
assert.equal(result.metas.generator.includes('Frame shop generator'), false);
top.elements.set('script', many(3, () => ({ textContent: 't'.repeat(128 * 1024) })));
shadow.elements.set('script', many(3, () => ({ textContent: 's'.repeat(128 * 1024) })));
result = vm.runInContext(source, context);
assert.equal(result.scriptContents.length, 4);
assert.equal(result.scriptContents.every(value => value.length === 64 * 1024), true);
assert.equal(result.scriptContents.join('').length, 256 * 1024);
top.documentElement.outerHTML = 'x'.repeat(512 * 1024 - 8);
result = vm.runInContext(source, context);
assert.equal(result.html.length, 512 * 1024);
assert.equal(result.html.slice(-8), '\n<a>Clos');

const replacement = makeScope('<html>Replacement frame</html>');
replacement.defaultView.frameElement = frameElement;
frameElement.contentDocument = replacement;
top.elements.delete(anchorSelector);
result = vm.runInContext(source, context);
assert.deepEqual(Array.from(result.outboundURLs), [ 'https://referral.example/shadow' ],
    'Frame navigation discards the previous document and its nested evidence');
assert.equal(result.jsGlobals.wc_add_to_cart_params, undefined);
const later = makeScope('<p>Later shadow</p>', {});
later.elements.set(anchorSelector, [ link(replacement, 'https://referral.example/later') ]);
replacement.elements.set('*', [ { openOrClosedShadowRoot: later } ]);
assert.deepEqual(Array.from(vm.runInContext(source, context).outboundURLs), [
    'https://referral.example/shadow', 'https://referral.example/later',
], 'Commerce rediscovers later roots just as readiness does');
console.log('Passed: paired shadow/frame commerce evidence retains aggregate collection limits');
