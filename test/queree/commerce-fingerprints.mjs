import commerceFingerprints, { commerceEngineSource, commerceFingerprintsSHA256, commerceFingerprintsSource } from '../../src/js/queree/vendor/commerce-fingerprints.js';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { detect } from '../../src/js/queree/vendor/opentechalyzer/detect/engine.js';
import vm from 'node:vm';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const digest = payload => createHash('sha256').update(payload).digest('hex');
assert.equal(commerceFingerprintsSHA256, digest(JSON.stringify(commerceFingerprints)));
const pins = Object.fromEntries(read('tools/queree-release-sources.lock').trim().split('\n').map(line => line.split('=')));
assert.equal(commerceEngineSource, `opentechalyzer:${pins.OPENTECHALYZER_COMMIT}`);
assert.equal(commerceFingerprintsSource, `webappanalyzer:${pins.WEBAPPANALYZER_COMMIT}`);
const signalsFrom = code => JSON.parse(JSON.stringify(vm.runInNewContext(
    code + '; globalThis.__quereeCommerceSignals'
)));
const signalsFor = fingerprints => ({
    js: [ ...new Set(fingerprints.flatMap(item => Object.keys(item.js || {}))) ],
});
assert.deepEqual(signalsFrom(read('src/js/queree/vendor/commerce-signals.js')),
    signalsFor(commerceFingerprints));
assert.ok(commerceFingerprints.every(item => item.dom === undefined && item.requestHost === undefined));


const url = 'https://personal.example/page';
const bundle = {
    url, finalUrl: url, headers: {}, setCookies: [], html: '',
    scriptSrcs: [], scriptContents: [], stylesheetSrcs: [], cssContents: [],
    metas: {}, requestHosts: [], jsGlobals: {}, domSelectors: new Set(),
    dns: { txt: [], mx: [], cname: [], ns: [] }, certSubdomains: [],
    npmDeps: [], probes: {},
};
const namesFor = observations => detect(commerceFingerprints, {
    ...bundle, ...observations,
}, 50).filter(item => item.categories.includes('ecommerce')).map(item => item.name);
for ( const brand of [
    'Shopify', 'WooCommerce', 'BigCommerce', 'Magento', 'PrestaShop',
    'OpenCart', 'Squarespace', 'Wix', 'Ecwid', 'Weebly', 'Drupal Commerce',
    'Kajabi', 'Zapiet',
] ) {
    assert.deepEqual(namesFor({ html: `<article>I wrote about ${brand}, not a shop.</article>` }), [], brand);
}
for ( const [ name, observations ] of [
    [ 'Shopify', { scriptSrcs: [ 'https://cdn.shopify.com/storefront.js' ] } ],
    [ 'Shopify', { scriptContents: [ 'var shopifyTag = true;' ] } ],
    [ 'Shopify', { headers: { 'x-shopify-stage': 'production' } } ],
    [ 'Shopify', { jsGlobals: { Shopify: 'defined', ShopifyAnalytics: 'defined' } } ],
    [ 'BigCommerce', { jsGlobals: { bigcommerce_config: 'defined' } } ],
    [ 'WooCommerce', { metas: { generator: 'WordPress 6.8' }, jsGlobals: { woocommerce_params: 'defined' } } ],
    [ '1C-Bitrix', { headers: { 'x-powered-cms': 'Bitrix Site Manager' } } ],
    [ 'Kajabi', { jsGlobals: { Kajabi: 'defined' } } ],
    [ 'Zapiet', { scriptSrcs: [ 'https://app.zapiet.com/widget.js' ] } ],
] ) {
    assert.ok(namesFor(observations).includes(name), name);
}
assert.deepEqual(namesFor({ scriptSrcs: [ 'https://personal.example/shopifyTag.js' ] }), []);
assert.deepEqual(namesFor({ requestHosts: [ 'store.myshopify.com' ] }), []);
assert.equal(namesFor({ html: '<link rel="stylesheet">', renderedHtml: '<link rel="stylesheet">',
    domSelectors: new Set([ 'link' ]) }).includes('SummerCart'), false, 'A bare stylesheet link is not a store');
assert.equal(namesFor({ jsGlobals: { Shopify: 'defined' } }).includes('Shopify'), false,
    'The namespace alone is below the maintained confidence threshold');
// Known weak upstream rules remain data, not per-product exceptions.
assert.ok(namesFor({ finalUrl: 'https://personal.example/wcs/article' }).includes('HCL Commerce'));
assert.ok(namesFor({ jsGlobals: { amzn: 'defined' } }).includes('Amazon Webstore'));
console.log('Passed: 13 brand mentions rejected; 9 genuine software controls recognized; source text, URLs and XHR hosts stay distinct');

const controller = read('src/js/queree/controller.js');
const selectCommerceDetection = vm.runInNewContext(controller.slice(
    controller.indexOf('function selectCommerceDetection('),
    controller.indexOf('async function completed(')
) + '; selectCommerceDetection');
const genericCart = { name: 'Cart Functionality', categories: [ 'ecommerce' ] };
const software = { name: 'Store', categories: [ 'ecommerce' ] };
assert.equal(selectCommerceDetection([ genericCart, software ]), software);
assert.equal(selectCommerceDetection([ genericCart ]), undefined);
