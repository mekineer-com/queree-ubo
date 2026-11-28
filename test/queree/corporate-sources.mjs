import { applyReviewedCategory, ownershipCategories, ownershipHostnameKind } from '../../tools/queree-ownership-sources.mjs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { nonExclusiveHostFromHostname } from '../../src/js/queree/nonexclusive-hosts.js';
import HNTrieContainer from '../../src/js/hntrie.js';
import assert from 'node:assert/strict';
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
    'tools/make-queree-corporate-domains.mjs', ...args, input, '2026-11-12', output,
]);

const declarations = { name: 'wikidata_fixture',
    domains: [ 'city.kagoshima.lg.jp', 'theguardian.com', 'unknown.example' ],
    items_by_domain: { 'city.kagoshima.lg.jp': [ 'Q110582434' ],
        'theguardian.com': [ 'Q2665980' ], 'unknown.example': [ 'Q123' ] } };
assert.deepEqual(applyReviewedCategory(declarations, 'commercial_corporate').domains, [ 'theguardian.com', 'unknown.example' ]);
assert.equal(declarations.domains.length, 3, 'Original declarations remain intact');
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
        item(8, 'https://apps.apple.com/us/app/example'),
        item(10, 'https://person.github.io'),
        item(15, 'https://www.inaturalist.org/people/company?utm_source=directory'),
    ]));
    generate('--yc');
    let sources = read();
    assert.deepEqual(sources[0], { name: 'preserved_source', domains: [ 'example.net' ] });
    const yc = sources.find(source => source.name === 'yc_companies');
    assert.deepEqual(yc.domains, [ 'person.github.io', 'public.example.org', 'skyvern.com', 'substack.com' ]);
    assert.deepEqual(yc.items_by_domain['skyvern.com'], [ '1' ]);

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
        binding(127, 'https://inaturalist.org/people/museum'),
    ] } }));
    generate();
    sources = read();
    assert.equal(sources.length, 3);
    assert.deepEqual(sources.find(source => source.name === 'yc_companies'), yc,
        'Updating Wikidata must preserve the YC source');
    assert.deepEqual(sources.find(source => source.name === 'wikidata_public_companies').domains,
        [ 'example.org', 'ruhr-uni-bochum.de' ]);
    const acncInput = join(work, 'acnc.csv');
    const firstACNC = join(work, 'first-acnc.mjs');
    const acncCSV = '\ufeffABN,Charity_Website\r\n12345678901,https://museum.example.org\r\n12345678902,https://inaturalist.org/people/charity\r\n';
    writeFileSync(acncInput, acncCSV);
    const generateACNC = () => execFileSync(process.execPath,
        [ 'tools/make-queree-acnc-domains.mjs', acncInput, '2026-11-12', firstACNC ], { stdio: 'pipe' });
    generateACNC();
    assert.deepEqual((await import(firstACNC)).default[0].domains, [ 'museum.example.org' ]);
    assert.equal((await import(firstACNC)).default[0].excluded.profile_address, 1);
    const charityJSON = join(work, 'publicextract.charity.json');
    const charityZIP = join(work, 'charities.zip');
    const charity = host => ({
        date_of_extract: '2026-11-04',
        charity_registration_status: 'Registered',
        charity_contact_email: `contact@${host}`,
        charity_contact_web: `https://${host}/`,
    });
    writeFileSync(charityJSON, JSON.stringify([
        charity('ruhr-uni-bochum.de'), charity('museum.example.org'),
        { ...charity('inaturalist.org'), charity_contact_web: 'https://inaturalist.org/people/charity' },
    ]));
    execFileSync('zip', [ '-qj', charityZIP, charityJSON ]);
    const unrelated = join(work, 'unrelated.json');
    writeFileSync(unrelated, JSON.stringify([ charity('forged.example.org') ]));
    execFileSync('zip', [ '-qj', charityZIP, unrelated ]);
    execFileSync(process.execPath, [ 'tools/make-queree-charity-domains.mjs', charityZIP, output ]);
    const charities = read().find(source => source.name === 'charity_commission_england_wales');
    assert.deepEqual(charities.domains, [ 'museum.example.org', 'ruhr-uni-bochum.de' ]);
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
    { container: fixtureContainer, ownershipCategories, ownershipHostnameKind, nonExclusiveHostFromHostname }
);
const ownership = [
    'commercial_corporate', 'government_education', 'professional_publication', 'public_interest_organization',
];
const fixtureCategories = {};
for ( const category of ownership ) {
    fixtureCategories[category] = [ indexSource({
        name: category,
        domains: [
            'squarespace.com', 'listed.squarespace.com', 'ordinary.example',
            'google.com', 'sites.google.com', 'listed.google.com', 'reddit.com',
            'ruhr-uni-bochum.de', 'apple.com', 'listed.apps.apple.com',
        ],
    }, category) ];
    assert.deepEqual(Array.from(fixtureCategories[category][0].nonexclusive_domains), [
        'google.com', 'listed.google.com', 'ruhr-uni-bochum.de', 'sites.google.com', 'squarespace.com',
    ]);
}
const nonprofit = indexSource({
    name: 'nonprofit', domains: [ 'charity.squarespace.com', 'charity.ordinary.example', 'charity.apps.apple.com' ],
}, 'public_interest_organization');
const blanketLists = [ 'shopping_domain', 'scam_domain' ].map(category =>
    indexSource({ name: category,
        domains: [ 'squarespace.com', 'listed.squarespace.com', 'apple.com', 'listed.apps.apple.com' ],
    }, category)
);
assert.deepEqual(Array.from(blanketLists[0].nonexclusive_domains), [
    'squarespace.com',
]);
assert.equal(blanketLists[1].nonexclusive_domains, undefined,
    'Safety filterlists retain their upstream wildcard semantics');

const selfie = fixtureContainer.toSelfie();
const fixtureData = { byte_length: selfie.buf32.byteLength, checksum: selfie.checksum };
const fixtureIndex = runInNewContext(
    readSource('src/js/queree/domain-index.js')
        .replace(/^import .*;\n/gm, '')
        .replace(/^export \{ domainIndexData \};\n?/m, '')
        .replace(/^export /gm, '') +
        ';({ listedDomainReasons, listedSourceDomainReasons, loadDomainIndexFromBuffer })',
    { HNTrieContainer, domainIndexData: fixtureData, nonExclusiveHostFromHostname, URL, Uint32Array }
);
fixtureIndex.loadDomainIndexFromBuffer(selfie.buf32.buffer.slice(
    selfie.buf32.byteOffset, selfie.buf32.byteOffset + selfie.buf32.byteLength
));
for ( const category of ownership ) {
    const lists = fixtureCategories[category];
    const reasons = host => fixtureIndex.listedSourceDomainReasons(`https://${host}/`, lists);
    for ( const [ host, matched ] of [
        [ 'squarespace.com', 'squarespace.com' ],
        [ 'listed.squarespace.com', 'listed.squarespace.com' ],
        [ 'news.ordinary.example', 'ordinary.example' ],
        [ 'sites.google.com', 'sites.google.com' ],
        [ 'listed.apps.apple.com', 'listed.apps.apple.com' ],
    ] ) {
        assert.equal(reasons(host)[0]?.matched_hostname, matched, `${category}: ${host}`);
        assert.equal(reasons(host).length, 1, 'Do not duplicate root/www evidence');
    }
    for ( const host of [
        'fictional-person.squarespace.com', 'www.fictional-person.squarespace.com',
        'www.www.squarespace.com', 'squarespace.com.evil.test',
        'apps.apple.com', 'www.apps.apple.com', 'unlisted.apps.apple.com',
    ] ) {
        assert.equal(reasons(host).length, 0, `${category}: ${host}`);
    }
}
const corporateLists = fixtureCategories.commercial_corporate;
assert.equal(fixtureIndex.listedSourceDomainReasons('https://charity.squarespace.com/', corporateLists).length, 0);
assert.equal(fixtureIndex.listedSourceDomainReasons('https://charity.squarespace.com/', [ nonprofit ])[0].matched_hostname,
    'charity.squarespace.com', 'A hosting company must not override the tenant nonprofit');
assert.equal(fixtureIndex.listedSourceDomainReasons('https://charity.apps.apple.com/', corporateLists).length, 0);
assert.equal(fixtureIndex.listedSourceDomainReasons('https://charity.apps.apple.com/', [ nonprofit ])[0].matched_hostname,
    'charity.apps.apple.com', 'An ancestor corporation must not override an independently listed tenant');
assert.equal(fixtureIndex.listedSourceDomainReasons('https://charity.ordinary.example/', corporateLists)[0].matched_hostname,
    'ordinary.example', 'Ordinary corporate ownership must still precede nonprofit evidence');
assert.equal(fixtureIndex.listedSourceDomainReasons(
    'https://fictional-person.squarespace.com/', [ blanketLists[0] ]
).length, 0, 'Shopping lists cannot inherit shared-service ownership');
assert.equal(fixtureIndex.listedDomainReasons(
    'https://fictional-person.squarespace.com/', [ blanketLists[1] ]
)[0].matched_hostname, 'squarespace.com');
for ( const [ host, shopping ] of [
    [ 'apps.apple.com', undefined ], [ 'unknown.apps.apple.com', undefined ],
    [ 'listed.apps.apple.com', 'listed.apps.apple.com' ],
    [ 'child.listed.apps.apple.com', 'listed.apps.apple.com' ],
] ) {
    assert.equal(fixtureIndex.listedSourceDomainReasons(`https://${host}/`, [ blanketLists[0] ])[0]?.matched_hostname,
        shopping, host);
    assert.equal(fixtureIndex.listedDomainReasons(`https://${host}/`, [ blanketLists[1] ])[0].matched_hostname,
        'apple.com', 'Safety-list wildcards must not stop at ownership boundaries');
}
console.log('Passed: synthetic ownership indexes retain same-source tenants and exact services without blanket exemptions');
