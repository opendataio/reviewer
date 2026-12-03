import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {test} from 'node:test';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {accountJobBytes} from '../job-context.mjs';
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

test('manual runs coalesce and cancellation keeps the job busy until it settles',async()=>{
  const jobs=periodicJobs();
  let finish,received;
  const stop=jobs.start('poll',120000,({signal,manual})=>{
    assert.equal(manual,true);
    received=signal;
    return new Promise(resolve=>{finish=resolve;});
  },{immediate:false});
  try {
    const next=jobs.snapshot()[0].nextAt;
    assert.equal(jobs.run('poll').status,'started');
    assert.equal(jobs.run('poll').status,'busy');
    assert.equal(jobs.cancel('poll').status,'cancelling');
    assert.ok(received.aborted);
    assert.equal(jobs.snapshot()[0].status,'cancelling');
    assert.equal(jobs.run('poll').status,'busy');
    finish();
    await wait(0);
    assert.equal(jobs.snapshot()[0].status,'cancelled');
    assert.equal(jobs.snapshot()[0].nextAt,next);
    assert.equal(jobs.cancel('poll').status,'idle');
    assert.equal(jobs.run('poll').status,'started');
    finish();
  } finally {stop();}
});

test('network counters are scoped per run and cumulative counters survive reload',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'reviewer-periodic-'));
  const trafficFile=join(directory,'traffic.json');
  const jobs=periodicJobs(Date.now,{trafficFile});
  const stop=jobs.start('poll',120000,async()=>{
    await wait(10);
    accountJobBytes(8,2);
  });
  const other=jobs.start('scanCI',60000,()=>accountJobBytes(3,1));
  try {
    accountJobBytes(100,100);
    await wait(20);
    assert.deepEqual(jobs.snapshot().map(row=>row.traffic),[
      {last:{up:2,down:8},total:{up:2,down:8}},
      {last:{up:1,down:3},total:{up:1,down:3}},
    ]);
    const reload=periodicJobs(Date.now,{trafficFile});
    const stopReload=reload.start('poll',120000,()=>accountJobBytes(4,1),{immediate:false});
    reload.run('poll');
    await wait(0);
    assert.deepEqual(reload.snapshot()[0].traffic,{last:{up:1,down:4},total:{up:3,down:12}});
    stopReload();
  } finally {stop();other();rmSync(directory,{recursive:true,force:true});}
});
