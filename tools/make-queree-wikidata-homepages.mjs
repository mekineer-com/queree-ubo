#!/usr/bin/env node

/* globals process */

import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { snapshotDate } from './queree-snapshot-date.mjs';
import { websiteHost } from './queree-website-host.mjs';
import { withStagedOutputs } from './queree-generated-files.mjs';

const args = process.argv.slice(2);
if ( args[0] === '--query' ) {
    const [ , input, output ] = args;
    if ( !input || !output ) { throw Error('Usage: --query all-homepages.tsv output.sparql'); }
    const corporate = (await import('../src/js/queree/vendor/corporate-domains.js')).default;
    const declarations = new Map();
    for ( const source of corporate ) {
        if ( !source.name.startsWith('wikidata_') ) { continue; }
        for ( const domain of source.domains ) {
            if ( !declarations.has(domain) ) { declarations.set(domain, new Set()); }
            for ( const id of source.items_by_domain[domain] ) { declarations.get(domain).add(id); }
        }
    }
    const roots = new Map();
    let header = true;
    for await ( const line of createInterface({ input: createReadStream(input) }) ) {
        if ( header ) {
            if ( line !== '?item\t?website' ) { throw Error('Unexpected homepage TSV header'); }
            header = false;
            continue;
        }
        if ( line === '' ) { continue; }
        const match = /^<http:\/\/www\.wikidata\.org\/entity\/(Q\d+)>\t<([^>]+)>$/.exec(line);
        if ( !match ) { throw Error('Malformed or incomplete homepage TSV'); }
        const host = websiteHost(match[2]);
        if ( !declarations.has(host) ) { continue; }
        if ( !roots.has(host) ) { roots.set(host, new Set()); }
        roots.get(host).add(match[1]);
    }
    const ids = new Set();
    for ( const [host, claims] of roots ) {
        if ( ![...declarations.get(host)].some(id => !claims.has(id)) ) { continue; }
        for ( const id of claims ) { ids.add(id); }
    }
    if ( ids.size === 0 ) { throw Error('No competing homepage claims'); }
    const query = `PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wdt: <http://www.wikidata.org/prop/direct/>
SELECT DISTINCT ?item ?website ?class WHERE {
  VALUES ?item { ${[...ids].sort().map(id => `wd:${id}`).join(' ')} }
  VALUES ?property { wdt:P31 wdt:P1454 }
  VALUES ?class { wd:Q43229 wd:Q56061 wd:Q783794 wd:Q4830453 wd:Q21980538 wd:Q163740 wd:Q2659904 wd:Q7188 wd:Q2385804 wd:Q33506 wd:Q167346 }
  ?item wdt:P856 ?website .
  ?item ?property ?type .
  ?type wdt:P279* ?class .
  FILTER(REGEX(STR(?website), "^https?://[^/?#]+/?$", "i"))
}
`;
    writeFileSync(output, query);
    console.log(`Wrote query for ${ids.size} competing homepage records`);
} else {
    const [ input, date, queryPath, output = 'src/js/queree/vendor/homepage-domains.js' ] = args;
    if ( !input || !queryPath ) {
        throw Error('Usage: input.json YYYY-MM-DD query.sparql [output.js]');
    }
    const retrievedAt = snapshotDate(date);
    const bytes = readFileSync(input);
    const response = JSON.parse(bytes);
    if ( !Array.isArray(response.results?.bindings) || response.meta?.warnings?.length ||
        (response.meta?.['result-size-total'] !== undefined &&
         response.meta['result-size-total'] !== response.results.bindings.length) ) {
        throw Error('Incomplete homepage response');
    }
    const records = new Map();
    for ( const row of response.results.bindings ) {
        const id = row.item?.value?.match(/\/entity\/(Q\d+)$/)?.[1];
        const itemClass = row.class?.value?.match(/\/entity\/(Q\d+)$/)?.[1];
        const host = websiteHost(row.website?.value || '');
        if ( !id || !itemClass || !host ) { throw Error('Invalid homepage declaration'); }
        const url = new URL(row.website.value);
        if ( url.pathname !== '/' || url.search || url.hash || url.port ) {
            throw Error(`Not a homepage: ${row.website.value}`);
        }
        const key = `${host}\0${id}`;
        if ( !records.has(key) ) { records.set(key, { host, id, classes: new Set() }); }
        records.get(key).classes.add(itemClass);
    }
    const groups = new Map();
    for ( const { host, id, classes } of records.values() ) {
        if ( !classes.has('Q43229') && !classes.has('Q56061') ) { continue; }
        // A government-owned business is still a company, not a territorial authority.
        let category = 'unclassified';
        if ( classes.has('Q56061') || classes.has('Q2385804') ) {
            category = 'government_education';
        } else if ( classes.has('Q163740') ) {
            category = 'public_interest_organization';
        } else if ( classes.has('Q783794') || classes.has('Q4830453') || classes.has('Q21980538') ) {
            category = 'commercial_corporate';
        } else if ( classes.has('Q2659904') || classes.has('Q7188') ) {
            category = 'government_education';
        } else if ( classes.has('Q33506') || classes.has('Q167346') ) {
            category = 'public_interest_organization';
        }
        if ( !groups.has(category) ) { groups.set(category, new Map()); }
        const domains = groups.get(category);
        if ( !domains.has(host) ) { domains.set(host, new Set()); }
        domains.get(host).add(id);
    }
    if ( groups.size === 0 ) { throw Error('No organisation homepages; output unchanged'); }
    const sha256 = value => createHash('sha256').update(value).digest('hex');
    const sources = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([category, domains]) => ({
        name: `wikidata_homepages_${category}`, category,
        source: 'https://www.wikidata.org/wiki/Property:P856', license: 'CC0-1.0',
        retrieved_at: retrievedAt, sha256: sha256(bytes), query_sha256: sha256(readFileSync(queryPath)),
        rule: 'Prefer classified organisation homepages; retain tied claims and original source records',
        domains: [...domains.keys()].sort(),
        items_by_domain: Object.fromEntries([...domains].sort(([a], [b]) => a.localeCompare(b))
            .map(([host, ids]) => [host, [...ids].sort()])),
    }));
    await withStagedOutputs([resolve(output)], ([path]) => {
        writeFileSync(path, `/* Generated from Wikidata organisation homepage declarations. */\n\nexport default ${JSON.stringify(sources)};\n`);
    });
    console.log(JSON.stringify(Object.fromEntries(sources.map(source => [source.category, source.domains.length]))));
}
