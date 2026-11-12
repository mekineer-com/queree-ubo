import { buildTaxonomy, writeTaxonomy } from '../../tools/queree-taxonomy.mjs';
import { checkGenerated, checkServerTaxonomy } from '../../tools/check-queree-generated.mjs';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { join } from 'node:path';
import { mock } from 'node:test';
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

    const output = join(work, 'taxonomy.sqlite3');
    const manifestPath = `${output}.json`;
    const options = {
        nonExclusiveHosts: [], nonExclusiveHostSuffixes: [],
        ownershipCategories: new Set(), ownershipHostnameKind() {},
    };
    const taxonomy = buildTaxonomy({
        public_interest_organization: [ { name: 'test', domains: [ 'museum.example' ] } ],
        adult_domain: [ { name: 'adult', domains: [ 'adult.example' ] } ],
    }, options);
    assert.deepEqual(taxonomy.precedence, [
        'community_contribution', 'government_education', 'commercial_corporate',
        'professional_publication', 'public_interest_organization',
    ]);
    assert.ok(taxonomy.rows.some(([ category ]) => category === 'adult_domain'));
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
        assert.equal(database.prepare("SELECT value FROM metadata WHERE key = 'schema'").get().value, '1');
        assert.deepEqual(JSON.parse(database.prepare("SELECT value FROM metadata WHERE key = 'source_boundaries'").get().value),
            manifest.source_boundaries);
    } finally {
        database.close();
    }

    // The release parity check accepts unrelated changes, not changed taxonomy inputs.
    const git = (...args) => execFileSync('git', [ '-C', work, ...args ], { encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@example.invalid');
    fs.mkdirSync(join(work, 'src/js/queree'), { recursive: true });
    const community = join(work, 'src/js/queree/community-domains.js');
    writeFileSync(community, 'old social platforms');
    git('add', '.');
    git('commit', '-qm', 'baseline');
    const source_commit = git('rev-parse', 'HEAD');
    writeFileSync(manifestPath, JSON.stringify({ source_commit }));
    checkServerTaxonomy(work, manifestPath);
    writeFileSync(join(work, 'README'), 'unrelated documentation');
    checkServerTaxonomy(work, manifestPath);
    writeFileSync(community, 'Quora and Stack Exchange');
    assert.throws(() => checkServerTaxonomy(work, manifestPath), /matching export/);

    // Tiny generator stand-ins exercise the release comparison's full file set.
    fs.mkdirSync(join(work, 'tools'));
    const generated = [
        'src/js/queree/vendor/website-lists.js', 'src/assets/queree/domain-index.bin',
        'src/js/queree/vendor/domain-index-data.js', 'src/js/queree/vendor/commerce-fingerprints.js',
        'src/js/queree/vendor/commerce-signals.js',
    ];
    for ( const path of generated ) {
        fs.mkdirSync(join(work, path, '..'), { recursive: true });
        writeFileSync(join(work, path), 'current');
    }
    for ( const [ tool, destinations ] of [
        [ 'website-lists', '[process.argv[3]]' ],
        [ 'domain-index', '[process.argv[2], process.argv[3]]' ],
        [ 'commerce-fingerprints', "[process.argv[4], resolve(process.argv[4], '../commerce-signals.js')]" ],
    ] ) {
        writeFileSync(join(work, 'tools', 'make-queree-' + tool + '.mjs'),
            "import {writeFileSync} from 'node:fs'; import {resolve} from 'node:path';" +
            "for (const path of " + destinations + ") writeFileSync(path, 'current');");
    }
    checkGenerated(work);
    for ( const path of generated ) {
        writeFileSync(join(work, path), 'stale');
        assert.throws(() => checkGenerated(work), /Stale generated file/);
        writeFileSync(join(work, path), 'current');
    }
} finally {
    rmSync(work, { recursive: true, force: true });
}
console.log('Passed: generation/publication rollback, SQLite integrity and server classification parity');
