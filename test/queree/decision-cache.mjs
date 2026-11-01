import assert from 'node:assert/strict';
import { canonicalPageURL } from '../../src/js/queree/decision-cache.js';

assert.equal(
    canonicalPageURL(
        'HTTPS://Example.COM:443/Article?utm_source=google&id=7#details'
    ),
    'https://example.com/Article?id=7'
);
assert.equal(
    canonicalPageURL(
        'https://example.com/path?ID=1&UtM_CaMpAiGn=sale&id=2&srsltid=abc'
    ),
    'https://example.com/path?ID=1&id=2'
);
assert.equal(
    canonicalPageURL(
        'https://example.com/path?ref=friend&source=archive&q=birds&q=bees'
    ),
    'https://example.com/path?ref=friend&source=archive&q=birds&q=bees'
);
assert.equal(
    canonicalPageURL('http://example.com/path'),
    'http://example.com/path'
);
assert.equal(canonicalPageURL('not a URL'), undefined);
assert.equal(canonicalPageURL('file:///tmp/page.html'), undefined);

console.log('Passed: conservative Quer.ee decision-cache URL identity');
