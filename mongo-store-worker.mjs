import {sameChatRequest} from './task-agents.mjs';
import {mongoRetention} from './mongo-retention.mjs';
import { instanceOfflineAfter, instanceCleanupIDs } from './instance-policy.mjs';
import { workerData } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';

const {uri, admin, port} = workerData;
let client;
let records;
let commands;
let control;
let instances;
let traffic;
let revision=randomUUID();
let retention;
let recordSizes=new Map();

async function readRecords() {
  const snapshot = await records.find({}, {batchSize:512,timeoutMS:210000,projection:{_id:0, bucket:1, id:1, value:1,storedAt:1, sequence:1}}).toArray();
  if (snapshot.some(row => typeof row.bucket !== 'string' || typeof row.id !== 'string' ||
      typeof row.value !== 'string' || !Number.isSafeInteger(row.sequence) || row.sequence < 1))
    throw Error('Invalid Reviewer record format');
  recordSizes=new Map(snapshot.map(row=>[JSON.stringify([row.bucket,row.id]),Buffer.byteLength(row.value)]));
  return snapshot;
}

async function load() {
  const {MongoClient} = await import('mongodb');
  client = new MongoClient(uri, {
    appName:admin?'Reviewer admin':'Reviewer', maxPoolSize:4, serverSelectionTimeoutMS:12000,
    ...(/[?&]compressors=/i.test(uri)?{}:{compressors:['zlib']}),
    timeoutMS:8000, writeConcern:{w:'majority'},
  });
  const database=client.db('reviewer');
  records=database.collection('records');
  commands=database.collection('admin_commands');
  control=database.collection('runtime');
  instances=database.collection('instances');
  traffic=database.collection('worker_traffic');
  retention=mongoRetention({database,commands,instances,control,policies:async()=>{
    const row=await records.findOne({bucket:'config',id:'retention'},{projection:{value:1}});
    return row?JSON.parse(row.value).collections || {}:{};
  }});
  if (!admin) {
    await traffic.createIndex({expiresAt:1},{expireAfterSeconds:0});
    await records.updateMany({storedAt:{$exists:false}},{$set:{storedAt:new Date().getTime()}});
    await records.createIndexes([
      {key:{bucket:1, id:1}, name:'bucket_1_id_1', unique:true},
      {key:{bucket:1, sequence:-1}, name:'bucket_1_sequence_-1'},
    ]);
    await commands.updateMany({status:{$in:['done','failed','interrupted','cancelled']},expiresAt:{$exists:true}},{$unset:{expiresAt:''}});
    await commands.createIndexes([
      {key:{status:1, priority:1, createdAt:1, _id:1}},
      {key:{expiresAt:1}, expireAfterSeconds:0},
      {key:{action:1,createdAt:-1,_id:-1},name:'command_action_history'},
    ]);
  }
  const runtime=admin?await control.findOne({_id:'worker'},{projection:{_id:0}}):null;
  const {srvHost, hosts} = client.options;
  return {records:await readRecords(), runtime, target:records.namespace, hosts:srvHost ? [srvHost] : hosts.map(String)};
}

async function commit(changes) {
  let delta=0;const sizes=new Map();
  for(const change of changes) {
    const row=change.record || change,key=JSON.stringify([row.bucket,row.id]);
    const bytes=change.record?Buffer.byteLength(row.value):0;
    delta+=bytes-(sizes.has(key)?sizes.get(key):recordSizes.get(key) || 0);sizes.set(key,bytes);
  }
  if(delta>0) await retention.admit(delta,{document:false});
  const operations = changes.map(({record, bucket, id}) => record
    ? {replaceOne:{filter:{bucket:record.bucket, id:record.id}, replacement:record, upsert:true}}
    : {deleteOne:{filter:{bucket, id}}});
  if (operations.length === 1) await records.bulkWrite(operations);
  else await client.withSession(session => session.withTransaction(
    () => records.bulkWrite(operations, {session}),
    {timeoutMS:8000, writeConcern:{w:'majority'}},
  ));
  for(const [key,bytes] of sizes) {if(bytes)recordSizes.set(key,bytes);else recordSizes.delete(key);}
  retention.noteWrite(delta);revision=randomUUID();
  return {};
}

async function controlRequest(action,input) {
  if (action==='deployment-snapshot') return {records:await readRecords()};
  if (action==='traffic-read' && admin && /^[a-f0-9-]{36}$/.test(input.source || '')) {
    const [snapshot]=await traffic.aggregate([
      {$match:{_id:input.source,expiresAt:{$gt:new Date()}}},
      ...(Number.isSafeInteger(input.after) && Number.isSafeInteger(input.since)?[{$set:{
        samples:{$cond:[{$eq:['$since',input.since]},{$filter:{
          input:'$samples',cond:{$gte:['$$this.at',input.after-60000]},
        }},'$samples']},
      }}]:[]),
      {$unset:['_id','expiresAt']},
    ]).toArray();
    return snapshot || null;
  }
  if (action==='traffic-write' && !admin) {
    const {source,cutoff,samples,...metrics}=input;
    if (!/^[a-f0-9-]{36}$/.test(source || '') || !Number.isSafeInteger(cutoff) ||
        !Number.isSafeInteger(metrics.since) || !Array.isArray(samples) || samples.length>1440 ||
        Buffer.byteLength(JSON.stringify(input))>160*1024) throw Error('Invalid traffic data');
    const times=samples.map(point=>point.at);
    const latest={$ifNull:['$samples',[]]};
    await traffic.updateOne({_id:source},[{$set:{
      ...Object.fromEntries(Object.entries({...metrics,source,expiresAt:new Date(Date.now()+48*3600000)}).map(([key,value])=>[key,{$literal:value}])),
      samples:{$slice:[{$sortArray:{input:{$concatArrays:[
        {$cond:[{$eq:['$since',metrics.since]},{$filter:{input:latest,cond:{$and:[
          {$gte:['$$this.at',cutoff]},{$not:[{$in:['$$this.at',times]}]},
        ]}}},[]]},{$literal:samples},
      ]},sortBy:{at:1}}},-1440]},
    }}],{upsert:true});
    const old=await traffic.find({_id:{$ne:source}},{projection:{_id:1}})
      .sort({expiresAt:-1}).skip(7).toArray();
    if (old.length) await traffic.deleteMany({_id:{$in:old.map(row=>row._id)}});
    return {ok:true};
  }
  if(action==='storage-summary') return retention.summary(input.force===true);
  if(action==='storage-list') return retention.list(input);
  if(action==='storage-delete') return retention.remove(input);
  if(action==='storage-sweep') {await retention.sweep();return retention.metrics(true);}
  if (action==='instance-heartbeat') {
    const {id,...identity}=input;
    if(Buffer.byteLength(JSON.stringify(identity))>8192) throw Error('实例信息超过上限');
    const policy=await retention.instancePolicy();
    if(!await instances.findOne({_id:id}) && await instances.countDocuments()>=policy.maxEntries) {
      await retention.sweepInstances(policy);
      if (await instances.countDocuments()>=policy.maxEntries) {
        const oldest=await instances.findOne({$expr:{$lt:['$lastHeartbeat',{$subtract:['$$NOW',instanceOfflineAfter]}]}},{sort:{lastHeartbeat:1}});
        if(oldest) await instances.deleteOne({_id:oldest._id,$expr:{$lt:['$lastHeartbeat',{$subtract:['$$NOW',instanceOfflineAfter]}]}});
        if(await instances.countDocuments()>=policy.maxEntries) return {};
      }
    }
    await instances.updateOne({_id:id},{$set:identity,$currentDate:{lastHeartbeat:true}},{upsert:true});
    return {};
  }
  if (action==='cleanup-instances') {
    const ids=instanceCleanupIDs(input.ids).filter(id=>id!==input.currentId);
    const result=await instances.deleteMany({_id:{$in:ids},$expr:{$lt:['$lastHeartbeat',{$subtract:['$$NOW',instanceOfflineAfter]}]}});
    return {deleted:result.deletedCount};
  }
  if (action==='list-instances') {
    await retention.sweepInstances(await retention.instancePolicy());
    const documents=await instances.aggregate([
      {$project:{_id:0,id:'$_id',machineId:1,machine:1,mode:1,port:1,version:1,pid:1,platform:1,
        startedAt:1,lastHeartbeat:1,online:{$gte:['$lastHeartbeat',{$subtract:['$$NOW',instanceOfflineAfter]}]}}},
      {$sort:{online:-1,machine:1,mode:1,port:1}},
    ]).toArray();
    return {instances:documents};
  }
  if (action==='chat-enqueue') {
    const existing=await commands.findOne({_id:input.id});
    if (existing && (existing.action!=='codex-chat-run' || !sameChatRequest(existing.input,input)))
      throw Object.assign(Error('Chat request conflict'),{chatError:'请求编号已被使用'});
    if (!existing) {
      await retention.admit(Buffer.byteLength(JSON.stringify(input)));
      if (await commands.countDocuments({action:'codex-chat-run',status:{$in:['pending','running']}})>=20)
        throw Object.assign(Error('Chat queue full'),{chatError:'对话队列已满，请等待已有请求完成'});
      try {
        await commands.updateOne({_id:input.id},{$setOnInsert:{action:'codex-chat-run',input,priority:false,status:'pending',createdAt:new Date()}},{upsert:true});
      } catch(error) {if(error.code!==11000) throw error;}
      const admitted=await commands.findOne({_id:input.id});
      if (admitted?.action!=='codex-chat-run' || !sameChatRequest(admitted.input,input)) throw Object.assign(Error('Chat request conflict'),{chatError:'请求编号已被使用'});
    }
    await retention.sweepChat();
    return {chatId:input.id};
  }
  if (action==='chat-history') {
    const runtime=await control.findOne({_id:'worker'});
    const {maxEntries}=await retention.chatPolicy();
    const rows=await commands.find({action:'codex-chat-run'}).sort({createdAt:-1,_id:-1}).limit(maxEntries).toArray();
    return {messages:rows.map(row=>({id:row._id,provider:row.input?.provider || 'codex',text:row.input?.text || '',context:row.input?.context,directory:row.input?.directory,timeoutMinutes:row.input?.timeoutMinutes,model:row.input?.model,effort:row.input?.effort,cancelRequested:Boolean(row.cancelRequested),at:row.createdAt.toISOString(),
      status:row.status==='running' && runtime?.worker!==row.worker && runtime?.seenAt>row.startedAt?'interrupted':row.status,
      ...row.result,reply:row.result?.reply || row.progress?.reply,progress:row.progress,error:row.error || row.result?.error}))};
  }
  if (action==='chat-cancel') {
    await commands.updateOne({_id:input.id,action:'codex-chat-run',status:'pending'},{$set:{status:'cancelled',cancelRequested:true}});
    await commands.updateOne({_id:input.id,action:'codex-chat-run',status:'running'},{$set:{cancelRequested:true}});
    await retention.sweepChat();return {ok:true};
  }
  if (!admin && action==='chat-cancel-state') {
    const row=await commands.findOne({_id:input.id,action:'codex-chat-run'},{projection:{cancelRequested:1,status:1}});
    return {cancelled:!row || row.status!=='running' || Boolean(row.cancelRequested)};
  }
  if (!admin && action==='chat-progress') {
    if(Buffer.byteLength(JSON.stringify(input.progress))>256*1024) throw Error('任务输出超过上限');
    await commands.updateOne({_id:input.id,action:'codex-chat-run',status:'running'},{$set:{progress:input.progress}});
    return {};
  }
  if (admin) {
    if (action==='refresh') {
      const runtime=await control.findOne({_id:'worker'},{projection:{_id:0}});
      const revision=runtime?.revision;
      if (revision===input.revision && !input.force) return {runtime};
      const records=await readRecords();
      if (runtime && Date.now()-Date.parse(runtime.seenAt)<5000) return {runtime,records};
      const latest=await control.findOne({_id:'worker'},{projection:{_id:0}});
      // Keep the records revision from before the read so later writes still
      // cause a refresh, while reporting the latest worker heartbeat.
      return {records,runtime:latest?{...latest,revision}:null};
    }
    if (action==='enqueue') {
      await retention.sweep();
      const cleanup=['storage-delete-records','retention-save','storage-sweep-records'].includes(input.action);
      if(!cleanup) await retention.admit(Buffer.byteLength(JSON.stringify(input)));
      if(cleanup && await commands.countDocuments({priority:true,status:'pending'})>=10) throw Error('清理指令队列已达 10 条上限，请等待执行器');
      if(!cleanup && await commands.countDocuments({action:{$ne:'codex-chat-run'},status:{$in:['pending','running']}})>=100) throw Error('管理指令队列已达 100 条上限');
      await commands.insertOne({...input,status:'pending',createdAt:new Date(),expiresAt:new Date(Date.now()+7*86400000)});
      return {};
    }
    if (action==='command-status') {
      const command=await commands.findOne({_id:input.id,source:input.source},
        {projection:{status:1,error:1,result:1,worker:1,startedAt:1}});
      return {command};
    }
  } else {
    if (action==='heartbeat') {
      if(Buffer.byteLength(JSON.stringify(input))>512*1024) throw Error('运行状态超过上限');
      await control.updateOne({_id:'worker'},{$set:{...input,revision,seenAt:new Date()}},{upsert:true});
      await commands.updateMany({action:'codex-chat-run',status:'running',worker:{$ne:input.worker}},{$set:{status:'interrupted',error:'执行服务已重启，请手动重新发送'},$unset:{expiresAt:''}});
      return {};
    }
    if (action==='claim') {
      const now=new Date();
      const command=await commands.findOneAndUpdate({status:'pending',priority:input.priority,action:input.lane==='codex'?'codex-chat-run':{$ne:'codex-chat-run'}},
        {$set:{status:'running',worker:input.worker,startedAt:now,expiresAt:new Date(+now+86_400_000)}},
        {sort:{createdAt:1,_id:1},returnDocument:'after'});
      if (command?.action==='codex-chat-run') await commands.updateOne({_id:command._id},{$unset:{expiresAt:''}});
      return {command};
    }
    if (action==='finish') {
      if(Buffer.byteLength(JSON.stringify(input))>512*1024) {input={id:input.id,worker:input.worker,error:'返回结果超过 512 KiB 上限，请缩小查询或输出'};}
      const chat=(await commands.findOne({_id:input.id},{projection:{action:1}}))?.action==='codex-chat-run';
      await commands.updateOne({_id:input.id,status:'running',worker:input.worker},
        {$set:{status:input.error?'failed':input.result?.status || 'done',error:input.error ?? null,result:input.result ?? null,finishedAt:new Date()},
         $unset:chat?{expiresAt:''}:{input:'',expiresAt:''}});
      await retention.sweep();
      return {};
    }
  }
  throw Error('Unsupported MongoDB control operation');
}

function messageFor(action, error) {
  if(/上限|预算|请选择|页码无效/.test(error.message || '')) return error.message;
  if (['请求编号已被使用','对话队列已满，请等待已有请求完成'].includes(error.chatError)) return error.chatError;
  if (error.code === 'ERR_MODULE_NOT_FOUND') return 'Install the MongoDB driver with npm ci before using MongoDB storage.';
  if (action === 'commit') return 'MongoDB state write was not confirmed. Reconnecting automatically.';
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
    response = {error:messageFor(action,error),...(error.code==='REVIEWER_RETENTION_LIMIT'?{code:error.code}:{})};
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
