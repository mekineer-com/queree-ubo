import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const root = fileURLToPath(new URL('../..', import.meta.url));
const source=readFileSync(root + '/src/js/queree/search-results.js','utf8');
const collectCode=source.slice(source.indexOf('    function collect()'),source.indexOf('    function apply('));
const rawURLs=[
 'https://www.google.com/goto?url=CAESopaque',
 'https://www.google.com/url?url=https%3A%2F%2Fexample.net%2Fpage',
 'https://www.google.com/search?q=other',
 'https://example.org/direct',
];
const headings=rawURLs.map(href=>({closest:()=>({href})}));
const context={document:{querySelectorAll:()=>headings},processed:new WeakSet(),URL,Date};
vm.createContext(context);
const results=vm.runInContext(collectCode+';collect()',context);
assert.deepEqual(Array.from(results,x=>x.url),[
 rawURLs[0], 'https://example.net/page',rawURLs[3],
]);
const controller=readFileSync(root + '/src/js/queree/controller.js','utf8');
const keyCode=controller.slice(controller.indexOf('function searchPageURL('),controller.indexOf('export async function inspectResults('));
const normalize=vm.runInNewContext(keyCode+';searchPageURL',{URL});
const a='https://www.google.com/search?q=faucet';
assert.equal(normalize(a),normalize(a+'&sei=late-navigation-token'));
assert.notEqual(normalize(a),normalize(a+'&start=10'));
assert.notEqual(normalize(a),normalize('https://www.google.com/search?q=pond'));
console.log('Passed: opaque Google links, plain redirects, non-result links, sei updates, new search and pagination');
