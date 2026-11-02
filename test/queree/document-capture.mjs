import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = fileURLToPath(new URL('../..', import.meta.url));
const source = readFileSync(
    root + '/src/js/queree/document-capture.js',
    'utf8'
);

function capture({ title = '', body = '', robots = [], protectedText = [] } = {}) {
    return vm.runInNewContext(source, {
        document: {
            title,
            body: { innerText: body },
            querySelectorAll: selector => {
                if ( selector.startsWith('form,') ) {
                    return protectedText.map(innerText => ({ innerText }));
                }
                assert.equal(selector, 'meta[name="robots" i]');
                return robots.map(content => ({ content }));
            },
        },
        location: { href: 'https://example.net/article#section' },
    });
}

const result = capture({
    title: '  A   Personal\tPage  ',
    body: ' Navigation  link\n\n First\tparagraph. \r\n Second paragraph. ',
    robots: [ ' noindex, follow ', '', 'max-snippet:50' ],
});
assert.equal(result.schema, 1);
assert.equal(result.url, 'https://example.net/article#section');
assert.equal(result.title, 'A Personal Page');
assert.equal(
    result.body,
    'Navigation link\nFirst paragraph.\nSecond paragraph.'
);
assert.deepEqual(
    JSON.parse(JSON.stringify(result.indexing_directives.meta_robots)),
    [ 'noindex, follow', 'max-snippet:50' ]
);
assert.equal(result.indexing_directives.complete, true);
assert.equal(result.truncated, false);
assert.deepEqual(
    JSON.parse(JSON.stringify(result.indexing_directives.x_robots_tag)),
    []
);
assert.equal(result.extraction_version, 'rendered-text-v2');

assert.equal(capture({
    body: 'Article\nPrivate form input\nMore article',
    protectedText: [ 'Private form input' ],
}).body, 'Article\nMore article');
assert.equal(capture({
    body: 'Article', protectedText: [ 'Unmatched editable text' ],
}), undefined);

const oversized = capture({ body: 'x'.repeat(40000) });
assert.equal(oversized.body.length, 32768);
assert.equal(oversized.truncated, true);
assert.ok(capture({ title: 't'.repeat(600) }).title.length === 512);
assert.equal(capture({
    robots: Array(8).fill('index, follow').concat('noindex'),
}).indexing_directives.complete, false);
assert.equal(capture({
    robots: [ `${'index,'.repeat(100)}noindex` ],
}).indexing_directives.complete, false);

console.log('Passed: document capture is normalized and bounded');
