import { createHash } from 'node:crypto';
import { get } from './store.mjs';

export const checkKey=check=>createHash('sha256').update(JSON.stringify([check.name,check.jobName || check.name])).digest('hex').slice(0,24);
export const failedCheck=check=>['FAILURE','FAILED','ERROR','TIMED_OUT','STARTUP_FAILURE','CANCELLED','CANCELED','ACTION_REQUIRED'].includes(String(check.result || check.state).toUpperCase());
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
