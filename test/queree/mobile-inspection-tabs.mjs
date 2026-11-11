import assert from 'node:assert/strict';
import { createMobileInspectionTabs } from '../../src/js/queree/mobile-inspection-tabs.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function event() {
    const listeners = new Set();
    return {
        addListener: f => listeners.add(f), removeListener: f => listeners.delete(f),
        emit: (...args) => { for (const f of [...listeners]) f(...args); },
    };
}

function harness({ os = 'android', allowed = true, privateTab = true, wrongMode = false } = {}) {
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
    const options = {browser, enabled:()=>enabled, limit:()=>2, changed:state=>states.push(state)};
    const pool = createMobileInspectionTabs(options);
    return {pool, options, browser, current, calls, states, disable:()=>{enabled=false;}};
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
    assert.equal(a.ready,false,'Private tabs alone do not prove background execution');
    assert.equal(h.calls.filter(c=>c[0]==='create').length,2,'Concurrent setup shares one pool');
    assert.equal(h.current.get(1).active,true,'Return to the search');
    assert.equal(h.current.get(2).url,'https://personal.example/','Do not navigate the user private tab');
    const first=h.pool.acquire(), second=h.pool.acquire();
    assert.notEqual(first,second);
    assert.equal(h.pool.acquire(),undefined,'Each tab has only one borrower');
    assert.equal(h.pool.available,0);
    await h.browser.tabs.update(first,{url:'https://fixture.example/page'});
    assert.equal(await h.pool.release(first),true);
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
    const h=harness();
    await h.pool.prepare(1);
    const id=h.pool.acquire();
    let now=0, injections=0;
    const callbacks=[];
    const page={
        location:{protocol:'moz-extension:'}, document:{hidden:true},
        Date:{now:()=>now}, setTimeout:callback=>callbacks.push(callback),
    };
    vm.createContext(page);
    h.browser.tabs.executeScript=async (_id,{code})=>{
        injections++;
        return [vm.runInContext(code,page)];
    };
    await h.pool.checkBackgroundExecution(id);
    assert.equal(callbacks.length,0,'Idle extension pages cannot validate background execution');
    page.location.protocol='https:';
    page.document.hidden=false;
    await h.pool.checkBackgroundExecution(id);
    assert.equal(callbacks.length,0,'Never-displayed pages reporting visible cannot validate execution');
    page.document.hidden=true;
    await h.pool.checkBackgroundExecution(id);
    assert.equal((await h.pool.status()).background,'checking');
    now=7000;
    await h.pool.checkBackgroundExecution(id);
    assert.equal((await h.pool.status()).background,'paused');
    assert.equal((await h.pool.status()).ready,false);
    assert.equal(h.pool.size,2,'A stopped timer neither closes tabs nor changes inspection capacity');
    callbacks.shift()();
    await h.pool.checkBackgroundExecution(id);
    assert.equal((await h.pool.status()).ready,true,'The timer result makes Q ready without confirmation');
    const checked=injections;
    await h.pool.checkBackgroundExecution(id);
    assert.equal(injections,checked,'Reuse a successful check, not a permanent heartbeat');
    for(const tabId of [id,h.pool.acquire()])await h.browser.tabs.remove(tabId);
    assert.equal((await h.pool.status()).background,'unchecked','Losing the pool invalidates its proof');
}
console.log('Passed: background readiness requires a running timer in an ordinary hidden page and is reused with the pool');

const controller=readFileSync(new URL('../../src/js/queree/controller.js',import.meta.url),'utf8');
const section=(from,to)=>controller.slice(controller.indexOf(from),controller.indexOf(to,controller.indexOf(from)));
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
