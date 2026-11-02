/* globals process */

import { execFileSync, spawn } from 'node:child_process';
import {
    extensionUUID,
    navigate,
    sleep,
    waitForWebDriver,
    webdriverRequest,
} from './queree-webdriver.mjs';
import { mkdtemp, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

const root = resolve(import.meta.dirname, '..');
const sourceXPI = process.env.QUEREE_XPI ||
    resolve(root, 'dist/build/uBlock0.firefox.xpi');
const firefoxBinary = process.env.FIREFOX_BINARY || '/usr/bin/firefox-esr';
const geckodriver = process.env.GECKODRIVER || 'geckodriver';
const port = Number(process.env.GECKODRIVER_PORT || 4462);
const endpoint = `http://127.0.0.1:${port}`;
const work = await mkdtemp(resolve(tmpdir(), 'queree-inspect-'));
const extension = resolve(work, 'extension');
const workerXPI = resolve(work, 'queree-worker.xpi');
const simultaneousInspections = 4;
const inspectionTimeout = 90000;
const batchTimeoutSlack = 10000;

let driver;
let session;
let deadline;

function parseInput(text) {
    const input = JSON.parse(text);
    if ( Array.isArray(input?.items) === false || input.items.length === 0 ) {
        throw new Error('Input must contain a non-empty items array');
    }
    if ( input.items.length > 5 ) { throw new Error('At most 5 URLs per batch'); }
    return input.items.map((item, index) => {
        if ( typeof item?.id !== 'string' || item.id === '' ) {
            throw new Error(`Item ${index} has no id`);
        }
        if ( typeof item.url !== 'string' ) {
            throw new Error(`Item ${index} has no URL`);
        }
        const url = new URL(item.url);
        if ( /^https?:$/.test(url.protocol) === false ) {
            throw new Error(`Item ${index} is not HTTP(S)`);
        }
        return { id: item.id, url: url.href };
    });
}

async function assertIsolatedNetwork() {
    const initial = process.env.QUEREE_HOST_NETNS;
    if ( initial === undefined ) {
        throw new Error('Host network identity was not supplied');
    }
    const current = await readlink('/proc/self/ns/net');
    if ( current === initial ) {
        throw new Error('Refusing to inspect on the host network');
    }
}

async function prepareWorkerXPI() {
    execFileSync('unzip', [ '-q', sourceXPI, '-d', extension ]);
    const assetsPath = resolve(extension, 'assets/assets.json');
    const assets = JSON.parse(await readFile(assetsPath, 'utf8'));
    const advertising = assets['adguard-generic'];
    const snapshot = 'assets/queree/adguard-ads.txt';
    if (
        Array.isArray(advertising?.contentURL) === false ||
        advertising.contentURL.includes(snapshot) === false
    ) {
        throw new Error('Worker XPI has no packaged advertising snapshot');
    }
    advertising.contentURL = [ snapshot ];
    await writeFile(assetsPath, `${JSON.stringify(assets, null, '\t')}\n`);
    const backgroundPath = resolve(extension, 'js/background.js');
    const background = await readFile(backgroundPath, 'utf8');
    const pinned = background.replace('autoUpdate: true', 'autoUpdate: false');
    if ( pinned === background ) {
        throw new Error('Could not disable filter-list auto-updates');
    }
    await writeFile(backgroundPath, pinned);
    execFileSync('zip', [ '-qr', workerXPI, '.' ], { cwd: extension });
}

async function inspect(items) {
    await assertIsolatedNetwork();
    await prepareWorkerXPI();
    driver = spawn(geckodriver, [
        '--host', '127.0.0.1', '--port', String(port), '--log', 'error',
    ], { stdio: [ 'ignore', 'ignore', 'inherit' ] });
    await waitForWebDriver(endpoint);
    const created = await webdriverRequest(endpoint, '/session', {
        capabilities: { alwaysMatch: {
            browserName: 'firefox',
            pageLoadStrategy: 'eager',
            'moz:firefoxOptions': {
                binary: firefoxBinary,
                args: [ '-headless' ],
                prefs: {
                    'browser.shell.checkDefaultBrowser': false,
                    'browser.startup.page': 0,
                    'datareporting.healthreport.uploadEnabled': false,
                },
            },
        } },
    });
    session = created.sessionId;
    const waves = Math.ceil(items.length / simultaneousInspections);
    const scriptTimeout = waves * inspectionTimeout + batchTimeoutSlack + 30000;
    await webdriverRequest(endpoint, `/session/${session}/timeouts`, {
        pageLoad: 30000,
        script: scriptTimeout,
    });
    await webdriverRequest(endpoint, `/session/${session}/moz/addon/install`, {
        path: workerXPI,
        temporary: true,
    });
    const uuid = await extensionUUID(created.capabilities['moz:profile']);
    await navigate(endpoint, session, `moz-extension://${uuid}/queree.html`);
    await sleep(500);
    const configured = await webdriverRequest(
        endpoint,
        `/session/${session}/execute/async`,
        {
            script: `
                const done = arguments[arguments.length - 1];
                vAPI.messaging.send('dashboard', {
                    what: 'userSettings',
                    name: 'quereeSimultaneousInspections',
                    value: ${simultaneousInspections},
                }).then(done, reason => done({ error: reason.message }));
            `,
            args: [],
        }
    );
    if ( configured?.error ) { throw new Error(configured.error); }
    const result = await webdriverRequest(
        endpoint,
        `/session/${session}/execute/async`,
        {
            script: `
                const done = arguments[arguments.length - 1];
                vAPI.messaging.send('queree', {
                    what: 'inspectResults',
                    batchId: 'server-admission',
                    captureDocuments: true,
                    items: ${JSON.stringify(items)},
                }).then(done, reason => done({ error: reason.message }));
            `,
            args: [],
        }
    );
    if ( result?.error ) { throw new Error(result.error); }
    if ( Array.isArray(result) === false || result.length !== items.length ) {
        throw new Error('Inspector returned the wrong number of decisions');
    }
    return result;
}

try {
    const items = parseInput(await readFile('/dev/stdin', 'utf8'));
    const waves = Math.ceil(items.length / simultaneousInspections);
    const overallTimeout =
        waves * inspectionTimeout + batchTimeoutSlack + 60000;
    const timeout = new Promise((_, reject) => {
        deadline = setTimeout(
            ( ) => reject(new Error('Inspection timed out')),
            overallTimeout
        );
    });
    const result = await Promise.race([
        inspect(items),
        timeout,
    ]);
    process.stdout.write(`${JSON.stringify({ schema: 1, results: result })}\n`);
} finally {
    clearTimeout(deadline);
    if ( session !== undefined ) {
        await fetch(`${endpoint}/session/${session}`, {
            method: 'DELETE',
            signal: AbortSignal.timeout(5000),
        })
            .catch(( ) => { });
    }
    driver?.kill('SIGTERM');
    await rm(work, { recursive: true, force: true });
}
