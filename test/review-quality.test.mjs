import test from 'node:test';
import assert from 'node:assert/strict';
import {qualityDefaults as defaults,reviewTrail,decideQuality,candidateEvidence} from '../review-quality.mjs';

const blocker={kind:'blocker',reason:'The changed call loses data',existing:false,duplicate:false,disputed:false,unrelated:false,regression:false};
const item={body:'Check this',path:'p',line:4};
const decide=(rounds,votes,options={})=>decideQuality({...defaults,...options},{rounds,previous:[]},
  votes.map(()=>item),{findings:votes}).hold;

test('one marked review counts once across inline comments and replies, across heads',()=>{
  const message=(n,type)=>({body:'text\n<!-- local-reviewer:'+String(n).padStart(36,'0')+':'+type+' -->',user:{login:'Me'}});
  const trail=reviewTrail([[],[message(1,'inline'),message(1,'reply'),message(2,'reply')],
    [message(1,'review'),{...message(3,'review'),state:'APPROVED'},{...message(4,'review'),user:{login:'other'}}]],'me','author');
  assert.equal(trail.rounds,2);
  assert.equal(decideQuality(defaults,trail,[item]).hold,'limit');
  assert.equal(decideQuality(defaults,trail,[]).hold,null);
});
test('hold mixed reviews, unchecked evidence, disputes, repeated and unrelated issues privately',()=>{
  assert.equal(decide(0,[blocker]),null);
  for (const k of ['existing','disputed','duplicate','unrelated']) assert.equal(decide(0,[blocker,{...blocker,[k]:true}]),k);
  assert.equal(decide(0,[blocker,{...blocker,kind:'optional'}]),'optional');
  assert.equal(decide(0,[{}]),'unverified');
  assert.equal(decide(0,[{}],{secondOpinion:false}),null);
  assert.equal(decide(0,[{...blocker,existing:true}],{compareReviewBase:false}),null);
});
test('rechecks require a new regression and respect a configurable cap',()=>{
  assert.equal(decide(1,[blocker]),'scope');
  const regression={...blocker,regression:true};
  assert.equal(decide(1,[regression]),null);
  assert.equal(decide(2,[regression]),'limit');
  assert.equal(decide(2,[regression],{reviewRoundLimit:3}),null);
});
test('independent review reuses only the matching patch context',()=>{
  assert.match(candidateEvidence([item],[{filename:'p',patch:'@@ -2,1 +4,1 @@\n-old\n+new'}])[0].hunk,/new/);
});
