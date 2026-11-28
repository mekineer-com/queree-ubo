import { buildTaxonomy, writeTaxonomy } from '../../tools/queree-taxonomy.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import { mock } from 'node:test';
import { once } from 'node:events';
import process from 'node:process';
import { tmpdir } from 'node:os';
import { withStagedOutputs } from '../../tools/queree-generated-files.mjs';

const work = mkdtempSync(join(tmpdir(), 'queree-generated-files-'));
try {
    const outputs = [ join(work, 'data'), join(work, 'manifest') ];
    outputs.forEach(path => writeFileSync(path, 'previous'));
    for ( const incomplete of [ false, true ] ) {
        await assert.rejects(withStagedOutputs(outputs, ([ data ]) => {
            writeFileSync(data, 'partial');
            if ( incomplete === false ) { throw new Error('generation failed'); }
        }));
        assert.deepEqual(outputs.map(path => readFileSync(path, 'utf8')), [ 'previous', 'previous' ]);
        assert.deepEqual(readdirSync(work).sort(), [ 'data', 'manifest' ]);
    }
    const rename = fs.renameSync;
    for ( const existing of [ true, false ] ) {
        if ( existing === false ) { rmSync(outputs[0]); }
        mock.method(fs, 'renameSync', (from, to) => {
            if ( to === outputs[1] ) { throw new Error('second rename failed'); }
            return rename(from, to);
        });
        try {
            await assert.rejects(withStagedOutputs(outputs, paths =>
                paths.forEach(path => writeFileSync(path, 'new'))), /second rename failed/);
        } finally {
            mock.restoreAll();
        }
        assert.equal(fs.existsSync(outputs[0]), existing);
        if ( existing ) { assert.equal(readFileSync(outputs[0], 'utf8'), 'previous'); }
        assert.equal(readFileSync(outputs[1], 'utf8'), 'previous');
        assert.equal(readdirSync(work).some(name => name.startsWith('.queree-generate-')), false);
    }
    await withStagedOutputs(outputs, paths => paths.forEach(path => writeFileSync(path, 'complete')));
    assert.deepEqual(outputs.map(path => readFileSync(path, 'utf8')), [ 'complete', 'complete' ]);

    outputs.forEach(path => writeFileSync(path, '0'));
    const writer = `
        import { withStagedOutputs } from ${JSON.stringify(new URL('../../tools/queree-generated-files.mjs', import.meta.url).href)};
        import { readFileSync, writeFileSync } from 'node:fs';
        await withStagedOutputs(${JSON.stringify(outputs)}, async paths => {
            const count = Number(readFileSync(${JSON.stringify(outputs[0])}, 'utf8')) + 1;
            await new Promise(resolve => setTimeout(resolve, 50));
            for (const path of paths) writeFileSync(path, String(count));
        });`;
    const children = [ 1, 2 ].map(() => spawn(process.execPath, [ '--input-type=module', '-e', writer ], { stdio: 'inherit' }));
    for ( const [ code ] of await Promise.all(children.map(child => once(child, 'close'))) ) {
        assert.equal(code, 0);
    }
    assert.deepEqual(outputs.map(path => readFileSync(path, 'utf8')), [ '2', '2' ], 'Concurrent updates must serialize reads and pair publication');

    // Recover the original domain lists offline, without touching runtime data.
    const domainManifestURL = new URL('../../tools/vendor/website-domains/provenance.json', import.meta.url);
    const domainOutput = join(work, 'domain-output');
    const runDomainImport = manifest => execFileSync(process.execPath, [
        'tools/make-queree-website-domains.mjs', manifest, domainOutput,
    ], { stdio: 'pipe' });
    execFileSync(process.execPath, [ 'tools/make-queree-website-domains.mjs' ]);
    runDomainImport(fileURLToPath(domainManifestURL));
    for ( const name of [ 'commercial-domains.js', 'institutional-domains.js' ] ) {
        assert.equal(readFileSync(join(domainOutput, name), 'utf8'),
            readFileSync(new URL('../../src/js/queree/vendor/' + name, import.meta.url), 'utf8'),
            'Recovered inputs must reproduce complete modules, including untouched DOAJ data');
    }

    const output = join(work, 'taxonomy.sqlite3');
    const manifestPath = `${output}.json`;
    const options = {
        nonExclusiveHosts: [], nonExclusiveHostSuffixes: [],
        ownershipCategories: new Set(), ownershipHostnameKind() {},
    };
    const groups = {
        public_interest_organization: [ { name: 'test', domains: [ 'museum.example' ] } ],
        adult_domain: [ { name: 'adult', domains: [ 'adult.example' ] } ],
    };
    const taxonomy = buildTaxonomy(groups, options);
    writeFileSync(output, 'previous database');
    writeFileSync(manifestPath, 'previous manifest');
    mock.method(fs, 'renameSync', (from, to) => {
        if ( to === manifestPath ) { throw new Error('manifest publication failed'); }
        return rename(from, to);
    });
    try {
        await assert.rejects(writeTaxonomy(output, taxonomy, 'test-commit'), /manifest publication failed/);
    } finally {
        mock.restoreAll();
    }
    assert.equal(readFileSync(output, 'utf8'), 'previous database');
    assert.equal(readFileSync(manifestPath, 'utf8'), 'previous manifest');
    await writeTaxonomy(output, taxonomy, 'test-commit');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.sha256, createHash('sha256').update(readFileSync(output)).digest('hex'));
    const database = new DatabaseSync(output, { readOnly: true });
    try {
        assert.equal(database.prepare("SELECT domain FROM source_domain WHERE category = 'public_interest_organization'").get().domain, 'museum.example');
        assert.equal(database.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
        database.close();
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
console.log('Passed: generation/publication rollback, SQLite integrity and reproducible source generation');
