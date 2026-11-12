import { readFile, readdir } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export function replaceOnce(text, from, to) {
    const index = text.indexOf(from);
    if ( index === -1 || text.indexOf(from, index + 1) !== -1 ) {
        throw new Error(`Expected one fixture anchor: ${from}`);
    }
    return text.replace(from, () => to);
}

export async function verifyFixtureSources(root, extension) {
    const manifest = JSON.parse(await readFile(resolve(extension, 'manifest.json'), 'utf8'));
    const version = (await readFile(resolve(root, 'dist/version'), 'utf8')).trim();
    if ( manifest.version !== version ) { throw new Error('Rebuild the test XPI: version differs'); }
    const expected = JSON.parse(await readFile(resolve(root, 'platform/firefox/manifest.json'), 'utf8'));
    expected.version = version;
    if ( /^\d+\.\d+\.\d+\.\d+$/.test(version) === false ) { delete expected.sidebar_action; }
    if ( isDeepStrictEqual(manifest, expected) === false ) {
        throw new Error('Rebuild the test XPI: stale manifest.json');
    }
    const files = new Map();
    for ( const directory of [ 'js', 'lib', 'css' ] ) {
        const base = resolve(root, 'src', directory);
        for ( const entry of await readdir(base, { recursive: true, withFileTypes: true }) ) {
            if ( entry.isFile() === false ) { continue; }
            const path = resolve(entry.parentPath, entry.name);
            const target = `${directory}/${relative(base, path).replaceAll('\\', '/')}`;
            if ( /^js\/queree\/vendor\/(adult|commercial|corporate|institutional|public-interest)-domains\.js$/.test(target) ) { continue; }
            files.set(target, path);
        }
    }
    for ( const directory of [ 'src', 'platform/common', 'platform/firefox' ] ) {
        for ( const name of await readdir(resolve(root, directory)) ) {
            if ( directory === 'src' ? name.endsWith('.html') : name.endsWith('.js') ) {
                files.set(directory === 'src' ? name : `js/${name}`, resolve(root, directory, name));
            }
        }
    }
    files.set('assets/queree/domain-index.bin', resolve(root, 'src/assets/queree/domain-index.bin'));
    for ( const directory of [ 'assets', 'dist/build/uAssets/main', 'dist/build/uAssets/prod' ] ) {
        const base = resolve(root, directory);
        for ( const entry of await readdir(base, { recursive: true, withFileTypes: true }) ) {
            if ( entry.isFile() === false ) { continue; }
            const path = resolve(entry.parentPath, entry.name);
            const name = relative(base, path).replaceAll('\\', '/');
            let target;
            if ( directory === 'assets' ) {
                if ( name.startsWith('queree/adult-lists/') ||
                    (name.startsWith('queree/website-lists/') && name !== 'queree/website-lists/LICENSE') ||
                    name === (/^\d+\.\d+\.\d+$/.test(version) ? 'assets.dev.json' : 'assets.json') ) { continue; }
                target = name;
            } else if ( directory.endsWith('/main') ) {
                if ( /^thirdparties\/(pgl\.yoyo\.org|publicsuffix\.org|urlhaus-filter)\//.test(name) === false ) { continue; }
                target = name;
            } else {
                if ( [ 'thirdparties/easylist.txt', 'thirdparties/easyprivacy.txt' ].includes(name) ) {
                    target = 'thirdparties/easylist/' + name.split('/').at(-1);
                } else if ( name === 'filters/badlists.txt' ||
                    /^filters\/(badware|filters|privacy|quick-fixes|unbreak)\.min\.txt$/.test(name) ) {
                    target = 'ublock/' + name.split('/').at(-1);
                } else { continue; }
            }
            files.set('assets/' + target, path);
        }
    }
    for ( const [ target, path ] of files ) {
        const actual = await readFile(resolve(extension, target));
        if ( actual.equals(await readFile(path)) === false ) {
            throw new Error(`Rebuild the test XPI: stale ${target}`);
        }
    }
}
