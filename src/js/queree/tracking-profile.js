/* Quer.ee isolated tracking profile; GPL-3.0-or-later. */

import { loadPolicyFrame, policyCommand, policyFrame, waitForPolicyEngine } from './policy-frame.js';
import { trackingAssetKey, trackingRules, trackingSource } from './tracking-sources.js';
import assets from '../assets.js';
import publicSuffixList from '../../lib/publicsuffixlist/publicsuffixlist.js';
import µb from '../background.js';

const frameId = 'quereeTrackingEngine';
let registered;
let loading;
let readyFrame;
let generation = 0;
let version;
let sourceEpoch = 0;

// Metadata can advance before the downloaded data finishes writing.
assets.addObserver((topic, details) => {
    if ( topic === 'after-asset-updated' && details.assetKey === trackingAssetKey ) {
        sourceEpoch += 1;
    }
});

async function initialize() {
    registered ??= assets.registerAssetSource(trackingAssetKey, {
        content: 'text',
        contentURL: [ trackingSource.url, 'assets/queree/ghostery-trackerdb.json' ],
        title: 'Ghostery TrackerDB (Quer.ee tracking)',
        submitter: 'queree',
        updateAfter: 1,
    });
    await registered;
}

async function sourceVersion() {
    const metadata = await assets.metadata();
    return [ metadata[trackingAssetKey]?.writeTime || 0,
        metadata[µb.pslAssetKey]?.writeTime || 0, sourceEpoch ].join('|');
}

export function resetTrackingEngine() {
    generation += 1;
    loading = undefined;
    readyFrame = undefined;
    version = undefined;
    policyFrame(frameId)?.postMessage({ what: 'reset' }, location.origin);
}

export function loadTrackingEngine() {
    if ( loading !== undefined ) { return loading; }
    const current = generation;
    const task = (async () => {
        await initialize();
        const epoch = sourceEpoch;
        const details = await assets.get(trackingAssetKey, { favorLocal: true });
        const rules = trackingRules(details.content);
        const compiled = µb.compileFilters(rules, { assetKey: trackingAssetKey, trustedSource: false });
        const frame = await waitForPolicyEngine(frameId);
        const before = await sourceVersion();
        if ( current !== generation || epoch !== sourceEpoch ) {
            throw new Error('Quer.ee tracking profile changed while loading');
        }
        await loadPolicyFrame(frame, {
            compiledLists: [ compiled ], pslSelfie: publicSuffixList.toSelfie(),
        });
        if ( current !== generation || epoch !== sourceEpoch || before !== await sourceVersion() ) {
            throw new Error('Quer.ee tracking sources changed while loading');
        }
        readyFrame = frame;
        version = before;
        return frame;
    })();
    const handled = task.catch(reason => {
        if ( loading === handled ) { loading = undefined; readyFrame = undefined; }
        throw reason;
    });
    loading = handled;
    return handled;
}

export function matchTrackingRequest(details) {
    if ( readyFrame === undefined ) { throw new Error('Quer.ee tracking engine is not ready'); }
    return policyCommand({ what: 'matchRequest', details }, frameId);
}

export async function refreshTrackingEngine(message) {
    if ( version === undefined ) { return; }
    const keys = message?.listKeys || message?.assetKeys ||
        (message?.key === undefined ? undefined : [ message.key ]);
    if ( keys?.length && keys.includes(trackingAssetKey) === false &&
        keys.includes(µb.pslAssetKey) === false ) { return; }
    if ( version !== await sourceVersion() ) { resetTrackingEngine(); }
}
