import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { verifyFixtureSources } from '../../tools/queree-fixture-sources.mjs';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(import.meta.dirname, '../..');
assert.doesNotMatch(await readFile(resolve(root, 'src/js/support.js'), 'utf8'), /addDetailsToReportURL\('bugReport'/,
    'Opening our contact page must not append troubleshooting data to its URL');
const work = await mkdtemp(resolve(tmpdir(), 'queree-fixture-unit-'));
const extension = resolve(work, 'extension');
const put = async (path, value) => {
    await mkdir(resolve(path, '..'), { recursive: true });
    await writeFile(path, value);
};
try {
    const tree = resolve(work, 'source');
    for ( const [ source, target ] of [
        [ 'src/js/queree/decision.js', 'js/queree/decision.js' ],
        [ 'src/lib/library.js', 'lib/library.js' ],
        [ 'src/css/panel.css', 'css/panel.css' ],
        [ 'src/web_accessible_resources/noop.js', 'web_accessible_resources/noop.js' ],
        [ 'src/img/icon.svg', 'img/icon.svg' ],
        [ 'LICENSE.txt', 'LICENSE.txt' ],
        [ 'THIRD_PARTY_NOTICES.txt', 'THIRD_PARTY_NOTICES.txt' ],
        [ 'platform/common/managed_storage.json', 'managed_storage.json' ],
        [ 'src/panel.html', 'panel.html' ],
        [ 'platform/firefox/vapi.js', 'js/vapi.js' ],
        [ 'src/assets/queree/domain-index.bin', 'assets/queree/domain-index.bin' ],
        [ 'assets/queree/popupads.txt', 'assets/queree/popupads.txt' ],
        [ 'assets/queree/website-lists/affiliate-links/soteria.txt', 'assets/queree/website-lists/affiliate-links/soteria.txt' ],
        [ 'assets/queree/website-lists/affiliate-links/SOTERIA_README.md', 'assets/queree/website-lists/affiliate-links/SOTERIA_README.md' ],
        [ 'assets/queree/website-lists/affiliate-links/dropship-redirects.txt', 'assets/queree/website-lists/affiliate-links/dropship-redirects.txt' ],
        [ 'dist/build/uAssets/prod/filters/badware.min.txt', 'assets/ublock/badware.min.txt' ],
        [ 'dist/build/uAssets/main/thirdparties/publicsuffix.org/list/effective_tld_names.dat',
            'assets/thirdparties/publicsuffix.org/list/effective_tld_names.dat' ],
        [ 'src/_locales/en/messages.json', '_locales/en/messages.json' ],
    ] ) {
        const contents = source.endsWith('.json') ? '{}' : source;
        await put(resolve(tree, source), contents);
        await put(resolve(extension, target), contents);
    }
    await put(resolve(tree, 'src/js/vapi.js'), 'generic');
    await put(resolve(tree, 'platform/common/vapi.js'), 'common');
    await put(resolve(tree, 'src/img/icon_128.png'), 'removed Firefox icon');
    await put(resolve(tree, 'src/js/queree/vendor/adult-domains.js'), 'generator-only');
    await put(resolve(tree, 'dist/version'), '2.2.16\n');
    await put(resolve(tree, 'platform/firefox/manifest.json'), '{"permissions":["tabs"],"sidebar_action":{}}');
    const manifest = resolve(extension, 'manifest.json');
    const currentManifest = JSON.stringify({ version: '2.2.16', permissions: [ 'tabs' ] });
    await put(manifest, currentManifest);
    await verifyFixtureSources(tree, extension);
    for ( const path of [ 'js/queree/decision.js', 'js/vapi.js', 'assets/queree/domain-index.bin',
        'assets/ublock/badware.min.txt' ] ) {
        const file = resolve(extension, path);
        const current = await readFile(file);
        await writeFile(file, 'old bytes with the same version');
        await assert.rejects(verifyFixtureSources(tree, extension), /Rebuild the test XPI: stale/);
        await writeFile(file, current);
    }
    await put(resolve(extension, 'web_accessible_resources/obsolete.js'), 'extra');
    await assert.rejects(verifyFixtureSources(tree, extension), /extra/);
    await rm(resolve(extension, 'web_accessible_resources/obsolete.js'));
    await writeFile(manifest, JSON.stringify({ version: '2.2.15' }));
    await assert.rejects(verifyFixtureSources(tree, extension), /version differs/);
    await writeFile(manifest, JSON.stringify({ version: '2.2.16' }));
    await assert.rejects(verifyFixtureSources(tree, extension), /stale manifest/);
    await writeFile(manifest, currentManifest);
    await rm(resolve(extension, 'js/queree/decision.js'));
    await assert.rejects(verifyFixtureSources(tree, extension), /ENOENT/);
    console.log('Passed: fixture freshness rejects stale version, manifest, payload and extra files');
} finally {
    await rm(work, { recursive: true });
}
