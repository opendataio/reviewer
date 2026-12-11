import {randomUUID} from 'node:crypto';
import {renameSync} from 'node:fs';
import {lstat,readdir,rm} from 'node:fs/promises';
import {basename,dirname,join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {checkJobCancellation,execFile} from './job-context.mjs';

const run=promisify(execFile);
const jobName=/^(?:pr-[1-9]\d*|shared-ci-[a-f0-9]{16})-[A-Za-z0-9]{6}$/;
const retiredName=/^retired-[0-9a-f-]{36}$/;
const hour=3600000;

export function checkedAuthorWorkspaceRetention(input={}) {
  if (!input || typeof input!=='object' || Array.isArray(input)) throw Error('Invalid author workspace retention');
  const policy={maxAgeHours:48,maxEntries:24,maxMiB:8192,...input};
  for (const [key,max] of [['maxAgeHours',720],['maxEntries',100],['maxMiB',1048576]]) {
    if (!Number.isSafeInteger(policy[key]) || policy[key]<1 || policy[key]>max)
      throw Error('Invalid author workspace retention '+key);
  }
  return policy;
}

export function retainedAuthorWorkspaces(rows) {
  return rows.flatMap(pr=>{
    const candidate=pr.candidate;
    if (pr.pendingPublish) return [candidate?.directory,pr.workspace,pr.gitWorkspace].filter(Boolean);
    if (!['closed','merged'].includes(pr.phase) && candidate?.head && !candidate.unchanged && candidate.source===pr.head && candidate.base===pr.baseSha)
      return candidate.directory?[candidate.directory]:[];
    return [];
  });
}

async function diskKiB(paths) {
  if (!paths.length) return new Map();
  const {stdout}=await run('du',['-sk',...paths],{timeout:120000,maxBuffer:1024*1024,trackTransport:false});
  const sizes=new Map();
  for (const line of stdout.trimEnd().split('\n')) {
    const tab=line.indexOf('\t');
    const size=Number(line.slice(0,tab));
    if (tab>0 && Number.isSafeInteger(size) && size>=0) sizes.set(line.slice(tab+1),size);
  }
  if (paths.some(path=>!sizes.has(path))) throw Error('authorWorkspaceSizeUnavailable');
  return sizes;
}

export function authorWorkspaceRetention(root,policy,{busy,protectedPaths,clock=Date.now,measure=diskKiB}) {
  const base=resolve(root);
  let blocked=false;
  const pending=()=>new Set(protectedPaths().filter(path=>typeof path==='string').map(path=>resolve(path)));
  const knownDirectory=(path,stat)=>dirname(path)===base && stat?.isDirectory();
  const statIfPresent=path=>lstat(path).catch(error=>{if (error.code!=='ENOENT') throw error;});
  function retire(path) {
    checkJobCancellation();
    if (busy() || pending().has(path)) return null;
    const retired=join(base,'retired-'+randomUUID());
    // This rename is synchronous so no workspace user can start between the recheck and retirement.
    try {renameSync(path,retired);}
    catch (error) {if (error.code==='ENOENT') return null;throw error;}
    return retired;
  }

  async function sweep() {
    const rootStat=await statIfPresent(base);
    if (!rootStat) {blocked=false;return {summary:'authorWorkspacesClean',count:0};}
    if (!rootStat.isDirectory()) throw Error('authorWorkspaceRootInvalid');
    if (busy()) return {status:'skipped',summary:'busy'};
    let count=0, failures=0;
    const remove=async path=>{
      if (!path) return false;
      try {await rm(path,{recursive:true,force:true});count++;return true;}
      catch {failures++;return false;}
    };
    const entries=[];
    for (const item of await readdir(base,{withFileTypes:true})) {
      checkJobCancellation();
      if (!item.isDirectory()) continue;
      const path=join(base,item.name);
      if (!jobName.test(item.name) && !retiredName.test(item.name)) continue;
      const info=await statIfPresent(path);
      if (!knownDirectory(path,info) || info.dev!==rootStat.dev) continue;
      if (retiredName.test(item.name)) {
        if (!await remove(path)) entries.push({path,at:info.mtimeMs,retired:true});
        continue;
      }
      entries.push({path,at:info.mtimeMs});
    }
    entries.sort((a,b)=>b.at-a.at || basename(a.path).localeCompare(basename(b.path)));
    const protectedAtStart=pending();
    let retained=0;
    const keep=[];
    for (const entry of entries) {
      retained++;
      if (!entry.retired && !protectedAtStart.has(entry.path) &&
          (entry.at<=clock()-policy.maxAgeHours*hour || retained>policy.maxEntries)) {
        const retired=retire(entry.path);
        if (retired) {
          if (await remove(retired)) retained--;
          else keep.push(retired);
          continue;
        }
      }
      keep.push(entry.path);
    }
    if (busy()) return {status:'skipped',summary:'busy',count};
    let sizes;
    try {sizes=await measure(keep);}
    catch {
      checkJobCancellation();
      return {status:'failed',summary:'authorWorkspaceSizeUnavailable',count};
    }
    let total=keep.reduce((sum,path)=>sum+sizes.get(path),0);
    for (const path of [...keep].reverse()) {
      if (total<=policy.maxMiB*1024 && retained<=policy.maxEntries) break;
      if (!jobName.test(basename(path))) continue;
      if (await remove(retire(path))) {total-=sizes.get(path);retained--;}
    }
    if (busy()) return {status:'skipped',summary:'busy',count};
    const protectedNow=pending();
    blocked=total>policy.maxMiB*1024 || keep.filter(path=>protectedNow.has(path)).length>=policy.maxEntries;
    return {status:failures?'failed':blocked?'skipped':'done',
      summary:failures?'authorWorkspacesPartial':blocked?'authorWorkspacesProtected':'authorWorkspacesClean',count};
  }

  return {sweep,assertCapacity(){if (blocked) throw Object.assign(Error('authorWorkspacesProtected'),{retryable:true});}};
}
