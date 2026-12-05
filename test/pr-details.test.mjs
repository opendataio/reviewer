import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
const root=new URL('../',import.meta.url);
test('PR details keep per-PR history, follow optional failures, reject stale selections and keep self-review private',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-pr-details-'));
  try {
    const config=JSON.parse(await readFile(new URL('config.example.json',root),'utf8'));
    config.defaults.repos=['example/project'];
    config.defaults.authorEnabled=true;
    config.defaults.authorMode='auto';
    await writeFile(join(state,'config.json'),JSON.stringify(config));
    await writeFile(join(state,'package.json'),'{"type":"commonjs"}');
    await writeFile(join(state,'provider.json'),JSON.stringify({head:'head',failure:true,run:10}));
    await writeFile(join(state,'gh'),`#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2),p=JSON.parse(fs.readFileSync(process.env.REVIEWER_STATE+'/provider.json'));
const url='https://github.com/example/project/actions/runs/'+p.run+'/job/11';
const check=(name,conclusion,run,job,startedAt)=>({name,workflowName:'Code Quality',conclusion,detailsUrl:'https://github.com/example/project/actions/runs/'+run+'/job/'+job,startedAt});
const cancelled=p.history?[check('Detect changes','CANCELLED',7,70,'2026-12-03T01:00:00Z'),
  check('Detect changes','SUCCESS',8,80,'2026-12-03T02:00:00Z'),
  check('test: \${{ matrix.python }}','CANCELLED',7,71,'2026-12-03T01:00:00Z')]:[];
if(args[0]==='pr'&&args[1]==='view') console.log(JSON.stringify({headRefOid:p.head,statusCheckRollup:[{name:'required',conclusion:p.green?'SUCCESS':p.history?'CANCELLED':'FAILURE',detailsUrl:'https://github.com/example/project/actions/runs/1/job/2'},...(p.absent?[]:[{name:'optional',conclusion:p.failure?'FAILURE':'SUCCESS',detailsUrl:url}]),...cancelled]}));
else if(args[0]==='pr'&&args[1]==='checks') console.log(JSON.stringify([{name:'required',bucket:p.green?'pass':p.history?'cancel':'fail',state:p.green?'SUCCESS':p.history?'CANCELLED':'FAILURE',link:'https://github.com/example/project/actions/runs/1/job/2'}]));
else if(args.includes('repos/example/project/pulls/42')) console.log(JSON.stringify({title:'Own feature',state:'open',draft:Boolean(p.draft),mergeable:true,node_id:'node',labels:[],changed_files:1,
  head:{sha:p.head,ref:'topic',repo:{full_name:'me/project',default_branch:'main',owner:{login:'me'}}},
  user:{login:'me'},base:{sha:'base',ref:'dev',repo:{full_name:'example/project',private:false}}}));
else if(args.includes('graphql')) {
  const query=JSON.parse(fs.readFileSync(0,'utf8')).query;
  if(query.includes('reviewThreads')) console.log(JSON.stringify({data:{repository:{pullRequest:{reviewThreads:{nodes:[],pageInfo:{hasNextPage:false}}}}}}));
  else if(query.includes('markPullRequestReadyForReview')) {
    fs.appendFileSync(process.env.REVIEWER_STATE+'/ready-writes','ready\\n');
    console.log(JSON.stringify({data:{markPullRequestReadyForReview:{pullRequest:{isDraft:false,headRefOid:p.head}}}}));
  } else process.exit(1);
}
else if(args.some(x=>x.includes('/files?'))) console.log(JSON.stringify([[{filename:'feature.js',patch:'@@ -0,0 +1 @@\\n+newCode();'}]]));
else if(args.some(x=>x.startsWith('search/issues?')) && p.pollError) process.exit(1);
else {fs.appendFileSync(process.env.REVIEWER_STATE+'/unexpected-writes',JSON.stringify(args));process.exit(1);}
`,{mode:0o700});
    await writeFile(join(state,'codex'),`#!${process.execPath}
console.log(JSON.stringify({decision:'approve',reason:'The complete patch is consistent.',summary:'',comments:[],addressedThreads:[]}));
`,{mode:0o700});
    const {stdout}=await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {existsSync,readFileSync,writeFileSync} from 'node:fs';
      import {get,put,log,list} from './store.mjs';
      import {prDetails,refreshPRChecks,savePRWatch,repairSelection,reviewOwnPR} from './pr-details.mjs';
      import {checkKey,currentCheckRuns,failedCheck,selectedFailures} from './pr-ci-policy.mjs';
      import {authorSelfFollowup,nextAuthor,pollAuthor} from './author.mjs';
      import {status} from './review.mjs';
      const id='example/project#42',pr={id,repo:'example/project',number:42,head:'head',author:'me'};
      put('own',id,pr);
      for(let i=0;i<180;i++) log('own-event-'+i,id);
      for(let i=0;i<180;i++) log('other-event-'+i,'example/project#43');
      assert.equal(list('activity').some(row=>row.pr===id),false);
      const page=prDetails({id});assert.equal(page.activity.length,50);assert.equal(page.next,50);
      assert.equal(prDetails({id,offset:50}).activity.length,50);
      assert.ok(page.activity.every(row=>row.pr===id));
      assert.throws(()=>prDetails({id:'../escape#42'}));
      let snapshot=await refreshPRChecks(id);
      const optional=snapshot.checks.find(check=>check.name==='optional'),required=snapshot.checks.find(check=>check.required);
      assert.ok(required);assert.equal(optional.required,false);
      await assert.rejects(savePRWatch({id,head:'old',checks:[optional.id]}));
      await assert.rejects(savePRWatch({id,head:'head',checks:[required.id]}));
      assert.equal(prDetails({id}).scope,'all');
      assert.equal(selectedFailures(pr,[required],snapshot.checks,{own:true}).length,2);
      await savePRWatch({id,head:'head',scope:'required',checks:[]});
      assert.equal(selectedFailures(pr,[required],snapshot.checks,{own:true}).length,1);
      await savePRWatch({id,head:'head',scope:'all',checks:[optional.id]});
      assert.deepEqual(get('prCIPolicy',id).checks,[optional.id]);
      assert.equal(selectedFailures(pr,[required],snapshot.checks).length,2);
      assert.equal(selectedFailures(pr,null,snapshot.checks),null);
      assert.equal(selectedFailures({...pr,id:'example/project#43'},[required],snapshot.checks).length,1);
      assert.deepEqual((await repairSelection({id,head:'head',checks:[optional.id]})).checks.map(check=>check.id),[optional.id]);
      const provider=p=>writeFileSync(process.env.REVIEWER_STATE+'/provider.json',JSON.stringify(p));
      provider({head:'head',failure:true,run:12});
      await assert.rejects(repairSelection({id,head:'head',checks:[optional.id]}),/运行已变化/);
      provider({head:'head',failure:false,run:12});
      await assert.rejects(repairSelection({id,head:'head',checks:[optional.id]}),/不再失败/);
      provider({head:'new',failure:true,run:12});
      await assert.rejects(repairSelection({id,head:'head',checks:[optional.id]}),/过期/);
      provider({head:'head',failure:false,run:12});
      await savePRWatch({id,head:'head',checks:[optional.id]});
      provider({head:'head',absent:true,run:12});
      await savePRWatch({id,head:'head',checks:[optional.id]});
      assert.deepEqual(get('prCIPolicy',id).checks,[optional.id]);
      await savePRWatch({id,head:'head',checks:[]});
      assert.equal(selectedFailures(pr,[required],[optional]).length,1);
      provider({head:'head',absent:true,history:true,run:12});
      snapshot=await refreshPRChecks(id);
      const detection=snapshot.checks.filter(check=>check.jobName==='Detect changes');
      assert.deepEqual(detection.map(check=>check.result),['SUCCESS']);
      const matrix=snapshot.checks.find(check=>check.jobName.startsWith('test:'));
      assert.equal(matrix.result,'CANCELLED');
      assert.equal(failedCheck(matrix),false);
      const requiredCancelled=snapshot.checks.find(check=>check.required);
      assert.equal(failedCheck(requiredCancelled),true);
      assert.deepEqual(selectedFailures(pr,[requiredCancelled],snapshot.checks,{own:true}),[requiredCancelled]);
      await assert.rejects(repairSelection({id,head:'head',checks:[matrix.id]}),/不再失败/);

      const old={name:'Build',workflowName:'CI',conclusion:'CANCELLED',startedAt:'2026-12-03T01:00:00Z',
        detailsUrl:'https://github.com/example/project/actions/runs/3/job/7'};
      const newRun={...old,conclusion:'',status:'IN_PROGRESS',startedAt:'2026-12-03T02:00:00Z',
        detailsUrl:'https://github.com/example/project/actions/runs/3/job/8'};
      assert.deepEqual(currentCheckRuns([newRun,old]),[newRun]);
      assert.deepEqual(currentCheckRuns([old,{...newRun,workflowName:'Other CI'}]),[old,{...newRun,workflowName:'Other CI'}]);
      provider({head:'head',failure:true,run:12});
      await reviewOwnPR(id);
      assert.match(get('selfReview',id).reason,/complete patch/);
      assert.equal(get('selfReview',id).head,'head');
      assert.equal(get('draft',id),null);
      status.login='me';
      const checked=new Date().toISOString();
      const draft={...pr,draft:true,checked,phase:'draftPR',baseRef:'dev',baseSha:'base',headRef:'topic',
        headRepo:'me/project',canPush:true,remoteUpdated:checked,checks:[],feedback:[],ciScopeKnown:true,labels:[]};
      const newHead={...draft,head:'new-head'};
      put('own',id,newHead);
      provider({head:'new-head',draft:true,run:13,pollError:true});
      assert.equal(authorSelfFollowup(newHead,'auto'),'review');
      await Promise.all([pollAuthor(),nextAuthor()]);
      assert.equal(get('selfReview',id).head,'new-head');
      assert.equal(get('selfReview',id).verdict,'passed');
      assert.equal(existsSync(process.env.REVIEWER_STATE+'/ready-writes'),false);
      await nextAuthor();
      assert.equal(get('own',id).draft,false);
      assert.equal(readFileSync(process.env.REVIEWER_STATE+'/ready-writes','utf8').trim(),'ready');
      const waiting={...get('own',id),phase:'watching',checked,checksPending:true};
      put('own',id,waiting);
      assert.equal(authorSelfFollowup(waiting,'auto'),'ci');
      provider({head:'new-head',green:true,absent:true,run:14});
      const verified={...waiting,checksPending:false};
      put('own',id,verified);
      await nextAuthor();
      assert.equal(authorSelfFollowup(get('own',id),'auto'),'reviewer');
      assert.equal(authorSelfFollowup({...get('own',id),ciFingerprint:'rerun'},'auto'),'verify');
      put('own',id,{...pr,paused:true});
      await assert.rejects(reviewOwnPR(id),/暂停/);
      assert.equal(existsSync(process.env.REVIEWER_STATE+'/unexpected-writes'),false);
      console.log('PASS history, scopes, stale CI, self-review isolation');
    `],{cwd:root,env:{...process.env,REVIEWER_STATE:state,REVIEWER_CONFIG:join(state,'config.json'),REVIEWER_MODE:'reviewer',REVIEWER_STORAGE:'sqlite',PATH:state+':'+process.env.PATH},timeout:30000});
    assert.match(stdout,/PASS history/);
  } finally {await rm(state,{recursive:true,force:true});}
});
