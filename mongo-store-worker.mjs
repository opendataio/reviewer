import { instanceOfflineAfter, instanceRetention, instanceCleanupIDs } from './instance-policy.mjs';
import { workerData } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';

const {uri, admin, port} = workerData;
let client;
let records;
let commands;
let control;
let instances;
let revision=randomUUID();

async function readRecords() {
  const snapshot = await records.find({}, {projection:{_id:0, bucket:1, id:1, value:1, sequence:1}}).toArray();
  if (snapshot.some(row => typeof row.bucket !== 'string' || typeof row.id !== 'string' ||
      typeof row.value !== 'string' || !Number.isSafeInteger(row.sequence) || row.sequence < 1))
    throw Error('Invalid Reviewer record format');
  return snapshot;
}

async function load() {
  const {MongoClient} = await import('mongodb');
  client = new MongoClient(uri, {
    appName:admin?'Reviewer admin':'Reviewer', maxPoolSize:4, serverSelectionTimeoutMS:6000,
    timeoutMS:8000, writeConcern:{w:'majority'},
  });
  const database=client.db('reviewer');
  records=database.collection('records');
  commands=database.collection('admin_commands');
  control=database.collection('runtime');
  instances=database.collection('instances');
  if (!admin) {
    await records.createIndexes([
      {key:{bucket:1, id:1}, name:'bucket_1_id_1', unique:true},
      {key:{bucket:1, sequence:-1}, name:'bucket_1_sequence_-1'},
    ]);
    await commands.createIndexes([
      {key:{status:1, priority:1, createdAt:1, _id:1}},
      {key:{expiresAt:1}, expireAfterSeconds:0},
    ]);
  }
  const runtime=admin?await control.findOne({_id:'worker'},{projection:{_id:0}}):null;
  const {srvHost, hosts} = client.options;
  return {records:await readRecords(), runtime, target:records.namespace, hosts:srvHost ? [srvHost] : hosts.map(String)};
}

async function commit(changes) {
  const operations = changes.map(({record, bucket, id}) => record
    ? {replaceOne:{filter:{bucket:record.bucket, id:record.id}, replacement:record, upsert:true}}
    : {deleteOne:{filter:{bucket, id}}});
  if (operations.length === 1) await records.bulkWrite(operations);
  else await client.withSession(session => session.withTransaction(
    () => records.bulkWrite(operations, {session}),
    {timeoutMS:8000, writeConcern:{w:'majority'}},
  ));
  revision=randomUUID();
  return {};
}

async function controlRequest(action,input) {
  if (action==='instance-heartbeat') {
    const {id,...identity}=input;
    await instances.updateOne({_id:id},{$set:identity,$currentDate:{lastHeartbeat:true}},{upsert:true});
    return {};
  }
  if (action==='cleanup-instances') {
    const ids=instanceCleanupIDs(input.ids).filter(id=>id!==input.currentId);
    const result=await instances.deleteMany({_id:{$in:ids},$expr:{$lt:['$lastHeartbeat',{$subtract:['$$NOW',instanceOfflineAfter]}]}});
    return {deleted:result.deletedCount};
  }
  if (action==='list-instances') {
    await instances.deleteMany({$expr:{$lt:['$lastHeartbeat',{$subtract:['$$NOW',instanceRetention]}]}});
    const documents=await instances.aggregate([
      {$project:{_id:0,id:'$_id',machineId:1,machine:1,mode:1,port:1,version:1,pid:1,platform:1,
        startedAt:1,lastHeartbeat:1,online:{$gte:['$lastHeartbeat',{$subtract:['$$NOW',instanceOfflineAfter]}]}}},
      {$sort:{online:-1,machine:1,mode:1,port:1}},
    ]).toArray();
    return {instances:documents};
  }
  if (admin) {
    if (action==='refresh') {
      const runtime=await control.findOne({_id:'worker'},{projection:{_id:0}});
      const records=runtime?.revision!==input.revision || input.force ? await readRecords() : undefined;
      return {runtime,records};
    }
    if (action==='enqueue') {
      await commands.insertOne({...input,status:'pending',createdAt:new Date()});
      return {};
    }
    if (action==='command-status') {
      const command=await commands.findOne({_id:input.id,source:input.source},
        {projection:{status:1,error:1,result:1,worker:1,startedAt:1}});
      return {command};
    }
  } else {
    if (action==='heartbeat') {
      await control.updateOne({_id:'worker'},{$set:{...input,revision,seenAt:new Date()}},{upsert:true});
      return {};
    }
    if (action==='claim') {
      const now=new Date();
      const command=await commands.findOneAndUpdate({status:'pending',priority:input.priority},
        {$set:{status:'running',worker:input.worker,startedAt:now,expiresAt:new Date(+now+86_400_000)}},
        {sort:{createdAt:1,_id:1},returnDocument:'after'});
      return {command};
    }
    if (action==='finish') {
      await commands.updateOne({_id:input.id,status:'running',worker:input.worker},
        {$set:{status:input.error?'failed':'done',error:input.error ?? null,result:input.result ?? null},
         $unset:{input:''}});
      return {};
    }
  }
  throw Error('Unsupported MongoDB control operation');
}

function messageFor(action, error) {
  if (error.code === 'ERR_MODULE_NOT_FOUND') return 'Install the MongoDB driver with npm ci before using MongoDB storage.';
  if (action === 'commit') return 'MongoDB state write was not confirmed. Restart Reviewer to reload it.';
  if (error.code === 18 || error.code === 13 || error.code === 8000)
    return 'MongoDB authentication or authorization failed. Check the database user and access to reviewer.records.';
  if ([85, 86, 11000].includes(error.code))
    return 'MongoDB reviewer.records has conflicting index definitions or duplicate keys.';
  return 'Could not open MongoDB storage. Check the connection string, Atlas network access, and cluster status.';
}

port.on('message', async ({action, changes, signal, reply}) => {
  let response;
  try {
    response = reply ? await controlRequest(action,changes) : action==='load' ? await load() : await commit(changes);
  } catch (error) {
    // Driver messages can contain connection details, so return only known diagnostics.
    response = {error:messageFor(action, error)};
  }
  if (reply) {
    reply.postMessage(response);
    reply.close();
    return;
  }
  port.postMessage(response);
  Atomics.store(signal, 0, 1);
  Atomics.notify(signal, 0);
});
