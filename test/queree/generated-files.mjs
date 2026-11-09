import { dirname, join } from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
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
    await withStagedOutputs(outputs, paths => paths.forEach(path => writeFileSync(path, 'complete')));
    assert.deepEqual(outputs.map(path => readFileSync(path, 'utf8')), [ 'complete', 'complete' ]);
    assert.deepEqual(readdirSync(work).sort(), [ 'data', 'manifest' ]);

    // Exercise the actual SQLite generation and publication with tiny data.
    const source = readFileSync(new URL('../../tools/make-queree-source-taxonomy.mjs', import.meta.url), 'utf8');
    const code = source.slice(source.indexOf('mkdirSync(dirname(output)'));
    const output = join(work, 'taxonomy.sqlite3');
    const manifestPath = `${output}.json`;
    const generate = fail => runInNewContext(`(async () => { ${code} })()`, {
        output, manifestPath, dirname, mkdirSync, withStagedOutputs,
        DatabaseSync, readFileSync, createHash,
        writeFileSync: (path, contents) => {
            if ( fail ) {
                writeFileSync(path, 'partial');
                throw new Error('manifest write failed');
            }
            writeFileSync(path, contents);
        },
        rows: [ [ 'public_interest_organization', 'museum.example' ] ],
        revision: 'test-revision', sourceCommit: 'test-commit',
        precedence: [], sources: {}, sourceBoundaries: {}, console: { log() {} },
    });
    writeFileSync(output, 'previous database');
    writeFileSync(manifestPath, 'previous manifest');
    await assert.rejects(generate(true), /manifest write failed/);
    assert.equal(readFileSync(output, 'utf8'), 'previous database');
    assert.equal(readFileSync(manifestPath, 'utf8'), 'previous manifest');
    assert.equal(readdirSync(work).some(name => name.startsWith('.queree-generate-')), false);
    await generate(false);
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.sha256, createHash('sha256').update(readFileSync(output)).digest('hex'));
    const database = new DatabaseSync(output, { readOnly: true });
    try {
        assert.equal(database.prepare('SELECT domain FROM source_domain').get().domain, 'museum.example');
        assert.equal(database.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    } finally {
        database.close();
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
console.log('Passed: failed generation preserves previous files and taxonomy; completed outputs replace them');
