import {qualityDefaults} from './review-quality.mjs';
import {policyFor,validPolicy,validCollectionPolicy,pruneIDs,pinned,valueTime,recordBytes,totalRecordBytes,totalRecords,maxBuckets,transientActivity,activityFingerprint} from './retention-policy.mjs';
import { DatabaseSync } from 'node:sqlite';
import { existsSync,mkdirSync } from 'node:fs';
import {checkLocalRecords,initializeRecordTables,seedLocalRecords} from './sqlite-records.mjs';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { localConfig, reviewDiffBudget } from './local-config.mjs';

export const stateDir = process.env.REVIEWER_STATE;
export const adminMode = process.env.REVIEWER_MODE === 'admin';
if (process.env.REVIEWER_MODE && !['reviewer','admin'].includes(process.env.REVIEWER_MODE))
  throw Error('REVIEWER_MODE must be reviewer or admin');
export const storage = process.env.REVIEWER_STORAGE ?? 'sqlite';
if (storage !== 'sqlite' && storage !== 'mongodb')
  throw Error('REVIEWER_STORAGE must be sqlite or mongodb');
if (adminMode && storage!=='mongodb') throw Error('Administrator mode requires MongoDB storage');
const mongoURI = process.env.REVIEWER_MONGODB_URI;
delete process.env.REVIEWER_MONGODB_URI;
const mongo = storage === 'mongodb'
  ? (await import('./mongo-store.mjs')).openMongoStore(mongoURI, adminMode)
  : null;
const sqliteFile = 'reviewer.sqlite';
mkdirSync(stateDir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(mongo ? ':memory:' : stateDir + '/' + sqliteFile);
if (!mongo) db.exec('PRAGMA journal_mode = WAL');
initializeRecordTables(db);
db.prepare('DELETE FROM record_retention WHERE NOT EXISTS (SELECT 1 FROM records r WHERE r.bucket=record_retention.bucket AND r.id=record_retention.id)').run();
db.prepare('INSERT OR IGNORE INTO record_retention SELECT bucket,id,? FROM records').run(new Date().getTime());
const saveTime=db.prepare('INSERT INTO record_retention VALUES (?,?,?) ON CONFLICT(bucket,id) DO UPDATE SET storedAt=excluded.storedAt');
let mongoTarget;
let adminRuntime;
const insert = db.prepare('INSERT INTO records (rowid,bucket,id,value) VALUES (?,?,?,?)');
function loadRecords(records) {
  for (const {sequence,bucket,id,value,storedAt} of records) {insert.run(sequence,bucket,id,value);saveTime.run(bucket,id,Number.isFinite(Number(storedAt)) && Number(storedAt)>0?Number(storedAt):new Date().getTime());}
}
if (mongo) {
  const {records, target, hosts, runtime} = mongo.load();
  mongoTarget = {engine:storage, target, hosts};
  loadRecords(records);
  adminRuntime=runtime;
}
export const storageTarget = mongoTarget ?? {engine:storage, target:sqliteFile, hosts:[]};
export const sharedRuntime = () => adminRuntime;
export const mongoControl = (action,input) => mongo.control(action,input);
export const deploymentMongoConfigured=Boolean(mongoURI);
export async function prepareDeploymentStorage(selection,connection) {
  if (selection==='local') {
    const path=stateDir+'/'+sqliteFile;
    if (existsSync(path)) {
      try {checkLocalRecords(path);}
      catch {throw Error('deploymentSwitch.sqliteInvalid');}
    } else {
      const {records}=await mongoControl('deployment-snapshot',{});
      await seedLocalRecords(path,records);
    }
    return;
  }
  const uri=connection || mongoURI;
  if (!uri) throw Error('deploymentSwitch.mongoRequired');
  if (connection) {
    const {validateMongoURI}=await import('./cloud-runtime.mjs');
    try {validateMongoURI(connection);}
    catch {throw Error('deploymentSwitch.invalidMongo');}
  }
  const {MongoClient}=await import('mongodb');
  let client;
  try {
    client=new MongoClient(uri,{serverSelectionTimeoutMS:6000,socketTimeoutMS:8000,maxPoolSize:1});
    await client.connect();
    await client.db('reviewer').collection('records').findOne({},{projection:{_id:1}});
  } catch {throw Error('deploymentSwitch.mongoUnavailable');}
  finally {await client?.close().catch(()=>{});}
}

let refreshing;
export async function refreshAdminStorage() {
  if (!adminMode) return;
  refreshing ??= (async ()=>{
    const {records,runtime}=await mongoControl('refresh',{revision:adminRuntime?.revision});
    if (records) {
      db.exec('BEGIN');
      try {
        db.exec('DELETE FROM records');
        loadRecords(records);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
    adminRuntime=runtime;
  })().finally(()=>{refreshing=undefined;});
  await refreshing;
}
const getRow = db.prepare('SELECT value FROM records WHERE bucket = ? AND id = ?');
const rows = db.prepare('SELECT value FROM records WHERE bucket = ? ORDER BY rowid DESC');
const saveRow = db.prepare(`INSERT INTO records (bucket,id,value) VALUES (?,?,?)
  ON CONFLICT(bucket,id) DO UPDATE SET value=excluded.value RETURNING bucket,id,value,rowid AS sequence`);
const removeRow = db.prepare('DELETE FROM records WHERE bucket = ? AND id = ?');
let pending;
let dirty=new Set();
let enforcing=false;
let storageError;
export const storageFailure = () => storageError ?? mongo?.failure();
function checkStorage() {
  const error = storageFailure();
  if (error) throw error;
}
export const get = (bucket, id) => {
  checkStorage();
  return JSON.parse(getRow.get(bucket, id)?.value ?? 'null');
};
const storedTime=db.prepare('SELECT storedAt FROM record_retention WHERE bucket=? AND id=?');
export const storedAt=(bucket,id)=>{
  checkStorage();
  return storedTime.get(bucket,id)?.storedAt;
};
export const list = bucket => {
  checkStorage();
  return rows.all(bucket).map(row => JSON.parse(row.value));
};
export const put = (bucket,id,value)=>{
  if(Buffer.byteLength(String(bucket))>80 || Buffer.byteLength(String(id))>4096) throw Error('记录类型或编号超过存储上限');
  if(['own','pr'].includes(bucket) && get('trackingHold',id)?.paused) value={...value,paused:true};
  const row=!mongo && bucket==='config' && id==='settings'
    ? Object.fromEntries(Object.entries(value).filter(([key,entry])=>!isDeepStrictEqual(entry,localConfig.defaults[key])))
    : value;
  if (Buffer.byteLength(JSON.stringify(row))>recordBytes) throw Error('单条数据超过 512 KiB 存储上限，请缩减输出或记录');
  const write = () => {
    dirty.add(bucket);
    const saved=saveRow.get(bucket,id,JSON.stringify(row)),storedAt=new Date().getTime();
    saveTime.run(bucket,id,storedAt);
    pending?.push({record:{...saved,storedAt}});
  };
  if (!db.isTransaction) transaction(write);
  else write();
  return value;
};
export const del = (bucket, id) => {
  const write = () => {
    const result = removeRow.run(bucket, id);
    if (result.changes) pending?.push({bucket:String(bucket), id:String(id)});
    return result;
  };
  return mongo && !pending ? transaction(write) : write();
};
export function transaction(write) {
  if (adminMode) throw Error('Administrator mode submits changes to the execution service');
  checkStorage();
  db.exec('BEGIN IMMEDIATE');
  dirty=new Set();
  if (mongo) pending = [];
  let committingMongo = false;
  try {
    const result=write();
    enforceRetention();
    if (pending?.length) {
      committingMongo = true;
      mongo.commit(pending);
    }
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (committingMongo && error.code!=='REVIEWER_RETENTION_LIMIT')
      storageError = mongo.failure() ?? Object.assign(Error('MongoDB state could not be confirmed. Reconnecting automatically.'),{code:'REVIEWER_STORAGE_UNAVAILABLE'});
    if (db.isTransaction) db.exec('ROLLBACK');
    throw storageError ?? error;
  } finally {
    pending = undefined;
  }
}
export const time = () => new Date().toISOString();
export const id = randomUUID;
export function record(bucket, fields) {
  const key = id();
  return put(bucket, key, { ...fields, id: key, at: time() });
}
export function log(text, pr) {
  const write=()=>{
    const now=time(),fingerprint=transientActivity(text)?activityFingerprint(text,pr):null;
    const previous=fingerprint?list('activity').find(row=>row.fingerprint===fingerprint && Date.now()-Date.parse(row.lastAt || row.at)<30*60000):null;
    if(previous) {
      const entry={...previous,lastAt:now,count:(previous.count || 1)+1};
      put('activity',entry.id,entry);
      if(pr) put('prActivity',entry.id,entry);
      return;
    }
    const entry=record('activity',{text,pr,...(fingerprint?{fingerprint,count:1,lastAt:now}:{})});
    if(pr) put('prActivity',entry.id,entry);
    if(!get('config','pr-activity-archived')) {
      for(const old of list('activity')) if(old.pr) put('prActivity',old.id,old);
      put('config','pr-activity-archived',{at:now});
    }
    for(const old of list('activity').slice(149)) del('activity',old.id);
  };
  if(db.isTransaction) write();else transaction(write);
}
const allRows=()=>db.prepare('SELECT r.bucket,r.id,r.value,m.storedAt,r.rowid AS sequence FROM records r LEFT JOIN record_retention m USING(bucket,id) ORDER BY m.storedAt DESC,r.rowid DESC').all()
  .map(row=>({...row,raw:row.value,value:JSON.parse(row.value)}));
function enforceRetention(all=false) {
  if(enforcing) return;
  enforcing=true;
  try {
    const overrides=get('config','retention')?.policies || {};
    const buckets=db.prepare('SELECT DISTINCT bucket FROM records').all().map(row=>row.bucket);
    if(buckets.length>maxBuckets) throw Error('数据类型数量已达存储上限，请先清理');
    for(const bucket of all?buckets:[...dirty]) {
      const entries=db.prepare('SELECT r.id,r.value,m.storedAt,r.rowid AS sequence FROM records r LEFT JOIN record_retention m USING(bucket,id) WHERE r.bucket=? ORDER BY m.storedAt DESC,r.rowid DESC').all(bucket)
        .map(row=>({...row,value:JSON.parse(row.value)}));
      for(const key of pruneIDs(bucket,entries,policyFor(bucket,overrides))) del(bucket,key);
      const count=db.prepare('SELECT COUNT(*) AS n FROM records WHERE bucket=?').get(bucket).n;
      if(count>policyFor(bucket,overrides).maxEntries) throw Error('数据类型 '+bucket+' 已达保留上限；进行中的任务和持久配置不会被自动删除，请手工清理或调整上限');
    }
    let usage=db.prepare('SELECT COUNT(*) AS n,COALESCE(SUM(length(CAST(value AS BLOB))+length(CAST(id AS BLOB))+length(CAST(bucket AS BLOB))),0) AS bytes FROM records').get();
    if(usage.n>totalRecords || usage.bytes>totalRecordBytes) {
      for(const row of allRows().reverse()) {
        if(pinned(row.bucket,row.value)) continue;
        del(row.bucket,row.id);usage.n--;usage.bytes-=Buffer.byteLength(row.raw)+Buffer.byteLength(row.id)+Buffer.byteLength(row.bucket);
        if(usage.n<=totalRecords && usage.bytes<=totalRecordBytes) break;
      }
      if(usage.n>totalRecords || usage.bytes>totalRecordBytes) throw Error('Reviewer 数据已达 64 MiB / 10000 条上限，请在数据管理中清理');
    }
  } finally {enforcing=false;}
}
export function sweepRetention() {return transaction(()=>{
  if(!get('config','activity-compacted-v1')) {
    const data=[...new Map([...list('activity'),...list('prActivity')].map(row=>[row.id,row])).values()];
    const globals=new Set(list('activity').map(row=>row.id)),groups=new Map();
    for(const row of data.filter(row=>transientActivity(row.text || ''))) {
      const key=activityFingerprint(row.text,row.pr)+'|'+Math.floor(Date.parse(row.lastAt || row.at)/(30*60000));
      const rows=groups.get(key) || [];rows.push(row);groups.set(key,rows);
    }
    for(const rows of groups.values()) {
      rows.sort((a,b)=>String(b.lastAt || b.at).localeCompare(String(a.lastAt || a.at)));
      const base=rows[0],entry={...base,fingerprint:activityFingerprint(base.text,base.pr),count:rows.reduce((n,row)=>n+(row.count || 1),0),lastAt:base.lastAt || base.at};
      const global=rows.some(row=>globals.has(row.id));
      for(const row of rows.slice(1)) {del('activity',row.id);del('prActivity',row.id);}
      if(global) put('activity',base.id,entry);
      if(base.pr) put('prActivity',base.id,entry);
    }
    put('config','activity-compacted-v1',{at:time()});
  }
  enforceRetention(true);
});}
export function storageRecords(input={}) {
  const overrides=get('config','retention')?.policies || {};
  const groups=db.prepare('SELECT bucket,COUNT(*) AS count,SUM(length(CAST(value AS BLOB))+length(CAST(id AS BLOB))+length(CAST(bucket AS BLOB))) AS bytes FROM records GROUP BY bucket ORDER BY bucket').all();
  const selected=input.bucket || groups[0]?.bucket;
  const offset=Number(input.offset || 0);
  if(!Number.isSafeInteger(offset) || offset<0) throw Error('页码无效');
  const rows=selected?db.prepare('SELECT r.id,r.value,m.storedAt FROM records r LEFT JOIN record_retention m USING(bucket,id) WHERE r.bucket=? ORDER BY m.storedAt DESC,r.rowid DESC LIMIT 51 OFFSET ?').all(selected,offset):[];
  return {buckets:groups.map(row=>({...row,policy:policyFor(row.bucket,overrides)})),bucket:selected,
    rows:rows.slice(0,50).map(row=>{const value=JSON.parse(row.value) || {};return {id:row.id,bytes:Buffer.byteLength(row.value),at:row.storedAt || valueTime(value),
      label:String(value.title || value.text || value.repo || value.name || row.id).slice(0,180),pinned:pinned(selected,value)};}),next:rows.length>50?offset+50:null};
}

export function saveRetention(input) {
  if (input.collection!==undefined) {
    if (storage!=='mongodb') throw Error('retentionCollectionInvalid');
    const policy=validCollectionPolicy(input);
    const previous=get('config','retention') || {policies:{}};
    return put('config','retention',{...previous,collections:{...previous.collections,[input.collection]:policy}});
  }
  const {bucket,...policy}=validPolicy(input);
  if(policyFor(bucket).manualExpiry && policy.ttlDays) throw Error('配置、暂停标记与去重记录使用条数上限，需手工删除，不能按 TTL 自动遗忘');
  const previous=get('config','retention') || {};
  return transaction(()=>{put('config','retention',{...previous,policies:{...previous.policies,[bucket]:policy}});enforceRetention(true);});
}
export function deleteStorageRecords(input,{busy=[]}={}) {
  if(!Array.isArray(input.ids) || !input.ids.length || input.ids.length>100 || typeof input.bucket!=='string') throw Error('请选择 1–100 条记录');
  const items=[...new Set(input.ids)].map(id=>{const stored=getRow.get(input.bucket,id);return {id,value:stored?JSON.parse(stored.value):null,exists:Boolean(stored)};}).filter(row=>row.exists);
  if(items.some(row=>busy.some(id=>row.id===id || row.value?.pr===id))) throw Error('所选记录对应的任务正在执行，请先等待或取消任务');
  return transaction(()=>{
    for(const row of items) {
      if(/^[\w.-]+\/[\w.-]+#\d+$/.test(row.id)) {
        put('trackingHold',row.id,{id:row.id,paused:true,at:time()});
        for(const bucket of ['own','pr']) {const pr=get(bucket,row.id);if(pr) put(bucket,row.id,{...pr,paused:true});}
      }
      del(input.bucket,row.id);
      if(input.bucket==='activity') del('prActivity',row.id);
      if(input.bucket==='prActivity') del('activity',row.id);
    }
    if(input.bucket==='config') put('config','trackingPaused',{paused:true,at:time()});
    return {deleted:items.length};
  });
}

export const settings=()=>{
  const defaults=adminMode?(adminRuntime?.defaults ?? localConfig.defaults):localConfig.defaults;
  const config={...qualityDefaults,autoReviewMaxLines:500,reviewDiffMaxKiB:reviewDiffBudget.default,authorAutoPushLimit:10,evolutionMode:'publish',evolutionHours:24,selfTroubleshooting:true,...defaults,...get('config','settings')};
  delete config.reviewTrial;
  delete config.pilot;
  if (config.reviewMode==='trial') config.reviewMode='running';
  if (config.preferences.filter==='pilot') config.preferences={...config.preferences,filter:'all'};
  return config;
};
export const trackingPaused = () => get('config','trackingPaused')?.paused===true;
export const prTrackingPaused = id => typeof id==='string' &&
  (get('trackingHold',id)?.paused===true || get('pr',id)?.paused===true || get('own',id)?.paused===true);
if (!adminMode && !get('config', 'settings')) {
  transaction(() => {
    if (!get('config','settings')) {
      put('config','settings',{autoSince:localConfig.defaults.mode==='auto' ? time() : null});
      for (const {category,text,source} of localConfig.profile) record('profile',{category,text,source});
    }
  });
}

// MongoDB owns shared settings after a one-time migration of legacy default-relative rows.
// Host runtime configuration and credentials remain local.
if(!adminMode && mongo && !get('config','settings-snapshot-v1')) transaction(()=>{
  put('config','settings',settings());
  for(const [repo,policy] of Object.entries(localConfig.repositoryPolicies || {})) {
    const key=repo.toLowerCase();put('repositoryPolicy',key,{...policy,...get('repositoryPolicy',key)});
  }
  put('config','settings-snapshot-v1',{at:time()});
});
