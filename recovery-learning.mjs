const actions=new Set(['signoff-own-tip','signoff-own-commits','rebase','context-expansion','verified-local-validation','scoped-format']);
// Learn only an observed, validated and confirmed publication, never a plan.
export function verifiedRecoveryLesson(pr,candidate,remoteHead,previous,at) {
  if(previous?.verifiedHead===remoteHead || !pr.followThrough || remoteHead!==candidate?.head || !candidate.validation?.checks ||
    ['failed','baseline','unavailable'].includes(candidate.validation.testStatus)) return null;
  const recipe=[...new Set(candidate.recoveryActions || [])].filter(x=>actions.has(x));
  if(!recipe.length) return null;
  return {repo:pr.repo,recipe,verifiedHead:remoteHead,source:pr.head,base:candidate.base,
    checks:candidate.validation.checks,testStatus:candidate.validation.testStatus,
    successfulRuns:(previous?.successfulRuns || 0)+1,at};
}
