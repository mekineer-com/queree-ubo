import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import vm from 'node:vm';

const root = resolve(import.meta.dirname, '../..');
const source = await readFile(resolve(root, 'test/queree/run-firefox.mjs'), 'utf8');
const helpers = source.slice(source.indexOf('function replaceOnce('), source.indexOf('\nconst root ='));
assert.ok(helpers.startsWith('function replaceOnce('));
const { replaceOnce, verifyFixtureSources } = vm.runInNewContext(helpers +
    ';({ replaceOnce, verifyFixtureSources })', { readFile, readdir, relative, resolve });
assert.equal(replaceOnce('before needle after', 'needle', '$&'), 'before $& after');
assert.throws(() => replaceOnce('missing', 'needle', 'replacement'), /Expected one fixture anchor/);
assert.throws(() => replaceOnce('needle needle', 'needle', 'replacement'), /Expected one fixture anchor/);

const work = await mkdtemp(resolve(tmpdir(), 'queree-fixture-unit-'));
const extension = resolve(work, 'extension');
const put = async (path, value) => {
    await mkdir(resolve(path, '..'), { recursive: true });
    await writeFile(path, value);
};
try {
    const tree = resolve(work, 'source');
    for ( const directory of [ 'src/js', 'src/lib', 'src/css', 'platform/common', 'platform/firefox' ] ) {
        await mkdir(resolve(tree, directory), { recursive: true });
    }
    for ( const [ path, contents ] of [
        [ 'src/js/queree/decision.js', 'current decision' ],
        [ 'src/lib/library.js', 'current library' ],
        [ 'src/css/panel.css', 'current styles' ],
        [ 'src/panel.html', 'current panel' ],
        [ 'src/js/vapi.js', 'generic' ],
        [ 'platform/common/vapi.js', 'common' ],
        [ 'platform/firefox/vapi.js', 'firefox' ],
        [ 'src/assets/queree/domain-index.bin', 'current data' ],
        [ 'src/js/queree/vendor/adult-domains.js', 'generator-only' ],
        [ 'dist/version', '2.2.16\n' ],
    ] ) { await put(resolve(tree, path), contents); }
    await put(resolve(extension, 'manifest.json'), JSON.stringify({ version: '2.2.16' }));
    for ( const [ path, contents ] of [
        [ 'js/queree/decision.js', 'current decision' ], [ 'lib/library.js', 'current library' ],
        [ 'css/panel.css', 'current styles' ], [ 'panel.html', 'current panel' ],
        [ 'js/vapi.js', 'firefox' ], [ 'assets/queree/domain-index.bin', 'current data' ],
    ] ) { await put(resolve(extension, path), contents); }
    await verifyFixtureSources(tree, extension);
    for ( const path of [ 'js/queree/decision.js', 'lib/library.js', 'css/panel.css',
        'panel.html', 'js/vapi.js', 'assets/queree/domain-index.bin' ] ) {
        const file = resolve(extension, path);
        const current = await readFile(file);
        await writeFile(file, 'old bytes with the same version');
        await assert.rejects(verifyFixtureSources(tree, extension), /Rebuild the test XPI: stale/);
        await writeFile(file, current);
    }
    await writeFile(resolve(extension, 'manifest.json'), JSON.stringify({ version: '2.2.15' }));
    await assert.rejects(verifyFixtureSources(tree, extension), /version differs/);
    await writeFile(resolve(extension, 'manifest.json'), JSON.stringify({ version: '2.2.16' }));
    await rm(resolve(extension, 'js/queree/decision.js'));
    await assert.rejects(verifyFixtureSources(tree, extension), /ENOENT/);

    const rewrites = source.slice(source.indexOf('    const backgroundPath ='),
        source.indexOf("    execFileSync('zip',"));
    assert.ok(rewrites.includes('replaceOnce(') && rewrites.includes('fixtureScriptlets'));
    for ( const historyNavigationOnly of [ false, true ] ) {
        for ( const path of [ 'background.js', 'scriptlet-filtering.js',
            'queree/search-results.js', 'queree/contribution.js', 'queree/controller.js',
            'queree/contribution-core.js', 'queree/community-domains.js', 'queree/inspection-context.js' ] ) {
            await put(resolve(extension, 'js', path), await readFile(resolve(root, 'src/js', path)));
        }
        await vm.runInNewContext(`(async () => { ${rewrites} })()`, {
            readFile, writeFile, resolve, extension, replaceOnce, historyNavigationOnly,
            malwareOnly: false, retentionOnly: false, server: { address: () => ({ port: 1234 }) },
        });
        assert.ok((await readFile(resolve(extension, 'js/background.js'), 'utf8')).includes('autoUpdate: false'));
    }
    console.log('Passed: stale/missing XPI inputs are rejected and every browser-fixture source rewrite applies exactly once');
} finally {
    await rm(work, { recursive: true });
}
