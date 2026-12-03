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
