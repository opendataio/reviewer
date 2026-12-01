// Old releases persisted CI-only holds as ordinary sent reviews.
export function waitingForCI(draft) {
  return Boolean(draft && !draft.approve && ['sent','quiet','resolved'].includes(draft.state) &&
    (draft.ciWait===true || (draft.ciWait===undefined && !draft.comments?.length &&
      /\b(?:ci|check|test|buildkite|k3)\b/i.test([draft.reason,draft.summary].join(' ')))));
}
export function canResumeCI(pr,draft,checks) {
  return Boolean(pr && draft?.head===pr.head && !pr.approved && !pr.paused &&
    !['closed','merged','approved','ignored','private','old','own','draftPR'].includes(pr.phase) &&
    waitingForCI(draft) && checks?.state==='ready');
}
