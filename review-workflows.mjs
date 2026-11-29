import { approveWorkflowRun, gh, pull, pullFiles } from './github.mjs';

const same = (left,right) => Boolean(left && right && left.toLowerCase()===right.toLowerCase());
const changesWorkflow = file => [file.filename,file.previous_filename].some(path=>
  /^\.github\/(?:workflows|actions)\//i.test(path || ''));

export async function approveWaitingWorkflows(pr, fresh, onApproved) {
  if (!fresh()) return;
  const remote=await pull(pr.repo,pr.number);
  const fork=remote.head?.repo?.full_name;
  const branch=remote.head?.ref;
  const matchesPR = current => current.state==='open' && !current.draft && current.head?.sha===pr.head &&
    same(current.head.repo?.full_name,fork) && current.head.ref===branch &&
    same(current.base?.repo?.full_name,pr.repo) && current.base.ref===remote.base.ref;
  if (!fork || !branch || same(fork,pr.repo) || !matchesPR(remote) || !fresh()) return;
  const endpoint=`repos/${pr.repo}/actions/runs?event=pull_request&status=action_required&head_sha=${pr.head}&per_page=100`;
  const runs=(await gh(endpoint,undefined,true)).flatMap(page=>page.workflow_runs).filter(run=>
    Number.isSafeInteger(run.id) && run.event==='pull_request' && run.conclusion==='action_required' &&
    run.head_sha===pr.head && same(run.head_repository?.full_name,fork) && run.head_branch===branch &&
    same(run.repository?.full_name,pr.repo));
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
  // GitHub can omit pull_requests for a fork run. Only use the fallback if this fork branch has exactly one matching open PR.
  const matching=open.filter(item=>same(item.head?.repo?.full_name,fork) && item.head?.ref===branch && item.head?.sha===pr.head);
  const unique=matching.length===1 && matching[0].number===pr.number;
  for (const run of runs) {
    const linked=run.pull_requests?.length
      ? run.pull_requests.length===1 && run.pull_requests[0].number===pr.number
      : unique;
    if (!linked) continue;
    if (!fresh() || !matchesPR(await pull(pr.repo,pr.number)) || !fresh()) return;
    try {
      await approveWorkflowRun(pr.repo,run.id);
    } catch (error) {
      if (error.message!=='GitHub 422') throw error;
      const live=await gh(`repos/${pr.repo}/actions/runs/${run.id}`);
      if (live.conclusion==='action_required') throw error;
      continue;
    }
    onApproved(run.id);
  }
}
