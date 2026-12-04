import { repositoryPolicy } from './repository-policy.mjs';

export function fullLabelFor(repo,baseRef) {
  const full=repositoryPolicy(repo)?.full;
  return full?.basePattern?.test(baseRef || '') ? full.label : undefined;
}

export function ciPlan(pr, files, current = []) {
  const policy=repositoryPolicy(pr.repo);
  if (!policy?.skip?.label || !files.length) return null;
  const {skip}=policy;
  const full=fullLabelFor(pr.repo,pr.baseRef);
  const labels=new Set(current);
  const hasSkip=labels.has(skip.label);
  const result=(kind,reason)=>({kind,reason,label:skip.label,hasSkip});
  const doc=path=>policy.documentationPattern?.test(path) && /\.(?:md|rst|adoc|txt|png|jpe?g|gif|svg|webp)$/i.test(path);
  if (files.some(path=>policy.packagingPattern?.test(path) || policy.full?.sourcePattern?.test(path) || skip.smokeBlockPattern?.test(path)))
    return result('full','涉及原生代码、构建或共享 CI 覆盖');
  if (skip.overrideLabels?.some(label=>labels.has(label)) || labels.has(policy.full?.label) ||
      (full && (pr.decision==='APPROVED' || pr.approved===true)))
    return result('full','已有完整验证要求');
  if (files.every(doc))
    return result('skip','仅文档改动，可以跳过昂贵 CI');
  if (skip.smokePattern && files.every(path=>doc(path) || skip.smokePattern.test(path)))
    return result('smoke','适合保留普通 smoke 和相关测试');
  return result('standard','改动超出已确认的轻量范围');
}

export function labelPlan(pr, files, current, managed = []) {
  const policy=repositoryPolicy(pr.repo);
  if (!policy || !files.length) return {add:[],remove:[]};
  const add = new Map();
  const labels = new Set(current);
  const any = pattern => pattern && files.some(file=>pattern.test(file));
  const addIf = (condition, name, reason) => { if (condition && name && !labels.has(name)) add.set(name,reason); };
  const fullLabel=fullLabelFor(pr.repo,pr.baseRef);
  const needsFull=fullLabel && !pr.draft &&
    (pr.decision==='APPROVED' || any(policy.packagingPattern) || any(policy.full.sourcePattern));
  for (const {label,pattern,reason} of policy.labels) addIf(any(pattern),label,reason);
  addIf(needsFull,fullLabel,pr.decision==='APPROVED'?'PR 已获批准，触发完整构建':'更改涉及构建、打包或原生源码');

  const validation=ciPlan(pr,files,current);
  const skip=validation?.label;
  const canSkip=validation?.kind==='skip' && !needsFull;
  addIf(canSkip,skip,validation?.reason);
  return {add:[...add].map(([label,reason])=>({label,reason})),
    remove:skip && labels.has(skip) && managed.includes(skip) && !canSkip ? [skip] : [],validation};
}

export function fullConclusion(run, jobs, fullJobs) {
  if (!run) return 'waiting';
  if (run.status !== 'completed') return 'running';
  if (!fullJobs?.length) return 'unknown';
  const groups = fullJobs.map(name => jobs.filter(job => job.name === name || job.name.startsWith(name + ' / ')));
  if (groups.some(group => group.some(job => ['failure','timed_out','action_required','startup_failure'].includes(job.conclusion)))) return 'failed';
  if (run.conclusion !== 'success' || groups.some(group => !group.some(job => job.conclusion === 'success') ||
    group.some(job => !['success','skipped','neutral'].includes(job.conclusion)))) return 'incomplete';
  return 'passed';
}

export function protectedAuthorTitle(title,policy) {
  return Boolean(policy.protectedTitlePattern && new RegExp(policy.protectedTitlePattern,'i').test(title));
}

export function authorCIEvidenceKey(pr) {
  return JSON.stringify([pr.head,pr.baseSha,pr.ciFingerprint,pr.labels,pr.full?.state]);
}

export function authorSelfReviewStep(pr,review,policy,mode) {
  if (mode!=='auto' || policy.selfReview!=='automatic' || !pr.canPush || pr.paused || pr.protectedIntent ||
      !pr.checked || ['checking','working','closed','old','private','disabled','paused'].includes(pr.phase)) return '';
  if (review?.head!==pr.head || !review.verdict) return 'review';
  if (review.verdict==='inconclusive') return 'evidence';
  if (pr.pendingPublish || pr.conflict || pr.behind || pr.feedback?.length || pr.checks?.length ||
      pr.phase==='prepared' || pr.intervention) return '';
  if (review.verdict==='repair') return 'repair';
  if (review.verdict!=='passed') return '';
  if (pr.draft) return policy.draft==='readyAfterFix' ? 'ready' : '';
  if (pr.checksPending || pr.ciScopeKnown!==true || pr.labelPlan?.add?.length || pr.labelPlan?.remove?.length ||
      (pr.full && pr.full.state!=='passed')) return 'ci';
  if (pr.selfReadyEvidence!==authorCIEvidenceKey(pr)) return 'verify';
  return pr.approved ? '' : 'reviewer';
}

export function authorReviewHandoff(pr,candidate,policy,at) {
  if (candidate.patchError || !candidate.validation?.checks ||
      !['passed','none'].includes(candidate.validation.testStatus)) return null;
  const reviewers=[...new Set((candidate.replies || []).map(reply=>reply.author)
    .filter(login=>/^[a-z\d](?:[a-z\d-]{0,38})$/i.test(login || '')).map(login=>login.toLowerCase()))];
  const ready=pr.draft && policy.draft==='readyAfterFix' &&
    (reviewers.length>0 || candidate.repairedCI===true);
  const request=policy.reviewRequest==='addressedReviewers' ? reviewers : [];
  return ready || request.length ? {head:candidate.head,ready,reviewers:request,at} : null;
}

export function authorHandoffStep(pr,remote,policy) {
  const handoff=pr.reviewHandoff;
  if (!handoff || pr.pendingPublish || handoff.head!==remote.head?.sha ||
      pr.head!==handoff.head || pr.feedback?.length || pr.checks?.length || pr.behind || pr.conflict ||
      remote.mergeable==='CONFLICTING' || ['DIRTY','BEHIND'].includes(remote.merge) ||
      protectedAuthorTitle(remote.title,policy) || remote.requiredCI?.ci==='failed') return '';
  if (remote.draft) return handoff.ready && policy.draft==='readyAfterFix'?'ready':'';
  if (!handoff.reviewers.length || policy.reviewRequest!=='addressedReviewers') return 'done';
  return ['passed','none'].includes(remote.requiredCI?.ci)?'request':'';
}

export function pendingHandoffReviewers(handoff,remote,reviews,login) {
  const requested=new Set((remote.requested_reviewers || []).map(person=>person.login.toLowerCase()));
  const since=Date.parse(handoff.at);
  const responded=new Set(reviews.filter(review=>review.user?.login &&
    (Date.parse(review.submitted_at)>=since || (review.state==='APPROVED' && review.commit_id===handoff.head)))
    .map(review=>review.user.login.toLowerCase()));
  return handoff.reviewers.filter(person=>person!==login?.toLowerCase() && !requested.has(person) && !responded.has(person));
}
