import { currentRollup, requiredReviewDayCI } from './pr-status.mjs';
export { requiredReviewDayCI } from './pr-status.mjs';
import { createHash } from 'node:crypto';
import { gh, parsePR, pull, pullReviews, viewer } from './github.mjs';
import { ciPlan, fullLabelFor } from './author-policy.mjs';
import { changedLines, outsideReviewScope, reviewScopeLines } from './review-policy.mjs';
import { enqueueManual, nextReview } from './review.mjs';
import { reviewMarkers,reviewOrigin } from './review-origin.mjs';
import { projectAllowed, projectDays, validRepo } from './projects.mjs';
import { get, list, put, log, settings, time, trackingPaused, prTrackingPaused } from './store.mjs';
import { repositoryPolicy } from './repository-policy.mjs';
import { localConfig, reviewDayPolicy, runtime } from './local-config.mjs';
import { reviewDayReports, reviewDayWindow } from './review-day-window.mjs';
import {withoutJobCancellation,checkJobCancellation,jobSignal,requestSiblingJob} from './job-context.mjs';

const {days,lineLimit}=reviewDayPolicy;
const windowMs = days * 86400000;
const reviewerWindowMs = 7 * 86400000;
const boardBucket = 'reviewDayBoard';
const inFlight = new Set();
const status = { running: false, discovering:false, error: '' };
const assignedStatus = { running:false,error:'' };
const key = (repo, number) => repo.toLowerCase() + '#' + number;
const eligibleProject = repo => projectAllowed(repo,'review');
const reviewerActivityAt = reviewer => reviewer.lastCommentAt > reviewer.lastReviewAt ? reviewer.lastCommentAt : reviewer.lastReviewAt;
export const bindingApproval = review => review?.state==='APPROVED' && review.authorCanPushToRepository===true;
export const hasBindingApproval = row => row.state==='OPEN' && (row.latestOpinionatedReviews?.nodes || []).some(review=>
  bindingApproval(review) && (row.reviewDecision==='APPROVED' || review.commit?.oid===row.headRefOid));

export function mergeReady({draft,approved,merge,mergeState,ci,fullMissing,decision,authorFollowup}) {
  if (draft || !approved || merge!=='clear' || fullMissing || decision==='CHANGES_REQUESTED' || authorFollowup) return false;
  return mergeState==='CLEAN' && !['failed','pending'].includes(ci) ||
    mergeState==='UNSTABLE' && ['passed','none'].includes(ci);
}

export function autoMergeAdvice({state,draft,enabled,canEnable,approved,merge,mergeState,ci,fullMissing,decision,authorFollowup}) {
  if (state!=='OPEN') return '';
  if (enabled) return 'enabled';
  if (!draft && canEnable===true && approved && decision==='APPROVED' && merge==='clear' &&
      ['BLOCKED','UNSTABLE'].includes(mergeState) && ci==='pending' && !fullMissing && !authorFollowup)
    return 'suggested';
  return '';
}

export function authorFollowup(row, login) {
  const reviewer=login?.toLowerCase();
  const author=row.author?.login?.toLowerCase();
  if (row.state!=='OPEN' || row.isDraft || !row.headRefOid || !reviewer || !author || reviewer===author) return null;
  const lastApproval=(row.reviews?.nodes || []).findLast(review=>review?.state==='APPROVED' &&
    review.author?.login?.toLowerCase()===reviewer)?.submittedAt || '';
  let pending=null;
  for (const thread of row.reviewThreads?.nodes || []) {
    if (!thread || thread.isResolved || thread.isOutdated) continue;
    const comments=(thread.comments?.nodes || []).filter(Boolean);
    const index=comments.findLastIndex(comment=>comment.author?.login?.toLowerCase()===reviewer);
    const feedback=comments[index];
    if (!feedback?.url || !feedback.createdAt || feedback.createdAt<=lastApproval ||
        feedback.pullRequestReview?.commit?.oid!==row.headRefOid) continue;
    const authorReplied=comments.slice(index+1).some(comment=>comment.author?.login?.toLowerCase()===author);
    if (!authorReplied && (!pending || feedback.createdAt>pending.at)) pending={at:feedback.createdAt,url:feedback.url};
  }
  return pending;
}


function localReviewTime(id) {
  const draft=get('draft',id);
  return !draft?.reviewSession?.incomplete && ['sent','approved','quiet','resolved'].includes(draft?.state)?draft.sentAt || draft.at:undefined;
}

export function recentReviewers(row,now) {
  const author=row.author?.login?.toLowerCase();
  const reviewers=new Map();
  const recordComment=(reviewer,comment)=>{
    if (comment.createdAt && (!reviewer.lastCommentAt || comment.createdAt>reviewer.lastCommentAt)) {
      reviewer.lastCommentAt=comment.createdAt;
      reviewer.commentUrl=comment.url;
    }
  };
  for (const review of row.reviews?.nodes || []) {
    const id=review?.author?.login?.toLowerCase();
    if (!id || id===author || id.endsWith('[bot]') || review.author.__typename==='Bot' || !review.submittedAt) continue;
    const reviewer=reviewers.get(id) || {login:review.author.login,lastReviewAt:'',lastCommentAt:''};
    if (review.submittedAt>reviewer.lastReviewAt) {
      reviewer.lastReviewAt=review.submittedAt;
      reviewer.reviewUrl=review.url;
    }
    if (review.body?.trim()) recordComment(reviewer,{createdAt:review.submittedAt,url:review.url});
    for (const comment of review.comments?.nodes || []) {
      if (comment?.author?.login?.toLowerCase()===id) recordComment(reviewer,comment);
    }
    reviewers.set(id,reviewer);
  }
  for (const comment of row.comments?.nodes || []) {
    const reviewer=reviewers.get(comment?.author?.login?.toLowerCase());
    if (reviewer) recordComment(reviewer,comment);
  }
  return [...reviewers.values()].filter(reviewer=>Date.parse(reviewerActivityAt(reviewer))>=now-reviewerWindowMs)
    .sort((a,b)=>reviewerActivityAt(b).localeCompare(reviewerActivityAt(a)) || a.login.localeCompare(b.login));
}

function projectList() {
  const config=settings();
  const projects=config.repos.includes('*')?
    [...config.repos.filter(repo=>repo!=='*'),...Object.values(config.projects).map(project=>project.repo)] : config.repos;
  return [...new Map(projects.filter(repo=>validRepo.test(repo) && eligibleProject(repo)).map(repo=>[repo.toLowerCase(),repo])).values()];
}

export function reviewDaySnapshot() {
  const now=Date.now();
  const projects=projectList();
  const board=get(boardBucket,'current');
  const slack=reviewDaySlackConfig();
  const limit=settings().autoReviewMaxLines;
  const rows=(board?.rows || []).filter(row=>!row.draft && visibleSource(row,slack) && projects.some(repo=>repo.toLowerCase()===row.repo.toLowerCase()) &&
    (!row.private || settings().private))
    .map(row=>{
      const slackSource=inSlackWindow(row.slackSource,slack)?row.slackSource:undefined;
      const tracked=slackSource && get('pr',row.id);
      const automaticReviewScope=tracked && !tracked.paused && tracked.head===row.head && row.state==='OPEN' &&
        outsideReviewScope(tracked,limit)?{changedLines:tracked.changedLines,countedLines:reviewScopeLines(tracked),limit}:undefined;
      return {...row,small:recentSmall(row.created,row.changedLines,now),
        slackSource,automaticReviewScope,
        localReviewAt:localReviewTime(row.id),
        reviewers:(row.reviewers || []).filter(reviewer=>Date.parse(reviewerActivityAt(reviewer))>=now-reviewerWindowMs),
        reminder:get('reviewDayConflict',reminderKey(row))?.url || '',
        ciReminder:get('reviewDayCI',reminderKey(row))?.url || '',
        canAnalyzeCI:Boolean(repositoryPolicy(row.repo)?.skip?.label && (row.state==='OPEN' || (!row.state && !row.stale))),
        validation:reviewDayValidation(row),
        removed:Boolean(get('reviewDayRemoved',row.id))};
    });
  return {rows,days,lineLimit,configured:projects.length>0,lastSync:board?.at || '',lastDiscovery:board?.discovery || '',
    slack,window:reviewDayWindow(now),reports:reviewDayReports(),
    slackWorkspaces:(localConfig.slackAccounts || []).map(({workspace,name})=>({workspace,name})),...status};
}

function recentSmall(created,size,now) {
  return Number.isSafeInteger(size) && size<=lineLimit && Date.parse(created)>=now-windowMs;
}

async function targets(repo, cutoff, window) {
  const terms=['created:>='+cutoff,'review:approved'].map(qualifier=>
    `is:pr is:open draft:false repo:${repo} ${qualifier}`);
  // Open searches cannot discover PRs merged before the first successful poll.
  const utc=value=>new Date(value).toISOString().replace('.000Z','Z');
  terms.push(`is:pr repo:${repo} merged:${utc(window.windowStart)}..${utc(window.windowEnd)}`);
  const numbers=new Set(),mergeUpdates=new Map();
  let pages=terms.map((term,index)=>({term,index,cursor:null}));
  for (let page=0;pages.length && page<10;page++) {
    const aliases=pages.map(({term,index,cursor})=>`s${index}:search(type:ISSUE,first:100,
      query:${JSON.stringify(term)},after:${JSON.stringify(cursor)}){pageInfo{hasNextPage endCursor} nodes{... on PullRequest{number ${index===0?'additions deletions':index===2?'updatedAt':''}}}}`);
    const result=await gh('graphql',{query:'query{'+aliases.join(' ')+'}'});
    if (result.errors?.length || !result.data) throw Error('GitHub 搜索结果不完整');
    pages=pages.flatMap(item=>{
      const response=result.data['s'+item.index];
      if (!Array.isArray(response?.nodes) || !response.pageInfo) throw Error('GitHub 搜索结果不完整');
      for (const row of response.nodes) {
        // The independent approval search includes larger PRs regardless of age.
        if (item.index===0 && changedLines(row)>lineLimit) continue;
        if (!Number.isSafeInteger(row?.number)) continue;
        numbers.add(row.number);
        if (item.index===2) mergeUpdates.set(row.number,row.updatedAt);
      }
      return response.pageInfo.hasNextPage && response.pageInfo.endCursor?[{...item,cursor:response.pageInfo.endCursor}]:[];
    });
  }
  if (pages.length) throw Error('GitHub 搜索结果不完整');
  return {candidates:[...numbers],mergeUpdates};
}

const discussionCache=new Map();
const discussionTTL=10*60000, maxDiscussions=180;
const discussionFields=`
  reviewThreads(last:20){nodes{isResolved isOutdated comments(last:10){nodes{
    author{login} createdAt url pullRequestReview{commit{oid}}
  }}}}
  reviews(last:20,states:[COMMENTED,APPROVED,CHANGES_REQUESTED]){nodes{
    author{login __typename} state authorCanPushToRepository submittedAt url body comments(last:2){nodes{author{login} createdAt url}}
  }}
  comments(last:20){nodes{author{login} createdAt url}}
`;
const discussionSignatures=`
  comments(last:1){totalCount nodes{id updatedAt}}
  reviews(last:1,states:[COMMENTED,APPROVED,CHANGES_REQUESTED,DISMISSED]){totalCount nodes{id state updatedAt}}
  reviewThreads(last:20){nodes{id isResolved isOutdated comments(last:1){totalCount nodes{id updatedAt}}}}
`;
function discussionFor(repo,row) {
  const id=key(repo,row.number);
  const fingerprint=JSON.stringify([row.headRefOid,row.updatedAt,row.comments,row.reviews,row.reviewThreads]);
  const cached=discussionCache.get(id);
  if (cached?.fingerprint===fingerprint && Date.now()<cached.expires) return cached;
  const entry={fingerprint,expires:Date.now()+discussionTTL};
  discussionCache.delete(id);
  discussionCache.set(id,entry);
  while (discussionCache.size>maxDiscussions) discussionCache.delete(discussionCache.keys().next().value);
  return entry;
}

async function boardDiscussions(repo,owner,name,rows) {
  const inputs=rows.map(row=>discussionFor(repo,row));
  const missing=inputs.flatMap((entry,index)=>entry.pending?[]:[{entry,row:rows[index]}]);
  if (missing.length) {
    const aliases=missing.map(({row})=>`p${row.number}:pullRequest(number:${row.number}){headRefOid updatedAt ${discussionFields}}`);
    const pending=withoutJobCancellation(()=>gh('graphql',{query:
      `query{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${aliases.join(' ')}}}`}))
      .then(result=>{
        if (!result.data?.repository || result.errors?.length) throw Error('GitHub 未能读取 PR 状态');
        return result.data.repository;
      });
    for (const {entry,row} of missing) {
      const id=key(repo,row.number);
      entry.pending=pending.then(result=>{
        const detail=result['p'+row.number];
        if (!detail || detail.headRefOid!==row.headRefOid || detail.updatedAt!==row.updatedAt) throw Error('GitHub PR 状态已变化');
        // Keep review provenance and whether a review had text without retaining its prose.
        for (const review of detail.reviews?.nodes ?? []) {
          if (review?.body?.trim()) review.body=reviewMarkers(review.body)[0] || '*';
        }
        return detail;
      }).catch(error=>{
        if (discussionCache.get(id)===entry) discussionCache.delete(id);
        throw error;
      });
    }
  }
  const details=await Promise.all(inputs.map(entry=>entry.pending));
  checkJobCancellation();
  return rows.map((row,index)=>({...row,...details[index]}));
}

export function reviewDayDiscussionNeeded(row,known,windowStart,now=Date.now()) {
  return known || Date.parse(row.mergedAt)>=Date.parse(windowStart) || recentSmall(row.createdAt,changedLines(row),now) || row.createdAt>=windowStart || !Array.isArray(row.approvalHint?.nodes) ||
    row.approvalHint.nodes.some(review=>review?.submittedAt>=windowStart);
}

async function inspect(repo,numbers,now,assignee,isActive=()=>true,windowStart,knownRows) {
  const [owner,name]=repo.split('/');
  const rows=[];
  let batchSize=10;
  for (let offset=0;offset<numbers.length;) {
    if (!isActive()) break;
    const chunk=numbers.slice(offset,offset+batchSize);
    const batch=chunk.filter(n=>!prTrackingPaused(repo.toLowerCase()+'#'+n));
    if (!batch.length) {offset+=chunk.length;continue;}
    const aliases=batch.map(n=>`p${n}:pullRequest(number:${n}){
      number title url state isDraft createdAt updatedAt mergedAt mergedBy{login} additions deletions headRefOid baseRefName mergeable mergeStateStatus
      reviewDecision viewerCanEnableAutoMerge autoMergeRequest{enabledAt} author{login} baseRepository{isPrivate}
      ${assignee?'changedFiles assignees(first:100){nodes{login}}':''}
      labels(first:30){nodes{name}}
      commits(last:1){nodes{commit{oid statusCheckRollup{contexts(first:100){
        pageInfo{hasNextPage}
        nodes{
          ... on CheckRun{name startedAt checkSuite{workflowRun{id workflow{id}}} conclusion isRequired(pullRequestNumber:${n})}
          ... on StatusContext{context state isRequired(pullRequestNumber:${n})}
        }
      }}}}}
      latestOpinionatedReviews(first:30,writersOnly:true){nodes{state authorCanPushToRepository commit{oid}}}
      ${windowStart?'approvalHint:reviews(last:1,states:[APPROVED]){nodes{submittedAt}}':''}
      ${discussionSignatures}
    }`).join('\n');
    let result;
    try {
      result=await gh('graphql',{query:`query{viewer{login} repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${aliases}}}`});
    } catch (error) {
      if (batch.length<2 || !/^GitHub (?:499|50[234]|超时)$/.test(error.message)) throw error;
      batchSize=Math.ceil(batch.length/2);
      continue;
    }
    if (!result.data?.repository || result.errors?.length) throw Error('GitHub 未能读取 PR 状态');
    const eligible=Object.values(result.data.repository).filter(row=>row && !prTrackingPaused(key(repo,row.number)) &&
      (!row.baseRepository?.isPrivate || settings().private) &&
      (!windowStart || reviewDayDiscussionNeeded(row,knownRows.has(key(repo,row.number)),windowStart,now)) &&
      (!assignee || row.state==='OPEN' && row.assignees.nodes.some(user=>user.login.toLowerCase()===assignee)));
    for (const row of await boardDiscussions(repo,owner,name,eligible)) {
      if (!isActive()) return rows;
      if (prTrackingPaused(key(repo,row.number))) continue;
      const size=changedLines(row);
      const small=recentSmall(row.createdAt,size,now);
      const approved=hasBindingApproval(row);
      const merge=row.mergeable==='CONFLICTING' || row.mergeStateStatus==='DIRTY'?'conflicting':
        row.mergeable==='MERGEABLE'?'clear':'unknown';
      const full=fullLabelFor(repo,row.baseRefName);
      const fullMissing=Boolean(approved && full && !row.labels?.nodes?.some(label=>label.name===full));
      const commit=row.commits?.nodes?.[0]?.commit;
      const rollup=commit?.oid===row.headRefOid?commit?.statusCheckRollup:null;
      const {ci,ciFailures}=requiredReviewDayCI(currentRollup(rollup));
      const followup=authorFollowup(row,result.data.viewer?.login);
      const autoMerge=autoMergeAdvice({state:row.state,draft:row.isDraft,enabled:Boolean(row.autoMergeRequest),canEnable:row.viewerCanEnableAutoMerge,
        approved,merge,mergeState:row.mergeStateStatus,ci,fullMissing,decision:row.reviewDecision,authorFollowup:followup});
      rows.push({id:key(repo,row.number),repo,number:row.number,title:row.title,url:row.url,author:row.author?.login,
        created:row.createdAt,updated:row.updatedAt,mergedAt:row.mergedAt,mergedBy:row.mergedBy?.login,
        reviewEvents:(row.reviews?.nodes || []).filter(review=>review?.submittedAt && review.author?.login)
          .map(review=>({at:review.submittedAt,login:review.author.login,bindingApproval:bindingApproval(review),
            automated:reviewOrigin(review,review.author.login)==='reviewer'})),
        head:row.headRefOid,baseRef:row.baseRefName,changedLines:size,
        private:row.baseRepository?.isPrivate===true,draft:row.isDraft,small,approved:Boolean(approved),merge,
        ready:mergeReady({draft:row.isDraft,approved,merge,mergeState:row.mergeStateStatus,ci,fullMissing,
          decision:row.reviewDecision,authorFollowup:followup}),
        state:row.state,ci,ciFailures,fullMissing,autoMerge,decision:row.reviewDecision,reviewers:recentReviewers(row,now),
        authorFollowup:followup,
        ...(assignee?{changedFiles:row.changedFiles}:{}),
        labels:row.labels?.nodes?.map(label=>label.name) || []});
    }
    offset+=chunk.length;
  }
  return rows;
}

export function assignedRecommendation(row,now=Date.now()) {
  if (row.stale) return 'unknown';
  if (row.changedFiles===0) return 'empty';
  if (row.ready && !row.authorFollowup && row.decision!=='CHANGES_REQUESTED') return 'merge';
  const inactive=Date.parse(row.updated)<now-projectDays(row.repo)*86400000;
  if (row.draft) return inactive?'inactiveDraft':'draft';
  if (row.merge==='conflicting') return inactive?'inactiveConflict':'conflict';
  if (row.ci==='failed') return 'failedCI';
  if (row.authorFollowup || row.decision==='CHANGES_REQUESTED') return 'author';
  if (row.ci==='pending') return 'pendingCI';
  if (row.fullMissing) return 'full';
  if (!row.approved) return 'review';
  return 'blocked';
}

export function assignedPRSnapshot() {
  const projects=projectList();
  const board=get('assignedPRs','current');
  const now=Date.now();
  const rows=(board?.rows || []).filter(row=>projects.some(repo=>repo.toLowerCase()===row.repo.toLowerCase()) &&
    (!row.private || settings().private)).map(row=>({...row,recommendation:assignedRecommendation(row,now),
      reviewers:(row.reviewers || []).filter(reviewer=>Date.parse(reviewerActivityAt(reviewer))>=now-reviewerWindowMs)}));
  return {rows,login:board?.login || '',configured:projects.length>0,lastSync:board?.at || '',...assignedStatus};
}

export async function syncAssignedPRs() {
  const projects=projectList();
  if (trackingPaused() || assignedStatus.running || !projects.length) return;
  assignedStatus.running=true;
  try {
    const {login}=await viewer();
    const assignee=login.toLowerCase();
    const previous=get('assignedPRs','current');
    const rows=[];
    const failures=[];
    for (const repo of projects) {
      if (trackingPaused()) return;
      try {
        const pages=await gh(`repos/${repo}/issues?state=open&assignee=${encodeURIComponent(login)}&per_page=100`,undefined,true);
        const numbers=[...new Set(pages.flat().filter(issue=>issue.pull_request).map(issue=>issue.number))];
        rows.push(...await inspect(repo,numbers,Date.now(),assignee,()=>!trackingPaused()));
        rows.push(...(previous?.rows || []).filter(row=>row.repo===repo && prTrackingPaused(row.id) && !rows.some(item=>item.id===row.id)));
      } catch (error) {
        failures.push(repo+' · '+error.message);
        if (previous?.login===login) rows.push(...previous.rows.filter(row=>row.repo===repo).map(row=>({...row,stale:true})));
      }
    }
    if (trackingPaused()) return;
    assignedStatus.error=failures.join(' · ');
    const at=failures.length<projects.length?time():previous?.at || '';
    put('assignedPRs','current',{login,rows,at});
  } catch (error) {
    if (trackingPaused()) return;
    assignedStatus.error=error.message;
    const previous=get('assignedPRs','current');
    if (previous) put('assignedPRs','current',{...previous,rows:previous.rows.map(row=>({...row,stale:true}))});
  } finally {
    assignedStatus.running=false;
  }
}

export function mergedDuringDuty(row,window) {
  const at=Date.parse(row.mergedAt);
  return row.state==='MERGED' && at>=Date.parse(window.windowStart) && at<Date.parse(window.windowEnd);
}

function savedRows() {
  return new Map((get(boardBucket,'current')?.rows || []).map(row=>[row.id,row]));
}
export async function syncReviewDay(manual=false) {
  const window=reviewDayWindow();
  if (trackingPaused() || !window.windowActive || status.running) return;
  const currentWindow=()=>{
    checkJobCancellation();
    const current=reviewDayWindow();
    return !trackingPaused() && current.windowActive && current.id===window.id;
  };
  const projects=projectList();
  if (!projects.length) {status.error='';return;}
  const existing=get(boardBucket,'current');
  const rows=savedRows();
  const slack=reviewDaySlackConfig();
  status.running=true;
  status.discovering=true;
  try {
    const now=Date.now();
    const cutoff=new Date(now-windowMs).toISOString().slice(0,10);
    const failures=[];
    for (const repo of projects) {
      if (!currentWindow()) return;
      const tracked=[...rows.values()].filter(row=>row.repo.toLowerCase()===repo.toLowerCase() &&
        visibleSource(row,slack) && !get('reviewDayRemoved',row.id) && (!row.private || settings().private));
      try {
        const {candidates,mergeUpdates}=await targets(repo,cutoff,window);
        const numbers=[...new Set([...tracked.map(row=>row.number),...candidates])]
          .filter(number=>{
            const prior=rows.get(key(repo,number));
            return manual || !prior?.mergedAt || prior.stale ||
              (mergeUpdates.has(number) && mergeUpdates.get(number)!==prior.updated);
          });
        const inspected=await inspect(repo,numbers,now,undefined,currentWindow,manual?null:window.windowStart,rows);
        if (!currentWindow()) return;
        for (const row of inspected) {
          const previous=rows.get(row.id);
          const inWindow=at=>at>=window.windowStart && at<window.windowEnd;
          const merged=mergedDuringDuty(row,window);
          if (!merged && !manual && !previous && !row.small && !inWindow(row.created) && !row.reviewEvents.some(event=>event.bindingApproval && inWindow(event.at))) continue;
          if (prTrackingPaused(row.id) || get('reviewDayRemoved',row.id) || (!previous && !merged && (row.draft || row.state!=='OPEN' || (!row.small && !row.approved)))) continue;
          rows.set(row.id,{...previous,...row,mergeBackfill:previous?.mergeBackfill ?? (!previous && merged),
            githubSource:Boolean(previous?.githubSource || !previous?.slackSource || candidates.includes(row.number)),stale:false});
        }
      }
      catch (error) {
        checkJobCancellation();
        failures.push(repo+' · '+error.message);
        for (const row of tracked) rows.set(row.id,{...row,stale:true,ready:false});
      }
    }
    if (!currentWindow()) return;
    status.error=failures.join(' · ');
    for (const row of savedRows().values()) {
      const previous=rows.get(row.id);
      if (row.slackSource || !previous) rows.set(row.id,previous?{...previous,slackSource:row.slackSource}:row);
    }
    for (const [id,row] of rows) {
      if (row.mergeBackfill && !row.slackSource && !mergedDuringDuty(row,window)) rows.delete(id);
    }
    const at=failures.length===projects.length?existing?.at || '':time();
    put(boardBucket,'current',{at,discovery:failures.length<projects.length ? at : existing?.discovery || '',rows:[...rows.values()]});
  } finally {
    status.running=false;
    status.discovering=false;
  }
}

export function removeReviewDayRows(ids, removed=true) {
  if (!Array.isArray(ids) || !ids.length || ids.length>200 || ids.some(id=>typeof id!=='string')) throw Error('请选择要操作的 PR');
  const rows=new Set(reviewDaySnapshot().rows.map(row=>row.id));
  if (ids.some(id=>!rows.has(id))) throw Error('列表已变化，请重新选择');
  for (const id of ids) put('reviewDayRemoved',id,removed?{at:time()}:null);
}

const channelId=/^[CG][A-Z0-9]{3,}$/;
const channelName=/^[a-z0-9_-]{1,80}$/;
const clockTime=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
const defaultSlackTime='08:00';
const wallClock=new Intl.DateTimeFormat('en-CA',{timeZone:runtime.quotaTimeZone,year:'numeric',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function localAsUTC(at) {
  const parts=Object.fromEntries(wallClock.formatToParts(at).map(({type,value})=>[type,Number(value)]));
  return Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute,parts.second);
}
const dayMs=86400000;
function boundary(day,clock) {
  const [hour,minute]=clock.split(':').map(Number);
  const local=day+(hour*60+minute)*60000;
  const offsets=[local-dayMs,local+dayMs].map(at=>localAsUTC(at)-at);
  const candidates=offsets.map(offset=>local-offset);
  const exact=candidates.filter(at=>localAsUTC(at)===local);
  return exact.length?Math.min(...exact):candidates[0];
}
function slackWindow(startTime,endTime,now) {
  let day=Math.floor(localAsUTC(now)/dayMs)*dayMs;
  let start=boundary(day,startTime);
  const crossesMidnight=endTime<=startTime;
  if (crossesMidnight && now<start) { day-=dayMs; start=boundary(day,startTime); }
  const end=boundary(day+(crossesMidnight?dayMs:0),endTime);
  return {windowStart:new Date(start).toISOString(),windowEnd:new Date(end).toISOString(),windowActive:now>=start && now<end};
}
function inSlackWindow(source,config) {
  return config.enabled && source?.channel===config.channel &&
    (source.workspace?source.workspace===config.workspace:source.name===config.workspaceName) &&
    source.at>=config.windowStart && source.at<config.windowEnd;
}
const visibleSource=(row,config)=>row.githubSource || !row.slackSource || inSlackWindow(row.slackSource,config);
const cursorKey=({workspace,channel,startTime,endTime,windowId})=>[workspace,channel,windowId || startTime,windowId?'':endTime].join(':');
export function reviewDaySlackConfig() {
  const current={enabled:false,workspace:localConfig.slackAccounts?.[0]?.workspace || '',channel:'pr-reviews',startTime:defaultSlackTime,endTime:defaultSlackTime,
    ...get(boardBucket,'slack')};
  const saved=reviewDayWindow();
  const window=saved.id?saved:{...slackWindow(current.startTime,current.endTime,Date.now()),windowActive:false};
  const legacy=!saved.id && current.startTime===defaultSlackTime && current.endTime===defaultSlackTime && get('reviewDaySlackCursor',current.workspace+':'+current.channel)?.at;
  const cursor=get('reviewDaySlackCursor',cursorKey({...current,windowId:saved.id}));
  const lastSync=cursor?.at || legacy || '';
  const {windowStart,windowEnd,windowActive}=window;
  // Earlier checkpoints may cover board rows that never produced review work.
  const since=cursor?.coverage==='window' && lastSync>=windowStart && lastSync<=windowEnd ? lastSync : '';
  return {...current,windowStart,windowEnd,windowActive,windowId:saved.id,
    since,lastSync,
    workspaceName:localConfig.slackAccounts?.find(account=>account.workspace===current.workspace)?.name || ''};
}
export function saveReviewDaySlack({enabled,workspace,channel,startTime,endTime}) {
  const value=typeof channel==='string'?channel.trim().replace(/^#/,''):'';
  if (typeof enabled!=='boolean' || !(localConfig.slackAccounts || []).some(account=>account.workspace===workspace) ||
      !(channelId.test(value) || channelName.test(value))) throw Error('请选择 Slack 工作区并输入频道名称或 ID');
  const current=reviewDaySlackConfig();
  startTime??=current.startTime;
  endTime??=current.endTime;
  if (typeof startTime!=='string' || typeof endTime!=='string' || !clockTime.test(startTime) || !clockTime.test(endTime))
    throw Error('请输入有效的 Slack 收录时间');
  put(boardBucket,'slack',{enabled,workspace,channel:value,startTime,endTime});
}
export async function importReviewDaySlack({workspace,channel,links,through,complete=true}) {
  const config=reviewDaySlackConfig();
  if (!config.enabled || !config.windowActive || config.workspace!==workspace || config.channel!==channel) return;
  const cutoff=Date.parse(through);
  const start=Date.parse(config.windowStart),end=Date.parse(config.windowEnd);
  if (typeof complete!=='boolean' || !Array.isArray(links) || links.length>100 || !Number.isFinite(cutoff) ||
      cutoff>Date.now()+60000 || cutoff<start || cutoff>end) throw Error('Slack PR 来源参数无效');
  const sourceName=localConfig.slackAccounts.find(account=>account.workspace===workspace)?.name;
  const sameWindow=latest=>latest.enabled && latest.windowActive && cursorKey(latest)===cursorKey(config);
  const selected=new Map(projectList().map(repo=>[repo.toLowerCase(),repo]));
  const sources=new Map();
  const firstShares=new Map();
  const requests=new Map();
  for (const {url,ts,channelId:actual,permalink} of links.filter(link=>link && typeof link==='object')) {
    const pr=typeof url==='string'?parsePR(url):null;
    if (!pr || !selected.has(pr.repo.toLowerCase()) || !/^\d{10}\.\d{6}$/.test(ts) ||
        !channelId.test(actual) || (channelId.test(channel) && actual!==channel)) continue;
    const at=Number(ts)*1000;
    if (at<start || at>=end || at>cutoff) continue;
    const id=key(pr.repo,pr.number);
    if (get('reviewDayRemoved',id)) continue;
    const path='/archives/'+actual+'/p'+ts.replace('.','');
    const safeLink=typeof permalink==='string' && /^https:\/\/[a-zA-Z0-9-]+\.slack\.com\//.test(permalink) &&
      permalink.endsWith(path) ? permalink : 'https://app.slack.com'+path;
    const message={...pr,at,ts,channelId:actual,source:{name:sourceName,workspace,channel,at:new Date(at).toISOString(),url:safeLink}};
    if ((sources.get(id)?.at || 0)<at) sources.set(id,message);
    firstShares.set(id,Math.min(at,firstShares.get(id) ?? at));
    const taskId=['review-day-slack',workspace,actual,ts,id].join(':');
    if (!requests.has(id)) requests.set(id,new Map());
    requests.get(id).set(taskId,message);
  }
  const inspected=[];
  for (const repo of selected.values()) {
    const numbers=[...sources.values()].filter(row=>row.repo.toLowerCase()===repo.toLowerCase()).map(row=>row.number);
    if (!sameWindow(reviewDaySlackConfig())) return;
    inspected.push(...await inspect(repo,numbers,Date.now(),undefined,()=>sameWindow(reviewDaySlackConfig())));
  }
  const latest=reviewDaySlackConfig();
  if (!sameWindow(latest)) return;
  const rows=savedRows();
  for (const row of inspected) {
    const previous=rows.get(row.id);
    const message=sources.get(row.id);
    const incoming=message?.source;
    if (!incoming || get('reviewDayRemoved',row.id) || (!previous && row.state!=='OPEN')) continue;
    if (row.draft) {
      if (previous) rows.set(row.id,{...previous,...row});
      continue;
    }
    const priorSource=inSlackWindow(previous?.slackSource,latest)?previous.slackSource:null;
    const previousFirst=priorSource?.firstAt>=latest.windowStart?priorSource.firstAt:priorSource?.at;
    const firstAt=new Date(Math.min(firstShares.get(row.id),previousFirst?Date.parse(previousFirst):Infinity)).toISOString();
    rows.set(row.id,{...previous,...row,slackSource:{...(priorSource && priorSource.at>incoming.at?priorSource:incoming),firstAt}});
    if (row.state==='OPEN' && row.changedLines!==0) {
      for (const [id,request] of requests.get(row.id) || []) {
        if (!get('reviewDaySlackWork',id)) put('reviewDaySlackWork',id,{id,workspace,channel,channelId:request.channelId,
          ts:request.ts,pr:row.id,url:row.url,head:row.head,at:request.source.at});
      }
    }
  }
  const existing=get(boardBucket,'current');
  put(boardBucket,'current',{...existing,rows:[...rows.values()]});
  const scope=cursorKey(config);
  if (complete && (!latest.since || latest.since<through)) put('reviewDaySlackCursor',scope,{at:through,coverage:'window'});
  if (complete) await queueReviewDaySlack();
}

function slackApproval(task) {
  const draft=get('draft',task.pr);
  return task.trigger && draft?.trigger===task.trigger && draft.head===task.head &&
    draft.state==='approved' && draft.approvalOrigin==='reviewer' && draft.approvalUrl ? draft : null;
}

const activeSlackTask=(task,config)=>config.enabled && task.workspace===config.workspace && task.channel===config.channel &&
  task.at>=config.windowStart && task.at<config.windowEnd;
const slackMessageKey=task=>[task.workspace,task.channelId,task.ts].join(':');

export function reviewDaySlackOutbox() {
  const config=reviewDaySlackConfig();
  if (trackingPaused() || !config.enabled || !config.windowActive) return [];
  const rows=savedRows();
  const tasks=list('reviewDaySlackWork').filter(task=>activeSlackTask(task,config));
  // A legacy check receipt may have come from a forwarded PR. Only a body-verified
  // receipt can suppress checks for other PRs on the same Slack message.
  const checked=new Set(tasks.filter(task=>task.bodyChecked).map(slackMessageKey));
  const checks=[],seen=[];
  for (const task of tasks) {
    const row=rows.get(task.pr);
    if (prTrackingPaused(task.pr) || row?.draft || get('reviewDayRemoved',task.pr)) continue;
    const target={id:task.id,workspace:task.workspace,channelId:task.channelId,ts:task.ts};
    if (!task.checked && !checked.has(slackMessageKey(task)) && (slackApproval(task) || row?.approved))
      checks.push({...target,url:task.url,step:'check',emoji:'white_check_mark'});
    if (!task.seen) seen.push({...target,step:'seen',emoji:'eyes'});
  }
  return [...checks.slice(0,20),...seen].slice(0,40);
}

export async function verifyReviewDaySlackApproval({id}) {
  const task=get('reviewDaySlackWork',id);
  const target=task && parsePR(task.url);
  const currentTask=()=>{
    const config=reviewDaySlackConfig(),latest=get('reviewDaySlackWork',id);
    return latest && !latest.checked && config.windowActive && activeSlackTask(latest,config) &&
      !trackingPaused() && !prTrackingPaused(latest.pr) && !get('reviewDayRemoved',latest.pr) &&
      eligibleProject(target.repo);
  };
  if (!target || !currentTask()) return false;
  if (!slackApproval(task) && !savedRows().get(task.pr)?.approved) return false;
  const [remote,reviews,account]=await Promise.all([pull(target.repo,target.number),pullReviews(target.repo,target.number),viewer()]);
  const login=account?.login?.toLowerCase();
  const latest=login && reviews.findLast(review=>review.user?.login?.toLowerCase()===login &&
    ['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(review.state));
  const head=remote.head?.sha;
  return Boolean(currentTask() && head && !remote.draft && (remote.state==='open' || remote.merged===true) &&
    (!remote.base?.repo?.private || settings().private) && latest?.state==='APPROVED' && latest.commit_id===head);
}

let slackQueueRun;
export function queueReviewDaySlack() {
  if (slackQueueRun) return slackQueueRun;
  slackQueueRun=queueSlackRequests().finally(()=>{slackQueueRun=undefined;});
  return slackQueueRun;
}

async function queueSlackRequests() {
  const config=reviewDaySlackConfig();
  if (trackingPaused() || !settings().scan || !config.enabled || !config.windowActive) return;
  const rows=savedRows();
  // Older workers stored the size hold as a generic manual outcome without tracking the PR.
  const admissionPending=(task,row)=>!task.trigger &&
    (!task.outcome && !task.queueChecked ||
      task.outcome==='manual review needed' && row?.changedLines>settings().autoReviewMaxLines);
  const tasks=list('reviewDaySlackWork').filter(task=>activeSlackTask(task,config) &&
    admissionPending(task,rows.get(task.pr)) && (task.queueRetryAt || 0)<=Date.now()).slice(0,24);
  if (!tasks.length) return;
  const account=await viewer();
  let queued=false;
  for (const task of tasks) {
    checkJobCancellation();
    const row=rows.get(task.pr);
    const canQueue=()=>{
      const current=reviewDaySlackConfig(),saved=get('reviewDaySlackWork',task.id);
      return !trackingPaused() && settings().scan && current.windowActive && cursorKey(current)===cursorKey(config) &&
        saved && activeSlackTask(saved,current) && admissionPending(saved,row);
    };
    if (!canQueue()) continue;
    try {
      let trigger='',outcome='';
      if (row && eligibleProject(row.repo) && !get('reviewDayRemoved',task.pr) &&
          row.state==='OPEN' && !row.draft && row.changedLines!==0 && !prTrackingPaused(task.pr) &&
          row.author?.toLowerCase()!==account.login?.toLowerCase() &&
          !settings().ignore.some(login=>login.toLowerCase()===row.author?.toLowerCase())) {
        const conflict=row.merge==='conflicting';
        trigger=conflict?'':await enqueueManual(row.url,false,row.repo,{id:task.id,at:task.at},{canQueue});
        if (trigger===false || !canQueue()) continue;
        outcome=conflict?'conflict':trigger===null?'manualReview':'';
      }
      const tracked=trigger && get('pr',task.pr);
      put('reviewDaySlackWork',task.id,{...get('reviewDaySlackWork',task.id),queueChecked:true,
        head:tracked?.head ?? row?.head ?? task.head,trigger,outcome});
      queued ||= Boolean(tracked && !outsideReviewScope(tracked));
    } catch {
      checkJobCancellation();
      if (canQueue()) put('reviewDaySlackWork',task.id,{...get('reviewDaySlackWork',task.id),queueRetryAt:Date.now()+60000});
    }
  }
  if (queued) {
    if (jobSignal()) requestSiblingJob('nextReview');
    else void nextReview();
  }
}

export async function reviewDaySlackReceipt({id,step}) {
  const task=get('reviewDaySlackWork',id);
  const config=reviewDaySlackConfig();
  if (!task || !activeSlackTask(task,config)) return;
  if (step==='seen' && !task.seen) {
    if (config.windowActive) put('reviewDaySlackWork',id,{...task,seen:true});
  } else if (step==='check' && !task.checked) {
    put('reviewDaySlackWork',id,{...task,checked:true,bodyChecked:true});
  }
}

const reminderKey=row=>JSON.stringify([row.id,row.head,row.baseRef]);

function reviewDayValidation(row) {
  const saved=get('reviewDayValidation',row.id);
  return saved && saved.head===row.head && saved.baseRef===row.baseRef &&
    (!row.labels || JSON.stringify(saved.labels)===JSON.stringify([...row.labels].sort())) &&
    saved.approved===row.approved ? saved.plan : null;
}

export async function analyzeReviewDayCI(id) {
  const row=reviewDaySnapshot().rows.find(item=>item.id===id);
  if (!row || row.removed) throw Error('列表已变化，请重新选择');
  const path=`repos/${row.repo}/pulls/${row.number}`;
  const files=(await gh(path+'/files?per_page=100',undefined,true)).flat();
  const [current,[fresh]]=await Promise.all([pull(row.repo,row.number),inspect(row.repo,[row.number],Date.now())]);
  if (!eligibleProject(row.repo) || (current.base.repo.private && !settings().private) ||
      current.state!=='open' || current.head.sha!==row.head || current.base.ref!==row.baseRef ||
      fresh?.head!==row.head || fresh.baseRef!==row.baseRef ||
      files.length!==current.changed_files) throw Error('PR 状态已变化，请先同步');
  const labels=current.labels.map(label=>label.name).sort();
  const approved=fresh.approved;
  const plan=ciPlan({...row,approved,decision:fresh.decision==='APPROVED' && !approved?'REVIEW_REQUIRED':fresh.decision,draft:current.draft},
    files.flatMap(file=>[file.filename,file.previous_filename].filter(Boolean)),labels);
  if (!plan) throw Error('该项目未配置昂贵 CI 标签策略');
  put('reviewDayValidation',id,{head:row.head,baseRef:row.baseRef,approved,labels,plan});
  const currentBoard=get(boardBucket,'current');
  if (currentBoard) put(boardBucket,'current',{...currentBoard,
    rows:currentBoard.rows.map(item=>item.id===id && item.head===row.head?{...item,labels,approved}:item)});
}

export async function askReviewDayRebase(id, kind='conflict') {
  const row=reviewDaySnapshot().rows.find(item=>item.id===id);
  if (!['conflict','ci'].includes(kind)) throw Error('提醒类型无效');
  const ci=kind==='ci';
  const bucket=ci?'reviewDayCI':'reviewDayConflict';
  if (!row || row.removed || (row.state && row.state!=='OPEN') || row.stale ||
      (ci?row.ci!=='failed':row.merge!=='conflicting')) throw Error(ci?'当前 PR 没有已确认的 CI 失败':'请同步后重新确认合并冲突');
  const receiptKey=reminderKey(row);
  const lock=kind+':'+receiptKey;
  if (get(bucket,receiptKey)?.url) return;
  if (inFlight.has(lock)) throw Error('正在发送提醒');
  inFlight.add(lock);
  try {
    const digest=createHash('sha256').update(ci?lock:receiptKey).digest('hex').slice(0,24);
    const marker='<!-- local-reviewer-review-day:'+digest+' -->';
    const endpoint=`repos/${row.repo}/issues/${row.number}/comments`;
    const [current, comments, account, checks]=await Promise.all([
      pull(row.repo,row.number),gh(endpoint+'?per_page=100',undefined,true),viewer(),
      ci?inspect(row.repo,[row.number],Date.now()):[],
    ]);
    if (!eligibleProject(row.repo) || (current.base.repo.private && !settings().private) ||
        current.state!=='open' || current.head.sha!==row.head || current.base.ref!==row.baseRef ||
        get('reviewDayRemoved',id) || (ci?checks[0]?.head!==row.head || checks[0]?.ci!=='failed':
          !(current.mergeable===false || current.mergeable_state==='dirty'))) throw Error('PR 状态已变化，请先同步');
    if (current.user?.login?.toLowerCase()===account.login.toLowerCase()) throw Error('这是你的 PR，请直接处理冲突');
    const already=comments.flat().find(comment=>comment.user?.login?.toLowerCase()===account.login.toLowerCase() &&
      comment.body?.endsWith(marker));
    const check=String(checks[0]?.ciFailures[0] || '').replace(/[^a-zA-Z0-9 _./()\[\]-]/g,'').trim().slice(0,90);
    const message=ci?(check?`The ${check} check is failing. Could you take a look?`:'CI is failing on this PR. Could you take a look?'):
      'This PR still has merge conflicts. Could you rebase it and resolve them?';
    const posted=already || await gh(endpoint,{body:message+'\n\n'+marker});
    if (!posted?.html_url) throw Error('冲突提醒发送结果待核对');
    put(bucket,receiptKey,{url:posted.html_url,at:time()});
    if (!already) log(ci?'已提醒作者查看 CI':'已请作者解决合并冲突',row.id);
  } finally { inFlight.delete(lock); }
}
