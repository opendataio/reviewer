import { isVipActor } from './identity.mjs';
import { settings, get, put, time } from './store.mjs';
import { repositoryPolicy } from './repository-policy.mjs';
import { runtime } from './local-config.mjs';

export const newestTrigger = pr => pr?.triggers?.at(-1);
export const reviewRequest = pr => newestTrigger(pr)?.kind==='manual'
  ? pr.triggers.findLast(event=>event.kind!=='manual') || mentionTrigger(pr) || newestTrigger(pr)
  : newestTrigger(pr);
const verified=event=>event?.kind==='mention' && event.verified===true || event?.kind==='slack' && event.explicit===true;
export const vipRequest = event => verified(event) && isVipActor(event);
export const mentionTrigger = pr => verified(pr?.intake) ? pr.intake : pr?.triggers?.find(verified) || null;
export const trackingTrigger = pr => mentionTrigger(pr) || (['manual','reviewDaySlack'].includes(pr?.intake?.kind) ? pr.intake : null);
const initiatingRequest = pr => pr?.triggers?.findLast(event=>!['followup','rerequest'].includes(event.kind)) || trackingTrigger(pr);
export const directGitHubMention = event => event?.kind==='mention' && event.verified===true &&
  (event.solo===true || event.firstMention===true);
export function autoReviewRequested(pr) {
  const request=initiatingRequest(pr);
  return ['manual','reviewDaySlack'].includes(request?.kind) || directGitHubMention(request) || vipRequest(request);
}
const ordinaryGitHubMention = pr => {
  const request=initiatingRequest(pr);
  return directGitHubMention(request) && !vipRequest(request) ? request : null;
};
export function manualQuotaRequired(pr) {
  const request=ordinaryGitHubMention(pr);
  return Boolean(request?.id && get('reviewQuotaHold',pr.id)?.requestId===request.id);
}
export function manualReviewReason(pr) {
  if (manualQuotaRequired(pr)) return 'quota';
  if (autoReviewRequested(pr)) return null;
  const request=initiatingRequest(pr);
  if (request?.kind==='mention' && request.verified===true && request.solo===false) return 'groupMention';
  if (request?.kind==='slack' && request.explicit===true) return 'slack';
  return 'noAutomaticRequest';
}
export function holdOverQuotaMention(pr, entry=quota()) {
  const request=ordinaryGitHubMention(pr);
  if (!request?.id || fitsQuota(pr,entry) || manualQuotaRequired(pr)) return;
  put('reviewQuotaHold',pr.id,{requestId:request.id});
}
export const changedLines = pr => Number.isSafeInteger(pr?.additions) && Number.isSafeInteger(pr.deletions) ? pr.additions+pr.deletions : undefined;
export function reviewSizeAdmitted(pr) {
  if (pr?.reviewSizeAdmitted===true) return true;
  if (!pr?.id || !trackingTrigger(pr)) return false;
  const draft=get('draft',pr.id);
  const signal=draft?.trigger && pr.triggers?.find(event=>event.id===draft.trigger);
  if (signal && signal.kind!=='manual') return true;
  const intake=trackingTrigger(pr);
  if (!(directGitHubMention(intake) || vipRequest(intake) || intake.kind==='reviewDaySlack')) return false;
  const reviewedAt=get('reviewHistory',pr.id)?.reviewedAt;
  const firstManual=pr.triggers?.find(event=>event.kind==='manual')?.at;
  return Boolean(reviewedAt && (!firstManual || Date.parse(reviewedAt)<Date.parse(firstManual)));
}
export const bypassReviewSize = pr => newestTrigger(pr)?.kind==='manual' || vipRequest(newestTrigger(pr)) || reviewSizeAdmitted(pr);
export const reviewScopeLines = pr => pr?.reviewScope &&
  pr.reviewScope.pattern===repositoryPolicy(pr.repo)?.reviewSizeExcludePattern?.source
  ? pr.reviewScope.lines : pr?.changedLines;
export function outsideReviewScope(pr, limit = settings().autoReviewMaxLines) {
  const lines=reviewScopeLines(pr);
  return Number.isSafeInteger(lines) && lines>limit && !bypassReviewSize(pr);
}
export function reviewScopedDiff(repo, remote, files) {
  const pattern=repositoryPolicy(repo)?.reviewSizeExcludePattern;
  if (!pattern || !Number.isSafeInteger(remote.changed_files) || files.length!==remote.changed_files) return;
  const names=new Set();
  let additions=0, deletions=0, lines=0;
  const publicFiles=[], excludedFiles=[];
  for (const file of files) {
    const {filename,previous_filename:previous}=file;
    if (!filename || names.has(filename) || !Number.isSafeInteger(file.additions) || file.additions<0 ||
        !Number.isSafeInteger(file.deletions) || file.deletions<0 || (file.status==='renamed' && !previous)) return;
    names.add(filename);
    additions+=file.additions;
    deletions+=file.deletions;
    if (pattern.test(filename) && (!previous || pattern.test(previous))) excludedFiles.push(file);
    else {
      publicFiles.push(file);
      lines+=file.additions+file.deletions;
    }
  }
  if (additions!==remote.additions || deletions!==remote.deletions) return;
  return {lines,files:[...publicFiles,...excludedFiles]};
}
export function focusedChange(repo,files) {
  const pattern=repositoryPolicy(repo)?.focusedPathPattern;
  return Boolean(pattern && files.length && files.every(file=>pattern.test(file)));
}
export const manualPriority = pr => Boolean(pr?.urgentReview || (newestTrigger(pr)?.kind==='manual' &&
  newestTrigger(pr).urgent===true && newestTrigger(pr).head===pr.head));

export function otherReviewHold(pr) {
  const hold=pr?.otherReview;
  const signal=newestTrigger(pr);
  const renewed=signal?.kind==='manual' || (['mention','followup','rerequest'].includes(signal?.kind) &&
    signal.actor?.toLowerCase()===pr?.author?.toLowerCase());
  return hold && !(renewed && signal.at>hold.at) ? hold : null;
}

export function handledAuthorReply(pr,draft=get('draft',pr.id)) {
  const signal=newestTrigger(pr);
  if (draft?.head===pr.head && draft?.trigger===signal?.id && draft?.reviewSession?.incomplete &&
      ['quiet','sourceIncomplete'].includes(draft.state)) return false;
  return signal?.kind==='followup' && Boolean(signal.id) && (pr.handledFollowup===signal.id ||
    (draft?.trigger===signal.id && !(draft.state==='quiet' && draft.limited===true) &&
      ['sent','approved','quiet','resolved','discarded'].includes(draft.state)));
}

export function githubMentions(text) {
  if (!text) return new Set();
  const source=text.replace(/<!--[^]*?-->/g,' ').replace(/^```[^\n]*\n[^]*?^```.*$/gm,' ')
    .replace(/^~~~[^\n]*\n[^]*?^~~~.*$/gm,' ').replace(/^\s*>.*$/gm,' ')
    .replace(/(`+)[^\n]*?\1/g,' ');
  return new Set([...source.matchAll(/(?:^|[^\w.@/\\-])@([A-Za-z0-9-]+)(?![\w-])/g)].map(match=>match[1].toLowerCase()));
}
export const mentionsMe=(text,login)=>Boolean(login && githubMentions(text).has(login.toLowerCase()));

export function githubMentionScope(text, login) {
  const recipient=login.toLowerCase();
  const mentions=githubMentions(text);
  if (!mentions.has(recipient)) return null;
  return {solo:mentions.size===1,firstMention:mentions.values().next().value===recipient};
}

const dateFormat=new Intl.DateTimeFormat('en-CA',{timeZone:runtime.quotaTimeZone,year:'numeric',month:'2-digit',day:'2-digit'});
export function quota(date=new Date()) {
  const day=dateFormat.format(date);
  const entry=get('reviewDay',day) || {day,prs:[]};
  return {...entry,limit:settings().dailyLimit,used:entry.prs.length};
}
export function reviewPriority(pr) {
  if (pr?.ciResume && pr.ciResume.head===pr.head && pr.ciResume.version===get('draft',pr.id)?.version) return 1;
  if (manualPriority(pr)) return 3;
  const author=pr.author?.toLowerCase();
  const event=reviewRequest(pr);
  if (author && event?.kind==='followup' && event.actor?.toLowerCase()===author && trackingTrigger(pr) &&
      !handledAuthorReply(pr) && !otherReviewHold(pr)) return 2;
  if (event?.kind==='reviewDaySlack') return 1.5;
  return vipRequest(event) ? 1.75 : 0;
}
export const quotaExempt = pr => reviewPriority(pr)>0;
export function compareReviewPriority(left,right) {
  const priority=reviewPriority(right)-reviewPriority(left) ||
    Number(newestTrigger(right)?.kind==='manual')-Number(newestTrigger(left)?.kind==='manual');
  if (priority) return priority;
  const a=ordinaryGitHubMention(left), b=ordinaryGitHubMention(right);
  if (a && b) return String(a.at || '').localeCompare(String(b.at || '')) || left.id.localeCompare(right.id);
  return Number(Boolean(b))-Number(Boolean(a)) ||
    String(right.remoteUpdated || right.updated || '').localeCompare(String(left.remoteUpdated || left.updated || ''));
}
export function fitsQuota(pr, entry=quota()) {
  return quotaExempt(pr) || entry.prs.includes(pr.id) || entry.used<entry.limit;
}
export function claim(pr) {
  if (quotaExempt(pr)) return true;
  const entry=quota();
  if (!fitsQuota(pr,entry)) return false;
  if (!entry.prs.includes(pr.id)) put('reviewDay',entry.day,{day:entry.day,prs:[...entry.prs,pr.id],at:time()});
  return true;
}

export function quotaPartition(rows,entry=quota(),reserved=0) {
  let remaining=Math.max(0,entry.limit-entry.used-reserved);
  const scheduled=[],deferred=[];
  for (const row of rows) {
    if (quotaExempt(row) || entry.prs.includes(row.id)) scheduled.push(row);
    else if (remaining>0) {remaining--;scheduled.push(row);}
    else deferred.push(row);
  }
  return {scheduled,deferred};
}
