import {
    domainIndexData,
    listedSourceDomainReasons,
    loadDomainIndexFromBuffer,
} from '../../src/js/queree/domain-index.js';
import { isNonExclusiveHost, nonExclusiveHostSuffixes, nonExclusiveHosts } from '../../src/js/queree/nonexclusive-hosts.js';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { ownershipCategories, ownershipHostnameKind } from '../../tools/queree-ownership-sources.mjs';
import HNTrieContainer from '../../src/js/hntrie.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import process from 'node:process';
import { runInNewContext } from 'node:vm';
import { tmpdir } from 'node:os';

const work = mkdtempSync(join(tmpdir(), 'queree-corporate-sources-'));
const output = join(work, 'sources.mjs');
const input = join(work, 'input.json');
const read = () => JSON.parse(readFileSync(output, 'utf8').split('export default ')[1].trim().slice(0, -1));
const generate = (...args) => execFileSync(process.execPath, [
    'tools/make-queree-corporate-domains.mjs', ...args, input, output,
]);

try {
    writeFileSync(output, 'export default [{"name":"preserved_source","domains":["example.net"]}];\n');
    const item = (id, website, nonprofit = false, status = 'Active') => ({ id, website, nonprofit, status });
    writeFileSync(input, JSON.stringify([
        item(1, 'https://www.skyvern.com/'),
        item(2, 'https://watsi.org', true),
        item(3, 'https://unknown.example.com', null),
        item(4, 'https://old.example.com', false, 'Inactive'),
        item(5, 'https://public.example.org', false, 'Public'),
        item(6, 'https://substack.com'),
        item(7, 'https://ycombinator.com'),
        item(8, 'https://apps.apple.com/us/app/example'),
        item(9, 'http://127.0.0.1/'),
        item(10, 'https://person.github.io'),
        item(11, 'https://github.com/owner/project'),
        item(12, 'https://youtube.com/company'),
        item(13, 'https://gitlab.com/person/project'),
        item(14, 'https://beacons.ai/person'),
    ]));
    generate('--yc');
    let sources = read();
    assert.deepEqual(sources[0], { name: 'preserved_source', domains: [ 'example.net' ] });
    const yc = sources.find(source => source.name === 'yc_companies');
    assert.deepEqual(yc.domains, [ 'person.github.io', 'public.example.org', 'skyvern.com' ]);
    assert.deepEqual(yc.items_by_domain['skyvern.com'], [ '1' ]);
    assert.equal(yc.excluded.nonprofit_or_unknown, 2);
    assert.equal(yc.excluded.status, 1);
    assert.equal(yc.excluded.nonexclusive_host, 6);
    assert.equal(yc.license, 'No license declared');

    const binding = (id, url) => ({
        item: { value: `http://www.wikidata.org/entity/Q${id}` },
        class: { value: 'http://www.wikidata.org/entity/Q33506' },
        website: { value: url },
    });
    writeFileSync(input, JSON.stringify({ results: { bindings: [
        binding(123, 'https://www.example.org'),
        binding(124, 'https://ruhr-uni-bochum.de/'),
        binding(125, 'https://www.ruhr-uni-bochum.de/'),
        binding(126, 'https://www.fr/'),
    ] } }));
    generate();
    sources = read();
    assert.equal(sources.length, 3);
    assert.deepEqual(sources.find(source => source.name === 'yc_companies'), yc,
        'Updating Wikidata must preserve the YC source');
    assert.deepEqual(sources.find(source => source.name === 'wikidata_public_companies').domains,
        [ 'example.org', 'ruhr-uni-bochum.de' ]);
    execFileSync(process.execPath, [
        'tools/make-queree-wikidata-public-interest-domains.mjs', input, output,
    ]);
    const museums = read().find(source => source.name === 'wikidata_museums_botanical_gardens');
    assert.deepEqual(museums.domains, [ 'example.org', 'ruhr-uni-bochum.de' ]);
    assert.deepEqual(museums.items_by_domain['ruhr-uni-bochum.de'], [ 'Q124', 'Q125' ]);
    assert.equal(museums.excluded.invalid, 1);
    const firstMuseum = join(work, 'first-museum.mjs');
    execFileSync(process.execPath, [
        'tools/make-queree-wikidata-public-interest-domains.mjs', input, firstMuseum,
    ]);
    assert.deepEqual((await import(firstMuseum)).default[0].domains, museums.domains);
    const acncInput = join(work, 'acnc.csv');
    const firstACNC = join(work, 'first-acnc.mjs');
    writeFileSync(acncInput, 'ABN,Charity_Website\n12345678901,https://museum.example.org\n');
    execFileSync(process.execPath, [ 'tools/make-queree-acnc-domains.mjs', acncInput, firstACNC ]);
    assert.deepEqual((await import(firstACNC)).default[0].domains, [ 'museum.example.org' ]);
    const charityJSON = join(work, 'charities.json');
    const charityZIP = join(work, 'charities.zip');
    const charity = host => ({
        date_of_extract: '2026-11-04',
        charity_registration_status: 'Registered',
        charity_contact_email: `contact@${host}`,
        charity_contact_web: `https://${host}/`,
    });
    for ( const last of Object.keys(charity('ruhr-uni-bochum.de')) ) {
        const record = charity('ruhr-uni-bochum.de');
        const value = record[last];
        delete record[last];
        record[last] = value;
        writeFileSync(charityJSON, JSON.stringify([
            record, { ...charity('museum.example.org'), unrelated: 'control' },
        ]));
        rmSync(charityZIP, { force: true });
        execFileSync('zip', [ '-qj', charityZIP, charityJSON ]);
        execFileSync(process.execPath, [ 'tools/make-queree-charity-domains.mjs', charityZIP, output ]);
        const charities = read().find(source => source.name === 'charity_commission_england_wales');
        assert.deepEqual(charities.domains, [ 'museum.example.org', 'ruhr-uni-bochum.de' ], last);
    }
    const firstCharity = join(work, 'first-charity.mjs');
    execFileSync(process.execPath, [ 'tools/make-queree-charity-domains.mjs', charityZIP, firstCharity ]);
    assert.deepEqual((await import(firstCharity)).default[0].domains, [ 'museum.example.org', 'ruhr-uni-bochum.de' ]);
    console.log('Passed: company imports preserve sources, omit nonprofits and protect shared hosts');

    execFileSync(process.execPath, [
        'tools/make-queree-website-lists.mjs',
        'assets/queree/website-lists/provenance.json', output,
    ]);
    assert.equal(readFileSync(output, 'utf8'),
        readFileSync('src/js/queree/vendor/website-lists.js', 'utf8'),
        'Selected website lists must regenerate from the pinned source files');
    console.log('Passed: website-list data reproduce exactly from attributed upstream inputs');
} finally {
    rmSync(work, { recursive: true, force: true });
}

const readSource = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const generator = readSource('tools/make-queree-domain-index.mjs');
const fixtureContainer = new HNTrieContainer();
const indexSource = runInNewContext(
    generator.match(/^function indexSource\([\s\S]*?^\}/m)[0] + ';indexSource',
    { container: fixtureContainer, ownershipCategories, ownershipHostnameKind }
);
const ownership = [
    'commercial_corporate', 'professional_publication', 'public_interest_organization',
];
const fixtureCategories = {};
for ( const category of ownership ) {
    fixtureCategories[category] = [ indexSource({
        name: category,
        domains: [
            'squarespace.com', 'listed.squarespace.com', 'ordinary.example',
            'google.com', 'sites.google.com', 'listed.google.com', 'reddit.com',
            'ruhr-uni-bochum.de',
        ],
    }, category) ];
    assert.deepEqual(Array.from(fixtureCategories[category][0].nonexclusive_domains), [
        'google.com', 'listed.google.com', 'ruhr-uni-bochum.de', 'sites.google.com', 'squarespace.com',
    ]);
}
const nonprofit = indexSource({
    name: 'nonprofit', domains: [ 'charity.squarespace.com', 'charity.ordinary.example' ],
}, 'public_interest_organization');
const blanketLists = [ 'shopping_domain', 'scam_domain' ].map(category =>
    indexSource({ name: category, domains: [ 'squarespace.com', 'listed.squarespace.com' ] }, category)
);
assert.deepEqual(Array.from(blanketLists[0].nonexclusive_domains), [
    'squarespace.com',
]);
assert.equal(blanketLists[1].nonexclusive_domains, undefined,
    'Safety filterlists retain their upstream wildcard semantics');
const tenantShops = [ indexSource({
    name: 'tenant_shops', domains: [ 'myshopify.com', 'listed.myshopify.com' ],
}, 'shopping_domain') ];

const selfie = fixtureContainer.toSelfie();
const fixtureData = { byte_length: selfie.buf32.byteLength, checksum: selfie.checksum };
const fixtureIndex = runInNewContext(
    readSource('src/js/queree/domain-index.js')
        .replace(/^import .*;\n/gm, '')
        .replace(/^export \{ domainIndexData \};\n?/m, '')
        .replace(/^export /gm, '') +
        ';({ listedDomainReasons, listedSourceDomainReasons, loadDomainIndexFromBuffer })',
    { HNTrieContainer, domainIndexData: fixtureData, isNonExclusiveHost, URL, Uint32Array }
);
fixtureIndex.loadDomainIndexFromBuffer(selfie.buf32.buffer.slice(
    selfie.buf32.byteOffset, selfie.buf32.byteOffset + selfie.buf32.byteLength
));
const truncatedHostname = `${'a'.repeat(255 - '.squarespace.com'.length)}.squarespace.com.attacker`;
assert.equal(fixtureIndex.listedDomainReasons(
    `https://${truncatedHostname}/`, blanketLists
).length, 0, 'An oversized hostname cannot inherit a match from the trie\'s truncated input');
for ( const category of ownership ) {
    const lists = fixtureCategories[category];
    const reasons = host => fixtureIndex.listedSourceDomainReasons(`https://${host}/`, lists);
    for ( const [ host, matched ] of [
        [ 'squarespace.com', 'squarespace.com' ],
        [ 'www.squarespace.com', 'squarespace.com' ],
        [ 'SQUARESPACE.COM.', 'squarespace.com' ],
        [ 'listed.squarespace.com', 'listed.squarespace.com' ],
        [ 'www.listed.squarespace.com', 'listed.squarespace.com' ],
        [ 'child.listed.squarespace.com', 'listed.squarespace.com' ],
        [ 'news.ordinary.example', 'ordinary.example' ],
        [ 'sites.google.com', 'sites.google.com' ],
        [ 'www.sites.google.com', 'sites.google.com' ],
        [ 'listed.google.com', 'listed.google.com' ],
        [ 'www.listed.google.com', 'listed.google.com' ],
        [ 'unknown.reddit.com', 'reddit.com' ],
        [ 'ruhr-uni-bochum.de', 'ruhr-uni-bochum.de' ],
        [ 'www.ruhr-uni-bochum.de', 'ruhr-uni-bochum.de' ],
    ] ) {
        assert.equal(reasons(host)[0]?.matched_hostname, matched, `${category}: ${host}`);
        assert.equal(reasons(host).length, 1, 'Do not duplicate root/www evidence');
    }
    for ( const host of [
        'fictional-person.squarespace.com', 'www.fictional-person.squarespace.com',
        'www.www.squarespace.com', 'squarespace.com.evil.test',
        'unknown.sites.google.com', 'child.listed.google.com',
        'independent.ruhr-uni-bochum.de',
    ] ) {
        assert.equal(reasons(host).length, 0, `${category}: ${host}`);
    }
    for ( const url of [ 'not a URL', 'ftp://squarespace.com/', 'file:///squarespace.com' ] ) {
        assert.equal(fixtureIndex.listedSourceDomainReasons(url, lists).length, 0, url);
    }
    assert.equal(fixtureIndex.listedSourceDomainReasons('https://squarespace.com/', lists, 'custom')[0].kind,
        'custom');
    assert.equal(fixtureIndex.listedDomainReasons('https://listed.squarespace.com/', lists)[0].matched_hostname,
        'listed.squarespace.com', 'Removing the parent must retain same-source tenant evidence');
}
const corporateLists = fixtureCategories.commercial_corporate;
assert.equal(fixtureIndex.listedSourceDomainReasons('https://charity.squarespace.com/', corporateLists).length, 0);
assert.equal(fixtureIndex.listedSourceDomainReasons('https://charity.squarespace.com/', [ nonprofit ])[0].matched_hostname,
    'charity.squarespace.com', 'A hosting company must not override the tenant nonprofit');
assert.equal(fixtureIndex.listedSourceDomainReasons('https://charity.ordinary.example/', corporateLists)[0].matched_hostname,
    'ordinary.example', 'Ordinary corporate ownership must still precede nonprofit evidence');
assert.equal(fixtureIndex.listedSourceDomainReasons(
    'https://fictional-person.squarespace.com/', [ blanketLists[0] ]
).length, 0, 'Shopping lists cannot inherit shared-service ownership');
assert.equal(fixtureIndex.listedDomainReasons(
    'https://fictional-person.squarespace.com/', [ blanketLists[1] ]
)[0].matched_hostname, 'squarespace.com');
for ( const [ host, matched ] of [
    [ 'unlisted.myshopify.com', undefined ],
    [ 'myshopify.com', 'myshopify.com' ],
    [ 'www.myshopify.com', 'myshopify.com' ],
    [ 'listed.myshopify.com', 'listed.myshopify.com' ],
    [ 'child.listed.myshopify.com', 'listed.myshopify.com' ],
] ) {
    assert.equal(fixtureIndex.listedSourceDomainReasons(
        `https://${host}/`, tenantShops
    )[0]?.matched_hostname, matched, host);
}
console.log('Passed: synthetic ownership indexes retain same-source tenants and exact services without blanket exemptions');

for ( const category of ownership ) {
    for ( const domain of [ 'fr', 'gov.uk', 'gob.mx', 'ba.gov.br', 'http', '0.0.0.1' ] ) {
        assert.throws(( ) => indexSource({ name: 'invalid', domains: [ domain ] }, category),
            /Invalid ownership domain/, `${category}: ${domain}`);
    }
}

const binary = readFileSync(new URL('../../src/assets/queree/domain-index.bin', import.meta.url));
loadDomainIndexFromBuffer(binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.byteLength));
const bundledCorporate = domainIndexData.categories.commercial_corporate;
assert.equal(listedSourceDomainReasons('https://fictional-person.squarespace.com/', bundledCorporate).length, 0);
for ( const host of [ 'squarespace.com', 'www.squarespace.com' ] ) {
    assert.ok(listedSourceDomainReasons(`https://${host}/`, bundledCorporate)
        .some(reason => reason.matched_hostname === 'squarespace.com'), host);
}
assert.ok(listedSourceDomainReasons('https://news.microsoft.com/', bundledCorporate)
    .some(reason => reason.matched_hostname === 'microsoft.com'));
for ( const host of [ 'fictional-person.fr', 'ordinary.gob.mx', 'ordinary.ba.gov.br' ] ) {
    assert.equal(listedSourceDomainReasons(`https://${host}/`, bundledCorporate).length, 0, host);
}
const bundledPublicInterest = domainIndexData.categories.public_interest_organization;
assert.ok(listedSourceDomainReasons('https://ruhr-uni-bochum.de/', bundledPublicInterest)
    .some(reason => reason.matched_hostname === 'ruhr-uni-bochum.de'));
assert.equal(listedSourceDomainReasons('https://independent.ruhr-uni-bochum.de/', bundledPublicInterest).length, 0);
for ( const category of ownership ) {
    for ( const list of domainIndexData.categories[category] ) {
        for ( const domain of list.nonexclusive_domains || [] ) {
            for ( const host of [ domain, `www.${domain}` ] ) {
                assert.ok(listedSourceDomainReasons(`https://${host}/`, [ list ])
                    .some(reason => reason.matched_hostname === domain), host);
            }
        }
    }
}
console.log('Passed: bundled Squarespace ownership boundary, vendor roots and ordinary corporate inheritance');

const taxonomyGenerator = readSource('tools/make-queree-source-taxonomy.mjs');
const metadataCode = taxonomyGenerator.match(/^const sourceBoundaries = \{[\s\S]*?^\};/m)[0];
const exportCode = taxonomyGenerator.slice(
    taxonomyGenerator.indexOf('for ( const [ category, categorySources ] of Object.entries(groups) )'),
    taxonomyGenerator.indexOf('\nrows.sort(')
);
const boundaries = JSON.parse(JSON.stringify(runInNewContext(exportCode + metadataCode + ';sourceBoundaries', {
    groups: {
        public_interest_organization: [ { name: 'university', domains: [ 'ruhr-uni-bochum.de' ] } ],
        government_education: [ { name: 'namespaces', domains: [ 'gov.uk' ] } ],
        shopping_domain: [ { name: 'shops', domains: [ 'myshopify.com', 'listed.myshopify.com' ] } ],
    },
    rows: [], sources: {}, exactHosts: new Set(nonExclusiveHosts),
    nonExclusiveHostSuffixes, ownershipCategories, ownershipHostnameKind,
})));
assert.deepEqual(boundaries, {
    nonexclusive_hosts: [ ...nonExclusiveHosts, 'myshopify.com', 'ruhr-uni-bochum.de' ].sort(),
    nonexclusive_host_suffixes: [ ...nonExclusiveHostSuffixes ].sort(),
});
assert.throws(( ) => runInNewContext(exportCode, {
    groups: { commercial_corporate: [ { name: 'invalid', domains: [ 'fr' ] } ] },
    rows: [], sources: {}, exactHosts: new Set(), ownershipCategories, ownershipHostnameKind,
}), /Invalid ownership domain/);
const digestCode = taxonomyGenerator.slice(
    taxonomyGenerator.indexOf("const logicalDigest = createHash('sha256');"),
    taxonomyGenerator.indexOf('\nmkdirSync(dirname(output)')
);
const revision = sourceBoundaries => runInNewContext(digestCode + ';revision', {
    createHash, precedence: ownership, sources: {}, rows: [ [ ownership[0], 'squarespace.com' ] ],
    sourceBoundaries,
});
const currentRevision = revision(boundaries);
for ( const key of Object.keys(boundaries) ) {
    assert.notEqual(currentRevision, revision({ ...boundaries, [key]: [ ...boundaries[key], 'added.example' ] }),
        `${key} changes must force server reclassification`);
}
assert.match(taxonomyGenerator, /insertMetadata\.run\('schema', '1'\)/);
assert.match(taxonomyGenerator, /insertMetadata\.run\('source_boundaries', JSON\.stringify\(sourceBoundaries\)\)/);
assert.match(taxonomyGenerator.slice(taxonomyGenerator.indexOf('const manifest = {')),
    /source_boundaries: sourceBoundaries/);
console.log('Passed: schema-1 taxonomy shares existing guards and boundary changes alter its revision');

const doaj = domainIndexData.categories.professional_publication.find(source => source.name === 'doaj_journals');
assert.equal(doaj.license, 'CC0-1.0');
for ( const [ url, matches ] of [
    [ 'https://joss.theoj.org/', true ],
    [ 'https://joss.theoj.org/papers/example', true ],
    [ 'https://theoj.org/', false ],
    [ 'https://other.theoj.org/', false ],
    [ 'https://journals.plos.org/plosone/', false ],
] ) {
    assert.equal(listedSourceDomainReasons(url, [ doaj ]).length > 0, matches, url);
}
console.log('Passed: compiled DOAJ data recognizes journal hosts without promoting their parent or sibling sites');
