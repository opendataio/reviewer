export const day=86400000;
export const recordBytes=512*1024;
export const totalRecordBytes=64*1024*1024;
export const totalRecords=10000;
export const maxBuckets=96;
const durable=new Set(['config','profile','identity','humanComment','repositoryPolicy','prCIPolicy','ciJiraConfig','trackingHold']);
const barriers=new Set(['event','ownDone','ownCIRetry','ciTriageReceipt','ownCIFix','reviewMaintenance','reviewDayConflict','reviewDayCI','ciReminderReceipt']);
const core=new Set(['pr','own','draft']);
export const terminal=new Set(['closed','merged','old','ignored','filtered','private','disabled','discarded','sent','approved','quiet','resolved','done','failed','cancelled','interrupted']);
export function policyFor(bucket,overrides={}) {
  const base=bucket==='activity'?{maxEntries:150,ttlDays:14}:
    bucket==='prActivity'?{maxEntries:3000,ttlDays:30,perPR:100}:
    bucket==='codexChat'?{maxEntries:20,ttlDays:30}:
    bucket==='reviewDayReport'?{maxEntries:20,ttlDays:30}:
    ['evolution','troubleshooting','evolutionFeedback'].includes(bucket)?{maxEntries:60,ttlDays:90}:
    bucket==='evolutionPlan'?{maxEntries:90,ttlDays:90}:
    durable.has(bucket)?{maxEntries:bucket==='config'?64:bucket==='trackingHold'?1000:200,ttlDays:0}:
    barriers.has(bucket)?{maxEntries:2000,ttlDays:0}:
    core.has(bucket)?{maxEntries:1000,ttlDays:90}:
    {maxEntries:500,ttlDays:30};
  return {...base,...overrides[bucket],manualExpiry:durable.has(bucket) || barriers.has(bucket),protected:durable.has(bucket) || barriers.has(bucket) || core.has(bucket)};
}
const collectionDefaults={
  admin_commands:{maxEntries:100,ttlDays:7},
  ai_tasks:{maxEntries:20,ttlDays:30},
  instances:{maxEntries:100,ttlDays:2},
};
export function collectionPolicy(collection,overrides={}) {
  if (!Object.hasOwn(collectionDefaults,collection)) return null;
  return {...collectionDefaults[collection],...overrides[collection]};
}
export function validCollectionPolicy({collection,maxEntries,ttlDays}) {
  if (!collectionPolicy(collection) || !Number.isInteger(maxEntries) || maxEntries<1 || maxEntries>collectionDefaults[collection].maxEntries ||
      !Number.isInteger(ttlDays) || ttlDays<0 || ttlDays>365) throw Error('retentionCollectionInvalid');
  return {maxEntries,ttlDays};
}
export function validPolicy(input) {
  if (!input || typeof input.bucket!=='string' || !/^[a-zA-Z][\w-]{0,79}$/.test(input.bucket) ||
    !Number.isInteger(input.maxEntries) || input.maxEntries<1 || input.maxEntries>10000 ||
    !Number.isInteger(input.ttlDays) || input.ttlDays<0 || input.ttlDays>365) throw Error('保留上限须为 1–10000 条，TTL 须为 0–365 天');
  return {bucket:input.bucket,maxEntries:input.maxEntries,ttlDays:input.ttlDays};
}
export function valueTime(value) {
  const dates=['at','updated','updated_at','remoteUpdated','checked','reviewedAt','seenAt','profileAt','createdAt','finishedAt','sentAt']
    .map(key=>Date.parse(value?.[key])).filter(Number.isFinite);
  return dates.length?Math.max(...dates):null;
}
export function pinned(bucket,value) {
  if (durable.has(bucket) || barriers.has(bucket)) return true;
  value=value || {};
  if (core.has(bucket)) return !terminal.has(value.phase || value.state) || Boolean(value.candidate || value.pendingPublish || value.fullPending || ['sending','uncertain'].includes(value.state));
  return value?.pending===true || ['pending','running','working','sending','uncertain','publishUnconfirmed','retryUnconfirmed'].includes(value?.status || value?.state || value?.action || value?.phase);
}
export function pruneIDs(bucket,rows,policy,now=Date.now()) {
  const remove=new Set(),perPR=new Map();
  for(const row of rows) {
    const date=row.storedAt || null,keep=pinned(bucket,row.value);
    const count=row.value?.pr?(perPR.get(row.value.pr) || 0)+1:0;
    if(row.value?.pr) perPR.set(row.value.pr,count);
    if(!keep && (policy.ttlDays && date!==null && date<now-policy.ttlDays*day || policy.perPR && count>policy.perPR)) remove.add(row.id);
  }
  let excess=rows.length-remove.size-policy.maxEntries;
  for(const row of [...rows].reverse()) if(excess>0 && !remove.has(row.id) && !pinned(bucket,row.value)) {remove.add(row.id);excess--;}
  return [...remove];
}
export function transientActivity(text) {
  return /(?:无法建立 GitHub 连接|GitHub.*(?:请求失败|暂时限制|配额|超时|连接|DNS|身份验证失败|拒绝访问|CLI|rate limit|timed? out|HTTP [45]\d\d|\b[45]\d\d\b))|数据.*(?:已达|上限)|MongoDB.*(?:超时|失败|预算)|\b(?:ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed)\b/i.test(text);
}
export const activityFingerprint=(text,pr)=>String(pr || '')+'|'+text.replace(/https?:\/\/\S+/g,'[url]').replace(/\b\d{3,}\b/g,'#');
