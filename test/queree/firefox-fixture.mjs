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
    for ( const directory of [ 'src/js', 'src/lib', 'src/css', 'src/web_accessible_resources', 'src/img', 'src/_locales', 'platform/common', 'platform/firefox',
        'assets/queree', 'dist/build/uAssets/main', 'dist/build/uAssets/prod' ] ) {
        await mkdir(resolve(tree, directory), { recursive: true });
    }
    for ( const [ path, contents ] of [
        [ 'src/js/queree/decision.js', 'current decision' ],
        [ 'src/lib/library.js', 'current library' ],
        [ 'src/css/panel.css', 'current styles' ],
        [ 'src/web_accessible_resources/noop.js', 'current redirect' ],
        [ 'src/img/icon.svg', 'current image' ],
        [ 'src/img/icon_128.png', 'removed Firefox icon' ],
        [ 'LICENSE.txt', 'GPL' ], [ 'THIRD_PARTY_NOTICES.txt', 'notices' ],
        [ 'platform/common/managed_storage.json', '{}' ],
        [ 'src/panel.html', 'current panel' ],
        [ 'src/js/vapi.js', 'generic' ],
        [ 'platform/common/vapi.js', 'common' ],
        [ 'platform/firefox/vapi.js', 'firefox' ],
        [ 'src/assets/queree/domain-index.bin', 'current data' ],
        [ 'src/js/queree/vendor/adult-domains.js', 'generator-only' ],
        [ 'dist/version', '2.2.16\n' ],
        [ 'platform/firefox/manifest.json', '{"permissions":["tabs"],"sidebar_action":{}}' ],
        [ 'assets/queree/popupads.txt', 'current fallback' ],
        [ 'assets/queree/website-lists/affiliate-links/soteria.txt', 'current Soteria input' ],
        [ 'assets/queree/website-lists/affiliate-links/SOTERIA_README.md', 'current data terms' ],
        [ 'assets/queree/website-lists/affiliate-links/dropship-redirects.txt', 'current Dropship input' ],
        [ 'dist/build/uAssets/prod/filters/badware.min.txt', 'current badware' ],
        [ 'dist/build/uAssets/main/thirdparties/publicsuffix.org/list/effective_tld_names.dat', 'current suffixes' ],
    ] ) { await put(resolve(tree, path), contents); }
    const messages = { extName: { message: 'Quer.ee' }, extShortDesc: { message: 'Search' }, dashboardName: { message: 'Settings' },
        statsPageName: { message: 'uBO+Q - Logger' }, aboutBackupFilename: { message: 'my-ubo-q-backup.txt' },
        supportS4P1: { message: 'Quer.ee support' }, aboutCDNs: { message: "uBO's upstream lists" } };
    for ( const locale of [ 'en', 'nb' ] ) {
        const original = locale === 'en' ? messages : { ...messages,
            statsPageName: { message: 'uBlock₀ - Logger' }, aboutBackupFilename: { message: 'my-ublock-backup.txt' },
            supportS4P1: { message: 'upstream support' } };
        await put(resolve(tree, `src/_locales/${locale}/messages.json`), JSON.stringify(original));
    }
    for ( const locale of [ 'en', 'nb', 'no' ] ) {
        await put(resolve(extension, `_locales/${locale}/messages.json`), JSON.stringify(messages, null, 2));
    }
    await put(resolve(extension, 'manifest.json'), JSON.stringify({ version: '2.2.16', permissions: [ 'tabs' ] }));
    for ( const [ path, contents ] of [
        [ 'js/queree/decision.js', 'current decision' ], [ 'lib/library.js', 'current library' ],
        [ 'css/panel.css', 'current styles' ], [ 'panel.html', 'current panel' ],
        [ 'web_accessible_resources/noop.js', 'current redirect' ],
        [ 'img/icon.svg', 'current image' ],
        [ 'LICENSE.txt', 'GPL' ], [ 'THIRD_PARTY_NOTICES.txt', 'notices' ],
        [ 'managed_storage.json', '{}' ],
        [ 'js/vapi.js', 'firefox' ], [ 'assets/queree/domain-index.bin', 'current data' ],
        [ 'assets/queree/popupads.txt', 'current fallback' ],
        [ 'assets/queree/website-lists/affiliate-links/soteria.txt', 'current Soteria input' ],
        [ 'assets/queree/website-lists/affiliate-links/SOTERIA_README.md', 'current data terms' ],
        [ 'assets/queree/website-lists/affiliate-links/dropship-redirects.txt', 'current Dropship input' ],
        [ 'assets/ublock/badware.min.txt', 'current badware' ],
        [ 'assets/thirdparties/publicsuffix.org/list/effective_tld_names.dat', 'current suffixes' ],
    ] ) { await put(resolve(extension, path), contents); }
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
    await writeFile(resolve(extension, 'manifest.json'), JSON.stringify({ version: '2.2.15' }));
    await assert.rejects(verifyFixtureSources(tree, extension), /version differs/);
    await writeFile(resolve(extension, 'manifest.json'), JSON.stringify({ version: '2.2.16' }));
    await assert.rejects(verifyFixtureSources(tree, extension), /stale manifest/);
    await writeFile(resolve(extension, 'manifest.json'), JSON.stringify({ version: '2.2.16', permissions: [ 'tabs' ] }));
    await rm(resolve(extension, 'js/queree/decision.js'));
    await assert.rejects(verifyFixtureSources(tree, extension), /ENOENT/);
    console.log('Passed: fixture freshness rejects stale version, manifest, payload and extra files');
} finally {
    await rm(work, { recursive: true });
}
