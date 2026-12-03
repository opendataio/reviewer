import { requiredReviewDayCI } from './pr-status.mjs';
import { execFile } from 'node:child_process';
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
export async function gh(endpoint, payload, pages = false, { allowEmpty = false, method = 'POST' } = {}) {
  const core=endpoint!=='graphql' && endpoint!=='rate_limit' && !endpoint.startsWith('search/');
  if (Date.now()<secondaryRetryAt) throw Error(secondaryError);
  if (core && Date.now()<restRetryAt) throw Error('GitHub REST 配额已用尽，将自动重试');

  const args = ['api', '--hostname', 'github.com', endpoint];
  if (payload !== undefined) args.push('--method', method, '--input', '-');
  if (pages) args.push('--paginate', '--slurp');
  return new Promise((resolve, reject) => {
    const child = execFile('gh', args, { env, maxBuffer: 24 * 1024 * 1024, timeout: 45000 }, (error, stdout, stderr) => {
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
        reject(Error('GitHub ' + (stderr.match(/HTTP (\d+)/)?.[1] || (error.killed ? '超时' : '请求失败'))));
        return;
      }
      if (allowEmpty && !stdout.trim()) return resolve(null);
      try { resolve(JSON.parse(stdout)); } catch { reject(Error('GitHub 返回了无效的 JSON')); }
    });
    if (payload !== undefined) {
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(payload));
    }
  });
}
export async function search(qualifiers, limit = 40) {
  const data = await gh('search/issues?q=' + encodeURIComponent('is:pr ' + qualifiers) +
    '&sort=updated&order=desc&per_page=' + limit);
  return data.items.map(x => parsePR(x.html_url)).filter(Boolean);
}
export const pull = (repo, number) => gh(`repos/${repo}/pulls/${number}`);
export const pullFiles = (repo, number) => gh(`repos/${repo}/pulls/${number}/files?per_page=100`,undefined,true).then(pages=>pages.flat());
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

export async function pullBatch(repo, numbers) {
  const [owner, name] = repo.split('/');
  const fields = number => `number title url state isDraft createdAt updatedAt headRefOid body additions deletions changedFiles mergeable mergeStateStatus reviewDecision baseRefName baseRefOid headRefName
    baseRef { target { oid } }
    autoMergeRequest{enabledAt}
    commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:100){pageInfo{hasNextPage} nodes{
      ... on CheckRun{name conclusion isRequired(pullRequestNumber:${number})}
      ... on StatusContext{context state isRequired(pullRequestNumber:${number})}
    }}}}}}
    headRepository { nameWithOwner defaultBranchRef { name } owner { login } }
    author { login } assignees(first: 30) { nodes { login } }
    reviewRequests(first: 50) { nodes { requestedReviewer { ... on User { login } } } }
    baseRepository { nameWithOwner isPrivate }`;
  const aliases = numbers.map(number => `p${number}:pullRequest(number:${number}){${fields(number)}}`).join('\n');
  const query = `query { repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){${aliases}} }`;
  const result = await gh('graphql', { query });
  return new Map(Object.values(result.data.repository || {}).filter(Boolean).map(pr => [pr.number, {
    number: pr.number, title: pr.title, body: pr.body, html_url: pr.url, state: pr.state === 'OPEN' ? 'open' : 'closed', merged:pr.state==='MERGED',
    draft: pr.isDraft, created_at:pr.createdAt, updated_at: pr.updatedAt, additions:pr.additions,deletions:pr.deletions,changed_files:pr.changedFiles,
    merge:pr.mergeStateStatus, mergeable:pr.mergeable, decision:pr.reviewDecision,
    ciRollup:pr.commits?.nodes[0]?.commit?.statusCheckRollup?.state,
    requiredCI:requiredReviewDayCI(pr.commits?.nodes[0]?.commit?.statusCheckRollup),
    autoMergeEnabled:Boolean(pr.autoMergeRequest),
    head: { sha:pr.headRefOid, ref:pr.headRefName, repo:pr.headRepository }, baseRef:pr.baseRefName, baseSha:pr.baseRefOid,
    baseTip:pr.baseRef?.target?.oid, user: pr.author || { login: 'ghost' },
    assignees: pr.assignees.nodes, requested_reviewers: pr.reviewRequests.nodes.map(x => x.requestedReviewer).filter(x => x?.login),
    base: { repo: { full_name: pr.baseRepository?.nameWithOwner || repo, private: pr.baseRepository?.isPrivate } },
  }]));
}

export async function viewer() {
  const response = await gh('graphql',{query:'query{viewer{login}}'});
  if (response.data?.viewer?.login) return response.data.viewer;
  return gh('user');
}

const conversationQuery=`query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){pullRequest(number:$number){
    comments(last:35){nodes{fullDatabaseId body createdAt updatedAt url author{login}}}
    reviews(last:35){nodes{fullDatabaseId body submittedAt updatedAt url state commit{oid} author{login __typename}}}
    reviewThreads(last:40){nodes{path comments(last:10){nodes{fullDatabaseId replyTo{fullDatabaseId}
      body createdAt updatedAt url author{login} line}}}}
  }}
}`;
export async function recentConversation(repo, number) {
  const [owner,name]=repo.split('/');
  const result=await gh('graphql',{query:conversationQuery,variables:{owner,name,number}});
  const pr=result.data?.repository?.pullRequest;
  if (!pr) throw Error('GitHub 404');
  const common=item=>({id:Number(item.fullDatabaseId),body:item.body,user:item.author,created_at:item.createdAt,
    updated_at:item.updatedAt,html_url:item.url});
  return [
    pr.comments.nodes.map(common),
    pr.reviewThreads.nodes.flatMap(thread=>thread.comments.nodes.map(item=>({...common(item),path:thread.path,line:item.line,
      in_reply_to_id:item.replyTo?Number(item.replyTo.fullDatabaseId):null}))),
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
