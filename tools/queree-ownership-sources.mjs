import { domainToASCII, fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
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
