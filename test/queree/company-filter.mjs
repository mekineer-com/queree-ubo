import { companyDomainReason, companyFilterData, createCompanyMatcher, loadCompanyFilter } from '../../src/js/queree/company-filter.js';
import { domainIndexData, listedDomainReasons, loadDomainIndexFromBuffer } from '../../src/js/queree/domain-index.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { BloomFilter } from '../../src/lib/bloomfilter/bloomfilter.js';
import { approvedPlatformFromHostname } from '../../src/js/queree/platforms.js';
import assert from 'node:assert/strict';
import defaultSuffixes from '../../src/lib/publicsuffixlist/publicsuffixlist.js';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import process from 'node:process';
import { restrictedSourceNamespaceFromHostname } from '../../src/js/queree/restricted-namespaces.js';
import { tmpdir } from 'node:os';
import vm from 'node:vm';

const root = new URL('../../', import.meta.url);
const work = mkdtempSync(join(tmpdir(), 'queree-company-screen-'));
try {
    const accepted = ['a.foo.ck', 'shop.city.kobe.jp', 'www.github.io', 'www.ck'];
    const rejected = ['nodebalancer.linode.com', 'child.nodebalancer.linode.com', 'com', 'site.unknown'];
    const output = execFileSync(process.execPath, [
        'tools/queree-pdl-domains.mjs', join(work, 'counts.json'),
    ], { cwd: root, input: [...accepted, ...rejected].map(host =>
        JSON.stringify([host, 'computer software'])
    ).join('\n') + '\n', encoding: 'utf8' });
    assert.deepEqual(output.trim().split('\n'), accepted);
    const counts = JSON.parse(readFileSync(join(work, 'counts.json')));
    assert.equal(counts.counts.invalid, rejected.length);
    assert.equal(counts.public_suffix_sha256, companyFilterData.public_suffix_sha256);
    counts.public_suffix_sha256 = '0'.repeat(64);
    writeFileSync(join(work, 'counts.json'), JSON.stringify(counts));
    assert.throws(() => execFileSync(process.execPath, [
        'tools/make-queree-pdl-filter.mjs', 'unused-domains', 'unused-source', join(work, 'counts.json'),
    ], { cwd: root, stdio: 'pipe' }), /public-suffix rules changed/);
} finally {
    rmSync(work, { recursive: true, force: true });
}
const bytes = readFileSync(new URL('src/assets/queree/pdl-bloom.bin', root));
const metadata = companyFilterData;
const filter = new BloomFilter(new Uint32Array(bytes.buffer, bytes.byteOffset, bytes.length / 4), metadata.hash_count);
for ( const probe of metadata.probes ) {
    assert.deepEqual(Array.from(filter.locations(probe.hostname)), probe.positions);
    assert.equal(filter.test(probe.hostname), probe.present);
}
const suffixText = 'com\nco.uk\ngithub.io\n*.ck\n!www.ck\n*.shared.example.com\n';
const small = BloomFilter.withTargetError(1000, 0.001);
for ( const host of [ 'b.company.com', 'tenant.github.io', 'www.github.io', 'com', 'co.uk', 'github.io', 'foo.ck', 'www.ck', 'substack.com', 'site.unknown', 'example.com', 'shared.example.com', 'a.tenant.shared.example.com' ] ) {
    small.add(host);
}
const fixture = { ...metadata, bit_count: small.m, hash_count: small.k,
    byte_length: small.buckets.byteLength,
    guards: { hosts: ['substack.com'], suffixes: ['google.com'] } };
const match = createCompanyMatcher(fixture, small.buckets.buffer, suffixText);
assert.equal(match('www.a.b.company.com.'), 'b.company.com');
assert.equal(match('a.tenant.github.io'), 'tenant.github.io');
assert.equal(match('www.github.io'), 'www.github.io');
assert.equal(match('www.ck'), 'www.ck');
assert.equal(match('www.www.ck'), 'www.ck');
assert.equal(match('a.tenant.shared.example.com'), 'a.tenant.shared.example.com');
for ( const host of ['com', 'co.uk', 'person.github.io', 'other.tenant2.github.io', 'a.foo.ck', 'foo.substack.com', 'site.unknown', 'thing.google.com', 'shared.example.com', 'tenant.shared.example.com', 'other.tenant.shared.example.com'] ) {
    assert.equal(match(host), undefined, host);
}
assert.equal(match('a.www.ck'), 'www.ck', 'PSL exceptions preserve registrable-domain matching');
assert.equal(match('a.'.repeat(100) + 'b.company.com'), 'b.company.com');
assert.equal(match('a.b.company.com'), 'b.company.com', 'deep hosts cannot poison later lookups');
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
