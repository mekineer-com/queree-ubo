#!/usr/bin/env node

/* globals process */

import { dirname, resolve } from 'node:path';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { approvedPlatforms } from '../src/js/queree/platforms.js';
import companyFilterData from '../src/js/queree/vendor/pdl-bloom-data.js';
import corporate from '../src/js/queree/vendor/corporate-domains.js';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import institutional from '../src/js/queree/vendor/institutional-domains.js';
import publicInterest from '../src/js/queree/vendor/public-interest-domains.js';
import { restrictedSourceNamespaces } from '../src/js/queree/restricted-namespaces.js';

const output = resolve(process.argv[2] || 'dist/queree-source-taxonomy.sqlite3');
const manifestPath = `${output}.json`;
if ( execFileSync('git', [ 'status', '--porcelain' ], { encoding: 'utf8' }).trim() ) {
    throw new Error('Refusing to generate taxonomy from a dirty worktree');
}
const sourceCommit = execFileSync('git', [ 'rev-parse', 'HEAD' ], {
    encoding: 'utf8',
}).trim();
const companyBits = readFileSync('src/assets/queree/pdl-bloom.bin');
const publicSuffixText = readFileSync('src/assets/queree/pdl-public-suffix-list.dat', 'utf8');
if ( createHash('sha256').update(companyBits).digest('hex') !== companyFilterData.sha256 ||
    createHash('sha256').update(publicSuffixText).digest('hex') !== companyFilterData.public_suffix_sha256 ) {
    throw new Error('Company filter artifacts differ from metadata');
}
const precedence = [
    'community_contribution',
    'government_education',
    'professional_publication',
    'commercial_corporate',
    'public_interest_organization',
];
const groups = {
    community_contribution: [ {
        name: 'approved_platforms',
        domains: approvedPlatforms,
    } ],
    government_education: [ {
        name: 'restricted_namespaces',
        domains: restrictedSourceNamespaces.map(item => item.namespace),
        sources: Array.from(new Set(
            restrictedSourceNamespaces.map(item => item.source)
        )).sort(),
    } ],
    professional_publication: institutional,
    commercial_corporate: corporate,
    public_interest_organization: publicInterest,
};
const rows = [];
const sources = {};

for ( const category of precedence ) {
    const seen = new Set();
    sources[category] = groups[category].map(source => {
        for ( const domain of source.domains ) {
            const normalized = domain.toLowerCase().replace(/\.$/, '');
            if ( seen.has(normalized) ) { continue; }
            seen.add(normalized);
            rows.push([ category, normalized ]);
        }
        const { domains, items_by_domain, ...metadata } = source;
        void domains;
        void items_by_domain;
        return metadata;
    });
}
rows.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
const logicalDigest = createHash('sha256');
logicalDigest.update(JSON.stringify({ schema: 2, precedence, sources }));
for ( const row of rows ) {
    logicalDigest.update(`\n${row[0]}\0${row[1]}`);
}
logicalDigest.update(JSON.stringify(companyFilterData));
const revision = `sha256:${logicalDigest.digest('hex')}`;

mkdirSync(dirname(output), { recursive: true });
rmSync(output, { force: true });
const database = new DatabaseSync(output);
database.exec(`
    PRAGMA journal_mode = OFF;
    PRAGMA synchronous = OFF;
    PRAGMA temp_store = MEMORY;
    CREATE TABLE metadata (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    ) WITHOUT ROWID;
    CREATE TABLE source_domain (
        category TEXT NOT NULL,
        domain TEXT NOT NULL,
        PRIMARY KEY (domain, category)
    ) WITHOUT ROWID;
`);
const insertMetadata = database.prepare(
    'INSERT INTO metadata(key, value) VALUES (?, ?)'
);
insertMetadata.run('schema', '2');
insertMetadata.run('revision', revision);
insertMetadata.run('source_commit', sourceCommit);
insertMetadata.run('precedence', JSON.stringify(precedence));
insertMetadata.run('sources', JSON.stringify(sources));
insertMetadata.run('company_filter', JSON.stringify(companyFilterData));
insertMetadata.run('public_suffix_list', publicSuffixText);
const insertDomain = database.prepare(
    'INSERT INTO source_domain(category, domain) VALUES (?, ?)'
);
database.exec('BEGIN');
for ( const row of rows ) {
    insertDomain.run(...row);
}
database.exec('COMMIT; VACUUM;');
if ( database.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ) {
    throw new Error('Generated taxonomy failed SQLite integrity_check');
}
database.close();

const artifact = readFileSync(output);
const manifest = {
    schema: 2,
    revision,
    source_commit: sourceCommit,
    sha256: createHash('sha256').update(artifact).digest('hex'),
    byte_length: artifact.length,
    row_count: rows.length,
    precedence,
    sources,
    company_filter: companyFilterData,
};
writeFileSync(`${output}.pdl-bloom`, companyBits);
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${rows.length} domains to ${output}`);
