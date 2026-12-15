import { approveWorkflowRun, gh, pull, pullFiles } from './github.mjs';
import { workflowApprovalPolicy } from './repository-policy.mjs';

const same = (left,right) => Boolean(left && right && left.toLowerCase()===right.toLowerCase());
const changesWorkflow = file => [file.filename,file.previous_filename].some(path=>
  /^\.github\/(?:workflows|actions|scripts)\//i.test(path || ''));
const approvalQuery=`query($owner:String!,$name:String!,$number:Int!){
  repository(owner:$owner,name:$name){pullRequest(number:$number){
    state isDraft headRefOid baseRefOid body reviewDecision
    latestOpinionatedReviews(first:50,writersOnly:true){nodes{state authorCanPushToRepository commit{oid}}}
  }}
}`;

function requestedWorkflows(body,policy) {
  const selected=new Set();
  let inScope=false;
  let fence;
  for (const line of String(body || '').replace(/<!--[\s\S]*?-->/g,'').split(/\r?\n/)) {
    const marker=line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (marker) {
      if (!fence) fence=marker[1];
      else if (marker[1][0]===fence[0] && marker[1].length>=fence.length &&
          line.slice(marker.index+marker[0].length).trim()==='') fence=undefined;
      continue;
    }
    if (fence || /^ {0,3}>/.test(line)) continue;
    const heading=line.trim().match(/^(?:\*\*(.*?)\*\*\s*:?|#{1,6}\s+(.*?)):?[ \t]*$/);
    const name=(heading?.[1] ?? heading?.[2])?.replace(/:$/,'');
    if (inScope && (heading || /^\s*<\/?(?:details|summary)\b/i.test(line))) break;
    if (!inScope) {
      inScope=name===policy.scopeHeading;
      continue;
    }
    const choice=line.match(/^ {0,3}[-*+] \[[xX]\]\s+(?:`([\w.-]+)`|([\w.-]+)(?=\s|$))/);
    if (choice) selected.add(choice[1] || choice[2]);
  }
  return new Set(Object.entries(policy.workflows).filter(([,choices])=>
    Array.isArray(choices) && choices.some(choice=>selected.has(choice))).map(([path])=>path));
}

async function reviewedScope(pr,base,policy) {
  const [owner,name]=pr.repo.split('/');
  const result=await gh('graphql',{query:approvalQuery,variables:{owner,name,number:pr.number}});
  const row=result.data?.repository?.pullRequest;
  if (result.errors?.length || row?.state!=='OPEN' || row.isDraft || row.headRefOid!==pr.head || row.baseRefOid!==base ||
      row.reviewDecision==='CHANGES_REQUESTED' || !row.latestOpinionatedReviews?.nodes?.some(review=>
        review?.state==='APPROVED' && review.authorCanPushToRepository===true && review.commit?.oid===pr.head)) return new Set();
  return requestedWorkflows(row.body,policy);
}

export async function approveWaitingWorkflows(pr, fresh, onApproved) {
  const policy=workflowApprovalPolicy(pr.repo);
  if (!policy?.scopeHeading || !policy.workflows || !fresh()) return;
  const remote=await pull(pr.repo,pr.number);
  const fork=remote.head?.repo?.full_name;
  const branch=remote.head?.ref;
  const base=remote.base?.sha;
  const matchesPR = current => current.state==='open' && !current.draft && current.head?.sha===pr.head &&
    same(current.head.repo?.full_name,fork) && current.head.ref===branch &&
    same(current.base?.repo?.full_name,pr.repo) && current.base.ref===remote.base.ref && current.base.sha===base;
  if (!fork || !branch || !base || same(fork,pr.repo) || !matchesPR(remote) || !fresh()) return;
  const selected=requestedWorkflows(remote.body,policy);
  if (!selected.size) return;
  const endpoint=`repos/${pr.repo}/actions/runs?event=pull_request&status=action_required&head_sha=${pr.head}&per_page=100`;
  const needsApproval = run => (run.status==='completed' && run.conclusion==='action_required') ||
    (run.status==='action_required' && (!run.conclusion || run.conclusion==='action_required'));
  const runPath=run=>run.path?.split('@')[0];
  const matchesRun = run => Number.isSafeInteger(run.id) && run.event==='pull_request' && needsApproval(run) &&
    run.head_sha===pr.head && same(run.head_repository?.full_name,fork) && run.head_branch===branch &&
    same(run.repository?.full_name,pr.repo) && selected.has(runPath(run));
  const runs=(await gh(endpoint,undefined,true)).flatMap(page=>page.workflow_runs).filter(matchesRun);
  if (!runs.length || !fresh()) return;
  const [files, open] = await Promise.all([
    pullFiles(pr.repo,pr.number),
    runs.some(run=>!run.pull_requests?.length)
      ? gh(`repos/${pr.repo}/pulls?state=open&head=${encodeURIComponent(fork.split('/')[0]+':'+branch)}&per_page=100`,undefined,true)
        .then(pages=>pages.flat())
      : [],
  ]);
  if (!fresh() || !Number.isSafeInteger(remote.changed_files) || files.length!==remote.changed_files) return;
  if (files.some(changesWorkflow)) return { needsManualApproval:true };
  // GitHub can omit pull_requests for a fork run. Use the fallback only with one matching open PR.
  const matching=open.filter(item=>same(item.head?.repo?.full_name,fork) && item.head?.ref===branch && item.head?.sha===pr.head);
  const unique=matching.length===1 && matching[0].number===pr.number;
  const linked=run=>run.pull_requests?.length
    ? run.pull_requests.length===1 && run.pull_requests[0].number===pr.number
    : unique;
  for (const run of runs) {
    if (!linked(run) || !fresh()) continue;
    const runEndpoint=`repos/${pr.repo}/actions/runs/${run.id}`;
    const scope=await reviewedScope(pr,base,policy);
    if (!fresh() || !scope.has(runPath(run))) continue;
    const live=await gh(runEndpoint);
    if (!fresh() || live.id!==run.id || !matchesRun(live) || !linked(live) || runPath(live)!==runPath(run)) continue;
    try {
      await approveWorkflowRun(pr.repo,run.id);
    } catch (error) {
      if (error.message!=='GitHub 422' || needsApproval(await gh(runEndpoint))) throw error;
      continue;
    }
    onApproved(run.id);
  }
}
