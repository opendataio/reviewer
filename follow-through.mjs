// A no-fix outcome is a wait for input, not a failed operation to retry on a timer.
export function awaitingAuthorEvidence(pr,fingerprint) {
  return !pr.paused && pr.phase==='needs' &&
    pr.intervention?.kind==='noFix' && pr.intervention.fingerprint===fingerprint;
}

export function authorCheckEvidence(checks,full) {
  const completed=checks.flatMap(check=>{
    const result=check.conclusion || check.state;
    if(!result || ['QUEUED','IN_PROGRESS','PENDING','WAITING','REQUESTED','EXPECTED','SKIPPED','CANCELLED'].includes(result))
      return [];
    return [JSON.stringify([check.workflowName || '',check.name || check.context || '',result,check.detailsUrl || check.targetUrl || ''])];
  });
  return JSON.stringify([[...new Set(completed)].sort(),full?.state==='passed' || full?.state==='failed'
    ? [full.state,full.url || ''] : null]);
}

export function retainAuthorHold(hold,fingerprint,checkEvidence) {
  if(hold?.fingerprint!==fingerprint) return null;
  if(hold.kind!=='noFix') return hold;
  if(hold.checkEvidence!==undefined && hold.checkEvidence!==checkEvidence) return null;
  return {...hold,checkEvidence};
}

// Recovery decisions never grant permission to publish, exceed quotas, or unpause.
export function followThrough(pr,mode,{fingerprint,now=Date.now(),limit=10}={}) {
  if(mode!=='auto' || pr.paused || pr.protectedIntent || !pr.canPush ||
      ['paused','old','closed','private','disabled','working'].includes(pr.phase) || (pr.autoCount||0)>=limit) return null;
  const hold=pr.intervention;
  if(hold && hold.fingerprint!==fingerprint) return null;
  const detail=hold?.detail || pr.error || pr.lastAction || '';
  const kind=hold?.kind || (pr.phase==='error'?'operation':null);
  // These need real authorization or a decision, not another speculative run.
  if(['branch','protected','patchScope','limit','candidate','manual','publish'].includes(kind) ||
    /permission denied|authentication failed|(?:GitHub|HTTP) (?:401|403)|workflow scope|PR diff 包含 AGENTS\.md|仅能在属于/i.test(detail)) return null;
  if(!['needs','error'].includes(pr.phase) || !['operation','environment','fetch','conflict','ci','ciScope'].includes(kind)) return null;
  // The new validator can recover old failures whose hook output was clipped
  // before the failing checks. Reassess those once without the old backoff.
  const recheckLegacyValidation=!pr.localValidation && /^pre-commit 未通过 · /.test(detail) &&
    /\bPassed\b/.test(detail) && !/\bFailed\b/.test(detail);
  const baselineFormatting=/^本地候选 pre-commit 校验受阻/.test(detail) &&
    /hook id: (?:end-of-file-fixer|trailing-whitespace)/.test(detail);
  const retryRevision=baselineFormatting?'baseline-formatting-v1':recheckLegacyValidation?'legacy-validation-v1':null;
  const previous=pr.followThrough?.fingerprint===fingerprint?pr.followThrough:null;
  const old=retryRevision && previous?.retryRevision!==retryRevision?null:previous;
  const attempts=old?.attempts || 0;
  return {kind,detail,attempts,retryRevision,at:old?.nextAt || 0,
    action:pr.conflict || pr.behind?'rebase':'repair',
    delay:Math.min(6*3600000,5*60000*2**Math.min(attempts,7)),due:!old || old.nextAt<=now};
}

export function contextSymbols(text) {
  return [...new Set([...text.matchAll(/`([A-Za-z_][A-Za-z0-9_]{3,79})`/g)].map(x=>x[1]))].slice(0,8);
}

export const transientPublicationFailure = message =>
  !/GitHub (?:400|401|403|404|422)|评论结构|行号|请输入评论/.test(message || '') &&
  /GitHub (?:429|499|5\d\d|超时|请求失败|连接|DNS 解析失败)|无法建立 GitHub 连接|ECONNRESET|ETIMEDOUT|fetch failed|network|MongoDB|超时/i.test(message || '');
