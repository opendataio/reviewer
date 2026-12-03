import {recordBytes,collectionPolicy,day} from './retention-policy.mjs';
export function mongoRetention({database,commands,instances,control,policies=async()=>({})}) {
  let cached,pending,growth=0;
  async function metrics(force=false) {
    if(!force && cached && Date.now()-Date.parse(cached.checkedAt)<30000) return cached;
    if(pending) return pending;
    pending=(async()=>{
      try {
        let data,scope='cluster';
        try {const stats=await database.command({atlasSize:1});data={usedBytes:Number(stats.atlasSize),dataBytes:Number(stats.totals?.dataSize || 0),indexBytes:Number(stats.totals?.indexSize || 0)};}
        catch {const stats=await database.command({dbStats:1,scale:1});scope='database';data={usedBytes:Number(stats.dataSize)+Number(stats.indexSize),dataBytes:Number(stats.dataSize),indexBytes:Number(stats.indexSize)};}
        if(!Number.isFinite(data.usedBytes)) throw Error('Unknown size');
        growth=0;cached={available:true,...data,scope,budgetBytes:500000000,remainingBytes:Math.max(0,500000000-data.usedBytes),
          ratio:data.usedBytes/500000000,checkedAt:new Date().toISOString()};
      } catch {cached={...cached,available:false,error:'数据库容量统计暂不可用',checkedAt:new Date().toISOString(),budgetBytes:500000000};}
      return cached;
    })().finally(()=>{pending=undefined;});
    return pending;
  }
  const limited=message=>Object.assign(Error(message),{code:'REVIEWER_RETENTION_LIMIT'});
  async function admit(bytes,{document=true}={}) {
    if(document && bytes>recordBytes) throw limited('单条数据库指令超过 512 KiB 上限');
    const usage=await metrics();
    if(usage.available && usage.usedBytes+growth+bytes>=usage.budgetBytes*.95) throw limited('MongoDB 已达到 500 MB 预算的 95%，请先在数据管理中清理');
  }
  const terminalStatuses=['done','failed','interrupted','cancelled'];
  const terminal={action:{$ne:'codex-chat-run'},status:{$in:terminalStatuses}};
  const chat={action:'codex-chat-run'};
  const offline={$expr:{$lt:['$lastHeartbeat',{$subtract:['$$NOW',20000]}]}};
  async function instancePolicy() {return collectionPolicy('instances',await policies());}
  async function chatPolicy() {return collectionPolicy('ai_tasks',await policies());}
  async function sweepChat(policy) {
    policy ??= await chatPolicy();
    const terminalChat={...chat,status:{$in:terminalStatuses}};
    if (policy.ttlDays) {
      const cutoff=new Date(Date.now()-policy.ttlDays*day);
      await commands.deleteMany({...terminalChat,$or:[{finishedAt:{$lt:cutoff}},
        {finishedAt:{$exists:false},createdAt:{$lt:cutoff}}]});
    }
    const old=await commands.find(chat,{projection:{_id:1}}).sort({createdAt:-1,_id:-1}).skip(policy.maxEntries).toArray();
    if (old.length) await commands.deleteMany({_id:{$in:old.map(row=>row._id)},...terminalChat});
  }
  async function sweepInstances(policy) {
    if (policy.ttlDays) await instances.deleteMany({$expr:{$lt:['$lastHeartbeat',{$subtract:['$$NOW',policy.ttlDays*day]}]}});
    const stale=await instances.find({},{projection:{_id:1}}).sort({lastHeartbeat:-1,_id:-1}).skip(policy.maxEntries).toArray();
    if (stale.length) await instances.deleteMany({_id:{$in:stale.map(row=>row._id)},...offline});
  }
  async function sweep() {
    const overrides=await policies();
    const policy=collectionPolicy('admin_commands',overrides);
    if (policy.ttlDays) {
      const cutoff=new Date(Date.now()-policy.ttlDays*day);
      await commands.deleteMany({...terminal,$or:[{finishedAt:{$lt:cutoff}},
        {finishedAt:{$exists:false},createdAt:{$lt:cutoff}}]});
    }
    const old=await commands.find(terminal,{projection:{_id:1}}).sort({createdAt:-1,_id:-1}).skip(policy.maxEntries).toArray();
    if(old.length) await commands.deleteMany({_id:{$in:old.map(row=>row._id)},...terminal});
    await sweepInstances(collectionPolicy('instances',overrides));
    await sweepChat(collectionPolicy('ai_tasks',overrides));
  }
  const tableFilter=name=>name==='ai_tasks'?chat:name==='admin_commands'?{action:terminal.action}:{};
  const collection=name=>({admin_commands:commands,ai_tasks:commands,instances,runtime:control})[name];
  async function list({collection:name,offset=0}) {
    const source=collection(name);
    if(!source || !Number.isSafeInteger(offset) || offset<0) throw Error('数据类型或页码无效');
    const rows=await source.find(tableFilter(name)).sort({_id:1}).skip(offset).limit(51).toArray();
    return {rows:rows.slice(0,50).map(row=>({id:row._id,label:String(row.input?.text || row.action || row.machine || row._id).slice(0,180),
      bytes:Buffer.byteLength(JSON.stringify(row)),status:row.status,at:row.createdAt || row.lastHeartbeat || row.seenAt})),next:rows.length>50?offset+50:null};
  }
  async function remove({collection:name,ids}) {
    const source=collection(name);
    if(!source || !Array.isArray(ids) || !ids.length || ids.length>100 || ids.some(id=>typeof id!=='string')) throw Error('请选择 1–100 条记录');
    const result=await source.deleteMany({_id:{$in:ids},...(name==='admin_commands' || name==='ai_tasks'?{...(name==='ai_tasks'?chat:{}),status:{$ne:'running'}}:name==='instances'?offline:
      {$expr:{$lt:['$seenAt',{$subtract:['$$NOW',20000]}]}})});
    cached=undefined;
    return {deleted:result.deletedCount,blocked:ids.length-result.deletedCount};
  }
  async function summary(force=false) {
    const overrides=await policies();
    const collections=await Promise.all(['admin_commands','ai_tasks','instances','runtime'].map(async name=>{
      const policy=collectionPolicy(name,overrides);
      return {collection:name,count:await collection(name).countDocuments(tableFilter(name)),maxEntries:name==='runtime'?1:policy.maxEntries,
        ttlDays:policy?.ttlDays ?? 0,policy};
    }));
    return {usage:await metrics(force),collections};
  }
  return {metrics,admit,sweep,sweepInstances,instancePolicy,sweepChat,chatPolicy,list,remove,summary,noteWrite:delta=>{growth=Math.max(0,growth+delta);}};
}
