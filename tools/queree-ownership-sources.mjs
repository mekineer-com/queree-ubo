import { domainToASCII, fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import homepages from '../src/js/queree/vendor/homepage-domains.js';
import { isIP } from 'node:net';
import { isNonExclusiveHost } from '../src/js/queree/nonexclusive-hosts.js';
import publicSuffixList from '../src/lib/publicsuffixlist/publicsuffixlist.js';
import { readFileSync } from 'node:fs';

execFileSync('sh', [ fileURLToPath(new URL('./check-queree-source.sh', import.meta.url)),
    fileURLToPath(new URL('../dist/build/uAssets/main', import.meta.url)), 'UASSETS_MAIN_COMMIT' ]);
const pslText = readFileSync(new URL(
    '../dist/build/uAssets/main/thirdparties/publicsuffix.org/list/effective_tld_names.dat',
    import.meta.url
), 'utf8');
publicSuffixList.parse(pslText, domainToASCII);
const privateRules = new Set(pslText.split('// ===BEGIN PRIVATE DOMAINS===')[1]
    .split(/\r?\n/).map(rule => rule.trim())
    .filter(rule => rule !== '' && rule.startsWith('//') === false)
    .map(domainToASCII));

export const ownershipCategories = new Set([
    'commercial_corporate', 'professional_publication', 'public_interest_organization',
]);

const homepageItems = new Map();
for ( const source of homepages ) {
    // An unclassified record cannot settle a category conflict.
    if ( source.category === 'unclassified' ) { continue; }
    for ( const [domain, ids] of Object.entries(source.items_by_domain) ) {
        if ( !homepageItems.has(domain) ) { homepageItems.set(domain, new Set()); }
        for ( const id of ids ) { homepageItems.get(domain).add(id); }
    }
}

// Wikidata IDs are comparable; YC/charity IDs are not. Retain their existing rules.
export function preferWikidataHomepages(source) {
    if ( !source.name.startsWith('wikidata_') ) { return source; }
    const domains = source.domains.filter(domain => {
        const preferred = homepageItems.get(domain);
        return preferred === undefined || source.items_by_domain[domain].some(id => preferred.has(id));
    });
    return { ...source, domains, homepage_conflict_excluded: source.domains.length - domains.length,
        homepage_preference_sha256: homepages[0].sha256 };
}

// Reapply import guards to older declaration snapshots at both build boundaries.
export function withoutSharedHostDeclarations(source) {
    const domains = source.domains.filter(domain => isNonExclusiveHost(domain) === false);
    return {
        ...source,
        domains,
        shared_host_excluded: source.domains.length - domains.length,
    };
}

export function withoutInvalidOwnershipHosts(source) {
    const domains = source.domains.filter(domain => ownershipHostnameKind(domain) !== undefined);
    return { ...source, domains, invalid_host_excluded: source.domains.length - domains.length };
}

export function ownershipHostnameKind(hostname) {
    if ( hostname.length > 253 || hostname.split('.').some(label =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label) === false
    ) ) { return; }
    let url;
    try { url = new URL(`https://${hostname}/`); } catch { return; }
    if ( url.hostname !== hostname || isIP(hostname) !== 0 ) { return; }
    const registrable = publicSuffixList.getDomain(hostname);
    if ( registrable === '' ) {
        const dot = hostname.indexOf('.');
        if (
            privateRules.has(hostname) === false &&
            (dot === -1 || privateRules.has(`*.${hostname.slice(dot + 1)}`) === false)
        ) { return; }
    }
    // A shared service may own its root, never every independent tenant.
    return registrable === '' || isNonExclusiveHost(hostname) ? 'exact' : 'inherited';
}
