import assert from 'node:assert/strict';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {applyDeploymentProfile,deploymentSwitcher,performDeploymentHandoff} from '../deployment-profile.mjs';
import {readUpdateFile,writeUpdateFile} from '../release-update.mjs';
import {checkLocalRecords,seedLocalRecords} from '../sqlite-records.mjs';

async function fixture(t) {
  const directory=await mkdtemp(join(tmpdir(),'reviewer-profile-test-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  return directory;
}
async function until(check) {
  for (let attempt=0;attempt<200;attempt++) {
    if (await check()) return;
    await wait(15);
  }
  assert.fail('Deployment fixture timed out');
}

test('drains the current instance, applies the profile after restart and keeps credentials private',async t=>{
  const directory=await fixture(t);
  let busy=true;
  const mongoURI='mongodb+srv://user:secret@db.example.com';
  let prepared,restarts=0;
  const switcher=deploymentSwitcher({directory,mode:'reviewer',storage:'sqlite',supported:true,
    hasMongo:false,launch:'gui/501/example',updateBusy:async()=>false,busy:()=>busy,
    prepare:async (...args)=>{prepared=args;},
    start:async (path,id)=>performDeploymentHandoff(path,id,{
      restart:async ()=>{
        const env={REVIEWER_MODE:'reviewer',REVIEWER_STORAGE:'sqlite'};
        await applyDeploymentProfile(path,env);
        assert.equal(env.REVIEWER_MODE,'admin');
        assert.equal(env.REVIEWER_STORAGE,'mongodb');
        assert.equal(env.REVIEWER_MONGODB_URI,mongoURI);
        restarts++;
      },
      healthy:async expected=>expected.mode==='admin' && expected.storage==='mongodb',
    }),
  });
  assert.equal((await switcher.select({selection:'admin',mongoURI})).status,'preparing');
  await until(()=>switcher.snapshot().notice.status==='draining');
  assert.equal(prepared,undefined);
  await assert.rejects(switcher.select({selection:'worker'}),/deploymentSwitch.busy/);
  busy=false;
  await until(()=>switcher.snapshot().notice.status==='done');
  assert.deepEqual(prepared,['admin',mongoURI]);
  assert.equal(restarts,1);
  assert.doesNotMatch(JSON.stringify(switcher.snapshot()),/secret/);
  await until(async()=>!(await readUpdateFile(directory,'deployment-handoff',null)));
  assert.equal((await stat(join(directory,'deployment-profile.json'))).mode & 0o777,0o600);
  const env={REVIEWER_INTERNAL_TOKEN:'private',REVIEWER_MODE:'admin'};
  await applyDeploymentProfile(directory,env);
  assert.deepEqual(env,{REVIEWER_INTERNAL_TOKEN:'private',REVIEWER_MODE:'admin'});
});

test('failed target health restores the original profile and restarts the original role',async t=>{
  const directory=await fixture(t);
  const previous={selection:'admin',mongoURI:'mongodb://example'};
  await writeUpdateFile(directory,'deployment-profile',previous);
  let attempts=0;
  const switcher=deploymentSwitcher({directory,mode:'admin',storage:'mongodb',supported:true,
    hasMongo:true,launch:'gui/501/example',updateBusy:async()=>false,busy:()=>false,prepare:async()=>{},
    start:async (path,id)=>performDeploymentHandoff(path,id,{
      restart:async ()=>{attempts++;},
      healthy:async expected=>expected.mode==='admin' && expected.storage==='mongodb',
    }),
  });
  await switcher.select({selection:'worker'});
  await until(()=>switcher.snapshot().notice.error==='deploymentSwitch.rolledBack');
  await until(async()=>!(await readUpdateFile(directory,'deployment-handoff',null)));
  assert.equal(attempts,2);
  assert.deepEqual(await readUpdateFile(directory,'deployment-profile'),previous);
});

test('SQLite import preserves shared records, starts tracking paused and leaves an existing copy intact',async t=>{
  const directory=await fixture(t);
  const file=join(directory,'reviewer.sqlite');
  const records=[{sequence:31,bucket:'fixture',id:'shared',value:'{"n":1}',storedAt:123}];
  await seedLocalRecords(file,records);
  checkLocalRecords(file);
  await assert.rejects(seedLocalRecords(file,[]),{code:'EEXIST'});
  const db=new DatabaseSync(file,{readOnly:true});
  try {
    assert.equal(db.prepare("SELECT rowid FROM records WHERE id='shared'").get().rowid,31);
    assert.equal(db.prepare("SELECT storedAt FROM record_retention WHERE id='shared'").get().storedAt,123);
    assert.deepEqual(JSON.parse(db.prepare("SELECT value FROM records WHERE id='trackingPaused'").get().value),{paused:true});
  } finally {db.close();}
});
