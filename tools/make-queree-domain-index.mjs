#!/usr/bin/env node

/* globals Buffer */

import { mkdirSync, writeFileSync } from 'node:fs';
import HNTrieContainer from '../src/js/hntrie.js';
import affiliateReferral from '../src/js/queree/vendor/affiliate-referral-domains.js';
import commercial from '../src/js/queree/vendor/commercial-domains.js';
import corporate from '../src/js/queree/vendor/corporate-domains.js';
import { createHash } from 'node:crypto';
import institutional from '../src/js/queree/vendor/institutional-domains.js';
import publicInterest from '../src/js/queree/vendor/public-interest-domains.js';
import { storefrontSources } from '../src/js/queree/vendor/website-lists.js';

const outputBinary = 'src/assets/queree/domain-index.bin';
const outputManifest = 'src/js/queree/vendor/domain-index-data.js';
const groups = {
    affiliate_referral: affiliateReferral,
    commercial_domain: [ ...commercial, ...storefrontSources ],
    commercial_corporate: corporate,
    professional_publication: institutional,
    public_interest_organization: publicInterest,
};
const container = new HNTrieContainer();
const categories = {};

for ( const [ category, sources ] of Object.entries(groups) ) {
    categories[category] = sources.map(source => {
        const root = container.createTrieFromIterable(source.domains);
        const { domains, items_by_domain, ...metadata } = source;
        void domains;
        void items_by_domain;
        return { ...metadata, root };
    });
}

for ( const [ category, sources ] of Object.entries(groups) ) {
    for ( let i = 0; i < sources.length; i++ ) {
        const root = categories[category][i].root;
        for ( const domain of sources[i].domains ) {
            container.setNeedle(domain);
            if ( container.matches(root) === -1 ) {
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
writeFileSync(outputBinary, binary);
const manifest = {
    schema: 1,
    asset: '/assets/queree/domain-index.bin',
    sha256: createHash('sha256').update(binary).digest('hex'),
    checksum: selfie.checksum,
    byte_length: binary.length,
    categories,
};
writeFileSync(
    outputManifest,
    `/* Generated compact hostname index metadata. */\n\nexport default ${JSON.stringify(manifest)};\n`
);
console.log(`Wrote ${binary.length} bytes to ${outputBinary}`);
