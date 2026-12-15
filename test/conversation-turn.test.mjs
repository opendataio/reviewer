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

test('Reviewer sessions read a changed file and its caller before requesting a verdict',async()=>{
  const {runReviewSession}=await import('../review-session.mjs');
  const turns=[];
  const evidence=new Map([
    ['head:worker.py','def run(): bind_device()'],
    ['base:caller.py','worker.run()'],
  ]);
  const {session,assess}=await runReviewSession({
    context:{pull:{head:'fixed-head'},patches:[{filename:'worker.py'}]},instructions:'Review the PR.',sourceBudget:32,
    call:async(kind,_prompt,data)=>{
      turns.push(kind);
      if (turns.length===1) return {requests:[{path:'worker.py',revision:'head'}]};
      assert.equal(data.sources[0].text,evidence.get('head:worker.py'));
      if (turns.length===2) return {requests:[{path:'caller.py',revision:'base'}]};
      assert.equal(data.sources[1].text,evidence.get('base:caller.py'));
      return {decision:'hold'};
    },
    readSources:async files=>new Map(files.map(({key})=>[key,evidence.get(key)])),
  });
  assert.deepEqual(await assess(),{decision:'hold'});
  assert.deepEqual(turns,['review-source','review-source','review']);
  assert.equal(session.incomplete,false);
  assert.deepEqual(session.sources,[
    {path:'worker.py',revision:'head',status:'read'},
    {path:'caller.py',revision:'base',status:'read'},
  ]);
});

test('Reviewer sessions mark unavailable evidence and exclude paths outside the snapshot',async()=>{
  const {runReviewSession}=await import('../review-session.mjs');
  let reads=0;
  const {session}=await runReviewSession({
    context:{patches:[]},instructions:'',sourceBudget:32,
    call:async()=>({requests:[
      {path:'../outside',revision:'head'},
      {path:'host.py',revision:'main'},
      {path:'caller.py',revision:'head'},
    ]}),
    readSources:async files=>{
      reads++;
      assert.deepEqual(files,[{key:'head:caller.py',path:'caller.py',revision:'head'}]);
      return new Map();
    },
  });
  assert.equal(reads,1);
  assert.equal(session.incomplete,true);
  assert.deepEqual(session.sources,[{path:'caller.py',revision:'head',status:'unavailable'}]);
});

test('Reviewer resolves a missing Python module to its package on the same head and within the source budget',async()=>{
  const {githubReviewSources}=await import('../review-session.mjs');
  const head='a'.repeat(40),base='b'.repeat(40);
  const path='lmcache/v1/distributed/l1_manager.py';
  const key='head:'+path;
  const packagePath=path.slice(0,-3)+'/__init__.py';
  const queries=[];
  const gh=async(_endpoint,{query})=>{
    queries.push(query);
    const f0=query.includes(packagePath)
      ? query.includes('byteSize')?{byteSize:8,isBinary:false,isTruncated:false}:{text:'import x'}
      : null;
    return {data:{repository:{f0}}};
  };
  const requests=[{key,path,revision:'head'}];
  const found=await githubReviewSources(gh,'LMCache/LMCache',{head,base},requests,{head:8,base:8});
  assert.deepEqual(found.get(key),{path:packagePath,text:'import x'});
  assert.equal(queries.length,3);
  assert.ok(queries.every(query=>query.includes(head+':')));
  queries.length=0;
  assert.equal((await githubReviewSources(gh,'LMCache/LMCache',{head,base},requests,{head:7,base:8})).size,0);
  assert.equal(queries.length,2);
});

test('large changed files and callers fit the configured head budget without consuming the base budget',async()=>{
  const {runReviewSession}=await import('../review-session.mjs');
  const files=[
    {revision:'head',path:'connector.py',size:110752},
    {revision:'head',path:'adapter.py',size:110322},
    {revision:'head',path:'test_connector.py',size:70694},
    {revision:'head',path:'lazy_offload.py',size:24036},
    {revision:'base',path:'test_connector.py',size:69000},
  ];
  let rounds=0;
  const {session}=await runReviewSession({
    context:{patches:[{filename:'connector.py'}]},instructions:'',sourceBudget:320*1024,
    call:async()=>({requests:rounds++===0?files.slice(0,2):files.slice(2)}),
    readSources:async(requests,remaining)=>{
      for (const request of requests) {
        const file=files.find(({path,revision})=>path===request.path && revision===request.revision);
        assert.ok(remaining[file.revision]>=file.size);
        remaining[file.revision]-=file.size;
      }
      return new Map(requests.map(({key,revision,path})=>[key,'x'.repeat(files.find(file=>file.path===path && file.revision===revision).size)]));
    },
  });
  assert.equal(session.incomplete,false);
  assert.equal(session.sources.length,5);
});

test('LMCache approval gates require trusted current-head design and matched tmbench evidence',async()=>{
  const {lmcachePolicy,lmcacheWorkload,hasBenchmarkResult}=await import('../lmcache-review-policy.mjs');
  const head='a'.repeat(40), base='b'.repeat(40);
  const assessment={corePublicInterface:true,l1ApiChanged:true,claimsPerformanceImprovement:true};
  const baselineRun='https://bench.tensormesh.ai/runs/base-1';
  const candidateRun='https://bench.tensormesh.ai/runs/pr-2';
  const body=`Reviewer-Design-Approved: ${head}\nReviewer-Tmbench-Verified: ${head} ${base} ${baselineRun} ${candidateRun}`;
  const unsigned=lmcachePolicy(head,base,assessment,[{author_association:'NONE',body}],null,'configured');
  assert.equal(unsigned.design,true);
  assert.equal(unsigned.benchmark,true);
  const confirmed=lmcachePolicy(head,base,assessment,[{author_association:'MEMBER',body}],null,'configured');
  assert.equal(confirmed.design,false);
  assert.equal(confirmed.benchmark,false);
  const newBase=lmcachePolicy(head,'c'.repeat(40),assessment,[{author_association:'MEMBER',body}],null,'configured');
  assert.equal(newBase.design,false);
  assert.equal(newBase.benchmark,true);
  const result={head,base,baselineRun,candidateRun,workload:lmcacheWorkload,launchScript:true};
  assert.equal(hasBenchmarkResult(result,head,base),true);
  assert.equal(hasBenchmarkResult({...result,baselineRun:candidateRun},head,base),false);
  assert.equal(hasBenchmarkResult({...result,launchScript:false},head,base),false);
  assert.equal(lmcachePolicy(head,base,undefined,[],null).design,true);
});

test('LMCache requires tmbench only for an L1 API change claiming an improvement with a usable worker',async()=>{
  const {lmcachePolicy,needsLMCachePerformanceRecheck}=await import('../lmcache-review-policy.mjs');
  const head='a'.repeat(40), base='b'.repeat(40);
  const old={head,base,corePublicInterface:false,performanceRelated:true,benchmark:true};
  assert.equal(needsLMCachePerformanceRecheck(old),true);
  const correctnessFix=lmcachePolicy(head,base,{corePublicInterface:false,l1ApiChanged:false,claimsPerformanceImprovement:false},[],null,'configured');
  assert.equal(correctnessFix.design,false);
  assert.equal(correctnessFix.benchmark,false);
  assert.equal(needsLMCachePerformanceRecheck(correctnessFix),false);
  const assessment={corePublicInterface:false,l1ApiChanged:true,claimsPerformanceImprovement:true};
  for (const field of ['l1ApiChanged','claimsPerformanceImprovement']) {
    assert.equal(lmcachePolicy(head,base,{...assessment,[field]:false},[],null,'configured').benchmark,false);
  }
  const waiting=lmcachePolicy(head,base,assessment,[],null,'configured');
  assert.equal(waiting.benchmark,true);
  assert.equal(needsLMCachePerformanceRecheck(waiting),false);
  const noRunner=lmcachePolicy(head,base,assessment,[],null,'unconfigured');
  assert.equal(noRunner.benchmark,false);
  assert.equal(noRunner.benchmarkSkipped,'unconfigured');
  const noCapacity=lmcachePolicy(head,base,assessment,[],{head,base,status:'unavailable'},'configured');
  assert.equal(noCapacity.benchmark,false);
  assert.equal(noCapacity.benchmarkSkipped,'unavailable');
  assert.equal(lmcachePolicy(head,'c'.repeat(40),assessment,[],{head,base,status:'unavailable'},'configured').benchmark,true);
});
