#!/usr/bin/env node

/* globals process */

import { createReadStream, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { domainToASCII, pathToFileURL } from 'node:url';
import { isProfileAddress, profileAddressSource } from './queree-profile-addresses.mjs';
import { communityDomainFromHostname } from '../src/js/queree/community-domains.js';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { finished } from 'node:stream/promises';
import { isNonExclusiveHost } from '../src/js/queree/nonexclusive-hosts.js';
import { ownershipHostnameKind } from './queree-ownership-sources.mjs';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { withStagedOutputs } from './queree-generated-files.mjs';

const [ inputArgument, outputArgument ] = process.argv.slice(2);
if ( inputArgument === undefined ) {
    throw new Error(
        'Usage: tools/make-queree-acnc-domains.mjs acnc.csv [output.js]'
    );
}

const inputPath = resolve(inputArgument);
const outputPath = resolve(
    outputArgument || 'src/js/queree/vendor/public-interest-domains.js'
);
const pslPath = resolve(
    'dist/build/uAssets/main/thirdparties/publicsuffix.org/list/' +
    'effective_tld_names.dat'
);
const pslText = readFileSync(pslPath, 'utf8');

async function sha256(path) {
    const hash = createHash('sha256');
    const input = createReadStream(path);
    input.on('data', chunk => hash.update(chunk));
    await finished(input);
    return hash.digest('hex');
}

function normalizeWebsite(raw) {
    const value = raw.trim();
    if ( value === '' ) { return; }
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(value)
        ? value
        : `http://${value}`;
    let url;
    try {
        url = new URL(candidate);
    } catch {
        return;
    }
    if ( url.protocol !== 'http:' && url.protocol !== 'https:' ) { return; }
    if ( url.username || url.password ) { return; }
    const hostname = domainToASCII(url.hostname.toLowerCase().replace(/\.$/, '')).replace(/^www\./, '');
    if ( ownershipHostnameKind(hostname) === undefined ) { return; }
    return hostname;
}

const extract = spawn('python3', [ '-c', [
    'import csv,json,sys',
    'with open(sys.argv[1], encoding="utf-8-sig", newline="") as source:',
    ' for row in csv.DictReader(source):',
    '  print(json.dumps([row.get("ABN", ""), row.get("Charity_Website", "")]))',
].join('\n'), inputPath ], { stdio: [ 'ignore', 'pipe', 'inherit' ] });
const extractExited = new Promise(resolveStatus => extract.on('exit', resolveStatus));
const domains = new Map();
const excluded = { invalid: 0, missing_website: 0, platform: 0, nonexclusive_host: 0, profile_address: 0 };
const lines = createInterface({ input: extract.stdout, crlfDelay: Infinity });

for await ( const line of lines ) {
    const [ abn, website ] = JSON.parse(line);
    if ( website.trim() === '' ) {
        excluded.missing_website += 1;
        continue;
    }
    const domain = normalizeWebsite(website);
    if ( domain === undefined || /^\d{11}$/.test(abn) === false ) {
        excluded.invalid += 1;
        continue;
    }
    if ( communityDomainFromHostname(domain) !== undefined ) {
        excluded.platform += 1;
        continue;
    }
    if ( isNonExclusiveHost(domain) ) {
        excluded.nonexclusive_host += 1;
        continue;
    }
    if ( isProfileAddress(website) ) {
        excluded.profile_address += 1;
        continue;
    }
    let abns = domains.get(domain);
    if ( abns === undefined ) {
        abns = new Set();
        domains.set(domain, abns);
    }
    abns.add(abn);
}
if ( await extractExited !== 0 ) { throw new Error('ACNC CSV extraction failed'); }
if ( domains.size === 0 ) { throw new Error('ACNC extract had no usable domains'); }

const sortedDomains = Array.from(domains.keys()).sort();
const itemsByDomain = Object.fromEntries(sortedDomains.map(domain => [
    domain,
    Array.from(domains.get(domain)).sort(),
]));
const existing = existsSync(outputPath)
    ? (await import(pathToFileURL(outputPath).href)).default
        .filter(item => item.name !== 'acnc_australia')
    : [];
const data = [ ...existing, {
    name: 'acnc_australia',
    source: 'https://data.gov.au/data/dataset/acnc-register',
    license: 'CC-BY-3.0-AU',
    sha256: await sha256(inputPath),
    public_suffix_sha256: createHash('sha256').update(pslText).digest('hex'),
    retrieved_at: new Date().toISOString(),
    rule: 'registered_charity_website',
    profile_address_source: profileAddressSource,
    excluded,
    domains: sortedDomains,
    items_by_domain: itemsByDomain,
} ];
await withStagedOutputs([ outputPath ], ([ path ]) => writeFileSync(path,
    '/* Generated from official charity-register website fields. */\n\n' +
    `export default ${JSON.stringify(data)};\n`));
console.log(`Wrote ${domains.size} ACNC public-interest domains to ${outputPath}`);
