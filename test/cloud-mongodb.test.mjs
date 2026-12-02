import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {MongoClient} from 'mongodb';
import {credentialStore} from '../cloud-security.mjs';
import {databaseController} from '../cloud-runtime.mjs';

const uri=process.env.REVIEWER_TEST_CLOUD_MONGODB_URI;
test('TLS MongoDB configuration starts only an administrator, persists across restarts, and queues execution requests',{
  skip:!uri && 'Set REVIEWER_TEST_CLOUD_MONGODB_URI to a disposable TLS MongoDB database',timeout:90000,
},async()=>{
  const temporary=await mkdtemp(join(tmpdir(),'reviewer-cloud-mongo-'));
  const caFile=process.env.REVIEWER_TEST_CLOUD_MONGODB_CA_FILE;
  const client=new MongoClient(uri,{tlsCAFile:caFile,serverSelectionTimeoutMS:6000});
  const id=randomUUID();
  let db,commandId;
  try {
    const collection=client.db('reviewer').collection('records');
    const initial=await collection.countDocuments();
    const key=randomBytes(32).toString('base64');
    const store=await credentialStore(temporary,key);
    db=await databaseController({store,state:join(temporary,'runtime'),caFile});
    assert.equal(await db.connect(uri),true,db.status().error);
    const endpoint=()=>`http://127.0.0.1:${db.port()}`;
    const get=path=>fetch(endpoint()+path,{headers:{'x-reviewer-internal-token':db.token()}});
    assert.equal((await fetch(endpoint()+'/health')).status,403);
    const health=await get('/health').then(r=>r.json());
    assert.equal(health.mode,'admin');assert.equal(health.storage,'mongodb');
    const state=await get('/api/state').then(r=>r.json());
    assert.equal(state.mode,'admin');
    assert.equal(JSON.stringify(state).includes(uri),false);
    const queued=await fetch(endpoint()+'/api/track',{method:'POST',headers:{'Content-Type':'application/json','x-reviewer-token':state.nonce,'x-reviewer-internal-token':db.token()},
      body:JSON.stringify({pr:'https://github.com/example/project/pull/1',test:id})});
    assert.equal(queued.status,202);
    commandId=(await queued.json()).commandId;
    const command=await client.db('reviewer').collection('admin_commands').findOne({_id:commandId});
    assert.equal(command.status,'pending');assert.equal(command.action,'track');
    assert.equal(await collection.countDocuments(),initial,'administrator changed execution records');
    await db.close();
    db=await databaseController({store:await credentialStore(temporary,key),state:join(temporary,'runtime'),caFile});
    assert.equal(await db.connect(),true,db.status().error);
    assert.equal((await get('/health').then(r=>r.json())).mode,'admin');
    assert.equal(await collection.countDocuments(),initial);
  } finally {
    await db?.close();
    if (commandId) await client.db('reviewer').collection('admin_commands').deleteOne({_id:commandId});
    await client.close();await rm(temporary,{recursive:true,force:true});
  }
});
