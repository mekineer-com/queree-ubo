#!/usr/bin/env node

/* globals process */

import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { ownershipCategories } from './queree-ownership-sources.mjs';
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
PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
SELECT DISTINCT ?item ?website ?label ?type ?typeLabel WHERE {
  VALUES ?item { ${[...ids].sort().map(id => `wd:${id}`).join(' ')} }
  VALUES ?property { wdt:P31 wdt:P1454 }
  ?item wdt:P856 ?website .
  OPTIONAL { ?item ?property ?type . OPTIONAL { ?type rdfs:label ?typeLabel . FILTER(LANG(?typeLabel) = "en") } }
  OPTIONAL { ?item rdfs:label ?label . FILTER(LANG(?label) = "en") }
  FILTER(REGEX(STR(?website), "^https?://[^/?#]+/?$", "i"))
}
`;
    writeFileSync(output, query);
    console.log(`Wrote query for ${ids.size} competing homepage records`);
} else {
    const [ input, date, output = 'src/js/queree/vendor/reviewed-domains.js' ] = args;
    if ( !input ) {
        throw Error('Usage: reviewed.tsv YYYY-MM-DD [output.js]');
    }
    const snapshot = snapshotDate(date);
    const bytes = readFileSync(input);
    const lines = bytes.toString('utf8').trimEnd().split(/\r?\n/);
    if ( lines.shift() !== 'domain\tcategory\torganisation\tevidence\treason' ) {
        throw Error('Expected the explicit review table, not collected or inferred source data');
    }
    const categories = new Set([...ownershipCategories, 'government_education', 'unclassified']);
    const seen = new Set();
    const groups = new Map();
    for ( const line of lines ) {
        const fields = line.split('\t');
        const [domain, category, organisation, evidence, reason] = fields;
        if ( fields.length !== 5 || !categories.has(category) || !organisation || !evidence || !reason ) {
            throw Error(`Incomplete or invalid reviewed decision: ${domain}`);
        }
        if ( websiteHost(`https://${domain}/`) !== domain || seen.has(domain) ) {
            throw Error(`Invalid or duplicate reviewed domain: ${domain}`);
        }
        seen.add(domain);
        if ( !groups.has(category) ) { groups.set(category, new Map()); }
        groups.get(category).set(domain, evidence);
    }
    if ( groups.size === 0 ) { throw Error('No reviewed decisions; output unchanged'); }
    const sources = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([category, domains]) => ({
        name: `reviewed_domains_${category}`, category,
        source: 'Quer.ee individually reviewed domain classifications', license: 'GPL-3.0-only',
        snapshot_date: snapshot, sha256: createHash('sha256').update(bytes).digest('hex'),
        rule: 'Explicit reviewed decisions only; no category inference from URLs or source types',
        domains: [...domains.keys()].sort(),
        items_by_domain: Object.fromEntries([...domains.keys()].sort().map(domain => [domain, [domains.get(domain)]])),
    }));
    await withStagedOutputs([resolve(output)], ([path]) => {
        writeFileSync(path, `/* Materialized from explicit human-reviewed domain decisions. */\n\nexport default ${JSON.stringify(sources)};\n`);
    });
    console.log(JSON.stringify(Object.fromEntries(sources.map(source => [source.category, source.domains.length]))));
}
