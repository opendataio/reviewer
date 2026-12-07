// A known pending check can finish independently of a positive code review.
export function approvalCIState(snapshot) {
  if (snapshot?.state==='ready') return 'passed';
  const checks=snapshot?.checks;
  return checks?.some(check=>check.bucket==='pending') &&
    checks.every(check=>['pass','skipping','pending'].includes(check.bucket)) ? 'pending' : 'blocked';
}

// Old releases persisted CI-only holds as ordinary sent reviews.
export function waitingForCI(draft) {
  return Boolean(draft && !draft.approve && ['sent','quiet','resolved'].includes(draft.state) &&
    (draft.ciWait===true || (draft.ciWait===undefined && !draft.comments?.length &&
      /\b(?:ci|check|test|buildkite|k3)\b/i.test([draft.reason,draft.summary].join(' ')))));
}
function needsPendingApprovalReassessment(draft,checks) {
  return approvalCIState(checks)==='pending' && draft?.ciApprovalPolicy===undefined &&
    draft.state==='quiet' && draft.ciWait===true && draft.limited===false &&
    !draft.mergeConflict && !draft.failedRequired?.length && !draft.summary && !draft.comments?.length;
}

export function canResumeCI(pr,draft,checks) {
  return Boolean(pr && draft?.head===pr.head && !pr.approved && !pr.paused &&
    !['closed','merged','approved','ignored','private','old','own','draftPR'].includes(pr.phase) &&
    waitingForCI(draft) && (checks?.state==='ready' || needsPendingApprovalReassessment(draft,checks)));
}
