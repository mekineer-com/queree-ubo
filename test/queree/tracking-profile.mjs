import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { domainToASCII } from 'node:url';
import { trackingAssetKey, trackingRules, trackingSource } from '../../src/js/queree/tracking-sources.js';
import { AstFilterParser } from '../../src/js/static-filtering-parser.js';
import { CompiledListReader, CompiledListWriter } from '../../src/js/static-filtering-io.js';
import { FilteringContext } from '../../src/js/filtering-context.js';
import engine from '../../src/js/static-net-filtering.js';
import psl from '../../src/lib/publicsuffixlist/publicsuffixlist.js';
const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
// Synthetic source data keeps the offline suite independent of downloaded lists.
const sample = JSON.stringify({ patterns: Object.fromEntries([
    ...trackingSource.patterns.map((key, index) => [ key, {
        filters: [ `||tracker${index}.example/pixel^$3p` ],
    } ]),
    [ 'ordinary_analytics', { filters: [ '||statistics.example^' ] } ],
]) });
const rules = trackingRules(sample);
assert.equal(rules.split('\n').length, trackingSource.patterns.length);
const data = JSON.parse(sample);
data.patterns.facebook_custom_audience.domains = [ 'ordinary.example' ];
assert.equal(trackingRules(JSON.stringify(data)), rules, 'Domain metadata is not a request rule');
delete data.patterns.reddit_ads;
assert.throws(() => trackingRules(JSON.stringify(data)), /missing or invalid: reddit_ads/);
assert.throws(() => trackingRules('{'), SyntaxError);
function compile(raw) {
    const writer = new CompiledListWriter();
    const parser = new AstFilterParser({ trustedSource: false, maxTokenLength: engine.MAX_TOKEN_LENGTH });
    const compiler = engine.createCompiler(parser);
    compiler.start(writer);
    for ( const line of raw.split('\n') ) {
        parser.parse(line);
        assert.equal(parser.hasError(), false, line);
        assert.equal(compiler.compile(parser, writer), true, line);
    }
    compiler.finish(writer);
    parser.finish();
    return writer.toString();
}
engine.reset();
psl.parse('com\nnet\norg\nexample\n', domainToASCII);
engine.fromCompiled(new CompiledListReader(compile(rules)));
engine.freeze();
engine.optimize();
const cases = [
    [ 'https://tracker0.example/pixel?event=view', 'image', 'https://publisher.example/', 1 ],
    [ 'https://www.facebook.com/plugins/share_button.php', 'sub_frame', 'https://publisher.example/', 0 ],
    [ 'https://www.google-analytics.com/g/collect', 'ping', 'https://publisher.example/', 0 ],
    [ 'https://stats.g.doubleclick.net/g/collect', 'ping', 'https://publisher.example/', 0 ],
    [ 'https://www.googletagmanager.com/gtag/js?id=G-EXAMPLE', 'script', 'https://publisher.example/', 0 ],
    [ 'https://molbio.science/piwik/piwik.php', 'ping', 'https://mekineer.com/', 0 ],
    [ 'https://tracker1.example/pixel', 'script', 'https://publisher.example/', 1 ],
    [ 'https://tracker3.example/pixel', 'script', 'https://publisher.example/', 1 ],
    [ 'https://tracker3.example/pixel', 'script', 'https://tracker3.example/', 0 ],
    [ 'https://tracker3.example/content.js', 'script', 'https://publisher.example/', 0 ],
    [ 'https://tracker4.example/pixel', 'script', 'https://publisher.example/', 1 ],
    [ 'https://tracker5.example/pixel?event=view', 'image', 'https://publisher.example/', 1 ],
    [ 'https://tracker0.example.other.example/pixel', 'image', 'https://publisher.example/', 0 ],
    [ 'https://statistics.example/pixel', 'image', 'https://publisher.example/', 0 ],
];
for ( const [ url, type, originURL, expected ] of cases ) {
    const context = new FilteringContext().fromDetails({ url, type, originURL }).setTabOrigin(originURL).setMethod('GET');
    assert.equal(engine.matchRequest(context), expected, url);
}
let writeTime = 1;
let loads = 0;
const registrations = [];
const commands = [];
let assetObserver;
const frame = { postMessage(message) { commands.push(message); } };
const context = {
    assets: {
        addObserver: observer => { assetObserver = observer; },
        registerAssetSource: async (...args) => { registrations.push(args); },
        get: async key => { assert.equal(key, trackingAssetKey); return { content: sample }; },
        metadata: async () => ({ [trackingAssetKey]: { writeTime }, psl: { writeTime: 1 } }),
    },
    publicSuffixList: { toSelfie: () => 'production-suffix-data' },
    µb: { pslAssetKey: 'psl', compileFilters: compile },
    loadPolicyFrame: async (target, details) => {
        assert.equal(target, frame);
        assert.equal(details.compiledLists.length, 1);
        assert.equal(details.compiledLists[0].includes('@@'), false, 'No advertising exceptions imported');
        loads += 1;
    },
    policyCommand: (command, id) => { assert.equal(id, 'quereeTrackingEngine'); return command; },
    policyFrame: () => frame,
    waitForPolicyEngine: async () => frame,
    trackingAssetKey, trackingRules, trackingSource,
    location: { origin: 'moz-extension://fixture' },
};
const source = read('src/js/queree/tracking-profile.js').replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
const api = runInNewContext(source + '\n;({loadTrackingEngine,matchTrackingRequest,refreshTrackingEngine,resetTrackingEngine})', context);
assert.throws(() => api.matchTrackingRequest({}), /not ready/);
await Promise.all([ api.loadTrackingEngine(), api.loadTrackingEngine() ]);
assert.equal(loads, 1);
assert.equal(registrations.length, 1);
assert.equal(registrations[0][1].content, 'text');
assert.deepEqual(Array.from(registrations[0][1].contentURL), [ trackingSource.url ],
    'First use downloads from the publisher; no bundled fallback is distributed');
assert.equal(api.matchTrackingRequest({ url: 'https://example.org' }).what, 'matchRequest');
await api.refreshTrackingEngine({ key: 'unrelated-ad-list' });
assert.equal(commands.length, 0);
writeTime += 1;
await api.refreshTrackingEngine({ key: trackingAssetKey });
assert.equal(commands.length, 1);
assert.equal(commands[0].what, 'reset');
assert.throws(() => api.matchTrackingRequest({}), /not ready/);
await api.loadTrackingEngine();
assert.equal(loads, 2);
assetObserver('after-asset-updated', { assetKey: trackingAssetKey });
await api.refreshTrackingEngine({ key: trackingAssetKey });
assert.throws(() => api.matchTrackingRequest({}), /not ready/,
    'A completed write refreshes even when metadata advanced before the old cache was read');
await api.loadTrackingEngine();
assert.equal(loads, 3);
api.resetTrackingEngine();
assert.throws(() => api.matchTrackingRequest({}), /not ready/);
context.waitForPolicyEngine = async () => {
    writeTime += 1;
    assetObserver('after-asset-updated', { assetKey: trackingAssetKey });
    return frame;
};
await api.loadTrackingEngine();
assert.equal(loads, 4, 'Rules are read after frame preparation, not before its concurrent update');
context.waitForPolicyEngine = async () => frame;
api.resetTrackingEngine();
const get = context.assets.get;
let firstDownload = true;
let reads = 0;
context.assets.get = async key => {
    reads += 1;
    const result = await get(key);
    if ( firstDownload ) {
        firstDownload = false;
        writeTime += 1;
        assetObserver('after-asset-updated', { assetKey: trackingAssetKey });
    }
    return result;
};
await api.loadTrackingEngine();
assert.equal(reads, 2, 'First-download cache writes are reread without rejecting the inspection');
assert.equal(loads, 6);
console.log('Passed: native tracking rules, request controls, selection and isolated profile lifecycle');
