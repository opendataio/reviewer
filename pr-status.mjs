const ciFailuresSet=new Set(['FAILURE','ERROR','TIMED_OUT','ACTION_REQUIRED','STARTUP_FAILURE','CANCELLED','STALE']);
const ciPassingSet=new Set(['SUCCESS','NEUTRAL','SKIPPED']);
export function requiredReviewDayCI(rollup) {
  const contexts=rollup?.contexts;
  const required=(contexts?.nodes || []).filter(check=>check?.isRequired===true);
  const result=check=>check.conclusion || check.state;
  const failed=required.filter(check=>ciFailuresSet.has(result(check)));
  const ci=failed.length?'failed':!Array.isArray(contexts?.nodes) || contexts.pageInfo?.hasNextPage?'unknown':!required.length?'none':
    required.some(check=>!ciPassingSet.has(result(check)))?'pending':'passed';
  return {ci,ciFailures:[...new Set(failed.map(check=>check.name || check.context).filter(Boolean))]};
}

