import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../../src/js/queree/commerce-probe.js', import.meta.url), 'utf8');
const links = [ false, true, true, true, true ].map((visible, index) => ({
    href: `https://merchant.example/product-${index}`,
    checkVisibility(options) {
        assert.equal(options.opacityProperty, true);
        assert.equal(options.visibilityProperty, true);
        return visible;
    },
}));
const context = vm.createContext({
    __quereeCommerceSignals: { dom: [], js: [ 'wc_add_to_cart_params' ] },
    document: {
        documentElement: { outerHTML: '<html><body>Fictional article</body></html>' },
        scripts: [],
        querySelector: () => null,
        querySelectorAll(selector) {
            return selector.includes('[rel~="sponsored"]') ? links : [];
        },
    },
    location: { href: 'https://personal.example/article', origin: 'https://personal.example' },
    URL,
    wrappedJSObject: { wc_add_to_cart_params: {} },
});
let result = vm.runInContext(source, context);
assert.deepEqual(Array.from(result.sponsoredLinks), links.slice(1, 4).map(link => link.href),
    'Hidden template links do not count or displace visible sponsored evidence');
assert.equal(result.jsGlobals.wc_add_to_cart_params, 'defined', 'Read page globals through the Xray wrapper');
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

for ( const name of [ 'Handmade bowl', 'Cuenco artesanal', '\u624b\u4f5c\u308a\u306e\u5668' ] ) {
    const product = { '@type': 'Product', name, offers: { '@type': 'Offer', price: '12.00' } };
    context.document.querySelectorAll = selector => selector === 'script[type="application/ld+json"]'
        ? [ { textContent: JSON.stringify(product) } ] : [];
    result = vm.runInContext(source, context);
    assert.deepEqual(Array.from(result.activeCommerce), [ 'merchant-offer' ],
        'Product-offer markup needs neither a cart nor recognized software or English text');
}
