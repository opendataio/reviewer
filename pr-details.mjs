import { get,list,put,log,settings,time,trackingPaused,prTrackingPaused } from './store.mjs';
import { pull } from './github.mjs';
import { checksFor,requiredCheckState } from './approval.mjs';
import { checkKey,failedCheck,selectCurrentFailures } from './pr-ci-policy.mjs';
import { projectAllowed } from './projects.mjs';
import {ownCIIncidentActions} from './ci-incidents.mjs';
import { runPrivateReview } from './self-review.mjs';

export function prIdentity(value) {
  if (typeof value!=='string' || !/^[\w.-]+\/[\w.-]+#[1-9]\d*$/.test(value)) throw Error('PR 编号无效');
  const id=value.toLowerCase(),[repo,number]=id.split('#');
  return {id,repo,number:Number(number)};
}
export function knownPR(value) {
  const identity=prIdentity(value),id=identity.id;
  const tracked=get('own',id) || get('pr',id);
  const row=tracked ||
    ['reviewDayBoard','assignedPRs'].flatMap(bucket=>get(bucket,'current')?.rows || []).find(item=>item.id.toLowerCase()===id) ||
    get('approval',id) || get('reviewHistory',id) || list('ciOccurrence').find(item=>item.pr===id);
  if (!row) throw Error('找不到这个 PR，请先同步');
  return {...row,...identity,head:tracked?.head || get('prChecks',id)?.head || row.head,updated:row.updated || row.remoteUpdated || row.checked || row.reviewedAt || row.at};
}
export function prDetails(input) {
  const pr=knownPR(input.id),offset=Number(input.offset || 0);
  if (!Number.isSafeInteger(offset) || offset<0) throw Error('历史页码无效');
  const activity=[...new Map([...list('activity'),...list('prActivity')]
    .filter(item=>item.pr?.toLowerCase()===pr.id).map(item=>[item.id,item])).values()]
    .sort((a,b)=>b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  const ci=get('prChecks',pr.id),review=get('selfReview',pr.id),policy=get('prCIPolicy',pr.id);
  const own=Boolean(get('own',pr.id));
  return {id:pr.id,head:pr.head,activity:activity.slice(offset,offset+50),next:offset+50<activity.length?offset+50:null,
    ci:ci || null,own,scope:policy?.scope || 'all',ignored:policy?.ignored || [],incidentActions:own?ownCIIncidentActions(pr,ci):{},
    watch:policy?.checks || [],watchNames:policy?.names || {},review:review?.head===pr.head?review:null};
}
export async function refreshPRChecks(value) {
  const target=knownPR(value),remote=await pull(target.repo,target.number);
  if (remote.base.repo.private && !settings().private) throw Error('尚未允许访问私有 PR');
  if (!projectAllowed(target.repo,'review') && !projectAllowed(target.repo,'author')) throw Error('此项目未启用');
  const pr={...target,head:remote.head.sha};
  const [all,required]=await Promise.all([checksFor(pr),requiredCheckState(pr)]);
  if (!all || !required) throw Error('CI 状态暂时无法完整读取，请稍后重试');
  if ((await pull(pr.repo,pr.number)).head.sha!==pr.head) throw Error('PR 提交已更新，请刷新');
  const checks=all.map(check=>({...check,id:checkKey(check),required:required.checks.some(item=>
    item.link && item.link===check.url || item.name===check.jobName && (!item.workflow || !check.name.includes(' / ') || check.name===item.workflow+' / '+item.name))}));
  // Required statuses may be present only in `gh pr checks`.
  for (const item of required.checks) if (!checks.some(check=>check.url && check.url===item.link || check.required && check.jobName===item.name)) {
    const check={name:[item.workflow,item.name].filter(Boolean).join(' / '),jobName:item.name,result:item.state,url:item.link,required:true};
    checks.push({...check,id:checkKey(check)});
  }
  const snapshot={id:pr.id,head:pr.head,at:time(),checks};
  put('prChecks',pr.id,snapshot);
  return snapshot;
}
export async function savePRWatch(input) {
  const snapshot=await refreshPRChecks(input.id);
  const previous=get('prCIPolicy',snapshot.id);
  if (input.head!==snapshot.head || !Array.isArray(input.checks) || input.checks.length>200 ||
      input.checks.some(id=>!snapshot.checks.some(check=>check.id===id && !check.required) && !(previous?.checks.includes(id) && !snapshot.checks.some(check=>check.id===id))))
    throw Error('CI 选择已过期，请刷新后重试');
  const own=get('own',snapshot.id);
  if (input.scope!==undefined && (!own || !['all','required'].includes(input.scope))) throw Error('CI 选择已过期，请刷新后重试');
  const ignored=input.restore===undefined?previous?.ignored:(previous?.ignored || []).filter(id=>id!==input.restore);
  if (input.restore!==undefined && (!own || !previous?.ignored?.includes(input.restore))) throw Error('CI 选择已过期，请刷新后重试');
  put('prCIPolicy',snapshot.id,{...previous,id:snapshot.id,scope:input.scope ?? previous?.scope,ignored,checks:[...new Set(input.checks)],names:{...previous?.names,...Object.fromEntries(snapshot.checks.filter(check=>!check.required).map(check=>[check.id,check.name]))},at:time()});
  // Re-enter the normal scheduler with the new CI scope.
  if (own) put('own',own.id,{...own,checked:'',attempt:null,nextAttempt:0});
  const scan=get('ciScan',snapshot.id);
  if (scan) put('ciScan',snapshot.id,{...scan,attempted:'',fingerprint:null});
  log('已更新此 PR 的自动跟进 CI 范围',snapshot.id);
  return prDetails({id:snapshot.id});
}
export async function repairSelection(input) {
  const observed=get('prChecks',prIdentity(input.id).id);
  const snapshot=await refreshPRChecks(input.id);
  const checks=selectCurrentFailures(snapshot,input);
  for (const check of checks) if (!observed?.checks.some(item=>item.id===check.id && item.url===check.url && failedCheck(item))) throw Error('CI 运行已变化，请刷新后重试');
  const pr=knownPR(input.id);
  if (pr.head!==snapshot.head) throw Error('PR 提交已更新，请先同步');
  if (trackingPaused() || prTrackingPaused(pr.id) || pr.paused) throw Error('PR 已暂停');
  return {pr,checks:checks.map(check=>({...check,state:check.result}))};
}
export async function reviewOwnPR(value) {
  const pr=knownPR(value);
  const authorized=()=>Boolean(get('own',pr.id)?.head===pr.head && !get('own',pr.id)?.paused &&
    !trackingPaused() && !prTrackingPaused(pr.id) && projectAllowed(pr.repo,'author'));
  if (!authorized()) throw Error('自己的 PR 已暂停或未启用');
  await runPrivateReview(pr,authorized);
  return prDetails({id:pr.id});
}
