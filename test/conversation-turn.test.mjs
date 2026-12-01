import assert from 'node:assert/strict';
import {test} from 'node:test';
import {awaitingReply,withConversationTurn} from '../conversation-turn.mjs';
const item=(id,login,body='A substantive comment.',extra={})=>({id,user:{login},body,created_at:`2026-12-01T00:00:${String(id).padStart(2,'0')}Z`,...extra});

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
