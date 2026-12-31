const ciFailuresSet=new Set(['FAILURE','ERROR','TIMED_OUT','ACTION_REQUIRED','STARTUP_FAILURE','CANCELLED','STALE']);
const ciPassingSet=new Set(['SUCCESS','NEUTRAL','SKIPPED']);
const result=check=>check?.conclusion || check?.state;

// Scope replacement to the same head, workflow, job name and required status.
export function currentRollup(rollup) {
  const contexts=rollup?.contexts;
  const nodes=contexts?.nodes;
  if (!nodes?.some(check=>check?.conclusion==='CANCELLED')) return rollup;
  const current=nodes.filter(check=>{
    const run=check?.checkSuite?.workflowRun;
    if (check?.conclusion!=='CANCELLED' || !check.name || !run?.workflow?.id || !run.id) return true;
    return !nodes.some(next=>{
      const newer=next?.checkSuite?.workflowRun;
      return newer?.workflow?.id===run.workflow.id && newer.id && newer.id!==run.id &&
        next.name===check.name && next.isRequired===check.isRequired &&
        Date.parse(next.startedAt)>Date.parse(check.startedAt);
    });
  });
  if (current.length===nodes.length) return rollup;
  let state=rollup.state;
  if (state==='FAILURE' && contexts.pageInfo?.hasNextPage===false && current.every(Boolean) &&
      !current.some(check=>ciFailuresSet.has(result(check)))) {
    state=current.every(check=>ciPassingSet.has(result(check)))?'SUCCESS':'PENDING';
  }
  return {...rollup,state,contexts:{...contexts,nodes:current}};
}

export function requiredReviewDayCI(rollup) {
  const contexts=rollup?.contexts;
  const required=(contexts?.nodes || []).filter(check=>check?.isRequired===true);
  const failed=required.filter(check=>ciFailuresSet.has(result(check)));
  const ci=failed.length?'failed':!contexts || contexts.pageInfo?.hasNextPage?'unknown':!required.length?'none':
    required.some(check=>!ciPassingSet.has(result(check)))?'pending':'passed';
  const pending=ci==='pending'?required.filter(check=>!ciPassingSet.has(result(check))).map(check=>check.name || check.context).filter(Boolean):[];
  return {ci,...(pending.length?{ciPending:[...new Set(pending)]}:{}),ciFailures:[...new Set(failed.map(check=>check.name || check.context).filter(Boolean))]};
}

