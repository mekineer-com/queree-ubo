import { companyBoundaryProfile, companySuffixText, createCompanyBoundary } from '../src/js/queree/company-boundaries.js';
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { nonExclusiveHostSuffixes, nonExclusiveHosts } from '../src/js/queree/nonexclusive-hosts.js';
import { BloomFilter } from '../src/lib/bloomfilter/bloomfilter.js';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import domainIndexData from '../src/js/queree/vendor/domain-index-data.js';
import { domainToASCII } from 'node:url';
import process from 'node:process';
// Compile already screened, sorted domains; never retain the source set in RAM.

const [ domainsFile, rawFile, screenFile, outputDirectory = '.' ] = process.argv.slice(2);
if ( !domainsFile || !rawFile || !screenFile ) {
    throw new Error('Usage: make-queree-pdl-filter.mjs domains.txt raw.csv.gz screen-counts.json [output-directory]');
}
const hash = value => createHash('sha256').update(value).digest('hex');
const rawPSL = readFileSync('dist/build/uAssets/main/thirdparties/publicsuffix.org/list/effective_tld_names.dat', 'utf8');
const psl = companySuffixText(rawPSL, domainToASCII);
const screen = JSON.parse(readFileSync(screenFile, 'utf8'));
if ( screen.domain_index_sha256 !== domainIndexData.sha256 ||
    screen.boundary_profile !== companyBoundaryProfile || screen.public_suffix_sha256 !== hash(psl) ) {
    throw new Error('Taxonomy or public-suffix rules changed since PDL screening; screen the input again');
}
const lines = () => createInterface({ input: createReadStream(domainsFile), crlfDelay: Infinity });
let count = 0, previous = '';
const digest = createHash('sha256');
for await ( const host of lines() ) {
    if ( !host || host.length > 253 || !/^[a-z0-9.-]+$/.test(host) || host <= previous ) {
        throw new Error(`Screened domains must be canonical, sorted and unique: ${host}`);
    }
    digest.update(host).update('\n');
    count += 1;
    previous = host;
}
if ( !count ) { throw new Error('PDL selection is empty'); }
const sourceDigest = createHash('sha256');
for await ( const chunk of createReadStream(rawFile) ) { sourceDigest.update(chunk); }
const filter = BloomFilter.withTargetError(count, 0.001);
for await ( const host of lines() ) { filter.add(host); }
const boundary = createCompanyBoundary(psl);
const bits = Buffer.from(filter.buckets.buffer, filter.buckets.byteOffset, filter.buckets.byteLength);
const metadata = {
    schema: 1, name: 'pdl_companies', algorithm: 'davies-fnv1a64-edh-v1', boundary_profile: companyBoundaryProfile,
    source: 'https://docs.peopledatalabs.com/docs/free-company-dataset',
    download: 'https://open.peopledatalabs.com/datasets/company_dataset/free_company_dataset.csv.zip',
    license: 'CC-BY-4.0',
    upstream: { source: 'https://github.com/jasondavies/bloomfilter.js', revision: '55aa7e885237d3ba8b9ebc14fa2f67cd9f857c37', license: 'BSD-3-Clause' },
    asset: '/assets/queree/pdl-bloom.bin', public_suffix_asset: '/assets/queree/pdl-public-suffix-list.dat',
    byte_order: 'little', bit_count: filter.m, hash_count: filter.k,
    byte_length: bits.length, sha256: hash(bits), domain_count: count, target_error: 0.001,
    public_suffix_sha256: hash(psl), source_public_suffix_sha256: hash(rawPSL), source_sha256: sourceDigest.digest('hex'),
    cleaned_sha256: digest.digest('hex'), screened_taxonomy_sha256: screen.domain_index_sha256,
    omitted_sectors: screen.omitted_sectors, screen_counts: screen.counts,
    guards: { hosts: Array.from(nonExclusiveHosts).sort(), suffixes: nonExclusiveHostSuffixes },
    probes: [ 'scrape.do', 'friendlycaptcha.com', 'a.b.example.com', 'xn--fa-hia.de', 'probe.github.io', 'example.test' ].map(hostname => ({
        hostname, positions: Array.from(filter.locations(hostname)), present: filter.test(hostname),
    })),
    boundary_probes: [ 'nodebalancer.linode.com', 'child.nodebalancer.linode.com',
        'tenant.child.nodebalancer.linode.com', 'www.github.io', 'a.www.github.io',
        'www.ck', 'www.www.ck', 'a.foo.ck', 'shop.city.kawasaki.jp', 'www.example.com', 'site.unknown',
    ].map(input => ({ input, result: boundary(input) || null })),
};
metadata.revision = hash(JSON.stringify({
    sha256: metadata.sha256, algorithm: metadata.algorithm, bit_count: filter.m,
    hash_count: filter.k, boundary_profile: companyBoundaryProfile,
    public_suffix_sha256: metadata.public_suffix_sha256, guards: metadata.guards,
}));
for ( const [ path, content ] of [
    [ 'src/assets/queree/pdl-bloom.bin', bits ],
    [ 'src/assets/queree/pdl-public-suffix-list.dat', psl ],
    [ 'src/js/queree/vendor/pdl-bloom-data.js', `/* Generated compact PDL metadata. */\n\nexport default ${JSON.stringify(metadata)};\n` ],
] ) {
    const output = resolve(outputDirectory, path);
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, content);
}
const saved = readFileSync(resolve(outputDirectory, 'src/assets/queree/pdl-bloom.bin'));
const restored = new BloomFilter(new Uint32Array(saved.buffer, saved.byteOffset, saved.length / 4), filter.k);
for await ( const host of lines() ) {
    if ( !restored.test(host) ) { throw new Error(`Serialized Bloom build lost ${host}`); }
}
console.log(`Wrote ${count} company domains as ${bits.length} bytes`);
