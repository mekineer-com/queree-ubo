import { companyBoundaryProfile, companySuffixText, createCompanyBoundary } from '../src/js/queree/company-boundaries.js';
import { domainIndexData, listedDomainReasons, loadDomainIndexFromBuffer } from '../src/js/queree/domain-index.js';
import { readFileSync, writeFileSync } from 'node:fs';
import { approvedPlatformFromHostname } from '../src/js/queree/platforms.js';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';
import { isNonExclusiveHost } from '../src/js/queree/nonexclusive-hosts.js';
import { once } from 'node:events';
import process from 'node:process';
import { restrictedSourceNamespaceFromHostname } from '../src/js/queree/restricted-namespaces.js';
// Stream website/industry JSON pairs from queree-pdl-websites.py into sort -u.

const output = process.argv[2];
if ( !output ) { throw new Error('Usage: queree-pdl-domains.mjs counts.json < website-industry.jsonl'); }
const binary = readFileSync('src/assets/queree/domain-index.bin');
loadDomainIndexFromBuffer(binary.buffer.slice(binary.byteOffset, binary.byteOffset + binary.length));
const suffixText = companySuffixText(readFileSync('dist/build/uAssets/main/thirdparties/publicsuffix.org/list/effective_tld_names.dat', 'utf8'), domainToASCII);
const resolveBoundary = createCompanyBoundary(suffixText);
const omittedSectors = [
    'non-profit organization management', 'philanthropy', 'religious institutions',
    'civic & social organization', 'museums and institutions', 'libraries',
    'government administration', 'legislative office', 'judiciary', 'military',
    'higher education', 'primary/secondary education', 'education management',
];
const counts = {};
let rows = 0;
function assess(website, industry) {
    let url;
    try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(website) ? website : `https://${website}`); }
    catch { return [ 'invalid' ]; }
    const boundary = resolveBoundary(url.hostname);
    const host = boundary?.hostname;
    if ( !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
        !boundary || isIP(host) ||
        host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ) {
        return [ 'invalid' ];
    }
    if ( approvedPlatformFromHostname(host) || isNonExclusiveHost(host) ) { return [ 'shared_host' ]; }
    const lists = domainIndexData.categories;
    if ( restrictedSourceNamespaceFromHostname(host) ||
        listedDomainReasons(url.href, lists.public_interest_organization, 'source_category').length ) {
        return [ 'protected_institution' ];
    }
    if ( listedDomainReasons(url.href, [
        ...lists.professional_publication, ...lists.commercial_corporate, ...lists.commercial_domain,
    ], 'source_category').length ) { return [ 'already_classified' ]; }
    if ( !industry ) { return [ 'unknown_industry' ]; }
    if ( omittedSectors.includes(industry) ) { return [ 'omitted_sector' ]; }
    return [ 'potential_company_entry', host ];
}
for await ( const line of createInterface({ input: process.stdin, crlfDelay: Infinity }) ) {
    const [ website, industry ] = JSON.parse(line);
    const [ disposition, host ] = assess(website, industry);
    counts[disposition] = (counts[disposition] || 0) + 1;
    rows += 1;
    if ( host && !process.stdout.write(`${host}\n`) ) { await once(process.stdout, 'drain'); }
    if ( rows % 2000000 === 0 ) { console.error(`Screened ${rows} website rows`); }
}
writeFileSync(output, JSON.stringify({
    domain_index_sha256: domainIndexData.sha256, boundary_profile: companyBoundaryProfile,
    public_suffix_sha256: createHash('sha256').update(suffixText).digest('hex'),
    omitted_sectors: omittedSectors, counts, rows,
}, null, 2) + '\n');
