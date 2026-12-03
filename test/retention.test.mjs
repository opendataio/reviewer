import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {collectionPolicy,validCollectionPolicy,policyFor,pruneIDs,day,recordBytes} from '../retention-policy.mjs';
const run=promisify(execFile),root=new URL('../',import.meta.url);
test('every bucket has a finite cap and expiration never evicts running work or durable barriers',()=>{
  for(const bucket of ['unknownFutureBucket','pr','own','activity','prActivity','config','event','ciTriageReceipt']) {
    const policy=policyFor(bucket);assert.ok(Number.isInteger(policy.maxEntries) && policy.maxEntries>0);
  }
  const now=Date.now(),rows=[{id:'running',storedAt:now-90*day,value:{status:'running'}},
    {id:'expired',storedAt:now-40*day,value:{}},{id:'fresh',storedAt:now,value:{at:'2020-01-01'}}];
  assert.deepEqual(pruneIDs('future',rows,{ttlDays:30,maxEntries:3},now),['expired']);
  assert.deepEqual(pruneIDs('config',rows,{ttlDays:1,maxEntries:1},now),[]);
  assert.ok(recordBytes<1024*1024);
});
test('coalesced activity, durable TTL metadata, count limits, manual cleanup and transaction rollback',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-retention-'));
  try {
    await writeFile(join(state,'config.json'),await readFile(new URL('config.example.json',root)));
    const env={...process.env,REVIEWER_STATE:state,REVIEWER_CONFIG:join(state,'config.json'),REVIEWER_MODE:'reviewer',REVIEWER_STORAGE:'sqlite'};
    const result=await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {DatabaseSync} from 'node:sqlite';
      import {get,list,put,log,sweepRetention,saveRetention,storageRecords,deleteStorageRecords} from './store.mjs';
      const pr='example/project#1';
      for(let i=0;i<3;i++) put('activity','legacy-'+i,{id:'legacy-'+i,pr,text:'GitHub 请求失败',at:new Date().toISOString()});
      sweepRetention();assert.equal(list('activity').length,1);assert.equal(list('activity')[0].count,3);
      for(let i=0;i<200;i++) log('GitHub 请求失败',pr);
      assert.equal(list('activity').length,1);assert.equal(list('activity')[0].count,203);
      assert.equal(list('prActivity').length,1);
      for(let i=0;i<510;i++) put('futureCache','cache-'+i,{id:'cache-'+i,at:'2020-01-01',data:'old remote timestamp'});
      assert.equal(list('futureCache').length,500);
      sweepRetention();assert.equal(list('futureCache').length,500,'TTL is based on storage time, not a PR/comment timestamp');
      const db=new DatabaseSync(process.env.REVIEWER_STATE+'/reviewer.sqlite');
      db.prepare('UPDATE record_retention SET storedAt=? WHERE bucket=?').run(Date.now()-40*86400000,'futureCache');db.close();
      sweepRetention();assert.equal(list('futureCache').length,0);
      saveRetention({bucket:'guarded',maxEntries:2,ttlDays:0});
      put('guarded','one',{status:'running'});put('guarded','two',{status:'running'});
      assert.throws(()=>put('guarded','three',{status:'running'}),/上限/);assert.equal(list('guarded').length,2);
      assert.throws(()=>put('guarded','large',{data:'x'.repeat(600*1024)}),/512 KiB/);
      assert.throws(()=>saveRetention({bucket:'futureCache',maxEntries:0,ttlDays:0}));
      put('pr',pr,{id:pr,repo:'example/project',number:1,phase:'author'});
      put('draft',pr,{id:pr,state:'quiet'});
      assert.throws(()=>deleteStorageRecords({bucket:'draft',ids:[pr]},{busy:[pr]}),/执行/);
      assert.equal(deleteStorageRecords({bucket:'draft',ids:[pr]}).deleted,1);assert.equal(get('pr',pr).paused,true);
      const activity=storageRecords({bucket:'activity'});assert.equal(activity.rows.length,1);assert.equal(activity.next,null);
      deleteStorageRecords({bucket:'activity',ids:[activity.rows[0].id]});
      assert.equal(list('activity').length,0);assert.equal(list('prActivity').length,0);
      console.log('PASS retention');
    `],{cwd:root,env,timeout:30000});
    assert.match(result.stdout,/PASS retention/);
  } finally {await rm(state,{recursive:true,force:true});}
});
test('quota metrics include indexes and all Atlas databases, cache queries and reject growth without disguising missing stats',async()=>{
  const {mongoRetention}=await import('../mongo-retention.mjs');
  let calls=0;
  const guard=mongoRetention({database:{command:async()=>{calls++;return {atlasSize:474000000,totals:{dataSize:450000000,indexSize:24000000}};}}});
  const metrics=await guard.metrics();assert.equal(metrics.scope,'cluster');assert.equal(metrics.usedBytes,474000000);assert.equal(metrics.remainingBytes,26000000);
  await guard.metrics();assert.equal(calls,1);
  guard.noteWrite(1500000);
  await assert.rejects(guard.admit(10),error=>error.code==='REVIEWER_RETENTION_LIMIT');
  const fallback=mongoRetention({database:{command:async command=>{if(command.atlasSize) throw Error('unsupported');return {dataSize:100,indexSize:50};}}});
  assert.equal((await fallback.metrics()).scope,'database');assert.equal((await fallback.metrics()).usedBytes,150);
  const missing=mongoRetention({database:{command:async()=>{throw Error('permission denied');}}});
  const unknown=await missing.metrics();assert.equal(unknown.available,false);assert.equal(unknown.usedBytes,undefined);
});


test('MongoDB collection retention keeps finite caps and configurable TTL',()=>{
  assert.deepEqual(collectionPolicy('instances'),{maxEntries:100,ttlDays:2});
  assert.deepEqual(collectionPolicy('ai_tasks'),{maxEntries:20,ttlDays:30});
  assert.deepEqual(validCollectionPolicy({collection:'admin_commands',maxEntries:30,ttlDays:0}),
    {maxEntries:30,ttlDays:0});
  assert.throws(()=>validCollectionPolicy({collection:'ai_tasks',maxEntries:21,ttlDays:0}),/retentionCollectionInvalid/);
  assert.throws(()=>validCollectionPolicy({collection:'runtime',maxEntries:100,ttlDays:4}),/retentionCollectionInvalid/);
});
