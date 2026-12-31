import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {canResumeCI,waitingForCI} from '../ci-review.mjs';
const run=promisify(execFile);
const root=new URL('../',import.meta.url);
const pr={head:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',phase:'author'};
const draft={head:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',state:'sent',approve:false,comments:[],reason:'The k3 test is pending.'};
test('legacy and new CI waits resume only for the same eligible head with passing required checks',()=>{
  assert.equal(waitingForCI(draft),true);
  assert.equal(canResumeCI(pr,draft,{state:'ready'}),true);
  for(const checks of [null,{state:'waiting'}]) assert.equal(canResumeCI(pr,draft,checks),false);
  for(const patch of [{head:'new-head'},{paused:true},{approved:true},{phase:'merged'}])
    assert.equal(canResumeCI({...pr,...patch},draft,{state:'ready'}),false);
  assert.equal(waitingForCI({...draft,reason:'A caller still passes the wrong type.'}),false);
  assert.equal(waitingForCI({...draft,ciWait:false}),false);
  assert.equal(waitingForCI({...draft,state:'uncertain',ciWait:true}),false);
  assert.equal(waitingForCI({...draft,state:'quiet',ciWait:true}),true);
  const pending={state:'waiting',checks:[{bucket:'pass'},{bucket:'pending'}]};
  const legacyQuiet={...draft,state:'quiet',ciWait:true,limited:false};
  assert.equal(canResumeCI(pr,legacyQuiet,pending),true);
  for(const patch of [{ciApprovalPolicy:1},{limited:true},{mergeConflict:true},{failedRequired:[{}]},{summary:'Please add a test.'}])
    assert.equal(canResumeCI(pr,{...legacyQuiet,...patch},pending),false);
  assert.equal(canResumeCI(pr,legacyQuiet,{...pending,checks:[...pending.checks,{bucket:'fail'}]}),false);
});
test('CI recovery bypasses unchanged conversation and exhausted quota, persists its queue, and respects pauses',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-ci-resume-'));
  try {
    const config=JSON.parse(await readFile(new URL('config.example.json',root),'utf8'));
    Object.assign(config.defaults,{repos:['example/project'],mode:'auto',scan:true,reviewMode:'running',dailyLimit:1});
    await writeFile(join(state,'config.json'),JSON.stringify(config));
    await writeFile(join(state,'checks.json'),JSON.stringify([{name:'required',bucket:'pending',state:'PENDING'}]));
    await writeFile(join(state,'gh'),`#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2);
if(args[0]==='pr' && args[1]==='view') console.log(JSON.stringify({headRefOid:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',statusCheckRollup:[]}));
else if(args[0]==='pr' && args[1]==='checks') console.log(fs.readFileSync(${JSON.stringify(join(state,'checks.json'))},'utf8'));
else if(args.includes('graphql')) {
 const {query}=JSON.parse(fs.readFileSync(0,'utf8'));
 const blob=fs.existsSync(__dirname+'/missing-source')?null:{text:'newCode();',isBinary:false,isTruncated:false};
 console.log(JSON.stringify({data:{repository:{object:blob}}}));
}
else if(args.includes('user')) console.log(JSON.stringify({login:'reviewer'}));
else if(args.includes('repos/example/project/pulls/42')) console.log(JSON.stringify({state:'open',draft:false,head:{sha:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'},
  user:{login:'author'},base:{ref:'main',sha:'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'},changed_files:1,additions:750,deletions:0,labels:[]}));
else if(args.includes('repos/example/project/pulls/42/files?per_page=100')) {
 fs.appendFileSync(__dirname+'/diff-reads','diff\\n');
 const patch=fs.existsSync(__dirname+'/missing-source')?undefined:'@@ -0,0 +1 @@\\n+newCode();';
 console.log(JSON.stringify([[{filename:'change.js',patch,additions:1,deletions:0,changes:1}]]));
}
else if(args.includes('repos/example/project/pulls/42/reviews?per_page=100') && fs.existsSync(process.env.REVIEWER_STATE+'/late-approval')) {
 const count=fs.readFileSync(process.env.REVIEWER_STATE+'/late-approval','utf8');
 fs.writeFileSync(process.env.REVIEWER_STATE+'/late-approval','1');
 console.log(JSON.stringify([count?[{id:2,state:'APPROVED',commit_id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',user:{login:'reviewer'},html_url:'https://github.com/example/project/pull/42#pullrequestreview-2'}]:[]]));
}
else if(args.includes('--paginate')) console.log('[[]]');
else if(args.includes('repos/example/project/pulls/42/reviews')) {
 const payload=JSON.parse(fs.readFileSync(0,'utf8'));
 fs.appendFileSync(${JSON.stringify(join(state,'writes'))},'review\\n');
 fs.writeFileSync(${JSON.stringify(join(state,'approval.json'))},JSON.stringify(payload));
 console.log(JSON.stringify({state:'APPROVED',commit_id:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',html_url:'https://github.com/example/project/pull/42#pullrequestreview-1'}));
} else console.log('{}');
`,{mode:0o700});
    await writeFile(join(state,'codex'),`#!${process.execPath}
if (process.argv[2]==='app-server') {
  const fs=require('node:fs');
  const readline=require('node:readline').createInterface({input:process.stdin});
  readline.on('line',line=>{
    const request=JSON.parse(line);
    if (!request.id) return;
    const result=request.method==='threadSection/list'?{data:[{id:'reviewer-section',name:'reviewer'}]}:{};
    if (request.method==='thread/name/set' || request.method==='thread/section/move')
      fs.appendFileSync(__dirname+'/sidebar',JSON.stringify(request)+'\\n');
    console.log(JSON.stringify({id:request.id,result}));
  });
  return;
}
let prompt='';
process.stdin.on('data',chunk=>prompt+=chunk);
process.stdin.on('end',()=>{
  const argsEntry=process.argv.find(arg=>arg.startsWith('mcp_servers.reviewer_evidence.args='));
  if (argsEntry) {
    const resuming=process.argv.includes('resume');
    const link='https://github.com/example/project/pull/42';
    if (prompt.includes('newCode();') || prompt.includes('You are drafting a pull request review') ||
        (!resuming && (!prompt.split('\\n').includes('<'+link+'>') || !prompt.includes('review-profile.json') ||
          !prompt.includes('review-rules.en.md'))) ||
        (resuming && (prompt.includes(link) || prompt.includes('review-rules.en.md')))) process.exit(1);
    const target=JSON.parse(argsEntry.slice(argsEntry.indexOf('=')+1));
    const snapshot=require('node:fs').readFileSync(target[1],'utf8');
    const evidence=JSON.parse(snapshot);
    if(evidence.patches || evidence.sources || evidence.github?.repo!=='example/project') process.exit(1);
    const sections=resuming?['patches']:['rules','patches'];
    const calls=sections.map((section,id)=>({jsonrpc:'2.0',id,method:'tools/call',
      params:{name:'read_review_evidence',arguments:{section,offset:0}}}));
    calls.push({jsonrpc:'2.0',id:99,method:'tools/call',
      params:{name:'read_review_source',arguments:{path:'change.js',revision:'head',offset:0}}});
    const input=calls.map(call=>JSON.stringify(call)).join('\\n')+'\\n';
    const child=require('node:child_process').spawnSync(process.execPath,target,{input,encoding:'utf8'});
    if (child.status!==0 || !child.stdout.includes('change.js') ||
        (!resuming && !child.stdout.includes('You are drafting a pull request review'))) process.exit(1);
  }
  const output=result=>{
    if (!process.argv.includes('--json')) return console.log(JSON.stringify(result));
    const thread='00000000-0000-4000-8000-000000000042';
    const command=process.argv.indexOf('resume');
    if (command>=0 && process.argv[command+1]!==thread) process.exit(1);
    for (const event of [{type:'thread.started',thread_id:thread},
      {type:'item.completed',item:{type:'agent_message',text:JSON.stringify(result)}},
      {type:'turn.completed'}]) console.log(JSON.stringify(event));
  };
  if (process.argv.some(arg=>arg.endsWith('/review-source.json'))) {
    output({requests:[{path:'change.js',revision:'head'}]});
    return;
  }
  const approve=require('node:fs').existsSync(__dirname+'/model-approval');
  output(approve?{decision:'approve',evidenceComplete:true,reason:'The code is sound.',summary:'',comments:[]}:
    {decision:'hold',evidenceComplete:true,reason:'Check this path.',summary:'Could you cover the empty input case?',comments:[]});
});
`,{mode:0o700});
    await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {writeFileSync,existsSync,readFileSync,unlinkSync} from 'node:fs';
      import {put,get,del,settings,trackingPaused} from './store.mjs';
      import {resumeCIReview,publish,status,activeReviews,nextReview,startPausedManualReview,dispatchManualReview,reviewQueue,configureManualFollowup,publicationToken} from './review.mjs';
      import {quota,quotaExempt,outsideReviewScope} from './review-policy.mjs';
      status.login='reviewer';
      async function waitForReview() {
        const deadline=performance.now()+10000;
        while(activeReviews().length && performance.now()<deadline) await new Promise(resolve=>setTimeout(resolve,25));
        assert.deepEqual(activeReviews(),[]);
      }
      const id='example/project#42';
      const pr={id,repo:'example/project',number:42,head:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',phase:'author',githubState:'open',author:'author',
        intake:{kind:'manual'},triggers:[{id:'request',kind:'manual'}]};
      const draft={id,version:'wait',trigger:'request',head:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',state:'sent',approve:false,comments:[],reason:'The k3 test is pending.'};
      put('pr',id,pr);put('draft',id,draft);
      put('reviewDay',quota().day,{day:quota().day,prs:['other']});
      assert.equal(await resumeCIReview(pr,pr),false);
      writeFileSync(process.env.REVIEWER_STATE+'/checks.json',JSON.stringify([{name:'required',bucket:'pass',state:'SUCCESS'}]));
      put('config','trackingPaused',{paused:true});
      assert.equal(await resumeCIReview(pr,pr),false);
      put('config','trackingPaused',{paused:false});
      put('config','settings',{...settings(),reviewMode:'paused'});
      assert.equal(await resumeCIReview(pr,pr),false);
      put('config','settings',{...settings(),reviewMode:'running'});
      assert.equal(await resumeCIReview(pr,pr),true);
      assert.equal(get('pr',id).phase,'queued');
      assert.equal(quotaExempt(get('pr',id)),true);
      assert.deepEqual(get('draft',id),draft);
      assert.equal(await resumeCIReview(get('pr',id),pr),true);
      put('draft',id,{...draft,version:'reviewed',state:'quiet',ciWait:false});
      assert.equal(await resumeCIReview(get('pr',id),pr),false);
      // A failed required check still holds approval internally.
      put('draft',id,{...draft,state:'draft',approve:true,summary:'',version:'approval'});
      writeFileSync(process.env.REVIEWER_STATE+'/checks.json',JSON.stringify([{name:'required',bucket:'fail',state:'FAILURE'}]));
      await publish(id,'approval',null);
      assert.equal(get('draft',id).ciWait,true);
      assert.equal(get('draft',id).state,'quiet');
      assert.equal(existsSync(process.env.REVIEWER_STATE+'/writes'),false);
      // Queued required CI allows one approval on this head, with a pending-CI note.
      writeFileSync(process.env.REVIEWER_STATE+'/checks.json',JSON.stringify([{name:'required',bucket:'pending',state:'QUEUED'}]));
      put('draft',id,{...draft,state:'draft',approve:true,summary:'',version:'approval-pending'});
      await publish(id,'approval-pending',null);
      assert.equal(get('draft',id).state,'approved');
      const approval=JSON.parse(readFileSync(process.env.REVIEWER_STATE+'/approval.json','utf8'));
      assert.equal(approval.event,'APPROVE');
      assert.match(approval.body,/The code looks good to me/);
      assert.match(approval.body,/wait for CI/);
      assert.equal(readFileSync(process.env.REVIEWER_STATE+'/writes','utf8').trim(),'review');
      writeFileSync(process.env.REVIEWER_STATE+'/checks.json',JSON.stringify([{name:'required',bucket:'pass',state:'SUCCESS'}]));
      assert.equal(await resumeCIReview(get('pr',id),pr),false);
      // An approval that appears only in the last read must be reused.
      put('pr',id,pr);
      writeFileSync(process.env.REVIEWER_STATE+'/late-approval','');
      put('draft',id,{...draft,state:'draft',approve:true,summary:'',version:'late-approval'});
      await publish(id,'late-approval',null);
      assert.match(get('draft',id).approvalUrl,/pullrequestreview-2$/);
      assert.equal(readFileSync(process.env.REVIEWER_STATE+'/writes','utf8').trim(),'review');
      const remoteUpdated=new Date().toISOString();
      const mention={id:'mention',kind:'mention',verified:true,solo:true,actor:'author',at:remoteUpdated};
      del('reviewHistory',id);
      const automatic={...pr,phase:'queued',changedLines:750,remoteUpdated,intake:mention,triggers:[mention]};
      const budget={prs:[],limit:4,used:0};
      put('pr',id,automatic);
      assert.deepEqual(reviewQueue(budget).scheduled,[]);
      put('pr',id,{...automatic,head:'shrunk-head',changedLines:490});
      assert.deepEqual(reviewQueue(budget).scheduled.map(row=>row.id),[id]);
      const grown={...automatic,head:'grown-head',reviewSizeAdmitted:true};
      put('pr',id,grown);
      assert.deepEqual(reviewQueue(budget).scheduled.map(row=>row.id),[id]);
      // A legacy draft from an automatic review survives a new head; a manual draft alone doesn't.
      put('draft',id,{...draft,trigger:'mention'});
      assert.equal(outsideReviewScope(automatic),false);
      put('draft',id,{...draft,trigger:'manual-now'});
      assert.equal(outsideReviewScope(automatic),true);
      const selected={...automatic,urgentReview:true,
        triggers:[{id:'manual-now',kind:'manual',urgent:true,head:'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'}]};
      const other='example/project#43';
      put('pr',id,selected);put('pr',other,{...selected,id:other,number:43});
      put('config','trackingPaused',{paused:true});
      await nextReview();
      assert.deepEqual(activeReviews(),[]);
      dispatchManualReview(id,true,()=>assert.fail("paused manual request entered automatic scheduler"));
      assert.deepEqual(activeReviews().map(job=>job.id),[id]);
      await waitForReview();
      assert.equal(get('draft',id).state,'draft',status.modelError);
      assert.equal(get('draft',id).trigger,'manual-now');
      assert.deepEqual(get('draft',id).reviewSession.sources,[{path:'change.js',revision:'head',status:'read'}]);
      assert.equal(get('pr',id).reviewSizeAdmitted,undefined);
      assert.equal(get('pr',other).phase,'queued');
      assert.equal(get('draft',other),null);
      assert.equal(trackingPaused(),true);
      writeFileSync(process.env.REVIEWER_STATE+'/model-approval','');
      writeFileSync(process.env.REVIEWER_STATE+'/checks.json',JSON.stringify([{name:'required',bucket:'pending',state:'QUEUED'}]));
      put('pr',id,selected);
      put('config','trackingPaused',{paused:false});
      put('config','settings',{...settings(),reviewMode:'paused'});
      dispatchManualReview(id,true,()=>assert.fail('manual request entered paused scheduler'));
      assert.deepEqual(activeReviews().map(job=>job.id),[id]);
      await waitForReview();
      assert.equal(get('pr',other).phase,'queued');
      put('config','trackingPaused',{paused:true});
      put('config','settings',{...settings(),reviewMode:'running'});
      assert.equal(get('draft',id).state,'draft',status.modelError);
      assert.equal(get('draft',id).approve,true);
      assert.equal(get('draft',id).reviewSession.codexThreadId,'00000000-0000-4000-8000-000000000042');
      const sidebar=readFileSync(process.env.REVIEWER_STATE+'/sidebar','utf8').trim().split('\\n').map(JSON.parse);
      assert.deepEqual(sidebar.slice(-2).map(({method,params})=>({method,params})),[
        {method:'thread/name/set',params:{threadId:'00000000-0000-4000-8000-000000000042',
          name:'Reviewer · example/project#42 · aaaaaaaa'}},
        {method:'thread/section/move',params:{threadId:'00000000-0000-4000-8000-000000000042',sectionId:'reviewer-section'}},
      ]);
      assert.equal(get('draft',id).ciWait,false);
      assert.equal(readFileSync(process.env.REVIEWER_STATE+'/writes','utf8').trim(),'review');
      writeFileSync(process.env.REVIEWER_STATE+'/missing-source','');
      put('pr',id,selected);
      startPausedManualReview(id);
      await waitForReview();
      const held=get('draft',id);
      assert.equal(held.reviewSession.incomplete,true);
      assert.equal(held.state,'sourceIncomplete');
      assert.equal(held.approve,false);
      assert.equal(get('pr',id).phase,'queued');
      const retry=get('retry',id);
      assert.equal(retry.head,selected.head);
      assert.equal(retry.trigger,'manual-now');
      assert.equal(retry.reason,'reviewSourceIncomplete');
      assert.equal(reviewQueue().retrying.some(job=>job.id===id),true);
      unlinkSync(process.env.REVIEWER_STATE+'/missing-source');
      put('retry',id,{...retry,after:0});
      put('pr',other,{...get('pr',other),paused:true});
      put('config','settings',{...settings(),mode:'draft'});
      put('config','trackingPaused',{paused:false});
      await nextReview();
      await waitForReview();
      assert.equal(get('draft',id).reviewSession.incomplete,false);
      assert.equal(get('draft',id).state,'draft');
      assert.equal(get('draft',id).trigger,'manual-now');
      assert.equal(get('retry',id),null);
      assert.equal(readFileSync(process.env.REVIEWER_STATE+'/writes','utf8').trim(),'review');
      put('config','settings',{...settings(),reviewMode:'paused'});
      const selectedDraft=get('draft',id);
      assert.throws(()=>configureManualFollowup(true,[{id,version:'stale'}]));
      configureManualFollowup(true,[{id,version:selectedDraft.version}]);
      const enrolled=get('pr',id);
      const comment={...selectedDraft,approve:false,quality:{...selectedDraft.quality,hold:null},summary:'Please check the changed behavior.'};
      assert.ok(publicationToken(enrolled,comment));
      assert.equal(publicationToken(enrolled,{...comment,approve:true}),null);
      assert.equal(publicationToken(enrolled,{...comment,saved:{}}),null);
      assert.equal(publicationToken(selected,comment),null);
      put('pr',id,{...enrolled,phase:'queued'});
      put('pr',other,{...get('pr',other),paused:false});
      assert.deepEqual(reviewQueue(quota(),Date.now(),true).scheduled.map(row=>row.id),[id]);
      put('config','trackingPaused',{paused:true});
      assert.equal(publicationToken(enrolled,comment),null);
      put('config','trackingPaused',{paused:false});
      unlinkSync(process.env.REVIEWER_STATE+'/late-approval');
      put('pr',id,{...enrolled,phase:'ready'});
      put('draft',id,{...comment,autoBlocked:false});
      await nextReview();
      await waitForReview();
      assert.equal(get('draft',id).state,'sent',get('draft',id).autoError);
      assert.equal(JSON.parse(readFileSync(process.env.REVIEWER_STATE+'/approval.json','utf8')).event,'COMMENT');
      await nextReview();
      await waitForReview();
      assert.equal(readFileSync(process.env.REVIEWER_STATE+'/writes','utf8').trim().split('review').length,3);
      assert.equal(get('pr',other).phase,'queued');
      configureManualFollowup(false);
      configureManualFollowup(true);
      assert.equal(publicationToken(enrolled,comment),null);
      process.exit(0);
    `],{cwd:root,env:{...process.env,REVIEWER_STATE:state,REVIEWER_CONFIG:join(state,'config.json'),
      REVIEWER_MODE:'reviewer',REVIEWER_STORAGE:'sqlite',REVIEWER_CODEX_PROJECT_DIR:join(state,'reviewer'),PATH:state+':'+process.env.PATH},timeout:30000});
  } finally {await rm(state,{recursive:true,force:true});}
});
