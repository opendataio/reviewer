import { approvalReviewContext } from './github.mjs';
import { get, list, put, settings, time } from './store.mjs';
import { projectAllowed } from './projects.mjs';

const bucket='approvalReviewEvidence';
const jobs=new Map();
const loginKey=login=>login?.toLowerCase();
const preview=body=>String(body || '').replace(/<!--[\s\S]*?-->/g,'').replace(/\s+/g,' ').trim().slice(0,160);

export function summarizeReviewParticipants({viewer,author,reviews,threads}) {
  const reviewers=new Map();
  function participant(account) {
    const login=loginKey(account?.login);
    if (!login || login===loginKey(viewer) || login===loginKey(author) || account.__typename==='Bot' || login.endsWith('[bot]')) return null;
    if (!reviewers.has(login)) reviewers.set(login,{login:account.login,reviews:[],threads:[]});
    return reviewers.get(login);
  }
  for (const review of reviews) {
    if (!review?.submittedAt) continue;
    participant(review.author)?.reviews.push({state:review.state,at:review.submittedAt,url:review.url,text:preview(review.body)});
  }
  for (const thread of threads) {
    const included=new Set();
    for (const [index,comment] of (thread?.comments?.nodes || []).entries()) {
      const person=participant(comment?.author);
      if (!person || included.has(person)) continue;
      included.add(person);
      person.threads.push({url:comment.url,text:preview(comment.body),reply:index>0,
        resolved:thread.isResolved===true,outdated:thread.isOutdated===true});
    }
  }
  return [...reviewers.values()].map(person=>{
    const reviews=person.reviews.sort((a,b)=>b.at.localeCompare(a.at));
    return {login:person.login,latest:reviews[0],opinion:reviews.find(review=>['APPROVED','CHANGES_REQUESTED','DISMISSED'].includes(review.state)),
      comments:reviews.filter(review=>review.text),threads:person.threads.sort((a,b)=>Number(a.resolved)-Number(b.resolved))};
  }).sort((a,b)=>Number(b.threads.some(thread=>!thread.resolved))-Number(a.threads.some(thread=>!thread.resolved)) ||
    a.login.localeCompare(b.login));
}

export function approvalReviews(item) {
  const evidence=get(bucket,item.id);
  return evidence?.head===item.head && (!evidence.private || settings().private)?evidence:null;
}

export async function refreshApprovalReviews(id,force=false,maximumAge=60000) {
  const item=get('approval',id);
  if (!item || !(projectAllowed(item.repo,'review') || projectAllowed(item.repo,'author'))) return;
  const before=approvalReviews(item);
  if (!force && Date.now()-Date.parse(before?.attempted)<maximumAge) return;
  if (jobs.has(id)) return jobs.get(id);
  const work=(async()=>{
    const attempted=time();
    const save=patch=>{
      if (get('approval',id)?.head===item.head) put(bucket,id,{head:item.head,attempted,...patch});
    };
    try {
      const current=await approvalReviewContext(item.repo,item.number,item.head);
      if (!current) save({status:'head-changed'});
      else if (current.private && !settings().private) save({status:'unavailable'});
      else save({status:'ok',private:current.private,checked:time(),reviewers:summarizeReviewParticipants(current),
        partial:current.threads.some(thread=>thread.comments?.pageInfo?.hasNextPage)});
    } catch {
      save({...before,status:'unavailable',attempted});
    }
  })();
  jobs.set(id,work);
  try { await work; } finally { jobs.delete(id); }
}

export async function nextApprovalReviews() {
  if (jobs.size) return;
  const item=list('approval').find(item=>{
    const pr=[get('pr',item.id),get('own',item.id)].find(pr=>pr?.head===item.head && !['merged','closed'].includes(pr.phase));
    if (!pr || (pr.private && !settings().private) ||
        !(projectAllowed(item.repo,'review') || projectAllowed(item.repo,'author'))) return false;
    const seen=approvalReviews(item);
    return !seen || Date.now()-Date.parse(seen.attempted)>(seen.status==='ok'?30:10)*60000;
  });
  if (item) await refreshApprovalReviews(item.id,false,10*60000);
}
