import assert from 'node:assert/strict';
import { createMobileInspectionTabs } from '../../src/js/queree/mobile-inspection-tabs.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function event() {
    const listeners = new Set();
    return {
        addListener: f => listeners.add(f), removeListener: f => listeners.delete(f),
        emit: (...args) => Promise.all([...listeners].map(f=>f(...args))),
    };
}

function harness({ os = 'android', allowed = true, privateTab = true, wrongMode = false, backgroundRuns = true } = {}) {
    const current = new Map([[1, { id: 1, incognito: false, active: true, url: 'https://www.google.com/search?q=test' }]]);
    if (privateTab) current.set(2, { id: 2, incognito: true, active: false, url: 'https://personal.example/' });
    const calls = [], states = [];
    let nextId = 3;
    let enabled = true;
    const browser = {
        runtime: { getURL: path => `moz-extension://fixture/${path}`, getPlatformInfo: async () => ({ os }) },
        extension: { isAllowedIncognitoAccess: async () => allowed },
        tabs: {
            onUpdated: event(), onRemoved: event(), onActivated: event(),
            executeScript: async id => { calls.push(['probe',id]); return [backgroundRuns]; },
            query: async query => [...current.values()].filter(t => !query.active || t.active),
            get: async id => { if (!current.has(id)) throw Error('Closed'); return { ...current.get(id) }; },
            create: async details => {
                calls.push(['create', details]);
                const tab = { ...details, id: nextId++, incognito: !wrongMode, status: 'complete' };
                current.set(tab.id, tab);
                return tab;
            },
            update: async (id, details) => {
                if (!current.has(id)) throw Error('Closed');
                calls.push(['update', id, details]);
                if (details.active) for (const t of current.values()) t.active = false;
                const tab = current.get(id);
                Object.assign(tab, details, { status: 'complete' });
                if (details.active) browser.tabs.onActivated.emit({ tabId: id });
                if (details.url) browser.tabs.onUpdated.emit(id, {status:'complete'}, tab);
                return {...tab};
            },
            remove: async id => {
                calls.push(['remove',id]);
                if (!current.delete(id)) throw Error('Closed');
                browser.tabs.onRemoved.emit(id);
            },
        },
    };
    const options = {browser, enabled:()=>enabled, limit:()=>2,
        changed:state=>states.push({...state,available:pool.available})};
    const pool = createMobileInspectionTabs(options);
    return {pool, options, browser, current, calls, states, disable:()=>{enabled=false;},
        setBackgroundRuns:value=>{backgroundRuns=value;}};
}

for (const options of [{os:'linux'}, {allowed:false}, {privateTab:false}]) {
    const h = harness(options);
    const result = await h.pool.prepare(1);
    assert.equal(result.ready,false);
    assert.equal(h.calls.length,0,'Missing setup must not create normal tabs or disturb browsing');
}
{
    const h=harness();
    const [a,b] = await Promise.all([h.pool.prepare(1),h.pool.prepare(1)]);
    assert.equal(a.tabsReady,true);
    assert.equal(b.tabsReady,true);
    assert.equal(a.ready,true,'Q runs the timer test as part of preparation');
    assert.equal(h.calls.filter(c=>c[0]==='create').length,2,'Concurrent setup shares one pool');
    assert.equal(h.current.get(1).active,true,'Return to the search');
    assert.equal(h.current.get(2).url,'https://personal.example/','Do not navigate the user private tab');
    const first=h.pool.acquire(), second=h.pool.acquire();
    assert.notEqual(first,second);
    assert.equal(h.pool.acquire(),undefined,'Each tab has only one borrower');
    assert.equal(h.pool.available,0);
    await h.browser.tabs.update(first,{url:'https://fixture.example/page'});
    assert.equal(await h.pool.release(first,true),true);
    assert.equal(h.current.get(first).url,'https://fixture.example/page',
        'Reusing a debug failure does not navigate through an idle page');
    assert.equal(h.pool.acquire(),first,'The same tab ID is reused');
    assert.equal(await h.pool.release(first),true);
    assert.equal(h.current.get(first).url,'moz-extension://fixture/queree-inspection.html');
    assert.equal(h.pool.acquire(),first,'Reuse across jobs, not another tab');
    await h.pool.release(first);
    await h.pool.release(second);
    assert.equal(h.calls.filter(c=>c[0]==='create').length,2);
    assert.equal(h.calls.filter(c=>c[0]==='remove').length,0,'Keep idle pool across searches');
    h.disable();
    await h.pool.prepare(1);
    assert.equal(h.pool.size,2,'Disabling must not destroy the reusable pool');
    const recovered=createMobileInspectionTabs(h.options);
    await recovered.initialize();
    assert.equal(recovered.size,2,'Rediscover only idle owned pages after background reload');
    await h.browser.tabs.remove(first);
    assert.equal(h.pool.size,1);
    assert.equal((await h.pool.status()).tabsReady,true,'One usable tab is enough; do not demand a full pool');
    await h.browser.tabs.remove(second);
    assert.equal((await h.pool.status()).ready,false);
    assert.equal(h.current.size,2,'Original user tabs survive');
}
{
    const h=harness({wrongMode:true});
    assert.equal((await h.pool.prepare(1)).ready,false);
    assert.equal(h.current.size,2,'Normal tab accidentally created by Android is removed');
    assert.equal(h.calls.some(c=>c[0]==='update' && c[2].url),false,'Never navigate the wrong cookie context');
}
{
    const h=harness();
    const original=h.browser.tabs.create;
    h.browser.tabs.create=async details=>{const tab=await original(details);h.disable();return tab;};
    await h.pool.prepare(1);
    assert.equal(h.pool.size,0);
    assert.equal(h.current.size,2,'Disable during creation leaves no extra tab');
}
console.log('Passed: Android setup, reuse, capacity, idle recovery, permission/normal-tab rejection and disable cleanup');

{
    const h=harness({backgroundRuns:false});
    await h.pool.prepare();
    assert.equal((await h.pool.status()).ready,false,'Idle extension pages alone are not proof');
    const created=h.calls.filter(c=>c[0]==='create').length;
    assert.equal((await h.pool.prepare(1)).background,'paused','An already-full pool still runs the Q check');
    assert.equal(h.pool.available,2,'The probe returns its slot after failure');
    assert.equal(h.current.get(1).active,true);
    const notifications=h.states.length;
    await h.pool.prepare(1);
    assert.ok(h.states.length>notifications,'Wake queued inspections even when readiness stays paused');
    h.setBackgroundRuns(true);
    assert.equal((await h.pool.prepare(1)).ready,true);
    assert.equal(h.calls.filter(c=>c[0]==='create').length,created,'Borrow a slot instead of creating another tab');
    assert.ok(h.states.filter(s=>s.ready).every(s=>s.available>0),'Publish success after returning the probe slot');
    const probes=h.calls.filter(c=>c[0]==='probe').length;
    h.setBackgroundRuns(false);
    assert.equal((await h.pool.prepare(1)).background,'paused','A new check must discard the previous pass');
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes+1);
    assert.ok(h.states.slice(-3).some(s=>s.background==='unchecked'),'The old pass is cleared before testing');
    const freshProbes=h.calls.filter(c=>c[0]==='probe').length;
    await h.pool.prepare();
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,freshProbes,'Private-tab discovery alone does not navigate the browser');
}
{
    const h=harness();
    await h.pool.prepare();
    h.pool.acquire();h.pool.acquire();
    const icons=h.calls.filter(c=>c[0]==='update'&&c[2].url==='https://quer.ee/favicon.svg').length;
    assert.equal((await h.pool.prepare(1)).background,'waiting');
    assert.equal(h.pool.available,0,'Never steal a slot from an existing inspection');
    assert.equal(h.calls.filter(c=>c[0]==='update'&&c[2].url==='https://quer.ee/favicon.svg').length,icons);
}
console.log('Passed: cached-only Q setup releases its slot and invalidates the previous pass before retesting');

for ( const settingsURL of [
    'about:config?filter=dom.suspend_inactive.enabled',
    'chrome://geckoview/content/config.xhtml?filter=dom.suspend_inactive.enabled',
] ) {
    const h=harness({backgroundRuns:false});
    await h.pool.prepare(1);
    const probes=h.calls.filter(c=>c[0]==='probe').length;
    await h.browser.tabs.onActivated.emit({tabId:1});
    await h.browser.tabs.onUpdated.emit(1,{status:'complete'});
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes,'Ordinary tab returns and reloads do not retest');
    h.current.get(1).url=settingsURL;
    await h.browser.tabs.onUpdated.emit(1,{status:'complete'});
    h.setBackgroundRuns(true);
    h.current.get(1).url='https://www.google.com/search?q=test';
    await h.browser.tabs.onUpdated.emit(1,{status:'complete'});
    assert.equal((await h.pool.status()).ready,true,'Returning from Q settings retests without confirmation');
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes+1);
    await h.browser.tabs.onActivated.emit({tabId:1});
    await h.browser.tabs.onUpdated.emit(1,{status:'complete'});
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes+1,'A saved pass survives ordinary navigation');
    h.setBackgroundRuns(false);
    h.current.get(1).url=settingsURL;
    await h.browser.tabs.onUpdated.emit(1,{status:'complete'});
    h.current.get(1).url='https://www.google.com/search?q=test';
    await h.browser.tabs.onUpdated.emit(1,{status:'complete'});
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes+1,'Settings outside Q instructions need a manual retest');
    assert.equal((await h.pool.prepare(1)).ready,false,'Manual Q retesting clears the saved pass');
}
console.log('Passed: only Q settings returns and explicit Q requests retest; ordinary navigation keeps the pass');

const controller=readFileSync(new URL('../../src/js/queree/controller.js',import.meta.url),'utf8');
const section=(from,to)=>controller.slice(controller.indexOf(from),controller.indexOf(to,controller.indexOf(from)));
{
    let source={incognito:false,active:true,url:'https://www.google.com/search?q=test'};
    const calls=[];
    const prepare=vm.runInNewContext(section('export async function prepareMobileInspections(',
        'const commerceConfidence').replace('export ', '')+';prepareMobileInspections',{
        µb:{isReadyPromise:Promise.resolve()},browser:{tabs:{get:async()=>source}},
        mobileTabs:{prepare:async id=>{calls.push(id);return {ready:true};}},
    });
    assert.equal((await prepare(1)).ready,true);
    source={...source,active:false};
    assert.equal((await prepare(2)).problem,'source_unavailable');
    assert.deepEqual(calls,[1],'Opening an inactive search must not switch the user into private tabs');
}
{
    const seen=[], jobs=new Map();
    const context={
        activeJobs:0, inspectionTimeout:90000, setTimeout:()=>1,
        mobileTabs:{android:true,acquire:()=>17,release:async id=>{seen.push(['idle',id]);return true;}},
        inspectionTabs:jobs,
        browser:{tabs:{update:async (id,details)=>{seen.push(['navigate',id,details.url]);}}},
        finish:()=>assert.fail('Unexpected failure'),
        record:(_job,verdict,reasons)=>({verdict,reasons}),
    };
    const hooks=vm.runInNewContext(section('async function start(', 'function dispatch(') +
        section('async function cleanupJobResources(', 'function finalizeJobResources(') + ';({start,cleanupJobResources})',context);
    const job={url:'https://fixture.example/'};
    await hooks.start(job);
    assert.equal(job.mobileTab,true);
    assert.equal(jobs.get(17),job);
    assert.deepEqual(seen,[['navigate',17,job.url]]);
    assert.equal(await hooks.cleanupJobResources(job),true);
    assert.equal(jobs.size,0);
    assert.deepEqual(seen[1],['idle',17],'Mobile cleanup releases to pool without desktop history/container work');
}
console.log('Passed: actual controller uses and releases the mobile pool');
