#!/usr/bin/env node

/* globals process */

import { buildTaxonomy, writeTaxonomy } from './queree-taxonomy.mjs';
import { nonExclusiveHostSuffixes, nonExclusiveHosts } from '../src/js/queree/nonexclusive-hosts.js';
import { ownershipCategories, ownershipHostnameKind } from './queree-ownership-sources.mjs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { taxonomyGroups } from './queree-source-groups.mjs';

const output = resolve(process.argv[2] || 'dist/queree-source-taxonomy.sqlite3');
if ( execFileSync('git', [ 'status', '--porcelain' ], { encoding: 'utf8' }).trim() ) {
    throw new Error('Refusing to generate taxonomy from a dirty worktree');
}
const sourceCommit = execFileSync('git', [ 'rev-parse', 'HEAD' ], { encoding: 'utf8' }).trim();
const taxonomy = buildTaxonomy(taxonomyGroups, {
    nonExclusiveHosts, nonExclusiveHostSuffixes, ownershipCategories, ownershipHostnameKind,
});
await writeTaxonomy(output, taxonomy, sourceCommit);
console.log(`Wrote ${taxonomy.rows.length} domains to ${output}`);
