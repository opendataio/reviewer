import { currentRollup, requiredReviewDayCI } from './pr-status.mjs';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { messages as copy } from './public/locale-zh.js';
import { accountJobBytes,checkJobCancellation,execFile,jobSignal,withoutJobCancellation } from './job-context.mjs';
const env = { ...process.env, GH_PROMPT_DISABLED: '1', GH_HOST: 'github.com' };
export function parsePR(value) {
  const match = String(value).trim().match(/^(?:https:\/\/github\.com\/)?([\w.-]+\/[\w.-]+)(?:\/pull\/|#)([1-9]\d{0,8})(?:\/?(?:[?#][^\s]*)?)$/i);
  return match && { repo: match[1], number: Number(match[2]) };
}
let restRetryAt=0;
let secondaryRetryAt=0;
let secondaryDelay=0;
let rateProbe;
const secondaryError='GitHub 暂时限制请求频率，将自动重试';
export const restReady = () => !rateProbe && Date.now()>=Math.max(restRetryAt,secondaryRetryAt);
export async function checkRate() {
  if (Date.now()<secondaryRetryAt) return;
  if (rateProbe) return rateProbe;
  rateProbe=gh('rate_limit').then(result=>{
    const core=result.resources.core;
    restRetryAt=core.remaining>0?0:(core.reset*1000+1000);
  }).catch(()=>{}).finally(()=>{rateProbe=null;});
  return rateProbe;
}
const retryDelays=[400,1000];
const temporaryHTTP=new Set([408,499,500,502,503,504]);
const requestError=(message,retryable=false)=>Object.assign(Error(message),{retryable});
function githubProcessError(error,stderr) {
  const status=Number(stderr.match(/\bHTTP (\d{3})\b/)?.[1]);
  if (status) return requestError('GitHub '+status,temporaryHTTP.has(status));
  const detail=[error.code,stderr].join(' ');
  if (error.code==='ENOENT') return requestError(copy['github.cliMissing']);
  if (['EACCES','EPERM'].includes(error.code)) return requestError(copy['github.cliPermission']);
  if (/gh auth login|not logged in|authentication token/i.test(detail)) return requestError(copy['github.authentication']);
  if (/certificate|x509|unknown authority/i.test(detail)) return requestError(copy['github.certificate']);
  if (error.killed || /timed? out|deadline exceeded|ETIMEDOUT/i.test(detail)) return requestError('GitHub 超时',true);
  if (/ENOTFOUND|EAI_AGAIN|could not resolve|no such host|lookup .+ on /i.test(detail)) return requestError(copy['github.dns'],true);
  if (/\b(?:unexpected )?EOF\b/i.test(detail)) return requestError(copy['github.connectionEOF'],true);
  if (/ECONNRESET|connection reset|broken pipe|stream error|connection closed/i.test(detail)) return requestError(copy['github.connectionInterrupted'],true);
  if (/ECONNREFUSED|connection refused|network is unreachable|no route to host|failed to connect/i.test(detail)) return requestError(copy['github.connectionFailed'],true);
  if (/ERR_CHILD_PROCESS_STDIO_MAXBUFFER/.test(detail)) return requestError(copy['github.responseTooLarge']);
  return requestError(copy['github.cliFailed']);
}

export function githubFailureReason(error) {
  const hint={'GitHub 401':'github.authentication','GitHub 403':'github.forbidden','GitHub 404':'github.notFound'};
  const key=hint[error.message];
  const message=error.message.replace(/^GitHub ([1-5]\d\d)$/,'GitHub HTTP $1');
  return key?message+' · '+copy[key]:message;
}

export async function gh(endpoint,payload,pages=false,{allowEmpty=false,method='POST'}={}) {
  const graphQuery=endpoint==='graphql' && /^\s*query\b/.test(payload?.query || '');
  const readOnly=graphQuery || (endpoint!=='graphql' && (payload===undefined || /^(GET|HEAD)$/i.test(method)));
  for (let attempt=0;;attempt++) {
    checkJobCancellation();
    try {return await ghRequest(endpoint,payload,pages,{allowEmpty,method,graphQuery});}
    catch (error) {
      checkJobCancellation();
      if (!readOnly || !error.retryable || attempt>=retryDelays.length) throw error;
      await wait(retryDelays[attempt],undefined,{signal:jobSignal()});
    }
  }
}

function ghRequest(endpoint,payload,pages,{allowEmpty,method,graphQuery}) {
  const core=endpoint!=='graphql' && endpoint!=='rate_limit' && !endpoint.startsWith('search/');
  if (Date.now()<secondaryRetryAt) throw Error(secondaryError);
  if (core && Date.now()<restRetryAt) throw Error('GitHub REST 配额已用尽，将自动重试');

  const args = ['api', '--hostname', 'github.com', endpoint];
  if (payload !== undefined) args.push('--method', method, '--input', '-');
  if (pages) args.push('--paginate', '--slurp');
  const input=payload===undefined?undefined:JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const child = execFile('gh',args,{env,maxBuffer:24 * 1024 * 1024,timeout:45000,trackTransport:false,jobReadOnly:graphQuery || /^(GET|HEAD)$/i.test(method)},(error,stdout,stderr)=>{
      accountJobBytes(Buffer.byteLength(stdout || ''),Buffer.byteLength(input || ''));
      if (error) {
        if (/secondary rate limit|HTTP 429/i.test(stderr) && !/API rate limit exceeded/i.test(stderr)) {
          const now=Date.now();
          if (now>=secondaryRetryAt) {
            secondaryDelay=now-secondaryRetryAt<15*60000?Math.min(600000,2*secondaryDelay):60000;
            const serverDelay=Number(stderr.match(/retry-after:\s*(\d+)/i)?.[1] || 0)*1000;
            secondaryRetryAt=now+Math.max(60000,secondaryDelay,serverDelay);
          }
          reject(Error(secondaryError));
          return;
        }
        if (core && /API rate limit exceeded/i.test(stderr)) {
          restRetryAt=Date.now()+60000;
          void checkRate();
          reject(Error('GitHub REST 配额已用尽，将自动重试'));
          return;
        }
        reject(githubProcessError(error,stderr));
        return;
      }
      if (allowEmpty && !stdout.trim()) return resolve(null);
      try { resolve(JSON.parse(stdout)); } catch { reject(Error('GitHub 返回了无效的 JSON')); }
    });
    if (input !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(input);
    }
  });
}
export async function search(qualifiers, limit = 40) {
  const query='is:pr '+qualifiers;
  try {
    const result=await gh('graphql',{query:`query{search(type:ISSUE,first:${limit},
      query:${JSON.stringify(query+' sort:updated-desc')}){nodes{... on PullRequest{number repository{nameWithOwner}}}}}`});
    const nodes=result.data?.search?.nodes;
    if (!Array.isArray(nodes) || result.errors?.length) throw Error();
    return nodes.filter(row=>row?.number && row.repository?.nameWithOwner)
      .map(row=>({repo:row.repository.nameWithOwner,number:row.number}));
  } catch {
    checkJobCancellation();
    const data=await gh('search/issues?q='+encodeURIComponent(query)+'&sort=updated&order=desc&per_page='+limit);
    return data.items.map(item=>parsePR(item.html_url)).filter(Boolean);
  }
}
export const pull = (repo, number) => gh(`repos/${repo}/pulls/${number}`);
export const pullFiles = (repo, number) => gh(`repos/${repo}/pulls/${number}/files?per_page=100`,undefined,true).then(pages=>pages.flat());
export async function pullFileStats(repo,number,head) {
  const [owner,name]=repo.split('/');
  const files=[];
  let cursor;
  do {
    const query=`query{repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){
      pullRequest(number:${number}){headRefOid files(first:100${cursor?',after:'+JSON.stringify(cursor):''}){
        nodes{path additions deletions changeType} pageInfo{hasNextPage endCursor}}}}}`;
    const pr=(await gh('graphql',{query})).data?.repository?.pullRequest;
    if (pr?.headRefOid!==head || !Array.isArray(pr.files?.nodes)) throw Error('GitHub PR file stats unavailable');
    for (const item of pr.files.nodes) files.push({filename:item.path,additions:item.additions,deletions:item.deletions,
      status:item.changeType.toLowerCase()});
    const next=pr.files.pageInfo?.hasNextPage ? pr.files.pageInfo.endCursor : null;
    if (next && next===cursor) throw Error('GitHub PR file stats pagination stalled');
    cursor=next;
  } while (cursor);
  return files;
}
export const approveWorkflowRun = (repo,id) =>
  gh(`repos/${repo}/actions/runs/${id}/approve`,{},false,{allowEmpty:true});
export const pullReviews = (repo, number) =>
  gh(`repos/${repo}/pulls/${number}/reviews?per_page=100`,undefined,true).then(pages=>pages.flat());
export const conversation = (repo, number) => Promise.all([
  gh(`repos/${repo}/issues/${number}/comments?per_page=100`, undefined, true).then(x => x.flat()),
  gh(`repos/${repo}/pulls/${number}/comments?per_page=100`, undefined, true).then(x => x.flat()),
  pullReviews(repo,number),
]);
export function lines(files) {
  const result = new Map();
  for (const file of files) {
    if (!file.patch) continue;
    const allowed = new Set();
    let line = 0;
    for (const text of file.patch.split('\n')) {
      const hunk = text.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
      if (hunk) line = Number(hunk[1]);
      else if (line > 0 && /^[ +]/.test(text)) allowed.add(line++);
    }
    result.set(file.filename, allowed);
  }
  return result;
}

async function queryPRBatch(repo, numbers, details) {
  const [owner, name] = repo.split('/');
  const fields = number => `number title url state isDraft createdAt updatedAt mergedAt closedAt headRefOid
    ${details?'body':''} additions deletions changedFiles mergeable mergeStateStatus reviewDecision baseRefName baseRefOid headRefName
    baseRef { target { oid } }
    autoMergeRequest{enabledAt}
    comments(last:1){totalCount nodes{id updatedAt}} reviews(last:1){totalCount nodes{id state submittedAt}}
    commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:100){pageInfo{hasNextPage} totalCount nodes{
      ... on CheckRun{databaseId status conclusion isRequired(pullRequestNumber:${number}) ${details?'name startedAt checkSuite{workflowRun{id workflow{id}}}':''}}
      ... on StatusContext{id state isRequired(pullRequestNumber:${number}) ${details?'context':''}}
    }}}}}}
    headRepository { nameWithOwner defaultBranchRef { name } owner { login } }
    author { login } assignees(first: 30) { nodes { login } }
    reviewRequests(first: 50) { nodes { requestedReviewer { ... on User { login } } } }
    baseRepository { nameWithOwner isPrivate }`;
  const aliases = numbers.map(number => `p${number}:pullRequest(number:${number}){${fields(number)}}`).join('\n');
  const query = `query { repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${aliases}} }`;
  const result = await gh('graphql', { query });
  const rows=result.data?.repository;
  if (!rows) throw Error('GitHub PR metadata unavailable');
  return new Map(Object.values(rows).filter(Boolean).map(pr=>[pr.number,pr]));
}

const headCommit=pr=>pr.commits?.nodes?.[0]?.commit;
const ciSnapshot=pr=>headCommit(pr)?.statusCheckRollup;
function ciFingerprint(pr) {
  const rollup=ciSnapshot(pr);
  const checks=(rollup?.contexts?.nodes || []).filter(Boolean).map(item=>
    JSON.stringify([item.databaseId ?? item.id ?? null,item.conclusion,item.status,item.state,item.isRequired])).sort();
  return createHash('sha256').update(JSON.stringify([headCommit(pr)?.oid,rollup?.state,rollup?.contexts?.totalCount,checks])).digest('hex');
}
function reusablePRSummary(pr) {
  const commit=headCommit(pr);
  if (!commit || commit.oid!==pr.headRefOid) return false;
  const contexts=commit.statusCheckRollup?.contexts;
  if (!commit.statusCheckRollup) return true;
  return contexts && !contexts.pageInfo?.hasNextPage && contexts.totalCount===contexts.nodes?.length &&
    contexts.nodes.every(item=>item && (item.databaseId || item.id));
}
function summaryFingerprint(pr) {
  const {body,commits,...metadata}=pr;
  return JSON.stringify([metadata,ciFingerprint(pr)]);
}
function mappedPR(pr) {
  const rollup=headCommit(pr)?.oid===pr.headRefOid?currentRollup(ciSnapshot(pr)):undefined;
  return {
    number:pr.number,title:pr.title,body:pr.body,html_url:pr.url,state:pr.state==='OPEN'?'open':'closed',merged:pr.state==='MERGED',
    merged_at:pr.mergedAt,closed_at:pr.closedAt,
    draft:pr.isDraft,created_at:pr.createdAt,updated_at:pr.updatedAt,additions:pr.additions,deletions:pr.deletions,changed_files:pr.changedFiles,
    merge:pr.mergeStateStatus,mergeable:pr.mergeable,decision:pr.reviewDecision,
    ciRollup:rollup?.state,requiredCI:requiredReviewDayCI(rollup),ciFingerprint:ciFingerprint(pr),
    autoMergeEnabled:Boolean(pr.autoMergeRequest),
    head:{sha:pr.headRefOid,ref:pr.headRefName,repo:pr.headRepository},baseRef:pr.baseRefName,baseSha:pr.baseRefOid,
    baseTip:pr.baseRef?.target?.oid,user:pr.author || {login:'ghost'},
    assignees:pr.assignees?.nodes || [],requested_reviewers:(pr.reviewRequests?.nodes || []).map(item=>item.requestedReviewer).filter(item=>item?.login),
    base:{repo:{full_name:pr.baseRepository?.nameWithOwner || '',private:pr.baseRepository?.isPrivate}},
  };
}
function mappedBatch(repo, rows) {
  return new Map([...rows].map(([number,row])=>{
    const pr=mappedPR(row);
    pr.base.repo.full_name ||= repo;
    return [number,pr];
  }));
}
export async function pullBatch(repo,numbers) {
  return mappedBatch(repo,await queryPRBatch(repo,numbers,true));
}

export function createPRPoller({query=queryPRBatch,clock=Date.now,maxEntries=128,ttlMs=10*60000}={}) {
  const cache=new Map();
  return async function pollBatch(repo,numbers,{force=false,forced=[]}={}) {
    if (!numbers.length) return new Map();
    const key=number=>repo.toLowerCase()+'#'+number;
    const now=clock();
    for (const [id,entry] of cache) if (entry.expires<=now) cache.delete(id);
    const summary=force?null:await query(repo,numbers,false).catch(()=>null);
    const result=new Map();
    const fetchDetails=[];
    const forcedNumbers=new Set(forced);
    for (const number of numbers) {
      const row=summary?.get(number);
      const cached=cache.get(key(number));
      if (row && cached && !forcedNumbers.has(number) && reusablePRSummary(row) &&
          cached.fingerprint===summaryFingerprint(row)) {
        cache.delete(key(number));
        cache.set(key(number),cached);
        result.set(number,cached.row);
      } else if (!summary || row || forcedNumbers.has(number)) fetchDetails.push(number);
      else cache.delete(key(number));
    }
    if (fetchDetails.length) {
      for (const number of fetchDetails) cache.delete(key(number));
      const details=await query(repo,fetchDetails,true);
      for (const [number,row] of details) {
        result.set(number,row);
        if (reusablePRSummary(row)) cache.set(key(number),{fingerprint:summaryFingerprint(row),row,expires:clock()+ttlMs});
      }
    }
    while (cache.size>maxEntries) cache.delete(cache.keys().next().value);
    return mappedBatch(repo,result);
  };
}
// Coalesce overlapping read-only polling requests from independently scheduled views.
export function coalescePRPolls(query) {
  const pending=new Map();
  return (repo,numbers,details)=>{
    const key=repo.toLowerCase()+':'+details;
    if (!pending.has(key)) {
      const tasks=[];
      pending.set(key,tasks);
      setImmediate(async()=>{
        pending.delete(key);
        const unique=[...new Set(tasks.flatMap(task=>task.numbers))];
        const results=new Map();
        try {
          for (let i=0;i<unique.length;i+=24) {
            const rows=await withoutJobCancellation(()=>query(repo,unique.slice(i,i+24),details));
            for (const [number,row] of rows) results.set(number,row);
          }
          for (const task of tasks) task.resolve(new Map(
            task.numbers.filter(number=>results.has(number)).map(number=>[number,results.get(number)])));
        } catch(error) { for (const task of tasks) task.reject(error); }
      });
    }
    return new Promise((resolve,reject)=>pending.get(key).push({numbers,resolve,reject}));
  };
}
const sharedPRPoller=createPRPoller({query:coalescePRPolls(queryPRBatch)});
export async function pullPollingBatch(...args) {
  checkJobCancellation();
  const rows=await sharedPRPoller(...args);
  checkJobCancellation();
  return rows;
}

export async function viewer() {
  const response = await gh('graphql',{query:'query{viewer{login}}'});
  if (response.data?.viewer?.login) return response.data.viewer;
  return gh('user');
}

const conversationQuery=`query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){pullRequest(number:$number){
    comments(last:35){nodes{fullDatabaseId authorAssociation body createdAt updatedAt url author{login}}}
    reviews(last:35){nodes{fullDatabaseId authorAssociation body submittedAt updatedAt url state commit{oid} author{login __typename}}}
    reviewThreads(last:40){nodes{path isResolved isOutdated root:comments(first:1){nodes{fullDatabaseId authorAssociation body createdAt updatedAt url author{login __typename}}}
      comments(last:10){nodes{fullDatabaseId replyTo{fullDatabaseId author{login}}
      authorAssociation body createdAt updatedAt url author{login __typename} line}}}}
  }}
}`;
export async function recentConversation(repo, number) {
  const [owner,name]=repo.split('/');
  const result=await gh('graphql',{query:conversationQuery,variables:{owner,name,number}});
  const pr=result.data?.repository?.pullRequest;
  if (!pr) throw Error('GitHub 404');
  const common=item=>({id:Number(item.fullDatabaseId),body:item.body,user:item.author,created_at:item.createdAt,
    updated_at:item.updatedAt,html_url:item.url,author_association:item.authorAssociation});
  return [
    pr.comments.nodes.map(common),
    pr.reviewThreads.nodes.flatMap(thread=>{
      const root=thread.root?.nodes?.[0];
      const comments=thread.comments.nodes;
      const items=root && !comments.some(item=>item.fullDatabaseId===root.fullDatabaseId) ? [root,...comments] : comments;
      return items.map(item=>({...common(item),path:thread.path,line:item.line,threadResolved:thread.isResolved,
        threadOutdated:thread.isOutdated,threadAuthor:root?.author?.login || item.replyTo?.author?.login,
        in_reply_to_id:item.replyTo?Number(item.replyTo.fullDatabaseId):null}));
    }),
    pr.reviews.nodes.map(item=>({...common(item),submitted_at:item.submittedAt,state:item.state,commit_id:item.commit?.oid})),
  ];
}
export async function reviewThreadsFor(repo,number,head) {
  const [owner,name]=repo.split('/');
  const query=`query($owner:String!,$name:String!,$number:Int!,$after:String){
    repository(owner:$owner,name:$name){pullRequest(number:$number){
      headRefOid state isDraft
      reviewThreads(first:50,after:$after){pageInfo{hasNextPage endCursor} nodes{
        id path isResolved resolvedBy{login} viewerCanResolve comments(first:20){totalCount nodes{
          id body updatedAt url author{login} replyTo{id} pullRequestReview{fullDatabaseId}
        }}
      }}
    }}
  }`;
  const threads=[];
  let after=null;
  do {
    const result=await gh('graphql',{query,variables:{owner,name,number,after}});
    const pr=result.data?.repository?.pullRequest;
    if (pr?.headRefOid!==head || pr.state!=='OPEN' || pr.isDraft) return null;
    const connection=pr.reviewThreads;
    threads.push(...connection.nodes);
    after=connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
  } while (after);
  return threads;
}

export async function resolveReviewThread(id) {
  const query=`mutation($id:ID!){
    resolveReviewThread(input:{threadId:$id}){thread{id isResolved}}
  }`;
  const result=await gh('graphql',{query,variables:{id}});
  const thread=result.data?.resolveReviewThread?.thread;
  if (thread?.id!==id || thread.isResolved!==true) throw Error('GitHub 讨论解决状态待核对');
}
export async function approvalContext(repo,number) {
  const [owner,name]=repo.split('/');
  const query=`query($owner:String!,$name:String!,$number:Int!){
    repository(owner:$owner,name:$name){pullRequest(number:$number){
      title body url headRefOid changedFiles baseRepository{isPrivate} files(first:35){nodes{path changeType}}
    }}
  }`;
  const result=await gh('graphql',{query,variables:{owner,name,number}});
  return result.data?.repository?.pullRequest;
}

export async function approvalReviewContext(repo,number,head) {
  const [owner,name]=repo.split('/');
  const query=`query($owner:String!,$name:String!,$number:Int!,$reviews:String,$threads:String,$readReviews:Boolean!,$readThreads:Boolean!){
    viewer{login}
    repository(owner:$owner,name:$name){pullRequest(number:$number){
      headRefOid body changedFiles author{login} baseRepository{isPrivate}
      reviews(first:50,after:$reviews,states:[APPROVED,CHANGES_REQUESTED,COMMENTED,DISMISSED]) @include(if:$readReviews) {
        pageInfo{hasNextPage endCursor} nodes{author{login __typename} state submittedAt url body}
      }
      reviewThreads(first:25,after:$threads) @include(if:$readThreads) {
        pageInfo{hasNextPage endCursor} nodes{path isResolved isOutdated comments(first:30){pageInfo{hasNextPage} nodes{author{login __typename} url body}}}
      }
    }}
  }`;
  const reviews=[],threads=[];
  let readReviews=true,readThreads=true,reviewCursor=null,threadCursor=null;
  let identity;
  while (readReviews || readThreads) {
    const result=await gh('graphql',{query,variables:{owner,name,number,reviews:reviewCursor,threads:threadCursor,readReviews,readThreads}});
    const pr=result.data?.repository?.pullRequest;
    if (!pr || result.errors?.length || !result.data?.viewer?.login) throw Error('无法核实 GitHub 审查讨论');
    if (pr.headRefOid!==head) return null;
    identity={viewer:result.data.viewer.login,author:pr.author?.login,private:pr.baseRepository?.isPrivate===true,
      body:pr.body,changedFiles:pr.changedFiles};
    if (pr.reviews) reviews.push(...pr.reviews.nodes);
    if (pr.reviewThreads) threads.push(...pr.reviewThreads.nodes);
    readReviews=pr.reviews?.pageInfo.hasNextPage===true;
    readThreads=pr.reviewThreads?.pageInfo.hasNextPage===true;
    const nextReview=pr.reviews?.pageInfo.endCursor;
    const nextThread=pr.reviewThreads?.pageInfo.endCursor;
    if ((readReviews && (!nextReview || nextReview===reviewCursor)) || (readThreads && (!nextThread || nextThread===threadCursor)))
      throw Error('无法核实 GitHub 审查讨论');
    reviewCursor=nextReview;
    threadCursor=nextThread;
  }
  return {...identity,reviews,threads};
}

export async function latestReviewRequest(repo, number, login) {
  const [owner,name]=repo.split('/');
  const query=`query($owner:String!,$name:String!,$number:Int!){
    repository(owner:$owner,name:$name){pullRequest(number:$number){
      timelineItems(last:30,itemTypes:[REVIEW_REQUESTED_EVENT,REVIEW_REQUEST_REMOVED_EVENT]){
        nodes{
          __typename
          ... on ReviewRequestedEvent {id createdAt actor{login} requestedReviewer{... on User{login}}}
          ... on ReviewRequestRemovedEvent {id createdAt actor{login} requestedReviewer{... on User{login}}}
        }
      }
    }}
  }`;
  const response=await gh('graphql',{query,variables:{owner,name,number}});
  const nodes=response.data?.repository?.pullRequest?.timelineItems?.nodes || [];
  const latest=nodes.findLast(event=>event.requestedReviewer?.login?.toLowerCase()===login.toLowerCase());
  return latest?.__typename==='ReviewRequestedEvent' ? latest : null;
}
