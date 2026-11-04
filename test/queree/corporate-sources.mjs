import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import process from 'node:process';
import { tmpdir } from 'node:os';

const work = mkdtempSync(join(tmpdir(), 'queree-corporate-sources-'));
const output = join(work, 'sources.mjs');
const input = join(work, 'input.json');
const read = () => JSON.parse(readFileSync(output, 'utf8').split('export default ')[1].trim().slice(0, -1));
const generate = (...args) => execFileSync(process.execPath, [
    'tools/make-queree-corporate-domains.mjs', ...args, input, output,
]);

try {
    writeFileSync(output, 'export default [{"name":"preserved_source","domains":["example.net"]}];\n');
    const item = (id, website, nonprofit = false, status = 'Active') => ({ id, website, nonprofit, status });
    writeFileSync(input, JSON.stringify([
        item(1, 'https://www.skyvern.com/'),
        item(2, 'https://watsi.org', true),
        item(3, 'https://unknown.example.com', null),
        item(4, 'https://old.example.com', false, 'Inactive'),
        item(5, 'https://public.example.org', false, 'Public'),
        item(6, 'https://substack.com'),
        item(7, 'https://ycombinator.com'),
        item(8, 'https://apps.apple.com/us/app/example'),
        item(9, 'http://127.0.0.1/'),
        item(10, 'https://person.github.io'),
        item(11, 'https://github.com/owner/project'),
        item(12, 'https://youtube.com/company'),
        item(13, 'https://gitlab.com/person/project'),
        item(14, 'https://beacons.ai/person'),
    ]));
    generate('--yc');
    let sources = read();
    assert.deepEqual(sources[0], { name: 'preserved_source', domains: [ 'example.net' ] });
    const yc = sources.find(source => source.name === 'yc_companies');
    assert.deepEqual(yc.domains, [ 'person.github.io', 'public.example.org', 'skyvern.com' ]);
    assert.deepEqual(yc.items_by_domain['skyvern.com'], [ '1' ]);
    assert.equal(yc.excluded.nonprofit_or_unknown, 2);
    assert.equal(yc.excluded.status, 1);
    assert.equal(yc.excluded.nonexclusive_host, 6);
    assert.equal(yc.license, 'No license declared');

    writeFileSync(input, JSON.stringify({ results: { bindings: [ {
        item: { value: 'http://www.wikidata.org/entity/Q123' },
        website: { value: 'https://www.example.org' },
    } ] } }));
    generate();
    sources = read();
    assert.equal(sources.length, 3);
    assert.deepEqual(sources.find(source => source.name === 'yc_companies'), yc,
        'Updating Wikidata must preserve the YC source');
    assert.deepEqual(sources.find(source => source.name === 'wikidata_public_companies').domains,
        [ 'example.org' ]);
    console.log('Passed: company imports preserve sources, omit nonprofits and protect shared hosts');

    execFileSync(process.execPath, [
        'tools/make-queree-website-lists.mjs',
        'assets/queree/website-lists/provenance.json', output,
    ]);
    assert.equal(readFileSync(output, 'utf8'),
        readFileSync('src/js/queree/vendor/website-lists.js', 'utf8'),
        'Selected website lists must regenerate from the pinned source files');
    console.log('Passed: website-list data reproduce exactly from attributed upstream inputs');
} finally {
    rmSync(work, { recursive: true, force: true });
}
