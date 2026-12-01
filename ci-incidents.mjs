import { awaitingReply, withConversationTurn } from './conversation-turn.mjs';
import { createHash } from 'node:crypto';
import { gh, pull, viewer, conversation } from './github.mjs';
import { checksFor, requiredFailures } from './approval.mjs';
import { repairTrackedCI, reviewRequiredFailures } from './author.mjs';
import { get, list, log, put, settings, time, trackingPaused, prTrackingPaused } from './store.mjs';
import { projectAllowed, projectDays } from './projects.mjs';
import { trackingTrigger } from './review-policy.mjs';
import { repositoryPolicy } from './repository-policy.mjs';

const scans=new Map(),actions=new Set();
const scanAge=6*60000;
const keepAge=30*86400000;
const key=(...parts)=>createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0,24);
const clean=value=>String(value || '').replace(/[^\x20-\x7e]|[<>`@;]/g,'').trim();
const keyFor=pr=>pr.repo.toLowerCase()+'#'+pr.number;
const available=pr=>projectAllowed(pr.repo,'review') || projectAllowed(pr.repo,'author');
const currentOpen=pr=>!prTrackingPaused(pr.id) && !pr.paused && !['closed','merged','old','draftPR','private','ignored'].includes(pr.phase) &&
  Date.parse(pr.remoteUpdated || pr.updated)>=Date.now()-projectDays(pr.repo)*86400000;

export function incidentIdentity(pr,check) {
  const origin=check.conclusion.origin;
  const kind=origin==='transient'?'flaky':check.signature || origin==='pr'?'failure':'unknown';
  const signature=check.signature || (origin==='transient'?check.conclusion.reason:'');
  return {kind,signature,id:key(pr.repo.toLowerCase(),check.name,check.test || check.step || '',signature || check.url || pr.id)};
}

export function ciReminderText(check) {
  const name=clean(check.name).slice(0,90);
  const cause=check.conclusion;
  const path=clean(cause.changedFile).match(/^[A-Za-z0-9_./-]{1,100}$/)?.[0];
  const requirement=check.required===false?'CI':'required CI';
  const lead=name?`The ${requirement} check ${name} failed.`:`A ${requirement} check failed.`;
  const missing=check.missingModule?.match(/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/)?.[0];
  const detail=missing?` The test run could not import \`${missing}\`.`:'';
  const job=check.required===false && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/actions\/runs\/\d+\/job\/\d+$/.test(check.url)
    ? ` [CI log](${check.url})`:'';

  const hint=cause.action==='retried'?'It looks transient, so I requested a rerun.':
    cause.origin==='transient'?'The log points to a runner or network error.':
    cause.origin==='base'?'The target branch hit the same error, so this may be unrelated.':
    cause.origin==='shared'?'Other PRs hit the same error, so this may be unrelated.':
    cause.origin==='pr'?path?`It looks related to this PR. Could you check the change in ${path}?`:
      'It may be related to this PR. Could you check the failing step?':
      /L2 performance verification FAILED/i.test(check.signature || '')?
        'The L2 performance check failed. I could not confirm whether it is related to this PR.':
      missing?'Could you check the dependency used by this job? I could not confirm whether the failure is related to this PR.':
      check.signature?'The failing step is in the build log. I could not confirm whether it is related to this PR.':
        'Could you take a look? I could not confirm the cause yet.';
  return lead+detail+' '+hint+job;
}

export function watchedFailures(checks, names, required) {
  return (checks || []).filter(check=>names.includes(check.name) && check.url &&
    ['FAILURE','TIMED_OUT','STARTUP_FAILURE'].includes(check.result) &&
    !required.some(item=>item.url===check.url))
    .map(check=>({name:check.name,jobName:check.jobName,state:check.result,url:check.url,required:false}));
}

async function reminderChecks(pr) {
  const required=await requiredFailures(pr);
  const names=repositoryPolicy(pr.repo)?.ciTriage?.remindChecks;
  if (!Array.isArray(names) || !names.length) return required;
  const all=await checksFor(pr);
  if (!all) return required;
  return [...(required || []),...watchedFailures(all,names,required || [])];
}

async function context(target,checks) {
  const {repo,number}=target;
  const first=await pull(repo,number);
  if (!available(target) || first.state!=='open' || first.draft || first.head.sha!==target.head ||
      (first.base.repo.private && !settings().private)) return null;
  const currentChecks=checks ?? await reminderChecks(target);
  if (!currentChecks) throw Error('无法读取必需 CI 状态');
  const [base,files]=currentChecks.length?await Promise.all([
    gh(`repos/${repo}/git/ref/heads/${encodeURIComponent(first.base.ref)}`),
    gh(`repos/${repo}/pulls/${number}/files?per_page=100`,undefined,true).then(pages=>pages.flat()),
  ]):[null,[]];
  const pr={...target,id:keyFor(target),author:first.user.login,baseRef:first.base.ref,baseSha:base?.object?.sha,
    private:first.base.repo.private,files:files.map(file=>file.filename)};
  return {pr,checks:currentChecks,files};
}

function notifyAllowed(pr) {
  const config=settings();
  const tracked=get('pr',pr.id);
  return !trackingPaused() && !prTrackingPaused(pr.id) && config.scan && config.reviewMode==='running' && config.mode==='auto' &&
    trackingTrigger(tracked) && currentOpen(tracked) && tracked.head===pr.head && projectAllowed(pr.repo,'review') &&
    !config.ignore.some(login=>login.toLowerCase()===pr.author.toLowerCase());
}

const notifyFailure = (pr,check) => withConversationTurn(pr.id,()=>notifyFailureTurn(pr,check));
async function notifyFailureTurn(pr,check) {
  if (!notifyAllowed(pr)) return;
  const id=key(pr.id,pr.head,check.name,check.url);
  if (get('ciReminderReceipt',id)?.url) return;
  const draft=get('draft',pr.id);
  if (draft?.head===pr.head && draft.state==='sent' && draft.failedRequired?.some(item=>item.url===check.url && item.name===check.name)) return;
  const marker='<!-- local-reviewer-ci:'+id+' -->';
  const endpoint=`repos/${pr.repo}/issues/${pr.number}/comments`;
  const [current,live,account,comments]=await Promise.all([
    pull(pr.repo,pr.number),reminderChecks(pr),viewer(),gh(endpoint+'?per_page=100',undefined,true),
  ]);
  if (!notifyAllowed(pr) || current.state!=='open' || current.draft || current.head.sha!==pr.head ||
      (current.base.repo.private && !settings().private) || !live?.some(item=>item.url===check.url && item.name===check.name) ||
      account.login.toLowerCase()===current.user.login.toLowerCase()) return;
  const existing=comments.flat().find(comment=>comment.user?.login?.toLowerCase()===account.login.toLowerCase() && comment.body?.includes(marker));
  if (!existing && awaitingReply(await conversation(pr.repo,pr.number),account.login)) return;
  const sent=existing || await gh(endpoint,{body:ciReminderText(check)+'\n\n'+marker});
  if (sent?.html_url) put('ciReminderReceipt',id,{url:sent.html_url,at:time()});
}

export async function scanRequiredCI(target,{notify=true,force=false}={}) {
  const id=keyFor(target);
  if (scans.has(id)) return scans.get(id);
  const task=(async()=>{
    const previous=get('ciScan',id);
    put('ciScan',id,{...previous,attempted:time()});
    const result=await context(target);
    if (!result) return [];
    const {pr,checks,files}=result;
    const fingerprint=key(pr.head,pr.baseSha,checks);
    const cached=!force && previous?.fingerprint===fingerprint && Date.now()-Date.parse(previous.checked)<30*60000;
    const findings=cached?previous.findings:[...await reviewRequiredFailures(pr,checks.filter(check=>check.required!==false),files,
      ()=>Boolean(notify && notifyAllowed(pr))),
      ...await reviewRequiredFailures(pr,checks.filter(check=>check.required===false),files,()=>false)];
    const current=await pull(pr.repo,pr.number);
    if (trackingPaused() || prTrackingPaused(pr.id) || current.head.sha!==pr.head || current.state!=='open' || current.draft) return [];
    const observedAt=time();
    put('ciScan',id,{attempted:observedAt,checked:cached?previous.checked:observedAt,fingerprint,findings,rollup:target.ciRollup,head:pr.head});
    const active=new Set();
    for (const check of findings) {
      const group=incidentIdentity(pr,check);
      const occurrence=key(group.id,pr.id,pr.head);
      active.add(occurrence);
      put('ciOccurrence',occurrence,{...group,id:occurrence,group:group.id,repo:pr.repo,number:pr.number,head:pr.head,
        baseRef:pr.baseRef,baseSha:pr.baseSha,private:pr.private,pr:pr.id,check,active:true,at:observedAt});
    }
    for (const old of list('ciOccurrence').filter(row=>row.pr===id && row.active && !active.has(row.id)))
      put('ciOccurrence',old.id,{...old,active:false});
    if (notify && findings.length) {
      const required=findings.filter(item=>item.required!==false);
      const selected=required.find(item=>item.conclusion.origin==='pr') || required[0];
      if (selected) await notifyFailure(pr,selected);
      for (const check of findings.filter(item=>item.required===false)) await notifyFailure(pr,check);
    }
    return findings;
  })();
  scans.set(id,task);
  try {return await task;} finally {scans.delete(id);}
}

export async function nextRequiredCIScan(busy=[]) {
  if (trackingPaused() || !settings().scan || scans.size) return;
  const candidates=[...new Map([...list('own').filter(pr=>settings().authorEnabled && projectAllowed(pr.repo,'author')),
    ...list('pr').filter(pr=>trackingTrigger(pr) && projectAllowed(pr.repo,'review'))].map(pr=>[pr.id,pr])).values()]
    .filter(pr=>pr.head && currentOpen(pr) && !busy.includes(pr.id))
    .map(pr=>{
      const previous=get('ciScan',pr.id);
      const hot=['ERROR','FAILURE'].includes(pr.ciRollup) && (previous?.rollup!==pr.ciRollup || previous?.head!==pr.head);
      return {pr,at:Date.parse(previous?.attempted) || 0,hot};
    })
    .filter(item=>Date.now()-item.at>=(item.hot?45000:scanAge))
    .sort((a,b)=>Number(b.hot)-Number(a.hot) || a.at-b.at);
  if (candidates.length) await scanRequiredCI(candidates[0].pr);
}

export function jiraConfigFor(repo) {
  const jira=get('ciJiraConfig',repo.toLowerCase()) || repositoryPolicy(repo)?.ciTriage?.jira;
  if (!jira || !/^https:\/\/[\w-]+\.atlassian\.net$/i.test(jira.url) || !/^[A-Z][A-Z0-9_]{1,30}$/.test(jira.project) ||
      typeof jira.issueType!=='string' || !jira.issueType.trim() || jira.issueType.length>60) return null;
  return jira;
}

export function saveCIJira({repo,url,project,issueType}) {
  if (typeof repo!=='string' || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !available({repo}) ||
      !/^https:\/\/[\w-]+\.atlassian\.net$/i.test(url) || !/^[A-Z][A-Z0-9_]{1,30}$/.test(project) ||
      typeof issueType!=='string' || !issueType.trim() || issueType.length>60) throw Error('请输入有效的 Jira 站点、项目和工单类型');
  put('ciJiraConfig',repo.toLowerCase(),{url,project,issueType:issueType.trim()});
}

export function pendingCIJira(now=Date.now()) {
  return list('reviewerJiraTask').find(job=>available(job) && (!job.private || settings().private) &&
    (job.status==='pending' || (job.status==='running' && now-Date.parse(job.startedAt)>25*60000))) || null;
}

export function updateCIJira({id,status,url,error}) {
  const job=get('reviewerJiraTask',id);
  if (!job || job.status==='published') return;
  if (status==='running' && pendingCIJira()?.id===id) {
    put('reviewerJiraTask',id,{...job,status,startedAt:time()});
    return;
  }
  if (job.status!=='running') throw Error('Jira 任务未在处理中');
  if (status==='blocked') {
    put('reviewerJiraTask',id,{...job,status,error:String(error || '').slice(0,280)});
    put('ciTriageReceipt',id,{error:String(error || '').slice(0,280)});
    return;
  }
  const link=typeof url==='string'?URL.parse(url):null;
  const issueKey=link?.pathname.match(/^\/browse\/([A-Z][A-Z0-9_]*-\d+)$/)?.[1];
  if (status!=='published' || link?.origin!==job.site || !issueKey?.startsWith(job.project+'-'))
    throw Error('Jira 发布回执无效');
  put('reviewerJiraTask',id,{...job,status,url,at:time()});
  put('ciTriageReceipt',id,{url,at:time()});
}

export function ciIncidentSnapshot() {
  const latestPRs=new Map([...list('own'),...list('pr')].map(pr=>[pr.id,pr]));
  const rows=list('ciOccurrence').filter(row=>available(row) && (!row.private || settings().private) &&
    Date.parse(row.at)>Date.now()-keepAge).map(row=>{
    const pr=latestPRs.get(row.pr);
    return {...row,active:row.active && (!pr || (pr.head===row.head && !['closed','merged'].includes(pr.phase)))};
  });
  const groups=Map.groupBy(rows,row=>row.group);
  return [...groups].map(([id,rows])=>{
    const latest=rows.slice().sort((a,b)=>b.at.localeCompare(a.at))[0];
    const sharedFix=rows.find(row=>row.check.required!==false && row.active && row.check.conclusion.onCurrentBase && row.check.test && !row.private);
    return {id,repo:latest.repo,kind:latest.kind,signature:latest.signature,name:latest.check.name,at:latest.at,rows,
      issue:get('ciTriageReceipt',id+':issue'),jira:get('ciTriageReceipt',id+':jira'),fix:get('ciTriageReceipt',id+':fix'),
      canIssue:rows.every(row=>!row.private),canJira:Boolean(jiraConfigFor(latest.repo)),jiraConfig:jiraConfigFor(latest.repo),
      canFix:Boolean(sharedFix && repositoryPolicy(latest.repo)?.ciTriage?.fixHeadRepo)};
  }).sort((a,b)=>b.at.localeCompare(a.at));
}

function ticket(group) {
  const summary='CI: '+(clean(group.name) || 'Required check failure')+' ['+group.id.slice(0,8)+']';
  const prRows=[...new Map(group.rows.map(row=>[row.pr,row])).values()];
  const tests=[...new Set(group.rows.map(row=>clean(row.check.test || row.check.step).slice(0,150)).filter(Boolean))];
  // Public issues get links and scope, never private logs or raw CI output.
  const lines=[`${group.rows.some(row=>row.check.required!==false)?'Required check':'CI check'}: ${clean(group.name)}`,`Classification: ${group.kind}`,...tests.map(test=>'Failing step: '+test),'','Affected pull requests:',
    ...prRows.flatMap(row=>[`https://github.com/${row.repo}/pull/${row.number}`,
      /^https:\/\/(?:github\.com|buildkite\.com)\//i.test(row.check.url || '')?row.check.url:'']).filter(Boolean)];
  return {summary:summary.slice(0,150),lines};
}

export async function actOnCIIncident(id,kind) {
  const group=ciIncidentSnapshot().find(item=>item.id===id);
  if (!group || !['issue','jira','fix'].includes(kind)) throw Error('CI 记录已变化，请刷新');
  const receipt=id+':'+kind;
  if (actions.has(receipt)) throw Error('正在创建 CI 修复任务');
  if (get('ciTriageReceipt',receipt)?.url) return;
  if (get('ciTriageReceipt',receipt)?.pending) throw Error('上次创建结果待核对');
  actions.add(receipt);
  try {
    let url;
    const {summary,lines}=ticket(group);
    if (kind==='issue' && group.canIssue) {
      put('ciTriageReceipt',receipt,{pending:true});
      try { url=(await gh(`repos/${group.repo}/issues`,{title:summary,body:lines.join('\n')}))?.html_url; }
      catch (error) {
        if (/^GitHub (?:400|401|403|404|422)$|GitHub 暂时限制请求频率|GitHub REST 配额/.test(error.message))
          put('ciTriageReceipt',receipt,{pending:false});
        throw error;
      }
    } else if (kind==='jira' && group.canJira) {
      const jira=jiraConfigFor(group.repo);
      put('reviewerJiraTask',receipt,{id:receipt,repo:group.repo,private:group.rows.some(row=>row.private),site:jira.url,
        project:jira.project,issueType:jira.issueType,summary,description:lines.join('\n'),status:'pending',at:time()});
      put('ciTriageReceipt',receipt,{pending:true});
      return;
    } else if (kind==='fix' && group.canFix) {
      const row=group.rows.find(row=>row.check.required!==false && row.active && row.check.conclusion.onCurrentBase && row.check.test && !row.private);
      const current=await context(row);
      if (!current?.checks.some(check=>check.url===row.check.url && check.name===row.check.name))
        throw Error('PR 状态已变化，请先同步');
      url=await repairTrackedCI(current.pr,row.check,row.signature,()=>available(row));
    } else throw Error('请先配置此 CI 操作的目标或凭证');
    if (!url) throw Error('CI 修复任务的创建结果待核对');
    put('ciTriageReceipt',receipt,{url,at:time()});
    log('已创建 CI 修复任务',group.rows[0].pr);
  } finally {actions.delete(receipt);}
}
