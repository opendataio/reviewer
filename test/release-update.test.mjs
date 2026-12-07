import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {releaseUpdater,writeUpdateFile} from '../release-update.mjs';
import {periodicJobs} from '../periodic-jobs.mjs';

test('default countdown, cancellation, rescheduling and idle handoff',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'reviewer-update-test-'));
  try {
    const version='a'.repeat(40);
    let now=500000,remote='b'.repeat(40),busy=false;
    const starts=[];
    const updater=releaseUpdater({directory,version,launch:'gui/501/test',endpoint:'http://127.0.0.1:1234',
      clock:()=>now,head:async()=>remote,busy:()=>busy,start:(...args)=>starts.push(args)});
    await updater.tick();
    let result=await updater.snapshot();
    assert.deepEqual(result.config,{enabled:true,delayMinutes:2});
    assert.equal(result.notice.dueAt,now+120000);
    await updater.cancel(remote);
    now+=200000;
    await updater.tick();
    assert.equal((await updater.snapshot()).notice.status,'cancelled');
    assert.equal(starts.length,0);
    remote='c'.repeat(40);
    now+=60001;
    await updater.tick();
    await updater.configure({enabled:false,delayMinutes:10});
    now+=600001;
    await updater.tick();
    assert.equal(starts.length,0);
    await updater.configure({enabled:true,delayMinutes:2});
    const due=(await updater.snapshot()).notice.dueAt;
    now=due+1;
    busy=true;
    await updater.tick();
    if (result.supported) {
      assert.equal(starts.length,1);
      assert.equal((await updater.snapshot()).notice.status,'staging');
      assert.equal(updater.draining(),false);
      await writeUpdateFile(directory,'release-notice',{commit:remote,dueAt:due,status:'ready'});
      await updater.tick();
      assert.equal((await updater.snapshot()).notice.status,'ready');
      assert.equal(updater.draining(),true);
      busy=false;
      await updater.tick();
      assert.equal((await updater.snapshot()).notice.status,'installing');
    } else {
      assert.equal(starts.length,0);
    }
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('history retains a bounded snapshot and admits an immediate selected main commit',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'reviewer-selected-release-'));
  try {
    let now=500000,unavailable=false;
    const version='a'.repeat(40),selected='b'.repeat(40),latest='c'.repeat(40),starts=[];
    const updater=releaseUpdater({directory,version,launch:'gui/501/test',endpoint:'http://127.0.0.1:1234',
      clock:()=>now,head:async()=>latest,history:async()=>{
        if (unavailable) throw Error('offline');
        return [{commit:latest},{commit:selected}];
      },busy:()=>false,start:(...args)=>starts.push(args)});
    await updater.configure({enabled:false,delayMinutes:10});
    await updater.refreshHistory();
    assert.equal((await updater.snapshot()).upstream.nextAt,now+300000);
    unavailable=true;
    await updater.refreshHistory();
    assert.equal((await updater.snapshot()).upstream.status,'failed');
    assert.equal((await updater.snapshot()).upstream.rows.length,2);
    await assert.rejects(updater.installNow('d'.repeat(40)),/updateCannotInstall/);
    if (!(await updater.snapshot()).supported) return;
    await updater.installNow(selected);
    const notice=(await updater.snapshot()).notice;
    assert.equal(notice.manual,true);
    assert.equal(notice.status,'staging');
    assert.equal(starts[0][2],selected);
    await assert.rejects(updater.installNow(latest),/updateAlreadyRunning/);
    await writeUpdateFile(directory,'release-notice',{...notice,status:'ready'});
    await updater.tick();
    assert.equal((await updater.snapshot()).notice.status,'installing');
    assert.equal((await updater.snapshot()).config.enabled,false);
  } finally { await rm(directory,{recursive:true,force:true}); }
});


test('validated release cancels Review Day refresh and still waits for an active publication',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'reviewer-update-refresh-'));
  const scheduler=periodicJobs();
  const refreshStopped=Promise.withResolvers();
  const stop=scheduler.start('syncReviewDay',120000,async({signal})=>{
    await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));
    refreshStopped.resolve();
  });
  try {
    const version='a'.repeat(40),commit='b'.repeat(40);
    let publishing=true;
    const updater=releaseUpdater({directory,version,launch:'gui/501/test',endpoint:'http://127.0.0.1:1234',
      busy:()=>publishing,cancelRefresh:()=>scheduler.cancel('syncReviewDay')});
    if (!(await updater.snapshot()).supported) return;
    const notice={commit,manual:true,dueAt:Date.now()};
    await writeUpdateFile(directory,'release-notice',{...notice,status:'staging'});
    await updater.tick({checkHead:false});
    assert.equal(scheduler.snapshot()[0].status,'running');
    await writeUpdateFile(directory,'release-notice',{...notice,status:'ready'});
    await updater.tick({checkHead:false});
    await refreshStopped.promise;
    assert.equal(scheduler.snapshot()[0].status,'cancelled');
    assert.equal((await updater.snapshot()).notice.status,'ready');
    assert.equal(updater.draining(),true);
    publishing=false;
    await updater.tick({checkHead:false});
    assert.equal((await updater.snapshot()).notice.status,'installing');
  } finally {
    scheduler.cancel('syncReviewDay');
    stop();
    await rm(directory,{recursive:true,force:true});
  }
});
