import { get, list, put } from './store.mjs';
import { trackingTrigger } from './review-policy.mjs';

export function noteReview(pr, draft) {
  if (!trackingTrigger(pr)) return;
  const previous=get('reviewHistory',pr.id) || {};
  const started=draft.at || draft.sentAt;
  const newest=!previous.reviewedAt || started>=previous.reviewedAt;
  const published=draft.state==='sent' && (!previous.sentAt || draft.sentAt>=previous.sentAt);
  const old=previous.quality || {};
  const first=old.first || started;
  const quality=draft.quality && newest ? {
    ...draft.quality,first,initialLines:old.initialLines ?? pr.changedLines,
    rounds:draft.quality.rounds+Number(draft.state==='sent'),
    approvedAt:old.approvedAt || (draft.state==='approved'?draft.sentAt:null),
    recent:[...(old.recent || []).filter(r=>r.id!==draft.version),{
      id:draft.version,at:started,count:draft.quality.findings.filter(f=>!f.duplicate).length,
      disputed:draft.quality.findings.filter(f=>f.disputed).length,
      unrelated:draft.quality.findings.filter(f=>f.unrelated).length,
      classified:draft.quality.findings.filter(f=>f.kind).length,
    }].slice(-20),
  } : previous.quality;
  put('reviewHistory',pr.id,{...previous,quality,id:pr.id,repo:pr.repo,number:pr.number,
    title:pr.title,url:pr.url,
    ...(newest?{reviewedAt:started,result:draft.state,head:draft.head,changedLines:pr.changedLines,reviewModel:draft.reviewModel,reviewSession:draft.reviewSession,
      reason:draft.reason,approvalUrl:draft.approvalUrl,approvalOrigin:draft.approvalOrigin,resolvedThreads:draft.resolvedThreads}:{}),
    ...(published?{sentAt:draft.sentAt,commentUrl:draft.commentUrl || (previous.sentAt===draft.sentAt?previous.commentUrl:null)}:{}),
  });
}
export function backfillReviewHistory() {
  if (get('config','review-history-migrated')) return;
  const drafts=new Map(list('draft').map(draft=>[draft.id,draft]));
  for (const event of list('activity').reverse()) {
    if (event.text!=='评论已发到 GitHub') continue;
    const pr=get('pr',event.pr);
    if (pr) noteReview(pr,{state:'sent',at:event.at,sentAt:event.at});
  }
  for (const [id,draft] of drafts) {
    const pr=get('pr',id);
    if (pr) noteReview(pr,draft);
  }
  put('config','review-history-migrated',{done:true});
}
const orderKey='review-history-order';
function sortRows() {
  const order=get('config',orderKey)?.ids || [];
  const positions=new Map(order.map((id,index)=>[id,index]));
  return list('reviewHistory').sort((a,b)=>{
    if (positions.has(a.id) && positions.has(b.id)) return positions.get(a.id)-positions.get(b.id);
    if (positions.has(a.id)) return 1;
    if (positions.has(b.id)) return -1;
    return String(b.reviewedAt).localeCompare(String(a.reviewedAt));
  });
}
export function reviewedRows(current) {
  const byId=new Map(current.map(pr=>[pr.id,pr]));
  return sortRows().map(item=>{
    const current=byId.get(item.id);
    const result=item.result==='quiet' && item.reviewSession?.incomplete?'sourceIncomplete':item.result;
    return {...item,result,phase:current?.sourceIncomplete?'sourceIncomplete':current?.phase || 'old'};
  });
}
export function changeReviewHistory({id,op,neighbor}) {
  const row=get('reviewHistory',id);
  if (!row) throw Error('找不到审查记录');
  if (op==='remove' || op==='restore') {
    put('reviewHistory',id,{...row,removed:op==='remove'});
    return;
  }
  const other=get('reviewHistory',neighbor);
  if (!['up','down'].includes(op) || !other || row.removed || other.removed || id===neighbor)
    throw Error('无法调整这个 PR 的顺序');
  const order=sortRows().map(item=>item.id);
  const first=order.indexOf(id);
  const second=order.indexOf(neighbor);
  if ((op==='up' && second>first) || (op==='down' && second<first)) return;
  [order[first],order[second]]=[order[second],order[first]];
  put('config',orderKey,{ids:order});
}
