import { CompiledListReader, CompiledListWriter } from '../../src/js/static-filtering-io.js';
import { AstFilterParser } from '../../src/js/static-filtering-parser.js';
import { FilteringContext } from '../../src/js/filtering-context.js';
import assert from 'node:assert/strict';
import { domainToASCII } from 'node:url';
import publicSuffixList from '../../src/lib/publicsuffixlist/publicsuffixlist.js';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { shouldStrictBlock } from '../../src/js/strict-blocking.js';
import staticNetFilteringEngine from '../../src/js/static-net-filtering.js';

// Exercise the frame's synchronous command boundary with the real native engine.
const parent = {};
const frameSource = readFileSync(new URL(
    '../../src/js/queree/engine-frame.js', import.meta.url
), 'utf8');
function createFrame(psl) {
    const root = { dataset: {}, addEventListener(type, fn) { this[type] = fn; } };
    let receiveMessage;
    runInNewContext(frameSource.replace(/^import .*;\n/gm, ''), {
        CompiledListReader, FilteringContext, publicSuffixList: psl,
        staticNetFilteringEngine, shouldStrictBlock,
        document: { documentElement: root }, parent,
        addEventListener(type, fn) { receiveMessage = fn; },
    });
    return { root, load(pslSelfie, compiledLists) {
        let result;
        receiveMessage({ source: parent, ports: [{
            postMessage(reply) { result = reply; },
            close() {},
        }], data: { what: 'load', pslSelfie, compiledLists } });
        return result;
    } };
}

const frame = createFrame(publicSuffixList);
const { root } = frame;

const filters = [];
const cases = [];
for ( const [generic, explicit, result] of [
    [ '', '', 0 ], [ 'block', '', 1 ], [ '', 'block', 1 ],
    [ 'block', 'except', 2 ], [ 'important', 'except', 1 ], [ 'except', 'important', 1 ],
] ) {
    const hostname = `${generic || 'none'}-${explicit || 'none'}.example`;
    for ( const [kind, options] of [[generic, []], [explicit, ['doc']]] ) {
        if ( !kind ) { continue; }
        if ( kind === 'important' ) { options.push('important'); }
        filters.push(`${kind === 'except' ? '@@' : ''}||${hostname}^${options.length ? '$' + options.join(',') : ''}`);
    }
    cases.push([ hostname, `https://${hostname}/page`, result ]);
}
filters.push(
    '||add-friendso.blogspot.com^',
    '||explicit.example/path$doc',
    '||path.example/advertising',
    'boundary',
    '/^https?:\\/\\/fqdn\\.example\\.?\\//',
    '/.*/',
    '||skip.example^$doc,urlskip=?url',
    '||clean.example^$doc,removeparam=tracking',
    '@@||clean.example/keep$doc,removeparam=tracking',
    '||except-clean.example^$doc',
    '@@||except-clean.example^$doc',
    '||except-clean.example^$doc,removeparam=tracking',
    '||transform.example^$doc,uritransform=/old/new/',
    '||blocked.example^',
    '||blocked.example^$doc,urlskip=?url -blocked',
    '||blocked.example^$doc,removeparam=tracking',
    '||blocked.example^$doc,uritransform=/old/new/'
);
filters.push('/about:blank.*/$popup,domain=peliculasmega1k.com');
cases.push(
    [ 'listed tenant', 'https://add-friendso.blogspot.com/', 1 ],
    [ 'listed descendant', 'https://sub.add-friendso.blogspot.com/', 1 ],
    [ 'unlisted tenant', 'https://other.blogspot.com/', 0 ],
    [ 'explicit path', 'https://explicit.example/path', 1 ],
    [ 'implicit path', 'https://path.example/advertising', 0 ],
    [ 'hostname end', 'https://boundary/', 1 ],
    [ 'hostname prefix only', 'https://boundary.example/', 0 ],
    [ 'path token only', 'https://ordinary.example/boundary', 0 ],
    [ 'FQDN boundary', 'https://fqdn.example./', 1 ],
    [ 'tokenless pattern', 'https://ordinary.example/', 0 ]
);

const writer = new CompiledListWriter();
const parser = new AstFilterParser({
    trustedSource: true,
    maxTokenLength: staticNetFilteringEngine.MAX_TOKEN_LENGTH,
});
const compiler = staticNetFilteringEngine.createCompiler(parser);
compiler.start(writer);
for ( const filter of filters ) {
    parser.parse(filter);
    assert.equal(parser.hasError(), false, filter);
    assert.equal(compiler.compile(parser, writer), true, filter);
}
compiler.finish(writer);
parser.finish();
publicSuffixList.parse('example\ncom\nblogspot.com\n', domainToASCII);
const loadResult = frame.load(publicSuffixList.toSelfie(), [ writer.toString() ]);
assert.equal(root.dataset.quereeLoadState, 'ready', loadResult?.error);
assert.ok(loadResult.filterCount > 0);

function match(url, type = 'main_frame', originURL = url) {
    root.dataset.quereeCommand = JSON.stringify({
        what: 'matchRequest',
        details: { url, type, originURL, tabOriginURL: originURL, method: 'GET' },
    });
    root.quereePolicyCommand();
    const response = JSON.parse(root.dataset.quereeResponse);
    assert.equal(response.error, undefined);
    return response;
}

for ( const [ label, url, result ] of cases ) {
    for ( const logging of [ false, true ] ) {
        const context = new FilteringContext().fromDetails({ url, originURL: url, type: 'main_frame' });
        const native = shouldStrictBlock(context, logging);
        assert.equal(native.result, result, `${label}, logging=${logging}`);
        assert.equal(context.type, 'main_frame', label);
        assert.deepEqual(match(url), { result, raw: native.logData?.raw || '' }, label);
    }
}

const target = 'https://destination.example/article?keep=1#section';
const encoded = encodeURIComponent(target);
assert.equal(match(`https://skip.example/?url=${encoded}`).redirectURL, target);
assert.equal(match('https://clean.example/?tracking=x&keep=1#section').redirectURL,
    'https://clean.example/?keep=1#section');
assert.equal(match('https://clean.example/keep?tracking=x').redirectURL, undefined);
const excepted = match('https://except-clean.example/?tracking=x&keep=1');
assert.equal(excepted.result, 2);
assert.equal(excepted.redirectURL, 'https://except-clean.example/?keep=1',
    'explicitly allowed roots still use native modifiers');
assert.equal(excepted.raw, '@@||except-clean.example^$document',
    'modifier matching must not replace the selected exception evidence');
const blocked = match(`https://blocked.example/old?tracking=x&url=${encoded}`);
assert.equal(blocked.result, 1);
assert.equal(blocked.redirectURL, undefined, 'blocked roots must not be cleaned or skipped');
assert.equal(blocked.raw, '||blocked.example^', 'retain the selected blocking rule');
assert.equal(match('https://transform.example/old').redirectURL, 'https://transform.example/new');
assert.equal(match('https://transform.example/old', 'script').redirectURL, undefined,
    'a reused context must not leak a previous redirect into a subresource');
assert.equal(match('https://transform.example/old').redirectURL, 'https://transform.example/new');
assert.equal(match('https://ordinary.example/').redirectURL, undefined,
    'a reused context must not leak a previous redirect into a root');
assert.equal(match('https://path.example/advertising', 'script').result, 1,
    'subresources retain ordinary matching, not strict-block hostname validation');
assert.equal(match('about:blank', 'popup', 'https://peliculasmega1k.com/').raw,
    '/about:blank.*/$popup,from=peliculasmega1k.com', 'Native popup rules support non-HTTP targets');

{
    assert.match(frame.load('', []).error, /public suffix data is unavailable/);
    assert.equal(root.dataset.quereeLoadState, 'error', 'A missing legacy selfie must not make the frame ready');

    globalThis.browser = { publicSuffix: { getDomain(hostname, options) {
        assert.equal(options.allowUnknownSuffix, true);
        assert.equal(hostname, 'www.tenant.blogspot.com');
        return 'tenant.blogspot.com';
    } } };
    try {
        const { default: nativePSL } = await import('../../src/js/publicsuffix.js?native-fixture');
        assert.equal(nativePSL.toSelfie, undefined);
        assert.equal(nativePSL.getDomain('www.tenant.blogspot.com'), 'tenant.blogspot.com');
        const nativeFrame = createFrame(nativePSL);
        const loaded = nativeFrame.load(null, [ writer.toString() ]);
        assert.equal(nativeFrame.root.dataset.quereeLoadState, 'ready', loaded?.error);
        assert.equal(loaded.filterCount, loadResult.filterCount);
    } finally {
        delete globalThis.browser;
    }
}

console.log(`Strict blocking: ${cases.length} root cases with logging on/off, native modifiers and frame command boundary passed`);
