import { companyBoundaryProfile, createCompanyBoundary } from './company-boundaries.js';
import { BloomFilter } from '../../lib/bloomfilter/bloomfilter.js';
import companyFilterData from './vendor/pdl-bloom-data.js';

let matcher;
const digest = async bytes => Array.from(new Uint8Array(
    await crypto.subtle.digest('SHA-256', bytes)
), byte => byte.toString(16).padStart(2, '0')).join('');

export function createCompanyMatcher(data, buffer, suffixText) {
    if ( data.schema !== 1 || data.algorithm !== 'davies-fnv1a64-edh-v1' ||
        data.boundary_profile !== companyBoundaryProfile ||
        data.byte_order !== 'little' || buffer.byteLength !== data.byte_length ||
        data.bit_count !== buffer.byteLength * 8 || buffer.byteLength % 4 !== 0 ) {
        throw new Error('Unsupported Quer.ee company filter');
    }
    const filter = new BloomFilter(new Uint32Array(buffer), data.hash_count);
    const resolveBoundary = createCompanyBoundary(suffixText);
    const guardedHosts = new Set(data.guards.hosts);
    return rawHostname => {
        const boundary = resolveBoundary(rawHostname);
        if ( !boundary ) { return; }
        const { hostname, domain } = boundary;
        let candidate = hostname;
        for (;;) {
            if ( guardedHosts.has(candidate) || data.guards.suffixes.some(suffix =>
                candidate === suffix || candidate.endsWith(`.${suffix}`)
            ) ) { return; }
            if ( filter.test(candidate) ) { return candidate; }
            if ( candidate === domain ) { return; }
            candidate = candidate.slice(candidate.indexOf('.') + 1);
        }
    };
}

export async function loadCompanyFilter() {
    if ( matcher ) { return; }
    const [ bitResponse, suffixResponse ] = await Promise.all([
        fetch(companyFilterData.asset), fetch(companyFilterData.public_suffix_asset),
    ]);
    if ( !bitResponse.ok || !suffixResponse.ok ) { throw new Error('Quer.ee company filter could not load'); }
    const buffer = await bitResponse.arrayBuffer();
    const suffixBytes = await suffixResponse.arrayBuffer();
    if ( await digest(buffer) !== companyFilterData.sha256 ||
        await digest(suffixBytes) !== companyFilterData.public_suffix_sha256 ) {
        throw new Error('Quer.ee company filter failed validation');
    }
    matcher = createCompanyMatcher(companyFilterData, buffer, new TextDecoder().decode(suffixBytes));
}

export function companyDomainReason(rawURL) {
    if ( !matcher ) { throw new Error('Quer.ee company filter is not loaded'); }
    const url = new URL(rawURL);
    if ( !['http:', 'https:'].includes(url.protocol) ) { return; }
    const hostname = matcher(url.hostname);
    if ( hostname ) {
        return { kind: 'source_category', list: companyFilterData.name, matched_hostname: hostname };
    }
}

export { companyFilterData };
