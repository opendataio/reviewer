import { createHash } from 'node:crypto';
import { get } from './store.mjs';

export const checkKey=check=>createHash('sha256').update(JSON.stringify([check.name,check.jobName || check.name])).digest('hex').slice(0,24);
const failures=new Set(['FAILURE','FAILED','ERROR','TIMED_OUT','STARTUP_FAILURE','ACTION_REQUIRED']);
const cancellations=new Set(['CANCELLED','CANCELED']);
const checkResult=check=>String(check.conclusion || check.result || check.state || '').toUpperCase();
const actionsJob=/^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/actions\/runs\/\d+\/job\/\d+$/;

export const failedCheck=check=>failures.has(checkResult(check)) ||
  check.required===true && cancellations.has(checkResult(check));

export function currentCheckRuns(checks) {
  const latest=new Map();
  const runs=checks.map(check=>{
    const repo=check.detailsUrl?.match(actionsJob)?.[1];
    const started=Date.parse(check.startedAt);
    if (!repo || !check.workflowName || !check.name || !Number.isFinite(started)) return {check};
    const key=JSON.stringify([repo.toLowerCase(),check.workflowName,check.name]);
    // A new job from the same workflow can replace a cancellation on this head.
    // Keep distinct matrix jobs, and keep cancellations when there is no newer evidence.
    if (started>(latest.get(key) ?? -Infinity)) latest.set(key,started);
    return {check,key,started};
  });
  return runs.filter(({check,key,started})=>!cancellations.has(checkResult(check)) || !key || started===latest.get(key))
    .map(({check})=>check);
}
export function selectedFailures(pr,required,all,{own=false}={}) {
  if (required===null || all===null) return null;
  const policy=get('prCIPolicy',pr.id);
  const watched=policy?.checks || [];
  const ignored=new Set(policy?.ignored || []);
  const collectAll=own && policy?.scope!=='required';
  return [...required,...all.filter(check=>failedCheck(check) && (collectAll || watched.includes(checkKey(check))) &&
    !required.some(item=>check.url && item.url===check.url || checkKey(item)===checkKey(check)))
    .map(check=>({...check,state:check.result,required:false}))]
    .filter(check=>!ignored.has(checkKey(check)) && !all.some(item=>item.url && item.url===check.url && ignored.has(checkKey(item))));
}

export function selectCurrentFailures(snapshot,{head,checks}) {
  if (!snapshot || snapshot.head!==head || !Array.isArray(checks) || !checks.length || checks.length>200 ||
      new Set(checks).size!==checks.length) throw Error('CI 选择已过期，请刷新后重试');
  return checks.map(id=>{
    const check=snapshot.checks.find(item=>item.id===id);
    if (!check || !failedCheck(check)) throw Error('所选 CI 已不再失败，请刷新后重试');
    return check;
  });
}
