#!/usr/bin/env node

/* globals process */

import { createWriteStream, readFileSync } from 'node:fs';
import { approvedPlatformFromHostname } from '../src/js/queree/platforms.js';
import { createHash } from 'node:crypto';
import { domainToASCII } from 'node:url';
import { finished } from 'node:stream/promises';
import publicSuffixList from '../src/lib/publicsuffixlist/publicsuffixlist.js';
import { resolve } from 'node:path';

const [ inputArgument, outputArgument ] = process.argv.slice(2);
if ( inputArgument === undefined ) {
    throw new Error(
        'Usage: tools/make-queree-corporate-domains.mjs wikidata.json [output.js]'
    );
}

const inputPath = resolve(inputArgument);
const outputPath = resolve(
    outputArgument || 'src/js/queree/vendor/corporate-domains.js'
);
const pslPath = resolve(
    'dist/build/uAssets/main/thirdparties/publicsuffix.org/list/' +
    'effective_tld_names.dat'
);
const input = readFileSync(inputPath);
const pslText = readFileSync(pslPath, 'utf8');
publicSuffixList.parse(pslText, domainToASCII);

function hostname(raw) {
    let url;
    try {
        url = new URL(raw);
    } catch {
        return;
    }
    if ( url.protocol !== 'http:' && url.protocol !== 'https:' ) { return; }
    if ( url.username || url.password ) { return; }
    const value = domainToASCII(url.hostname.toLowerCase().replace(/\.$/, ''));
    if ( value === '' || publicSuffixList.getDomain(value) === '' ) { return; }
    return value.replace(/^www\./, '');
}

const query = [
    'PREFIX wd: <http://www.wikidata.org/entity/>',
    'PREFIX wdt: <http://www.wikidata.org/prop/direct/>',
    'SELECT DISTINCT ?item ?website WHERE {',
    '  ?item wdt:P31/wdt:P279* wd:Q891723;',
    '        wdt:P856 ?website.',
    '}',
].join('\n');
const parsed = JSON.parse(input);
const domains = new Map();
const excluded = { archive: 0, invalid: 0, platform: 0 };

for ( const binding of parsed.results?.bindings || [] ) {
    const item = binding.item?.value?.match(/\/entity\/(Q\d+)$/)?.[1];
    const domain = hostname(binding.website?.value || '');
    if ( item === undefined || domain === undefined ) {
        excluded.invalid += 1;
        continue;
    }
    if ( domain === 'web.archive.org' ) {
        excluded.archive += 1;
        continue;
    }
    if ( approvedPlatformFromHostname(domain) !== undefined ) {
        excluded.platform += 1;
        continue;
    }
    let items = domains.get(domain);
    if ( items === undefined ) {
        items = new Set();
        domains.set(domain, items);
    }
    items.add(item);
}
if ( domains.size === 0 ) { throw new Error('Wikidata response had no usable domains'); }

const sortedDomains = Array.from(domains.keys()).sort();
const itemsByDomain = Object.fromEntries(sortedDomains.map(domain => [
    domain,
    Array.from(domains.get(domain)).sort((a, b) =>
        Number(a.slice(1)) - Number(b.slice(1))
    ),
]));
const data = [ {
    name: 'wikidata_public_companies',
    source: 'https://query.wikidata.org/sparql',
    license: 'CC0-1.0',
    class: 'Q891723',
    website_property: 'P856',
    sha256: createHash('sha256').update(input).digest('hex'),
    public_suffix_sha256: createHash('sha256').update(pslText).digest('hex'),
    retrieved_at: new Date().toISOString(),
    query,
    excluded,
    domains: sortedDomains,
    items_by_domain: itemsByDomain,
} ];
const output = createWriteStream(outputPath);
output.write('/* Generated from Wikidata public-company official websites. */\n\n');
output.end(`export default ${JSON.stringify(data)};\n`);
await finished(output);
console.log(`Wrote ${domains.size} corporate domains to ${outputPath}`);
