import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { tmpdir } from 'node:os';

export function checkGenerated(root) {
    const work = mkdtempSync(join(tmpdir(), 'queree-generated-check-'));
    const run = (tool, args) => execFileSync(process.execPath,
        [ '--max-old-space-size=512', `tools/${tool}`, ...args ], { cwd: root, stdio: 'inherit' });
    const compare = (actual, expected) => {
        if ( readFileSync(actual).equals(readFileSync(join(root, expected))) === false ) {
            throw new Error(`Stale generated file: ${expected}; regenerate and commit it`);
        }
    };
    try {
        run('make-queree-website-lists.mjs', [
            'assets/queree/website-lists/provenance.json', join(work, 'website-lists.js'),
        ]);
        compare(join(work, 'website-lists.js'), 'src/js/queree/vendor/website-lists.js');
        run('make-queree-domain-index.mjs', [ join(work, 'domain-index.bin'), join(work, 'domain-index-data.js') ]);
        compare(join(work, 'domain-index.bin'), 'src/assets/queree/domain-index.bin');
        compare(join(work, 'domain-index-data.js'), 'src/js/queree/vendor/domain-index-data.js');
        const dependencies = existsSync(join(root, 'third_party_sources'))
            ? 'third_party_sources' : 'dist/build/queree-release-sources';
        run('make-queree-commerce-fingerprints.mjs', [
            `${dependencies}/opentechalyzer`, `${dependencies}/webappanalyzer`, join(work, 'commerce-fingerprints.js'),
        ]);
        for ( const name of [ 'commerce-fingerprints.js', 'commerce-signals.js' ] ) {
            compare(join(work, name), `src/js/queree/vendor/${name}`);
        }
    } finally {
        rmSync(work, { recursive: true, force: true });
    }
}

// Compare classification inputs, not unrelated extension commits. The manifest
// can name an older commit only when its classification inputs still match.
export function checkServerTaxonomy(root, manifestPath) {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if ( /^[a-f0-9]{40}$/.test(manifest.source_commit || '') === false ) {
        throw new Error('Server taxonomy manifest lacks a valid source_commit');
    }
    const paths = [
        'tools/make-queree-source-taxonomy.mjs', 'tools/queree-source-groups.mjs',
        'tools/queree-taxonomy.mjs', 'tools/queree-ownership-sources.mjs',
        'tools/queree-adult-sources.mjs', 'tools/queree-release-sources.lock',
        'src/lib/publicsuffixlist/publicsuffixlist.js', 'src/js/queree/nonexclusive-hosts.js',
        'src/js/queree/community-domains.js', 'src/js/queree/restricted-namespaces.js',
        'assets/queree/adult-lists',
        ...[ 'adult', 'commercial', 'corporate', 'institutional', 'public-interest' ]
            .map(name => `src/js/queree/vendor/${name}-domains.js`),
        'src/js/queree/vendor/website-lists.js',
    ];
    const changed = execFileSync('git', [ 'diff', '--name-only', manifest.source_commit, '--', ...paths ],
        { cwd: root, encoding: 'utf8' }).trim();
    if ( changed ) { throw new Error(`Server taxonomy needs a matching export:\n${changed}`); }
}

if ( process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) ) {
    const root = resolve(import.meta.dirname, '..');
    if ( process.argv[2] === '--server-taxonomy' ) {
        if ( !process.argv[3] ) { throw new Error('Supply the matching server taxonomy JSON manifest'); }
        checkServerTaxonomy(root, process.argv[3]);
    } else {
        checkGenerated(root);
    }
}
