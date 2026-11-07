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
