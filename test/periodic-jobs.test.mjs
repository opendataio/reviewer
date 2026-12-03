import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {test} from 'node:test';
import {periodicJobs} from '../periodic-jobs.mjs';

test('a periodic job reports its schedule and never overlaps itself',async()=>{
  const jobs=periodicJobs();
  let finish,calls=0;
  const stop=jobs.start('fixture',5,async()=>{
    calls++;
    await new Promise(resolve=>{finish=resolve;});
    return {summary:'processed',count:2};
  });
  try {
    await wait(25);
    const [running]=jobs.snapshot();
    assert.equal(running.status,'running');
    assert.equal(calls,1);
    assert.ok(running.nextAt>running.lastAt);
    stop();
    finish();
    await wait(0);
    const [completed]=jobs.snapshot();
    assert.equal(completed.status,'done');
    assert.equal(completed.summary,'processed');
    assert.equal(completed.count,2);
    assert.ok(completed.finishedAt>=completed.lastAt);
  } finally {stop();}
});

test('a live interval override rearms only its job and can restore the default',()=>{
  let now=10;
  const jobs=periodicJobs(()=>now);
  jobs.configure({poll:45000});
  const stop=jobs.start('poll',60000,()=>{},{immediate:false});
  const other=jobs.start('pollAuthor',120000,()=>{},{immediate:false});
  try {
    assert.deepEqual(jobs.snapshot().map(job=>job.interval),[45000,120000]);
    now=20;
    jobs.configure({poll:30000});
    assert.deepEqual(jobs.snapshot().map(job=>job.nextAt),[30020,120010]);
    jobs.configure();
    assert.equal(jobs.snapshot()[0].nextAt,60020);
    assert.equal(jobs.snapshot()[0].overridden,false);
    jobs.configure({poll:2});
    assert.equal(jobs.snapshot()[0].interval,60000);
  } finally {stop();other();}
});
