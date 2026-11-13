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
                if (details.active) for (const t of current.values()) t.active = false;
                current.set(tab.id, tab);
                if (details.active) browser.tabs.onActivated.emit({ tabId: tab.id });
                return tab;
            },
            update: async (id, details) => {
                if (!current.has(id)) throw Error('Closed');
                calls.push(['update', id, details]);
                if (details.active) for (const t of current.values()) t.active = false;
                const tab = current.get(id);
                Object.assign(tab, details, { status: 'complete' });
                if (details.active) browser.tabs.onActivated.emit({ tabId: id });
                if (details.url) browser.tabs.onUpdated.emit(id, {status:'complete',url:details.url}, tab);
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
    await h.pool.prepare(1);
    const first=h.pool.acquire();
    await h.pool.release(first);
    await h.browser.tabs.update(first,{url:'https://personal.example/taken-over'});
    assert.equal(h.pool.size,1,'A user navigation retires an idle inspection tab');
    assert.notEqual(h.pool.acquire(),first,'Never replace the user page with another inspection');
    assert.equal(h.current.get(first).url,'https://personal.example/taken-over');
}
{
    const h=harness();
    await h.pool.prepare(1);
    const first=h.pool.acquire();
    await h.pool.release(first);
    h.current.get(first).url='https://personal.example/missed-event';
    await h.pool.status();
    assert.equal(h.pool.size,1,'Refresh also detects an idle tab the user navigated');
    assert.notEqual(h.pool.acquire(),first);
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

for(const action of ['navigate','close']) for(const discovering of [false,true]) {
    const h=harness();
    await h.pool.initialize();
    const id=20,idle=h.browser.runtime.getURL('queree-inspection.html');
    h.current.set(id,{id,incognito:true,active:false,url:idle,status:'complete'});
    if(!discovering) await h.pool.status();
    const query=h.browser.tabs.query;
    let releaseSnapshot,snapshotReady;
    const ready=new Promise(resolve=>{snapshotReady=resolve;});
    h.browser.tabs.query=async options=>{
        const snapshot=(await query(options)).map(tab=>({...tab}));
        return new Promise(resolve=>{releaseSnapshot=()=>resolve(snapshot);snapshotReady();});
    };
    const stale=h.pool.status();
    await ready;
    if(action==='close') await h.browser.tabs.remove(id);
    else await h.browser.tabs.update(id,{url:'https://personal.example/user-page'});
    releaseSnapshot();
    await stale;
    assert.equal(h.pool.acquire(),undefined,
        'A stale snapshot cannot adopt or reclaim a navigated or closed tab');
    if(action==='navigate') assert.equal(h.current.get(id).url,'https://personal.example/user-page');
}

{
    const h=harness();
    await h.pool.initialize();
    const query=h.browser.tabs.query;
    let snapshotReady, resolveSnapshot;
    const ready=new Promise(resolve=>{snapshotReady=resolve;});
    h.browser.tabs.query=async options=>{
        const snapshot=(await query(options)).map(tab=>({...tab}));
        if(resolveSnapshot===undefined) {
            return new Promise(resolve=>{resolveSnapshot=()=>resolve(snapshot);snapshotReady();});
        }
        return snapshot;
    };
    const stale=h.pool.status();
    await ready;
    await h.pool.prepare(1);
    resolveSnapshot();
    await stale;
    assert.equal(h.pool.size,2,'A query started before setup cannot drop newly prepared tabs');
    await h.pool.prepare(1);
    assert.equal(h.calls.filter(c=>c[0]==='create').length,2,'A delayed status read cannot cause excess replacements');
}
{
    const h=harness();
    const update=h.browser.tabs.update;
    h.browser.tabs.update=async (id,details)=>{
        if(details.url) throw Error('Idle navigation failed');
        return update(id,details);
    };
    const create=h.browser.tabs.create;
    h.browser.tabs.create=async details=>{
        assert.ok(h.calls.filter(c=>c[0]==='create').length<2,'Setup must bound failed creation attempts');
        return create(details);
    };
    const state=await h.pool.prepare(1);
    assert.equal(state.tabsReady,false);
    assert.equal(state.problem,'private_tab_needed');
    assert.equal(h.current.get(1).active,true,'Failed setup still restores the search');
    assert.equal(h.current.size,2,'Failed setup cleans up its new tabs');
}
{
    const h=harness();
    await h.pool.prepare(1);
    const id=h.pool.acquire();
    const update=h.browser.tabs.update, remove=h.browser.tabs.remove;
    h.browser.tabs.update=async (id,details)=>{
        if(details.url) throw Error('Cannot blank');
        return update(id,details);
    };
    let attempts=0;
    h.browser.tabs.remove=async id=>{
        if(++attempts===1) throw Error('Transient close failure');
        return remove(id);
    };
    assert.equal(await h.pool.release(id),true,'Retry a failed close after blanking failed');
    assert.equal(attempts,2);
    assert.equal(h.current.has(id),false);
    assert.equal(h.pool.size,1);
}
{
    const h=harness();
    await h.pool.prepare(1);
    const first=h.pool.acquire();
    const create=h.browser.tabs.create;
    let created, continueRefill;
    const ready=new Promise(resolve=>{created=resolve;});
    h.browser.tabs.create=async details=>{
        const tab=await create(details);
        await new Promise(resolve=>{continueRefill=resolve;created();});
        return tab;
    };
    const probes=h.calls.filter(c=>c[0]==='probe').length;
    const refill=h.pool.keep(first);
    await ready;
    h.setBackgroundRuns(false);
    const retest=h.pool.prepare(1);
    await Promise.resolve();
    assert.equal(h.states.at(-1).background,'unchecked','Q invalidates the old pass while refill is still pending');
    continueRefill();
    await refill;
    assert.equal((await retest).background,'paused','Q during refill must retest rather than reuse the old pass');
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes+1);
    assert.equal(h.pool.available,2);
    assert.equal(h.current.get(1).active,true);
}
console.log('Passed: delayed pool snapshots, bounded failed setup, transient close retry and Q during refill');

for (const backgroundRuns of [true,false]) {
    const h=harness({backgroundRuns});
    await h.pool.prepare(1);
    const first=h.pool.acquire(), second=h.pool.acquire();
    await h.browser.tabs.update(first,{url:'https://fixture.example/unresolved'});
    const calls=h.calls.length;
    const probes=h.calls.filter(c=>c[0]==='probe').length;
    const refill=h.pool.keep(first);
    assert.equal(h.pool.size,1,'keep synchronously removes the failed slot');
    assert.equal(h.pool.available,0,'A kept tab is not reusable');
    const concurrentRefill=h.pool.keep(second);
    assert.equal(h.pool.size,0,'Retained tabs do not consume working capacity');
    assert.equal(h.pool.acquire(),undefined);
    const status=await h.pool.status();
    assert.equal(status.tabsReady,false,'Even a retained idle page must not be rediscovered');
    assert.equal(status.background,backgroundRuns?'running':'paused','An empty working pool preserves its check');
    await Promise.all([refill,concurrentRefill]);
    assert.equal(h.pool.size,2,'Replace every concurrent retirement');
    assert.equal(h.pool.available,2);
    assert.equal((await h.pool.status()).ready,backgroundRuns);
    assert.equal(h.calls.filter(c=>c[0]==='create').length,4,'Only working capacity is replenished');
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes,'Replenishment never repeats the timer probe');
    assert.equal(h.current.get(1).active,true,'Replacement setup returns to the previously active tab');
    assert.equal(h.current.get(first).url,'https://fixture.example/unresolved');
    assert.equal(h.calls.slice(calls).some(c=>c[0]==='update'&&[first,second].includes(c[1])&&c[2].url),false,
        'Retention must not navigate failed pages, including idle-URL failures');
    const remove=h.browser.tabs.remove;
    let attempts=0;
    h.browser.tabs.remove=async id=>{if(id===second){attempts++;throw Error('Cannot close');}return remove(id);};
    assert.equal(await h.pool.release(second),false,'Report retained pages that could not be closed');
    assert.equal(attempts,2,'A permanent close failure gets only one retry');
    assert.equal((await h.pool.status()).tabsReady,true);
    assert.equal(h.pool.size,2,'A failed close must not rediscover the retained idle page');
    h.browser.tabs.remove=remove;
    assert.equal(await h.pool.release(second),true,'Debug cleanup closes a retained idle page');
    assert.equal(h.current.has(second),false);
    await h.browser.tabs.remove(first);
    assert.equal(await h.pool.release(first),true,'Manual closure of a retained page is already clean');
    assert.equal(h.pool.size,2,'Retained-page closure does not remove working slots');
    const replacement=h.pool.acquire();
    assert.equal([first,second].includes(replacement),false);
    assert.equal(await h.pool.release(replacement),true);
    assert.equal(h.current.get(replacement).url,'moz-extension://fixture/queree-inspection.html');
    assert.equal(h.pool.acquire(),replacement,'Replacement slots retain normal blank-and-reuse behavior');
}
{
    const h=harness();
    await h.pool.prepare(1);
    const first=h.pool.acquire(), second=h.pool.acquire();
    const create=h.browser.tabs.create;
    let backgroundWhileCreating;
    h.browser.tabs.create=async details=>{
        const tab=await create(details);
        if(backgroundWhileCreating===undefined) {
            await h.browser.tabs.remove(first);
            await h.browser.tabs.remove(second);
            backgroundWhileCreating=(await h.pool.status()).background;
        }
        return tab;
    };
    await Promise.all([h.pool.keep(first),h.pool.keep(second)]);
    assert.equal(backgroundWhileCreating,'running','Manual closure during refill must not discard the saved pass');
    assert.equal((await h.pool.status()).ready,true);
    assert.equal(h.pool.size,2);
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,1);
}
{
    const h=harness();
    await h.pool.prepare(1);
    const first=h.pool.acquire(), second=h.pool.acquire();
    h.current.set(90,{id:90,incognito:false,active:false,url:'https://other.example/'});
    await h.browser.tabs.update(90,{active:true});
    await h.pool.keep(first);
    assert.equal(h.current.get(90).active,true,'Restore the actual active tab, not the original search');
    const create=h.browser.tabs.create;
    const replacement=h.pool.acquire();
    h.browser.tabs.create=async details=>{
        const tab=await create(details);
        await h.browser.tabs.update(second,{active:true});
        return tab;
    };
    const calls=h.calls.length;
    await h.pool.keep(replacement);
    assert.equal(h.current.get(second).active,true,'Do not undo a user switch, even to another working tab');
    assert.equal(h.calls.slice(calls).some(c=>c[0]==='update'&&c[1]===90&&c[2].active),false);
}
{
    const h=harness();
    await h.pool.prepare(1);
    const first=h.pool.acquire(), second=h.pool.acquire();
    const update=h.browser.tabs.update;
    let lateRefill;
    h.browser.tabs.update=async (id,details)=>{
        const tab=await update(id,details);
        if(id===1&&details.active&&lateRefill===undefined) {
            lateRefill=h.pool.keep(second);
            assert.equal(h.pool.size,1,'The late retirement happens after the replacement fill loop');
        }
        return tab;
    };
    const probes=h.calls.filter(c=>c[0]==='probe').length;
    await h.pool.keep(first);
    await lateRefill;
    assert.ok(lateRefill,'Exercise retirement while preparation is restoring the source');
    assert.equal(h.pool.size,2,'A retirement after the fill loop still gets a replacement');
    assert.equal(h.pool.available,2);
    assert.equal(h.calls.filter(c=>c[0]==='create').length,4,'No excess replacements or retry loop');
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes);
    assert.equal(h.current.get(1).active,true);
}
console.log('Passed: retained-tab separation, cleanup, probe preservation, focus restoration and late concurrent refill');

for (const resume of ['private', 'q']) {
    const h=harness();
    assert.equal(h.pool.replenishing,false,'An unprepared pool is not awaiting replacements');
    await h.pool.prepare(1);
    const first=h.pool.acquire(), second=h.pool.acquire();
    await h.browser.tabs.update(first,{url:'https://fixture.example/first'});
    await h.browser.tabs.update(second,{url:'https://fixture.example/second'});
    const update=h.browser.tabs.update;
    let interrupted=false;
    h.browser.tabs.update=async (id,details)=>{
        const tab=await update(id,details);
        if(details.active && id!==1 && interrupted===false) {
            interrupted=true;
            await update(1,{active:true});
        }
        return tab;
    };
    const probes=h.calls.filter(c=>c[0]==='probe').length;
    const refill=h.pool.keep(first);
    assert.equal(h.pool.replenishing,true,'Retirement exposes replenishment synchronously');
    await refill;
    assert.equal(interrupted,true);
    assert.equal(h.pool.replenishing,true,'An interrupted refill remains pending');
    assert.equal((await h.pool.status()).replenishing,true);
    assert.equal(h.pool.size,1);
    assert.equal(h.pool.available,0);
    const calls=h.calls.length;
    await h.browser.tabs.onActivated.emit({tabId:1});
    await h.browser.tabs.onUpdated.emit(1,{status:'complete'});
    assert.equal(h.calls.length,calls,'Normal-tab events do not restart a pending refill');
    if(resume==='private') {
        for(const tab of h.current.values()) tab.active=tab.id===second;
        await h.browser.tabs.onActivated.emit({tabId:second});
        assert.equal(h.current.get(second).active,true,'Even a working private tab can resume the pending fill');
        assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes,'Activation resumes without another probe');
    } else {
        await h.pool.keep(second);
        assert.equal(h.pool.size,0);
        assert.equal(h.pool.replenishing,true);
        assert.equal(h.calls.length,calls,'Later retirements do not fight the normal-tab switch');
        await h.pool.prepare(1);
        assert.equal(h.current.get(1).active,true,'Explicit Q still returns to its source');
    }
    assert.equal(h.pool.size,2,'The existing activation/Q flow completes pending replacement work');
    assert.equal(h.pool.replenishing,false,'A completed refill clears the pending flag');
    assert.equal(h.states.at(-1).replenishing,false,'Notify the controller when replenishment ends');
    assert.equal((await h.pool.status()).ready,true);
}

for (const closure of ['activation', 'snapshot']) {
    const h=harness();
    await h.pool.prepare(1);
    const first=h.pool.acquire(), second=h.pool.acquire();
    await h.browser.tabs.update(first,{url:'https://fixture.example/first',active:closure==='snapshot'});
    await h.browser.tabs.update(second,{url:'https://fixture.example/second'});
    let closed=false;
    if(closure==='activation') {
        const update=h.browser.tabs.update;
        h.browser.tabs.update=async (id,details)=>{
            if(id===2 && details.active && closed===false) {
                closed=true;
                await h.browser.tabs.remove(id);
            }
            return update(id,details);
        };
    } else {
        const query=h.browser.tabs.query;
        let snapshots=0;
        h.browser.tabs.query=async options=>{
            const snapshot=(await query(options)).map(tab=>({...tab}));
            if(!options.active && h.pool.size===0 && ++snapshots===2) {
                closed=true;
                await Promise.all([h.pool.release(first),h.pool.release(second)]);
                await h.browser.tabs.update(1,{active:true});
            }
            return snapshot;
        };
    }
    const probes=h.calls.filter(c=>c[0]==='probe').length;
    await Promise.all([h.pool.keep(first),h.pool.keep(second)]);
    assert.equal(closed,true,'Close the chosen target while refill is preparing it');
    assert.equal(h.pool.size,2,'Reselect another private tab rather than strand an empty pool');
    assert.equal(h.pool.available,2);
    assert.equal(h.pool.replenishing,false);
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes,'Target reselection does not repeat the background test');
    if(closure==='snapshot') {
        assert.equal(h.current.has(first)||h.current.has(second),false,'Debug-off cleanup closes both retained pages');
        assert.equal(h.current.has(2),true,'Refill uses the remaining private seed');
    }
}

{
    const h=harness();
    await h.pool.prepare(1);
    const first=h.pool.acquire(), second=h.pool.acquire();
    await h.browser.tabs.update(first,{url:'https://fixture.example/first'});
    await h.browser.tabs.update(second,{url:'https://fixture.example/second'});
    await h.browser.tabs.remove(2);
    const refills=[h.pool.keep(first),h.pool.keep(second)];
    await Promise.all([h.pool.release(first),h.pool.release(second)]);
    await Promise.all(refills);
    assert.equal(h.pool.size,0);
    assert.equal(h.pool.replenishing,true,'No remaining private seed leaves replacement work pending');
    assert.equal((await h.pool.status()).background,'running','Pending work preserves the saved background check');
    const probes=h.calls.filter(c=>c[0]==='probe').length;
    h.current.set(90,{id:90,incognito:true,active:true,url:'https://private.example/'});
    for(const tab of h.current.values()) tab.active=tab.id===90;
    await h.browser.tabs.onActivated.emit({tabId:90});
    assert.equal(h.pool.size,2);
    assert.equal(h.pool.replenishing,false);
    assert.equal(h.current.get(90).active,true);
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes);
    assert.equal((await h.pool.status()).ready,true);
}
console.log('Passed: interrupted refills stay pending, respect normal-tab switches and resume through private activation or Q; closed targets are reselected');

{
    const h=harness();
    await h.pool.prepare(1);
    const retained=h.pool.acquire();
    await h.browser.tabs.update(retained,{url:'https://fixture.example/unresolved'});
    const failure=Error('Replacement creation failed');
    const create=h.browser.tabs.create, error=console.error;
    const errors=[];
    try {
        h.browser.tabs.create=async ()=>{throw failure;};
        console.error=(...args)=>errors.push(args);
        await h.pool.keep(retained);
    } finally {
        h.browser.tabs.create=create;
        console.error=error;
    }
    assert.deepEqual(errors,[['Quer.ee inspection tab refill failed',failure]],
        'A rejected refill must report the actual failure');
    assert.equal(h.pool.size,1,'A failed refill leaves a short working pool, not a reused retained tab');
    assert.equal(h.current.get(1).active,true);
    const probes=h.calls.filter(c=>c[0]==='probe').length;
    for(const tab of h.current.values()) tab.active=tab.id===retained;
    await h.browser.tabs.onActivated.emit({tabId:retained});
    assert.equal(h.pool.size,2,'Activating a retained private tab recovers the missing working slot');
    assert.equal(h.pool.available,2);
    assert.equal(h.current.get(retained).active,true,'Recovery returns focus to the user-chosen retained tab');
    assert.equal(h.current.get(retained).url,'https://fixture.example/unresolved');
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes,'Activation recovery does not repeat the timer probe');
    assert.equal((await h.pool.status()).ready,true);
}
console.log('Passed: refill failures are reported and retained-tab activation recovers capacity without stealing focus');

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
    const first=h.pool.acquire(), second=h.pool.acquire();
    const icons=h.calls.filter(c=>c[0]==='update'&&c[2].url==='https://quer.ee/favicon.svg').length;
    await h.browser.tabs.update(1,{active:true});
    assert.equal((await h.pool.prepare(1)).background,'waiting');
    assert.equal(h.pool.available,0,'Never steal a slot from an existing inspection');
    assert.equal(h.calls.filter(c=>c[0]==='update'&&c[2].url==='https://quer.ee/favicon.svg').length,icons);
    let checked;
    const finished=new Promise(resolve=>{checked=resolve;});
    const execute=h.browser.tabs.executeScript;
    h.browser.tabs.executeScript=async id=>{const result=await execute(id);checked();return result;};
    await h.pool.release(first);
    await finished;
    while(h.pool.replenishing) await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal((await h.pool.status()).background,'running','A freed slot resumes the requested Q check');
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,1);
    await h.pool.release(second);
}
console.log('Passed: cached-only Q setup releases its slot and invalidates the previous pass before retesting');

for(const changedSource of ['navigated','inactive','closed']) {
    const h=harness();
    await h.pool.prepare(1);
    const first=h.pool.acquire();h.pool.acquire();
    const probes=h.calls.filter(c=>c[0]==='probe').length;
    assert.equal((await h.pool.prepare(1)).background,'waiting');
    if(changedSource==='navigated') h.current.get(1).url='https://other.example/';
    if(changedSource==='inactive') await h.browser.tabs.update(2,{active:true});
    if(changedSource==='closed') await h.browser.tabs.remove(1);
    await h.pool.release(first);
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(h.calls.filter(c=>c[0]==='probe').length,probes,'A delayed check cannot navigate for a departed source');
    assert.equal(h.pool.available,1);
}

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
        browser:{runtime:{getURL:path=>`moz-extension://fixture/${path}`},
            tabs:{update:async (id,details)=>{seen.push(['navigate',id,details.url]);}}},
        finish:()=>assert.fail('Unexpected failure'),
        record:(_job,verdict,reasons)=>({verdict,reasons}),
    };
    const hooks=vm.runInNewContext(section('async function start(', 'function dispatch(') +
        section('async function cleanupJobResources(', 'function finalizeJobResources(') + ';({start,cleanupJobResources})',context);
    const job={url:'https://fixture.example/post?next=a%26b&lang=es#part-two'};
    await hooks.start(job);
    assert.equal(job.mobileTab,true);
    assert.equal(jobs.get(17),job);
    assert.deepEqual(seen,[['navigate',17,
        'moz-extension://fixture/queree-inspection.html?url='+encodeURIComponent(job.url)]]);
    assert.equal(await hooks.cleanupJobResources(job),true);
    assert.equal(jobs.size,0);
    assert.deepEqual(seen[1],['idle',17],'Mobile cleanup releases to pool without desktop history/container work');
}
console.log('Passed: actual controller uses and releases the mobile pool');

{
    const script=readFileSync(new URL('../../src/js/queree/inspection-navigation.js',import.meta.url),'utf8');
    const html=readFileSync(new URL('../../src/queree-inspection.html',import.meta.url),'utf8');
    assert.ok(html.includes('src="js/queree/inspection-navigation.js"'),'Waiting page loads the navigation script');
    for(const target of [null,'https://fixture.example/post?a=b%26c#part','http://fixture.example/',
        'javascript:alert(1)','intent://fixture.example/']) {
        const visited=[];
        vm.runInNewContext(script,{
            URLSearchParams,
            window:{location:{search:target===null?'':'?url='+encodeURIComponent(target),
                replace:url=>visited.push(url)}},
        });
        assert.deepEqual(visited,target!==null && /^https?:\/\//.test(target)?[target]:[],
            'Only web destinations navigate, preserving the whole address; idle pages stay idle');
    }
}
{
    let updated;
    const job={finished:false,destinationURL:'https://fixture.example/',loaded:false};
    const jobs=new Map([[17,job]]), scheduled=[];
    vm.runInNewContext(section('browser.tabs.onUpdated.addListener(',
        'browser.webNavigation.onCommitted.addListener('),{
        sourceStates:new Map(),inspectionTabs:jobs,
        browser:{tabs:{onUpdated:{addListener:callback=>{updated=callback;}}}},
        updateSourceLocation(){},scheduleCompletion:job=>scheduled.push(job),
    });
    updated(17,{status:'complete'},{url:'moz-extension://fixture/queree-inspection.html?url=encoded'});
    assert.equal(job.loaded,false,'The helper completing is not a completed result page');
    assert.equal(scheduled.length,0);
    updated(17,{status:'complete'},{url:job.destinationURL});
    assert.equal(job.loaded,true);
    assert.equal(scheduled.length,1,'Web pages still follow the existing completion path');
    jobs.delete(17);
    updated(17,{status:'complete'},{url:job.destinationURL});
    assert.equal(scheduled.length,1,'Canceled inspections do not resume on late navigation events');
}
console.log('Passed: page-driven web navigation preserves addresses and ignores idle, helper and canceled completions');
