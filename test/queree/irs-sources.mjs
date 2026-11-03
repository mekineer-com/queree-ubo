import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { isNonExclusiveHost } from '../../tools/queree-nonexclusive-hosts.mjs';
import { join } from 'node:path';
import process from 'node:process';
import { tmpdir } from 'node:os';

const work = mkdtempSync(join(tmpdir(), 'queree-irs-sources-'));
const output = join(work, 'sources.mjs');
const input = join(work, '990n.zip');
const rows = [];
const charity = (ein, website, options = {}) => {
    rows.push([
        ein, options.year || '2025', 'Example, Charity', 'T',
        options.terminated || 'F', '01-01-2025', '12-31-2025', website,
        'PRIVATE OFFICER DO NOT RETAIN',
    ]);
    return `${ein},"Example, Charity",${options.subsection || '03'},${options.status || '01'}\n`;
};
const makeZip = () => execFileSync('python3', [ '-c',
    'import json,sys,zipfile\n' +
    'with zipfile.ZipFile(sys.argv[1], "w") as z:\n' +
    ' z.writestr("data-download-epostcard.txt", "\\n".join("|".join(r) for r in json.loads(sys.argv[2]))+"\\n\\n")',
    input, JSON.stringify(rows),
]);
const generate = () => execFileSync(process.execPath, [
    'tools/make-queree-irs-domains.mjs', input, work, '2023', output,
], { stdio: 'pipe' });

try {
    for ( const host of [
        'docs.google.com', 'ww.sites.google.com', 'l.instagram.com',
        'clubs.bluesombrero.com', 'homeschool-life.com', 'gomotionapp.com',
        'givebacks.com', 'portal.clubrunner.ca', 'leagues.teamlinkt.com',
    ] ) { assert.equal(isNonExclusiveHost(host), true, host); }
    for ( const host of [
        'mychurch.weebly.com', 'history.wordpress.com', 'pta.givebacks.com',
        'docs.google.com.example.org',
    ] ) { assert.equal(isNonExclusiveHost(host), false, host); }
    writeFileSync(output, 'export default [{"name":"preserved_source","domains":["example.net"]}];\n');
    const header = 'EIN,NAME,SUBSECTION,STATUS\n';
    writeFileSync(join(work, 'eo1.csv'), header +
        charity('000000001', 'https://www.good.example.org/about') +
        charity('000000002', 'https://old.example.org', { year: '2022' }) +
        charity('000000003', 'https://ended.example.org', { terminated: 'T' }) +
        charity('000000004', 'https://trade.example.org', { subsection: '06' }));
    writeFileSync(join(work, 'eo2.csv'), header +
        charity('000000005', 'https://revoked.example.org', { status: '22' }) +
        charity('000000006', 'https://facebook.com/group') +
        charity('000000007', 'https://weebly.com/charity') +
        charity('000000008', 'https://www,malformed.org'));
    writeFileSync(join(work, 'eo3.csv'), header +
        charity('000000009', 'mailto:hello@example.org') +
        charity('000000010', 'http://127.0.0.1') +
        charity('000000011', 'https://skyvern.com') +
        charity('000000012', 'https://org.github.io/charity'));
    writeFileSync(join(work, 'eo4.csv'), header +
        charity('000000013', 'www.puerto-rico.example.org') +
        charity('000000014', '') +
        charity('000000015', 'https://good.example.org/other') +
        charity('000000017', 'https://typo.0rg'));
    rows.push([ '000000016', '2025', 'Unknown', 'T', 'F', '', '', 'https://absent.example.org' ]);
    makeZip();
    generate();
    const text = readFileSync(output, 'utf8');
    const sources = JSON.parse(text.split('export default ')[1].trim().slice(0, -1));
    assert.deepEqual(sources[0], { name: 'preserved_source', domains: [ 'example.net' ] });
    const irs = sources.find(source => source.name === 'irs_990n');
    assert.deepEqual(irs.domains, [ 'good.example.org', 'org.github.io', 'puerto-rico.example.org' ]);
    assert.deepEqual(irs.items_by_domain['good.example.org'], [ '000000001', '000000015' ]);
    assert.equal(irs.status_sources.length, 4);
    assert.equal(irs.counts.not_current_charity, 3);
    assert.equal(irs.counts.stale, 1);
    assert.equal(irs.counts.terminated, 1);
    assert.equal(irs.counts.missing_website, 1);
    assert.deepEqual(irs.excluded, { invalid: 4, platform: 1, nonexclusive_host: 1, known_commercial: 1 });
    assert.doesNotMatch(text, /PRIVATE OFFICER/);

    rows.push(rows[0]);
    makeZip();
    assert.throws(generate, /duplicate EINs/);
    assert.equal(readFileSync(output, 'utf8'), text, 'Failed extraction must not overwrite sources');
    rows.pop();
    writeFileSync(join(work, 'eo4.csv'), 'WRONG_SCHEMA\n');
    assert.throws(generate, /lacks required columns/);
    assert.equal(readFileSync(output, 'utf8'), text);
    console.log('Passed: IRS imports join all regions, protect shared hosts and preserve previous sources on failure');
} finally {
    rmSync(work, { recursive: true, force: true });
}
