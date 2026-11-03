import { createPublicSuffixList } from '../../lib/publicsuffixlist/publicsuffixlist.js';

export const companyBoundaryProfile = 'pdl-hostname-2';

export function companySuffixText(text, toASCII = value => value) {
    const rules = new Set();
    for ( const line of text.split(/\r?\n/) ) {
        const rule = line.split('//')[0].trim();
        if ( !rule ) { continue; }
        const prefix = rule.startsWith('!') ? '!' : rule.startsWith('*.') ? '*.' : '';
        const domain = toASCII(rule.slice(prefix.length));
        rules.add(prefix + domain);
        // Make wildcard bases explicit so both upstream parsers honor the same
        // shared namespace boundary. Their exception rules still take precedence.
        if ( prefix === '*.' ) { rules.add(domain); }
    }
    return '// Public Suffix List; Mozilla Public License 2.0\n' + Array.from(rules).join('\n') + '\n';
}

export function createCompanyBoundary(text, toASCII) {
    const pinned = companySuffixText(text, toASCII);
    const suffixes = createPublicSuffixList();
    suffixes.parse(pinned, value => value);
    const rules = pinned.split('\n').filter(line =>
        line && !line.startsWith('//')
    );
    const roots = new Set(rules.map(rule => rule.slice(rule.lastIndexOf('.') + 1)));
    const lookupLabels = Math.max(...rules.map(rule => rule.split('.').length)) + 1;
    return rawHostname => {
        let hostname = rawHostname.toLowerCase().replace(/\.$/, '');
        if ( !roots.has(hostname.slice(hostname.lastIndexOf('.') + 1)) ) { return; }
        // Upstream's fixed label-index buffer overflows on deep hostnames. Only
        // the longest possible suffix plus one label is needed to find a domain.
        const domain = suffixes.getDomain(hostname.split('.').slice(-lookupLabels).join('.'));
        if ( !domain ) { return; }
        if ( hostname !== domain && hostname.startsWith('www.') ) { hostname = hostname.slice(4); }
        return { hostname, domain };
    };
}
