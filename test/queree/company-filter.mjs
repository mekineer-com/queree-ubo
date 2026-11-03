import { companyDomainReason, companyFilterData, createCompanyMatcher, loadCompanyFilter } from '../../src/js/queree/company-filter.js';
import { domainIndexData, listedDomainReasons, loadDomainIndexFromBuffer } from '../../src/js/queree/domain-index.js';
import { BloomFilter } from '../../src/lib/bloomfilter/bloomfilter.js';
import { approvedPlatformFromHostname } from '../../src/js/queree/platforms.js';
import assert from 'node:assert/strict';
import defaultSuffixes from '../../src/lib/publicsuffixlist/publicsuffixlist.js';
import { readFileSync } from 'node:fs';
import { restrictedSourceNamespaceFromHostname } from '../../src/js/queree/restricted-namespaces.js';
import vm from 'node:vm';

const root = new URL('../../', import.meta.url);
const bytes = readFileSync(new URL('src/assets/queree/pdl-bloom.bin', root));
const metadata = companyFilterData;
const filter = new BloomFilter(new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4), metadata.hash_count);
for ( const probe of metadata.probes ) {
    assert.deepEqual(Array.from(filter.locations(probe.hostname)), probe.positions);
    assert.equal(filter.test(probe.hostname), probe.present);
}
const suffixText = 'com\nco.uk\ngithub.io\n*.ck\n!www.ck\n';
const small = BloomFilter.withTargetError(1000, 0.001);
for ( const host of [ 'b.company.com', 'tenant.github.io', 'com', 'co.uk', 'github.io', 'foo.ck', 'www.ck', 'substack.com', 'site.unknown' ] ) {
    small.add(host);
}
const fixture = { ...metadata, bit_count: small.m, hash_count: small.k,
    byte_length: small.buckets.byteLength,
    guards: { hosts: ['substack.com'], suffixes: ['google.com'] } };
const match = createCompanyMatcher(fixture, small.buckets.buffer, suffixText);
assert.equal(match('www.a.b.company.com.'), 'b.company.com');
assert.equal(match('a.tenant.github.io'), 'tenant.github.io');
for ( const host of ['com', 'co.uk', 'person.github.io', 'other.tenant2.github.io', 'a.foo.ck', 'foo.substack.com', 'site.unknown', 'thing.google.com'] ) {
    assert.equal(match(host), undefined, host);
}
assert.equal(match('a.www.ck'), 'www.ck', 'PSL exceptions preserve registrable-domain matching');
defaultSuffixes.parse('org\n', value => value);
assert.equal(match('a.b.company.com'), 'b.company.com', 'uBO PSL changes cannot mutate the pinned instance');
assert.throws(() => createCompanyMatcher({ ...fixture, byte_order: 'big' }, small.buckets.buffer, suffixText));

let corrupt = true;
globalThis.fetch = async path => {
    const data = readFileSync(new URL(`src${path}`, root));
    if ( corrupt && path.endsWith('.bin') ) { data[0] ^= 1; }
    return new Response(data);
};
await assert.rejects(loadCompanyFilter(), /validation/);
corrupt = false;
await loadCompanyFilter();
for ( const host of ['scrapeunblocker.com', 'friendlycaptcha.com', 'scrape.do', 'browserless.io'] ) {
    assert.equal(companyDomainReason(`https://www.${host}/article`).list, 'pdl_companies');
}
const native = readFileSync(new URL('src/assets/queree/domain-index.bin', root));
loadDomainIndexFromBuffer(native.buffer.slice(native.byteOffset, native.byteOffset + native.length));
const controller = readFileSync(new URL('src/js/queree/controller.js', root), 'utf8');
const decide = vm.runInNewContext(controller.slice(
    controller.indexOf('function sourceDecision('),
    controller.indexOf('// Hunk-port of single_domain_search/research/website_categories.mjs.')
) + ';sourceDecision', {
    URL, approvedPlatformFromHostname, listedDomainReasons, companyDomainReason,
    corporateDomainLists: domainIndexData.categories.commercial_corporate,
    institutionalDomainLists: domainIndexData.categories.professional_publication,
    publicInterestDomainLists: domainIndexData.categories.public_interest_organization,
    restrictedSourceNamespaceFromHostname,
});
assert.equal(decide('https://friendlycaptcha.com/blog', {}).verdict, 'exclude');
assert.equal(decide('https://friendlycaptcha.com/blog', { commercial_corporate: true }).verdict, undefined);
for ( const host of ['eff.org', 'python.org', 'mayoclinic.org'] ) {
    assert.equal(decide(`https://${host}/article`, { public_interest_organization: true }).categories[0], 'public_interest_organization');
}
assert.equal(decide('https://reddit.com/r/example', { community_contribution: true }).categories[0], 'community_contribution');
assert.equal(decide('https://nps.gov/birds', { government_education: true }).categories[0], 'government_education');
console.log('Passed: compact company data, corruption detection, source precedence, private/wildcard PSL and parent/shared-host boundaries');
