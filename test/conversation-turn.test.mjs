import assert from 'node:assert/strict';
import {test} from 'node:test';
import {awaitingReply,latestOtherReviewerThread,repliesToReviewer,unansweredReviewerThread,withConversationTurn} from '../conversation-turn.mjs';
import {hasStandingApproval} from '../review-origin.mjs';
const item=(id,login,body='A substantive comment.',extra={})=>({id,user:{login},body,created_at:`2026-12-01T00:00:${String(id).padStart(2,'0')}Z`,...extra});

test('an approval still stands across new commits and requests until a later decisive review',()=>{
  const approval=item(1,'reviewer','',{state:'APPROVED',commit_id:'old'});
  const comment=item(2,'reviewer','',{state:'COMMENTED',commit_id:'new'});
  const otherApproval=item(3,'other','',{state:'APPROVED',commit_id:'new'});
  assert.equal(hasStandingApproval([approval,comment,otherApproval],'Reviewer'),true);
  assert.equal(hasStandingApproval([comment,otherApproval],'reviewer'),false);
  assert.equal(hasStandingApproval([approval,{...comment,state:'CHANGES_REQUESTED'}],'reviewer'),false);
  assert.equal(hasStandingApproval([{...approval,state:'DISMISSED'},otherApproval],'reviewer'),false);
});

test('a new head, bots, edits, and empty approvals do not grant another PR conversation turn',()=>{
  const own=item(1,'Reviewer',undefined,{commit_id:'old-head',updated_at:'2027-01-01'});
  assert.equal(awaitingReply([[],[],[own]],'reviewer'),true);
  assert.equal(awaitingReply([[item(2,'ci[bot]')],[],[own]],'reviewer'),true);
  assert.equal(awaitingReply([[item(2,'automation',undefined,{user:{login:'automation',type:'Bot'}})],[],[own]],'reviewer'),true);
  assert.equal(awaitingReply([[],[],[own,item(3,'other','<!-- marker -->',{state:'APPROVED'})]],'reviewer'),true);
  assert.equal(awaitingReply([[item(4,'author')],[],[own]],'reviewer'),false);
  assert.equal(awaitingReply([[item(4,'author','<!-- marker -->')],[],[own]],'reviewer'),true);
  assert.equal(awaitingReply([[],[],[]],'reviewer'),false);
});

test('inline turns are isolated from the PR conversation and unrelated threads',()=>{
  const inline=[item(1,'author'),item(2,'reviewer',undefined,{in_reply_to_id:1}),item(3,'other',undefined,{in_reply_to_id:99})];
  assert.equal(awaitingReply([[item(4,'author')],inline,[]],'reviewer',1),true);
  assert.equal(awaitingReply([[],inline,[]],'reviewer',2),true);
  assert.equal(awaitingReply([[],inline,[]],'reviewer'),false);
  inline.push(item(5,'author',undefined,{in_reply_to_id:1}));
  assert.equal(awaitingReply([[],inline,[]],'reviewer',1),false);
  assert.equal(awaitingReply([[],[item(6,'author')],[item(1,'reviewer')]],'reviewer'),true);
});

test('author replies follow the owner of the discussion and an active third-party thread can take over',()=>{
  const own=item(1,'reviewer',undefined,{path:'own.py',threadResolved:false});
  const other=item(3,'other',undefined,{path:'other.py',threadResolved:false,html_url:'https://github.com/org/repo/pull/42#discussion_r3'});
  const reply=item(4,'author',undefined,{path:'other.py',in_reply_to_id:3,threadAuthor:'other'});
  const parts=[[],[own,other,reply],[]];
  assert.equal(repliesToReviewer(reply,parts,'reviewer'),false);
  assert.equal(repliesToReviewer({...reply,in_reply_to_id:1,threadAuthor:'reviewer'},parts,'reviewer'),true);
  assert.equal(repliesToReviewer(item(5,'author'),parts,'reviewer'),false);
  assert.deepEqual(latestOtherReviewerThread(parts,'reviewer','author',own.created_at),
    {at:other.created_at,reviewer:'other',url:other.html_url});
  assert.equal(latestOtherReviewerThread(parts,'reviewer','author',reply.created_at),null);
  assert.equal(latestOtherReviewerThread([[],[own,{...other,threadResolved:true}],[]],'reviewer','author',own.created_at),null);
});

test('an open unanswered thread stays visible even after a later quiet review',()=>{
  const thread={threadResolved:false,threadAuthor:'reviewer',path:'code.py'};
  const root=item(1,'reviewer','Can you cover this case?',{...thread,html_url:'https://github.com/org/repo/pull/42#discussion_r1'});
  const reply=item(2,'author','Updated.',{...thread,in_reply_to_id:1});
  const quiet=item(3,'reviewer','<!-- local marker -->',{state:'COMMENTED'});
  assert.deepEqual(unansweredReviewerThread([[],[root],[quiet]],'reviewer'),{at:root.created_at,url:root.html_url});
  assert.equal(unansweredReviewerThread([[],[root,reply],[quiet]],'reviewer'),null);
  assert.equal(unansweredReviewerThread([[],[{...root,threadResolved:true}],[quiet]],'reviewer'),null);
  assert.equal(unansweredReviewerThread([[],[{...root,threadOutdated:true}],[quiet]],'reviewer'),null);
});

test('review and CI publication share a per-PR turn lock and release it on failure',async()=>{
  let release;
  const hold=new Promise(resolve=>{release=resolve;});
  const order=[];
  const first=withConversationTurn('pr',async()=>{order.push('review');await hold;throw Error('failure');});
  const second=withConversationTurn('pr',async()=>order.push('ci'));
  await withConversationTurn('other',async()=>order.push('other'));
  assert.deepEqual(order,['review','other']);
  release();
  await assert.rejects(first,/failure/);await second;
  assert.deepEqual(order,['review','other','ci']);
});
