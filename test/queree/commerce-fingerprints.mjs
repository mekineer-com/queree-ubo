import commerceFingerprints, { commerceFingerprintsSHA256 } from '../../src/js/queree/vendor/commerce-fingerprints.js';
import { decisionPolicyFingerprint, sharedDecisionCompatibility } from '../../src/js/queree/decision-cache.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { contributionObservation } from '../../src/js/queree/contribution-core.js';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import process from 'node:process';
import { tmpdir } from 'node:os';
import vm from 'node:vm';

const root = new URL('../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const digest = payload => createHash('sha256').update(payload).digest('hex');
assert.equal(commerceFingerprintsSHA256, digest(JSON.stringify(commerceFingerprints)));

const controller = read('src/js/queree/controller.js');
const profileCode = controller.slice(
    controller.indexOf('const deterministicProfile = '),
    controller.indexOf('const decisionCache = ')
) + '; deterministicProfile';
const profileFor = sha256 => vm.runInNewContext(profileCode, {
    commerceFingerprintsSHA256: sha256,
    domainIndexData: { sha256: 'domain-data', byte_length: 1 },
    affiliateReferralLists: [], commercialDomainLists: [], adultDomainLists: [],
    urlPatternMatcher: {}, promotionSources: [], corporateDomainLists: [],
    institutionalDomainLists: [], restrictedSourceNamespaces: [],
    publicInterestDomainLists: [],
});
assert.equal(profileFor(commerceFingerprintsSHA256).fingerprints.sha256, commerceFingerprintsSHA256);

// Exercise the generator, not just a separately reimplemented hash formula.
const temporary = mkdtempSync(join(tmpdir(), 'queree-fingerprints-'));
try {
    const upstream = join(temporary, 'upstream');
    const technologies = join(temporary, 'src/technologies');
    mkdirSync(join(upstream, 'dist/fingerprints'), { recursive: true });
    mkdirSync(technologies, { recursive: true });
    writeFileSync(join(upstream, 'package.json'), '{"type":"module"}');
    writeFileSync(join(upstream, 'dist/fingerprints/external.js'),
        'export const convertWappalyzerTech = (name, value) => ({ name, ...value });');
    writeFileSync(join(upstream, 'dist/fingerprints/index.js'),
        'export const BUILTIN_FINGERPRINTS = [];');
    for ( const shard of '_abcdefghijklmnopqrstuvwxyz' ) {
        writeFileSync(join(technologies, `${shard}.json`), '{}');
    }
    const technology = { categories: [ 'ecommerce' ], html: [ 'first', 'second' ] };
    const generate = (name, space) => {
        writeFileSync(join(technologies, 'a.json'), JSON.stringify({ Store: technology }, null, space));
        const output = join(temporary, `${name}.js`);
        execFileSync(process.execPath, [
            new URL('tools/make-queree-commerce-fingerprints.mjs', root).pathname,
            upstream, temporary, output,
        ]);
        const module = readFileSync(output, 'utf8');
        const payload = module.split('export default ')[1].slice(0, -2);
        const sha256 = module.match(/commerceFingerprintsSHA256 = '([a-f0-9]{64})'/)[1];
        assert.equal(sha256, digest(payload));
        return { module, payload, profile: profileFor(sha256) };
    };
    const original = generate('original');
    const unchanged = generate('unchanged', 2);
    assert.equal(unchanged.module, original.module, 'Input formatting/output path must not affect the digest');
    technology.html[0] = 'changed';
    const changed = generate('changed');
    technology.html.reverse();
    const reordered = generate('reordered');
    const policy = value => decisionPolicyFingerprint(value.profile, {});
    const compatibility = async value => (await sharedDecisionCompatibility(value.profile)).commercial_store;
    assert.equal(await policy(unchanged), await policy(original));
    assert.equal(await compatibility(unchanged), await compatibility(original));
    for ( const next of [ changed, reordered ] ) {
        assert.notEqual(await policy(next), await policy(original));
        assert.notEqual(await compatibility(next), await compatibility(original));
    }
    assert.notEqual(await policy(reordered), await policy(changed), 'Rule order is detection-significant');
    const legacy = { profile: { ...original.profile, fingerprints: original.profile.fingerprints.source } };
    assert.notEqual(await policy(legacy), await policy(original));
    assert.notEqual(await compatibility(legacy), await compatibility(original));
} finally {
    rmSync(temporary, { recursive: true, force: true });
}
console.log('Passed: generated payload SHA256 is stable and invalidates local/shared cache compatibility on payload changes');

const url = 'https://personal.example/page';
const evidence = Array.from({ length: 5 }, (_, index) => ({
    source: 'html', subject: 'HTML',
    match: index === 0 ? 'store marker' : 'm'.repeat(1000),
    pattern: index === 0 ? 'store.*marker' : 'p'.repeat(1000),
}));
const detection = { name: 'Store', confidence: 55, evidence };
const state = { url, sponsoredLinks: [], outboundURLs: [], activeCommerce: [] };
const commerceDecision = vm.runInNewContext(controller.slice(
    controller.indexOf('async function commerceDecision('),
    controller.indexOf('function selectCommerceDetection(')
) + '; commerceDecision', {
    browser: { tabs: { executeScript: async () => [ state ] } },
    affiliateReferralEvidence: () => ({ count: 0 }), affiliateReferralThreshold: 3,
    detect: () => [ detection ], commerceFingerprints, commerceConfidence: 50,
    selectCommerceDetection: () => detection,
});
const reason = await commerceDecision({
    tabId: 1, navigationId: 1, loaded: true, url, requestHosts: new Set(),
}, 1, url);
assert.equal(reason.evidence.length, 3);
for ( const [ index, item ] of reason.evidence.entries() ) {
    assert.equal(item.source, evidence[index].source);
    assert.equal(item.subject, evidence[index].subject);
    assert.equal(item.match, evidence[index].match.slice(0, 256));
    assert.equal(item.pattern, evidence[index].pattern.slice(0, 256));
}
const shared = contributionObservation({
    url, verdict: 'exclude', observed_at: new Date(1000).toISOString(), reasons: [ reason ],
}, {});
assert.deepEqual(shared.decision.reasons, [ { kind: 'commercial_store' } ]);
const results = read('src/js/queree/search-results.js');
const exclusionLabel = vm.runInNewContext(results.slice(
    results.indexOf('    function exclusionLabel('),
    results.indexOf('    function apply(')
) + '; exclusionLabel');
assert.equal(exclusionLabel({ reasons: [ reason ] }, false, {}), 'Storefront');
console.log('Passed: commerce diagnostics retain bounded match/pattern details without exposing them in shared reasons or public labels');
