#!/usr/bin/env node

/* globals Buffer */

import { mkdirSync, writeFileSync } from 'node:fs';
import { ownershipCategories, ownershipHostnameKind, withoutSharedHostDeclarations } from './queree-ownership-sources.mjs';
import HNTrieContainer from '../src/js/hntrie.js';
import commercial from '../src/js/queree/vendor/commercial-domains.js';
import corporate from '../src/js/queree/vendor/corporate-domains.js';
import { createHash } from 'node:crypto';
import institutional from '../src/js/queree/vendor/institutional-domains.js';
import { loadAdultSources } from './queree-adult-sources.mjs';
import publicInterest from '../src/js/queree/vendor/public-interest-domains.js';
import { storefrontSources } from '../src/js/queree/vendor/website-lists.js';
import { withStagedOutputs } from './queree-generated-files.mjs';

const outputBinary = 'src/assets/queree/domain-index.bin';
const outputManifest = 'src/js/queree/vendor/domain-index-data.js';
const groups = {
    adult_domain: loadAdultSources(),
    shopping_domain: commercial.filter(source => source.name !== 'ut1_bank'),
    scam_domain: storefrontSources,
    commercial_corporate: [ ...corporate, ...commercial.filter(source => source.name === 'ut1_bank') ],
    professional_publication: institutional,
    public_interest_organization: publicInterest.map(withoutSharedHostDeclarations),
};
const container = new HNTrieContainer();
const categories = {};

function indexSource(source, category) {
    const ownership = ownershipCategories.has(category);
    const bounded = ownership || category === 'shopping_domain';
    const nonexclusiveDomains = [];
    const inheritedDomains = [];
    for ( const domain of source.domains ) {
        const kind = bounded ? ownershipHostnameKind(domain) : 'inherited';
        if ( kind === undefined && ownership ) {
            throw new Error(`Invalid ownership domain ${domain} from ${source.name}`);
        }
        if ( kind === 'exact' ) {
            nonexclusiveDomains.push(domain);
        } else {
            inheritedDomains.push(domain);
        }
    }
    const root = container.createTrieFromIterable(inheritedDomains);
    const { domains, items_by_domain, ...metadata } = source;
    void domains;
    void items_by_domain;
    // Shared parents must not erase independently listed tenants in this trie.
    return bounded
        ? { ...metadata, root, nonexclusive_domains: nonexclusiveDomains.sort() }
        : { ...metadata, root };
}

for ( const [ category, sources ] of Object.entries(groups) ) {
    categories[category] = sources.map(source => indexSource(source, category));
}

for ( const [ category, sources ] of Object.entries(groups) ) {
    for ( let i = 0; i < sources.length; i++ ) {
        const indexed = categories[category][i];
        for ( const domain of sources[i].domains ) {
            if ( indexed.nonexclusive_domains?.includes(domain) ) { continue; }
            container.setNeedle(domain);
            if ( container.matches(indexed.root) === -1 ) {
                throw new Error(`Domain index lost ${domain} from ${sources[i].name}`);
            }
        }
    }
}

container.optimize();
const selfie = container.toSelfie();
const binary = Buffer.from(
    selfie.buf32.buffer,
    selfie.buf32.byteOffset,
    selfie.buf32.byteLength
);
mkdirSync('src/assets/queree', { recursive: true });
const manifest = {
    schema: 1,
    asset: '/assets/queree/domain-index.bin',
    sha256: createHash('sha256').update(binary).digest('hex'),
    checksum: selfie.checksum,
    byte_length: binary.length,
    categories,
};
await withStagedOutputs([ outputBinary, outputManifest ], ([ binaryPath, manifestPath ]) => {
    writeFileSync(binaryPath, binary);
    writeFileSync(manifestPath,
        `/* Generated compact hostname index metadata. */\n\nexport default ${JSON.stringify(manifest)};\n`);
});
console.log(`Wrote ${binary.length} bytes to ${outputBinary}`);
