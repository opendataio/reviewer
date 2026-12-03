import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {releaseUpdater,writeUpdateFile} from '../release-update.mjs';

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
