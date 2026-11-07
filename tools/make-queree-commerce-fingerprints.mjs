import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import process from 'node:process';
import { resolve } from 'node:path';

const [ opentechalyzerArgument, webappanalyzerArgument, outputArgument ] =
    process.argv.slice(2);
if ( outputArgument === undefined ) {
    throw new Error(
        'Usage: node tools/make-queree-commerce-fingerprints.mjs ' +
        'OPENTECHALYZER_ROOT WEBAPPANALYZER_ROOT OUTPUT'
    );
}

const opentechalyzer = resolve(opentechalyzerArgument);
const webappanalyzer = resolve(webappanalyzerArgument);
const output = resolve(outputArgument);
const { convertWappalyzerTech } = await import(pathToFileURL(
    resolve(opentechalyzer, 'dist/fingerprints/external.js')
));
const { BUILTIN_FINGERPRINTS } = await import(pathToFileURL(
    resolve(opentechalyzer, 'dist/fingerprints/index.js')
));

// This freezes the completion order of the original concurrent import. Order can
// affect detection, so a cleanup must be reviewed as a behavior change.
const shardOrder = [
    '_', 'd', 'e', 'b', 'a', 'c', 'i', 'g', 'j', 'k', 'h', 'f', 'n', 'q',
    'o', 'm', 'l', 'p', 'u', 'v', 'w', 'r', 't', 's', 'x', 'y', 'z',
];
const excludedImports = new Set([ 'Kajabi', 'Zapiet' ]);
// Preserve the reviewed selection exactly; changing these exclusions changes
// commerce detection and requires a new behavior review.
const fingerprints = new Map();

for ( const shard of shardOrder ) {
    const raw = await readFile(
        resolve(webappanalyzer, `src/technologies/${shard}.json`),
        'utf8'
    );
    for ( const [ name, technology ] of Object.entries(JSON.parse(raw)) ) {
        const fingerprint = convertWappalyzerTech(name, technology);
        // The importer reduces object rules to selectors and loses conditions.
        delete fingerprint.dom;
        fingerprints.set(fingerprint.name, fingerprint);
    }
}
for ( const fingerprint of BUILTIN_FINGERPRINTS ) {
    fingerprints.set(fingerprint.name, fingerprint);
}

const selected = [ ...fingerprints.values() ].filter(fingerprint =>
    fingerprint.categories.includes('ecommerce') &&
    excludedImports.has(fingerprint.name) === false
);
const selectedNames = new Set(selected.map(fingerprint => fingerprint.name));
for ( let index = 0; index < selected.length; index++ ) {
    for ( const required of selected[index].requires || [] ) {
        const dependency = fingerprints.get(required);
        if ( dependency === undefined || selectedNames.has(required) ) { continue; }
        selectedNames.add(required);
        selected.push(dependency);
    }
}

// Hash the emitted payload, preserving detection-significant rule/array order.
const payload = JSON.stringify(selected);
const sha256 = createHash('sha256').update(payload).digest('hex');
const header = `/* Generated from OpenTechalyzer a3d30e4 and WebAppAnalyzer d91f7e5.
 * Lossy imported DOM conversions are omitted; see opentechalyzer/README.md. */

export const commerceFingerprintsSHA256 = '${sha256}';

export default `;
await writeFile(output, `${header}${payload};\n`);
