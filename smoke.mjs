import {fileURLToPath,pathToFileURL} from 'node:url';
import { strict as assert } from 'node:assert';
import { spawn, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
const root=resolve(process.argv[2] || fileURLToPath(new URL('.', import.meta.url)));
const temporary=await mkdtemp(join(tmpdir(),'reviewer-smoke-'));
process.env.REVIEWER_STATE=temporary;
process.env.REVIEWER_CONFIG=join(temporary,'config.json');
process.env.REVIEWER_STORAGE='sqlite';
process.env.REVIEWER_MODE='reviewer';
const repo='example/project';
const fullJobs=['Build example','Build client'];
const expensiveSkip='skip-long-jobs';
const defaults={repos:[repo],ignore:[],allowedActors:[],restrictActors:false,days:18,reviewConcurrency:3,dailyLimit:4,
  projects:{},preferences:{language:'en',theme:'light',view:'queue',filter:'all',ownFilter:'all'},
  reviewMode:'running',reviewEpoch:'',mode:'auto',provider:'codex',codexModel:'fixture-model',reasoningEffort:'medium',
  scan:false,learn:false,authorEnabled:false,authorMode:'observe',maintenance:'off',notify:false,private:false};
await writeFile(process.env.REVIEWER_CONFIG,JSON.stringify({
  runtime:{port:1,quotaTimeZone:'Etc/GMT-8',workspaceTitle:{en:'Fixture workspace'},
    reviewDay:{days:21,lineLimit:75,refreshMs:90000},
    intervals:{authorSync:60000,author:60000,reviewSync:60000,review:60000,learning:60000,approval:60000}},
  defaults,profile:[],models:[],slackAccounts:[{workspace:'T1234',name:'Example workspace',recipient:'U9999'}],
  repositoryPolicies:{[repo]:{
    documentationPattern:'^docs/',packagingPattern:'^build/',labels:[['docs','^docs/','Docs change']],
    focusedPathPattern:'^docs/',
    workflowApproval:{scopeHeading:'CI scope',workflows:{'.github/workflows/test.yml':['py3.12']}},
    reviewSizeExcludePattern:'^platform/devices/[^/]+/.+$',
    full:{label:'full',basePattern:'^release$',sourcePattern:'^src/',jobs:fullJobs},
    skip:{label:expensiveSkip,overrideLabels:['run-ci']}
  }},
}));
const {labelPlan,fullConclusion,authorReviewHandoff,authorHandoffStep,pendingHandoffReviewers,
  authorSelfReviewStep,authorCIEvidenceKey}=await import('./author-policy.mjs');
const {authorFollowupPolicy}=await import('./repository-policy.mjs');
const {linuxOnlyRustFailure,linuxValidationHosts}=await import('./author-linux-validation.mjs');
assert.equal(linuxOnlyRustFailure('error: could not compile `io-uring`\nmissing MAP_POPULATE'),true);
assert.equal(linuxOnlyRustFailure('error: could not compile `io-uring`\nunused variable'),false);
assert.deepEqual(await linuxValidationHosts(['cpu-check','-F','cpu-check','ssh://other'],'/dev/null'),['cpu-check']);
const followupPolicy=authorFollowupPolicy('example/project');
const selfPR={head:'self-head',baseSha:'base',checked:'checked',canPush:true,phase:'watching',ciScopeKnown:true};
const selfReview={head:selfPR.head,verdict:'passed'};
const selfStep=(pr,review=selfReview,policy=followupPolicy)=>authorSelfReviewStep(pr,review,policy,'auto');
assert.equal(selfStep(selfPR,{...selfReview,verdict:'repair'}),'repair');
assert.equal(selfStep(selfPR,{...selfReview,verdict:'inconclusive'}),'evidence');
assert.equal(selfStep({...selfPR,draft:true},selfReview,{...followupPolicy,draft:'keepDraft'}),'');
assert.equal(selfStep({...selfPR,draft:true,behind:true}),'');
assert.equal(selfStep(selfPR,selfReview,{...followupPolicy,selfReview:'off'}),'');
for (const change of [{full:{state:'failed'}},{full:{state:'running'}},{labelPlan:{add:[{label:'full-build'}]}},{ciScopeKnown:false}]) {
  const waiting={...selfPR,...change};
  assert.equal(selfStep({...waiting,selfReadyEvidence:authorCIEvidenceKey(waiting)}),'ci');
}
assert.equal(selfStep({...selfPR,selfReadyEvidence:authorCIEvidenceKey(selfPR)}),'reviewer');
assert.equal(selfStep({...selfPR,head:'new-head'}),'review');
const fixedAuthorPR={draft:true,head:'fixed',feedback:[],checks:[]};
const fixedCandidate={head:'fixed',replies:[{author:'Maintainer'},{author:'maintainer'},{author:'second'}],
  validation:{checks:'pre-commit',testStatus:'passed'}};
const handoffAt='2026-12-03T01:00:00Z';
const handoff=authorReviewHandoff(fixedAuthorPR,fixedCandidate,followupPolicy,handoffAt);
assert.deepEqual(handoff,{head:'fixed',ready:true,reviewers:['maintainer','second'],at:handoffAt});
assert.equal(authorReviewHandoff(fixedAuthorPR,{...fixedCandidate,replies:[]},followupPolicy,handoffAt),null);
assert.equal(authorReviewHandoff(fixedAuthorPR,{...fixedCandidate,validation:{checks:'pre-commit',testStatus:'unavailable'}},followupPolicy,handoffAt),null);
assert.equal(authorReviewHandoff(fixedAuthorPR,{...fixedCandidate,replies:[],repairedCI:true},followupPolicy,handoffAt).ready,true);
const observedAuthorPR={...fixedAuthorPR,reviewHandoff:handoff};
const observedRemote={draft:true,head:{sha:'fixed'},requiredCI:{ci:'pending'}};
assert.equal(authorHandoffStep(observedAuthorPR,observedRemote,followupPolicy),'ready');
assert.equal(authorHandoffStep(observedAuthorPR,observedRemote,{...followupPolicy,draft:'keepDraft'}),'');
assert.equal(authorHandoffStep(observedAuthorPR,{...observedRemote,draft:false},followupPolicy),'');
assert.equal(authorHandoffStep(observedAuthorPR,{...observedRemote,draft:false,requiredCI:{ci:'passed'}},followupPolicy),'request');
assert.equal(authorHandoffStep(observedAuthorPR,{...observedRemote,title:'do not merge'},followupPolicy),'');
assert.equal(authorHandoffStep(observedAuthorPR,{...observedRemote,head:{sha:'new'}},followupPolicy),'');
assert.equal(authorHandoffStep({...observedAuthorPR,pendingPublish:{}},observedRemote,followupPolicy),'');
assert.equal(authorHandoffStep({...observedAuthorPR,feedback:[{}]},observedRemote,followupPolicy),'');
assert.deepEqual(pendingHandoffReviewers(handoff,{requested_reviewers:[{login:'Maintainer'}]},[],'author'),['second']);
assert.deepEqual(pendingHandoffReviewers(handoff,{requested_reviewers:[{login:'Maintainer'}]},
  [{user:{login:'second'},submitted_at:'2026-12-03T02:00:00Z'}],'author'),[]);
const store=await import('./store.mjs');
const ids=await import('./identity.mjs');
const checks = ['verified author fixes can leave Draft, wait for current CI and request review once'];
const {seedAuthorGitObjects}=await import('./author-git-cache.mjs');
const authorGitRoot=await realpath(await mkdtemp(join(temporary,'git-jobs-')));
const gitFixture=async (cwd,args,trace=false)=>{
  const {stdout,stderr,status}=spawnSync('git',['-c','core.hooksPath=/dev/null','-c','protocol.file.allow=always',...args],{
    cwd,encoding:'utf8',env:{...process.env,GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',...(trace?{GIT_TRACE_PACKET:'1'}:{})},
  });
  assert.equal(status,0,stderr);
  return trace?stderr:stdout.trim();
};
const remoteGitFixture=await mkdtemp(join(temporary,'git-remote-'));
await gitFixture(remoteGitFixture,['init','--quiet','-b','main']);
const makeFixtureCommit=async text=>{
  await writeFile(join(remoteGitFixture,'example.txt'),text);
  await gitFixture(remoteGitFixture,['add','example.txt']);
  await gitFixture(remoteGitFixture,['-c','user.name=Fixture','-c','user.email=test@example.com','commit','-qm',text]);
};
await makeFixtureCommit('base');
const gitFetchFixture=['-c','protocol.version=2','fetch','--no-tags',pathToFileURL(remoteGitFixture).href,'refs/heads/main'];
const coldGitWorkspace=await mkdtemp(join(authorGitRoot,'pr-1-'));
await gitFixture(coldGitWorkspace,['init','--quiet']);
assert.match(await gitFixture(coldGitWorkspace,gitFetchFixture,true),/fetch> want [a-f0-9]+/);
const initialGitCommit=await gitFixture(coldGitWorkspace,['rev-parse','FETCH_HEAD']);
await gitFixture(coldGitWorkspace,['update-ref','refs/reviewer/source/base',initialGitCommit]);
const warmGitWorkspace=await mkdtemp(join(authorGitRoot,'pr-2-'));
await gitFixture(warmGitWorkspace,['init','--quiet']);
assert.equal(await seedAuthorGitObjects(gitFixture,warmGitWorkspace,authorGitRoot,[remoteGitFixture,coldGitWorkspace]),true);
assert.doesNotMatch(await gitFixture(warmGitWorkspace,gitFetchFixture,true),/fetch> want [a-f0-9]+/);
assert.equal(await gitFixture(warmGitWorkspace,['rev-parse','FETCH_HEAD']),initialGitCommit);
await makeFixtureCommit('advanced');
const gitUpdateTrace=await gitFixture(warmGitWorkspace,gitFetchFixture,true);
assert.match(gitUpdateTrace,new RegExp('fetch> have '+initialGitCommit));
assert.equal(await gitFixture(warmGitWorkspace,['rev-parse','FETCH_HEAD']),await gitFixture(remoteGitFixture,['rev-parse','HEAD']));
assert.equal(await seedAuthorGitObjects(gitFixture,warmGitWorkspace,authorGitRoot,[remoteGitFixture]),false);
checks.push('author Git fetch reuses local objects, requests only updates, and verifies the remote tip');
const {configuredProxyPorts,recordTraffic,trafficFrame,trafficMonitor,trafficProcesses}=await import('./traffic-monitor.mjs');
const tree=trafficProcesses('10 1 owner\n11 10 child\n12 11 git\n13 1 other\n14 1 old-helper\n15 1 reused',10,
  new Map([[14,'old-helper'],[15,'old-process'],[16,'exited']]));
assert.deepEqual([...tree.pids].sort(),[10,11,12,14,16]);
const proxies=configuredProxyPorts('HTTPEnable : 1\nHTTPProxy : 127.0.0.1\nHTTPPort : 7890',{HTTPS_PROXY:'http://localhost:1080/'});
assert.deepEqual([...proxies],[7890,1080]);
const trafficBytes=trafficFrame([
  'node.10,5000,5000,',
  'tcp4 127.0.0.1:4323<->127.0.0.1:50001,1000,1000,',
  'tcp4 127.0.0.1:50002<->127.0.0.1:7890,40,5,',
  'git.12,200,20,',
  'tcp4 192.168.1.2:50003<->198.18.0.1:443,200,20,',
  'tcp6 ::1.54321<->::1.1080,11,2,',
  'udp6 ::1.54321<->::1.53,99,99,',
  'other.13,900,90,',
  'tcp4 192.168.1.2:50004<->198.18.0.1:443,900,90,',
],tree.pids,proxies);
assert.deepEqual(trafficBytes,{down:251,up:27});
const beforeTraffic={since:1,totals:{down:0,up:0},volumes:{0:{down:10,up:20,ms:10}}};
const afterTraffic=recordTraffic(beforeTraffic,{down:60,up:20},2000,121000,2);
assert.deepEqual(afterTraffic.totals,{down:60,up:20});
assert.deepEqual(afterTraffic.rates,{down:30,up:10});
assert.deepEqual(afterTraffic.volumes,{60000:{down:30,up:10,ms:1000},120000:{down:30,up:10,ms:1000}});
const trafficState=await mkdtemp(join(temporary,'traffic-'));
const monitor=trafficMonitor(trafficState,{enabled:true,sampleSeconds:2,historyMinutes:15},{platform:'linux'});
assert.equal(monitor.snapshot().status,'unsupported');
const reset=monitor.reset();
assert.equal(trafficMonitor(trafficState,{enabled:true,sampleSeconds:2,historyMinutes:15},{platform:'linux'}).snapshot().source,reset.source);
assert.deepEqual(reset.totals,{down:0,up:0});
checks.push('traffic excludes unrelated and local UI sockets, includes proxy traffic, and bounds history');
const {ciLogCache}=await import('./ci-log-cache.mjs');
let logTime=0,downloads=0;
const logCache=ciLogCache({maxEntries:2,maxBytes:150,ttlMs:50,clock:()=>logTime});
const fetchLog=async()=>({state:'read',tail:'log '+(++downloads)});
const parallelLogs=await Promise.all([logCache.read('job:11',fetchLog),logCache.read('job:11',fetchLog)]);
assert.deepEqual(parallelLogs,[{state:'read',tail:'log 1'},{state:'read',tail:'log 1'}]);
await logCache.read('job:12',fetchLog);
await logCache.read('job:11',fetchLog);
await logCache.read('job:13',fetchLog);
assert.equal(downloads,3);
await logCache.read('job:12',fetchLog);
assert.equal(downloads,4);
logTime=50;
await logCache.read('job:12',fetchLog);
assert.equal(downloads,5);
const transientLog=async()=>({state:'retry',attempt:++downloads});
await logCache.read('job:15',transientLog);
await logCache.read('job:15',transientLog);
assert.equal(downloads,7);
const byteCache=ciLogCache({maxBytes:70});
const oversizedLog=async()=>({state:'read',tail:String(++downloads).repeat(80)});
await byteCache.read('large',oversizedLog);
await byteCache.read('large',oversizedLog);
assert.equal(downloads,9);
checks.push('CI logs coalesce one job execution, separate reruns, expire, and obey both cache bounds');

const {coalescePRPolls,createPRPoller}=await import('./github.mjs');
const coalescedCalls=[];
const sharedBatch=coalescePRPolls(async (repo,numbers,details)=>{
  coalescedCalls.push({repo,numbers,details});
  return new Map(numbers.map(number=>[number,{number}]));
});
const batches=await Promise.all([sharedBatch(repo,[1,2],false),sharedBatch(repo,[2,3],false)]);
assert.deepEqual(batches.map(rows=>[...rows.keys()]),[[1,2],[2,3]]);
assert.deepEqual(coalescedCalls,[{repo,numbers:[1,2,3],details:false}]);
const {reviewDayDiscussionNeeded,mergedDuringDuty}=await import('./review-day.mjs');
const historical={createdAt:'2026-01-02T00:00:00Z',approvalHint:{nodes:[{submittedAt:'2026-01-03T00:00:00Z'}]}};
const dutyStart='2026-02-03T00:00:00Z';
assert.equal(reviewDayDiscussionNeeded(historical,false,dutyStart),false);
const shift={windowStart:'2026-02-03T00:00:00.000Z',windowEnd:'2026-02-04T00:00:00.000Z'};
const mergedBeforeDiscovery={...historical,state:'MERGED',mergedAt:dutyStart,additions:5000};
assert.equal(reviewDayDiscussionNeeded(mergedBeforeDiscovery,false,shift.windowStart),true);
assert.equal(mergedDuringDuty(mergedBeforeDiscovery,shift),true);
assert.equal(mergedDuringDuty({...mergedBeforeDiscovery,mergedAt:shift.windowEnd},shift),false);
assert.equal(mergedDuringDuty({...mergedBeforeDiscovery,mergedAt:'2026-02-02T23:59:59Z'},shift),false);
assert.equal(reviewDayDiscussionNeeded(historical,true,dutyStart),true);
assert.equal(reviewDayDiscussionNeeded({...historical,approvalHint:{nodes:[{submittedAt:dutyStart}]}},false,dutyStart),true);
assert.equal(reviewDayDiscussionNeeded({...historical,approvalHint:undefined},false,dutyStart),true);
const recentSmallPR={...historical,createdAt:'2026-01-13T00:00:00Z',additions:45,deletions:30};
assert.equal(reviewDayDiscussionNeeded(recentSmallPR,false,dutyStart,Date.parse(dutyStart)),true);
assert.equal(reviewDayDiscussionNeeded(recentSmallPR,false,dutyStart,Date.parse(dutyStart)+1),false);
assert.equal(reviewDayDiscussionNeeded({...recentSmallPR,deletions:31},false,dutyStart,Date.parse(dutyStart)),false);
let summaryClock=0;
let checksNode={databaseId:11,status:'COMPLETED',conclusion:'FAILURE',isRequired:true};
let remoteHead='fixture';
let partialChecks=false;
const prQueryCalls=[];
const loadPRFixture=async (_repo,numbers,details)=>{
  prQueryCalls.push({numbers,details});
  return new Map(numbers.map(number=>[number,{number,title:'Fixture PR',...details?{body:'original body'}:{},
    headRefOid:remoteHead,commits:{nodes:[{commit:{oid:remoteHead,statusCheckRollup:{state:'FAILURE',contexts:{
      totalCount:partialChecks?101:1,pageInfo:{hasNextPage:partialChecks},
      nodes:[details?{...checksNode,name:'Required'}:checksNode],
    }}}}]}}]));
};
const pollFixture=createPRPoller({query:loadPRFixture,clock:()=>summaryClock,ttlMs:100,maxEntries:2});
const prFixture=async (numbers=[1],options)=>pollFixture(repo,numbers,options);
assert.equal((await prFixture()).get(1).body,'original body');
const beforeRerun=(await prFixture()).get(1);
assert.deepEqual(prQueryCalls.map(call=>call.details),[false,true,false]);
checksNode={...checksNode,databaseId:12};
const afterRerun=(await prFixture()).get(1);
assert.notEqual(afterRerun.ciFingerprint,beforeRerun.ciFingerprint);
assert.equal(prQueryCalls.at(-1).details,true);
await prFixture([1,2]);
assert.deepEqual(prQueryCalls.at(-1),{numbers:[2],details:true});
await prFixture([1,2],{forced:[2]});
assert.deepEqual(prQueryCalls.at(-1),{numbers:[2],details:true});
remoteHead='new-head';
assert.equal((await prFixture()).get(1).head.sha,'new-head');
partialChecks=true;
await prFixture();
await prFixture();
assert.equal(prQueryCalls.at(-1).details,true);
partialChecks=false;
await prFixture();
summaryClock=100;
await prFixture();
assert.equal(prQueryCalls.at(-1).details,true);
checks.push('GitHub polling uses summary-only for unchanged complete checks and refreshes new attempts, notifications and commits');

const {localWindowInstant,pendingReviewDayReport,queueReviewDayReport,reviewDayReportActive,reviewDayWindow,
  saveReviewDayWindow,updateReviewDayReport}=await import('./review-day-window.mjs');
assert.equal(localWindowInstant('2026-11-27 16:00','Asia/Shanghai'),'2026-11-27T08:00:00.000Z');
assert.equal(localWindowInstant('2026-11-27 16:00','America/Los_Angeles'),'2026-11-28T00:00:00.000Z');
assert.throws(()=>localWindowInstant('2026-11-01 01:30','America/Los_Angeles'));
assert.throws(()=>localWindowInstant('2026-03-08 02:30','America/Los_Angeles'));
assert.throws(()=>localWindowInstant('2026-02-30 08:00','Asia/Shanghai'));
const setupWindow=saveReviewDayWindow({timezone:'Asia/Shanghai',startLocal:'2026-11-27 08:00',endLocal:'2026-11-27 10:00',
  wiki:'https://example.atlassian.net/wiki/spaces/EX/pages/123',destination:'https://example.atlassian.net/wiki/spaces/EX/pages/456',
  repo,displayName:'Fixture',autoReport:true},Date.parse('2026-11-27T00:00:00Z'));
const start=Date.parse(setupWindow.windowStart),end=Date.parse(setupWindow.windowEnd);
assert.equal(reviewDayWindow(start-1).state,'scheduled');
assert.equal(reviewDayWindow(start).windowActive,true);
assert.equal(reviewDayWindow(end).windowActive,false);
assert.equal(queueReviewDayReport(false,'viewer',end-1),undefined);
assert.equal(queueReviewDayReport(true,'viewer',end-60000).partial,true);
assert.equal(store.list('reviewDayReport').some(report=>!report.partial),false);
const recoveredAt=end+13*3600000;
assert.equal(reviewDayWindow(recoveredAt).autoReportDue,true);
const finalReport=queueReviewDayReport(false,'viewer',recoveredAt);
assert.equal(finalReport.partial,false);
assert.equal(finalReport.start,setupWindow.windowStart);
assert.equal(finalReport.end,setupWindow.windowEnd);
assert.equal(queueReviewDayReport(false,'viewer',recoveredAt+1000).id,finalReport.id);
assert.equal(pendingReviewDayReport().id,finalReport.id);
updateReviewDayReport({id:finalReport.id,status:'running'});
assert.equal(reviewDayReportActive(finalReport.id),true);
assert.throws(()=>updateReviewDayReport({id:finalReport.id,status:'published',url:setupWindow.wiki,version:4}));
updateReviewDayReport({id:finalReport.id,status:'published',url:setupWindow.destination,version:4});
assert.equal(queueReviewDayReport(false,'viewer',recoveredAt+3600000).status,'published');
assert.equal(store.list('reviewDayReport').filter(report=>!report.partial).length,1);
saveReviewDayWindow({...setupWindow,autoReport:false});
assert.equal(reviewDayWindow(recoveredAt).autoReportDue,false);
assert.equal(queueReviewDayReport(false,'viewer',recoveredAt),undefined);
saveReviewDayWindow({...setupWindow,displayName:'Incoming owner',autoReport:true},recoveredAt);
assert.equal(reviewDayWindow(recoveredAt).autoReportDue,false);
assert.equal(queueReviewDayReport(false,'incoming',recoveredAt),undefined);
const manualLate=queueReviewDayReport(true,'incoming',recoveredAt);
assert.equal(manualLate.manual,true);
assert.equal(manualLate.end,setupWindow.windowEnd);
assert.equal(pendingReviewDayReport().id,manualLate.id);
store.del('reviewDayBoard','window');
checks.push('Review Day catch-up after 13 hours, original report window, and durable publication receipts');
const {authorAttention,authorEdits,authorFeedbackText,authorFetchFailure,authorFetchRetry,authorPatchStatus,authorPublishRetry,authorPushFailure,authorValidationStatus,changedFileContext,samePytestFailure,rebaseConflictEntries,recoveredValidationImport}=await import('./author.mjs');
const unmerged=(path, stages)=>stages.map(stage=>`100644 ${'a'.repeat(40)} ${stage}\t${path}\0`).join('');
assert.deepEqual(rebaseConflictEntries(unmerged('tests/obsolete test.py',[1,3])+unmerged('src/removal.py',[1,2])+
  unmerged('src/both.py',[1,2,3])+unmerged('src/added.py',[2,3])),[
  {path:'tests/obsolete test.py',kind:'base-deleted'},{path:'src/removal.py',kind:'pr-deleted'},
  {path:'src/both.py',kind:'text'},{path:'src/added.py',kind:'text'},
]);
const source=Array.from({length:500},(_,i)=>`    line_${i+1}`).join('\n');
const excerpt=changedFileContext(source,'@@ -101,2 +101,2 @@\n@@ -105 +105 @@\n@@ -401 +401 @@');
assert.ok(excerpt.includes('    line_101\n    line_102'));
assert.ok(excerpt.includes('    line_401'));
assert.equal(excerpt.includes('line_250'),false);
assert.equal(excerpt.match(/Unchanged lines omitted/g)?.length,1);
assert.equal(changedFileContext(source,''),'');
const editDirectory=await realpath(temporary);
const editableFile=join(editDirectory,'author-edit.txt');
const original='line one\nline two\n';
await writeFile(editableFile,original);
const editable={files:{'author-edit.txt':original}};
const firstEdit={path:'author-edit.txt',old:'line one',replacement:'new first line'};
const outsideContext={...firstEdit,old:'invented text'};
const answer=edits=>({edits,replies:[],note:''});
let requests=0;
const retriedPatch=await authorEdits(editDirectory,editable,async (_,kind,prompt,data)=>{
  assert.equal(kind,'author');
  assert.equal(await readFile(editableFile,'utf8'),original);
  if (++requests===1) return answer([firstEdit,outsideContext]);
  assert.equal(data.patchRetry.reason,'old_text_not_in_context');
  assert.equal(data.patchRetry.path,'author-edit.txt');
  assert.equal(data.patchRetry.index,1);
  return answer([firstEdit]);
},()=>true);
assert.deepEqual(retriedPatch.modified,['author-edit.txt']);
assert.equal(await readFile(editableFile,'utf8'),'new first line\nline two\n');
await writeFile(editableFile,original);
const rejectedPatch=await authorEdits(editDirectory,editable,async ()=>answer([firstEdit,outsideContext]),()=>true);
assert.match(rejectedPatch.patchError,/author-edit.txt/);
assert.equal(await readFile(editableFile,'utf8'),original);
checks.push('invalid author patches retry with precise diagnostics and leave files intact on exhaustion');
const unresolved={phase:'needs',canPush:true,ciScopeKnown:true,feedback:[],checks:[],
  ciDiagnosis:{checks:[{name:'Required build',logState:'read',conclusion:{origin:'unknown'}}]}};
assert.equal(authorAttention(unresolved,'auto').kind,'ci');
assert.equal(authorAttention({...unresolved,phase:'checking'},'auto'),null);
assert.equal(authorAttention({...unresolved,phase:'working'},'auto'),null);
assert.equal(authorAttention({...unresolved,paused:true},'auto'),null);
assert.equal(authorAttention({...unresolved,ciDiagnosis:null,conflict:true},'auto'),null);
assert.equal(authorAttention({...unresolved,canPush:false,conflict:true},'auto').kind,'branch');
assert.equal(authorAttention({...unresolved,ciScopeKnown:false},'auto').kind,'ciScope');
assert.equal(authorAttention({...unresolved,ciDiagnosis:{checks:[{name:'CI',conclusion:{origin:'base',action:'hold'}}]}},'auto'),null);
assert.equal(authorAttention({...unresolved,phase:'prepared',candidate:{validation:{testStatus:'unavailable'}}},'auto').kind,'tests');
assert.deepEqual(authorAttention({...unresolved,phase:'prepared',candidate:{validation:{testStatus:'unavailable',missingTestImport:'pytest'}}},'auto'),
  {kind:'tests',detail:'候选补丁尚未推送 · 本机 Python 缺少 pytest'});
const behind={...unresolved,ciDiagnosis:null,behind:true};
assert.equal(authorAttention({...behind,autoCount:4},'auto'),null);
assert.equal(authorAttention({...behind,autoCount:9},'auto'),null);
assert.deepEqual(authorAttention({...behind,autoCount:10},'auto'),{kind:'limit',detail:'10 / 10'});
const oldFetch={...unresolved,phase:'error',baseRef:'dev',conflict:true,
  intervention:{kind:'conflict',detail:'Command failed: git -c core.hooksPath=/dev/null fetch --no-tags https://github.com/example/project.git refs/heads/dev'}};
assert.equal(authorFetchRetry(oldFetch,'auto'),true);
assert.equal(authorFetchRetry({...oldFetch,paused:true},'auto'),false);
assert.equal(authorAttention(oldFetch,'auto'),null);
assert.equal(authorAttention(oldFetch,'observe').kind,'fetch');
const oldPush={...unresolved,phase:'prepared',head:'source',baseSha:'base',
  pendingPublish:{head:'candidate'},candidate:{head:'candidate',source:'source',base:'base',validation:{checks:'pre-commit'}},
  error:'推送结果待核对 · error: failed to push some refs'};
assert.deepEqual(authorPublishRetry(oldPush,'auto'),{at:0});
assert.deepEqual(authorPublishRetry({...oldPush,baseSha:'new-base'},'auto'),{at:0,refresh:true});
assert.equal(authorPublishRetry({...oldPush,paused:true},'auto'),null);
assert.equal(authorPublishRetry({...oldPush,pushRetry:{head:'candidate',attempts:3,at:null}},'auto'),null);
assert.equal(authorAttention(oldPush,'auto'),null);
const workflowPush=authorPushFailure({
  stdout:"!\tsha:refs/heads/topic\t[remote rejected] (refusing to allow an OAuth App to create or update workflow without workflow scope)",
  stderr:"error: failed to push some refs to 'https://github.com/example/project.git'",
});
assert.equal(workflowPush.kind,'workflow');
assert.match(workflowPush.detail,/remote rejected/);
assert.equal(authorPushFailure({stdout:'!\tsha:refs/heads/topic\t[rejected] (stale info)'}).kind,'stale');
assert.equal(authorPushFailure({stderr:'fatal: unable to access: Connection timed out'}).kind,'transient');
assert.equal(authorPushFailure({stdout:'!\tsha:refs/heads/topic\t[remote rejected] (repository rule violations)'}).kind,'denied');
const oldTestError={...unresolved,phase:'needs',error:'本机 UT 未通过 · old collection error'};
assert.deepEqual(authorValidationStatus(oldTestError,'auto'),{status:'retry'});
assert.equal(authorAttention(oldTestError,'auto'),null);
const localBaseline={...unresolved,phase:'prepared',candidate:{head:'candidate',validation:{
  testStatus:'baseline',testDetail:'Same import error'}}};
assert.deepEqual(authorValidationStatus(localBaseline,'auto'),{status:'baseline',detail:'Same import error'});
assert.equal(authorAttention(localBaseline,'auto'),null);
assert.equal(authorValidationStatus({...localBaseline,head:'changed'},'auto'),null);
const missingDependency={...localBaseline,head:'source',baseSha:'base',candidate:{...localBaseline.candidate,
  source:'source',base:'base',validation:{testStatus:'baseline',testDetail:"ModuleNotFoundError: No module named 'example_client'"}}};
assert.equal(recoveredValidationImport(missingDependency),'example_client');
assert.equal(recoveredValidationImport({...missingDependency,repo:'LMCache/LMCache',candidate:{...missingDependency.candidate,validation:{testStatus:'failed',testDetail:'Skipped: lmcache.lmcache_native extension is not available'}}}),'lmcache_native_bootstrap');
assert.equal(recoveredValidationImport({...missingDependency,candidate:{...missingDependency.candidate,retriedTestImport:'pytest',validation:{testStatus:'unavailable',missingTestImport:'pytest'}}}),'pytest');
assert.equal(recoveredValidationImport({...missingDependency,candidate:{...missingDependency.candidate,retriedTestImport:'example_client'}}),null);
assert.equal(recoveredValidationImport({...missingDependency,head:'new-head'}),null);
assert.equal(recoveredValidationImport({...missingDependency,candidate:{...missingDependency.candidate,
  validation:{...missingDependency.candidate.validation,testStatus:'failed'}}}),null);
const summary={code:1,summary:['FAILED tests/test_example.py::test_one - ValueError: example']};
assert.equal(samePytestFailure(summary,{...summary}),true);
assert.equal(samePytestFailure(summary,{...summary,summary:[...summary.summary,'FAILED tests/test_new.py::test_two']}),false);
assert.equal(samePytestFailure({code:1,summary:[]},{code:1,summary:[]}),false);
const oldPatch={...unresolved,phase:'error',error:'补丁超出本次提供的文件内容'};
assert.deepEqual(authorPatchStatus(oldPatch,'auto'),{retry:true});
assert.equal(authorAttention(oldPatch,'auto'),null);
assert.equal(authorPatchStatus({...oldPatch,paused:true},'auto'),null);
const exhausted={...unresolved,attention:null,ciDiagnosis:null,
  candidate:{unchanged:true,patchError:'Patch validation failed'},
  attempt:JSON.stringify([4,null,null,null,false,false,[],'[]'])};
assert.equal(authorPatchStatus(exhausted,'auto').detail,'Patch validation failed');
assert.equal(authorAttention(exhausted,'auto'),null);
assert.equal(authorPatchStatus({...exhausted,head:'new-head'},'auto'),null);
const fetchTimeout=authorFetchFailure({killed:true},'dev');
assert.equal(fetchTimeout.message,'dev · Git 拉取超时');
assert.equal(fetchTimeout.authorKind,'fetch');
assert.equal(fetchTimeout.retryable,true);
const fetchDenied=authorFetchFailure({stderr:'fatal: Authentication failed'},'dev');
assert.equal(fetchDenied.retryable,false);
assert.match(fetchDenied.message,/Authentication failed/);
checks.push('author attention distinguishes queued work, paused PRs, and decisions requiring the owner');
const {ciReminderText,incidentIdentity,watchedFailures}=await import('./ci-incidents.mjs');
const {compareBuildkiteFailurePriority}=await import('./author-ci-policy.mjs');
const prCI={id:repo+'#1',repo,head:'first'};
const shared={name:'Required build',signature:'TypeError: expected a value',step:'Smoke',url:'first-run',conclusion:{origin:'base'}};
assert.equal(incidentIdentity(prCI,shared).id,incidentIdentity({...prCI,id:repo+'#2'}, {...shared,url:'different-run'}).id);
assert.notEqual(incidentIdentity(prCI,shared).id,incidentIdentity(prCI,{...shared,step:'Different step'}).id);
assert.equal(incidentIdentity(prCI,{...shared,signature:'',conclusion:{origin:'transient',reason:'econnreset'}}).kind,'flaky');
assert.match(ciReminderText({...shared,conclusion:{origin:'pr',changedFile:'src/cache.py'}}),/related to this PR.*src\/cache\.py/);
const optional={name:'CI / Smoke (3.12, dev)',url:'https://github.com/example/project/actions/runs/1/job/2',result:'FAILURE'};
assert.equal(watchedFailures([optional],[],[]).length,0);
assert.equal(watchedFailures([optional],[optional.name],[{url:optional.url}]).length,0);
assert.equal(watchedFailures([{...optional,result:'SUCCESS'}],[optional.name],[]).length,0);
const [watched]=watchedFailures([optional],[optional.name],[]);
assert.equal(watched.required,false);
assert.match(ciReminderText({...watched,missingModule:'lmcache.logging',conclusion:{origin:'unknown'}}),
  /^The CI check .* failed\. The test run could not import .*lmcache\.logging.*CI log/);
assert.match(ciReminderText({...shared,conclusion:{origin:'unknown'}}),/could not confirm/i);
assert.deepEqual([{state:'broken'},{state:'failed'}].sort(compareBuildkiteFailurePriority).map(job=>job.state),['failed','broken']);
checks.push('required CI groups by job and signature, with evidence-based author reminders');
const {approvalReviewNotes,summarizeReviewParticipants,validatedFeedback}=await import('./approval-reviews.mjs');
const submittedAt='2026-11-27T01:00:00Z';
const reviewer={login:'SecondReviewer',__typename:'User'};
const participantReview={author:reviewer,state:'APPROVED',submittedAt,url:'approval-url',body:'Reviewed the launch path'};
const discussion=(author,isResolved,isOutdated=false)=>({isResolved,isOutdated,comments:{nodes:[{author,url:'thread-url',body:'Check the GPU pin'}]}});
const participants=summarizeReviewParticipants({viewer:'viewer',author:'author',reviews:[
  participantReview,{...participantReview,author:{login:'viewer'}},{...participantReview,author:{login:'bot',__typename:'Bot'}},
],threads:[discussion(reviewer,true),discussion({login:'secondreviewer'},false,true),discussion({login:'author'},false)]});
assert.equal(participants.length,1);
assert.equal(participants[0].opinion.state,'APPROVED');
assert.equal(participants[0].comments[0].text,'Reviewed the launch path');
assert.deepEqual(participants[0].threads.map(thread=>[thread.resolved,thread.outdated]),[[false,true],[true,false]]);
const checkedNote={url:'thread-url',status:'addressed',path:'src/app.js',quote:'+ return readConfig();',zh:'已改用新端点',en:'Uses the new endpoint'};
const patches=new Map([['src/app.js','- fetch(old)\n+ return readConfig();']]);
assert.equal(validatedFeedback([checkedNote],['thread-url'],patches)['thread-url'].status,'addressed');
assert.deepEqual(validatedFeedback([{...checkedNote,quote:'not in the patch'}],['thread-url'],patches),{});
assert.deepEqual(validatedFeedback([checkedNote],['different-thread'],patches),{});
const brief={id:repo+'#999',head:'reviewed-head'};
store.put('approvalReviewEvidence',brief.id,{head:brief.head,status:'ok',assessments:{'thread-url':{status:'uncertain'}}});
store.put('approvalReviewNotes',brief.id,{head:brief.head,assessments:{'thread-url':{status:'verified'}}});
assert.equal(approvalReviewNotes(brief).assessments['thread-url'].status,'verified');
assert.equal(approvalReviewNotes({...brief,head:'new-head'}),null);
checks.push('approval briefs group other reviewers and preserve GitHub thread statuses');

const {approvalPRStatus}=await import('./approval.mjs');
const cleanApproval={state:'open',merge:'CLEAN',mergeable:'MERGEABLE',head:{sha:'new-head'},
  requiredCI:{ci:'passed'},autoMergeEnabled:false,requested_reviewers:[{login:'Maintainer'}]};
assert.equal(approvalPRStatus(cleanApproval).ready,true);
assert.equal(approvalPRStatus(cleanApproval).head,'new-head');
assert.deepEqual(approvalPRStatus(cleanApproval).requestedReviewers,['maintainer']);
for (const blocker of [{draft:true},{decision:'REVIEW_REQUIRED'},{mergeable:'CONFLICTING'},
  {requiredCI:{ci:'failed'}},{requiredCI:{ci:'pending'}},{requiredCI:undefined},{state:'closed',merged:true}]) {
  assert.equal(approvalPRStatus({...cleanApproval,...blocker}).ready,false);
}
const mergedStatus=approvalPRStatus({...cleanApproval,state:'closed',merged:true,merged_at:'2026-12-16T18:53:03Z'});
assert.equal(mergedStatus.state,'merged');
assert.equal(mergedStatus.mergedAt,'2026-12-16T18:53:03Z');
assert.equal(approvalPRStatus({...cleanApproval,state:'closed'}).state,'closed');
checks.push('approval status uses mergeability, current-head CI, and outstanding review requests');
const {compilePRFilter,indexPR,suggestPRFilters}=await import('./public/pr-filter.js');
const filterRow=indexPR({repo,number:123,title:'Fix cache warmup',url:'https://github.com/example/project/pull/123',
  author:'Dragon',draft:false,state:'OPEN',labels:['needs review'],reviewers:[{login:'Alice'}],ci:'failed'},
  {source:['github','slack'],assignees:['viewer']});
const matchesFilter=query=>compilePRFilter(query,'VIEWER')(filterRow);
assert.ok(matchesFilter('cache is:open ci:failed -is:draft author:@dragon label:"needs review"'));
assert.ok(matchesFilter('"cache warmup" reviewer:ALICE assignee:@me repo:example/project source:slack #123'));
assert.ok(matchesFilter('https://github.com/example/project/pull/123'));
assert.ok(!matchesFilter('#12'));
assert.ok(!matchesFilter('is:open ci:passed'));
assert.ok(!matchesFilter('-source:slack'));
assert.ok(!matchesFilter('label:needs'));
assert.equal(suggestPRFilters('-au',3,[filterRow]).options[0].value,'-author:');
assert.equal(suggestPRFilters('label:ne',8,[filterRow]).options[0].value,'label:"needs review"');
const escapedQuote=String.raw`label:"contains\"`;
const exactQuote=String.raw`label:"contains\""`;
const quoteRows=[{label:['contains" extra']},{label:['contains"']}];
assert.equal(suggestPRFilters(escapedQuote,escapedQuote.length,quoteRows).options[0].value,exactQuote);
assert.equal(compilePRFilter(exactQuote)(quoteRows[1]),true);
const middle=suggestPRFilters('cache ci:fa -is:draft',11,[filterRow]);
assert.deepEqual([middle.start,middle.end,middle.options[0].value],[6,11,'ci:failed']);
assert.equal(suggestPRFilters('assignee:',9,[filterRow]).options[0].value,'assignee:@me');
for (const key of ['author','reviewer','assignee']) {
  const accounts=[...Array.from({length:14},(_,i)=>({[key]:['account-al-'+i]})),{[key]:['alice']}];
  for (const fragment of ['al','@al']) {
    const query=key+':'+fragment;
    assert.equal(suggestPRFilters(query,query.length,accounts).options[0].value,key+':alice');
  }
  const query=key+':@m';
  const suggested=suggestPRFilters(query,query.length,accounts).options[0].value;
  assert.equal(suggested,key+':@me');
  assert.ok(compilePRFilter(suggested,'Alice')(accounts.at(-1)));
}
checks.push('composable PR filters, quoted values, exclusions, and exact IDs');
const {runBackground}=await import('./background.mjs');
const workerFailures=[];
await runBackground('fixture',async()=>{throw Error('temporary failure');},(name,error)=>workerFailures.push([name,error.message]));
await runBackground('fixture',()=>workerFailures.push('next run completed'),()=>assert.fail('unexpected worker error'));
assert.deepEqual(workerFailures,[['fixture','temporary failure'],'next run completed']);
checks.push('background worker failures can be reported without preventing subsequent runs');
const {setLanguage,translate}=await import('./public/i18n.js');
setLanguage('en');
assert.equal(translate(' 中 '),' Medium ');
assert.equal(translate('中文'),'中文');
setLanguage('zh');
assert.equal(translate('中'),'中');
const docs=['docs/quickstart.md'];
const before={repo,baseRef:'release',draft:false,decision:'REVIEW_REQUIRED'};
const after={...before,decision:'APPROVED'};
assert.ok(labelPlan(before,docs,[]).add.some(x=>x.label===expensiveSkip));
assert.ok(!labelPlan(before,['docs/conf.py','src/example.py'],[]).add.some(x=>x.label===expensiveSkip));
assert.ok(labelPlan(after,docs,[]).add.some(x=>x.label==='full'));
assert.ok(labelPlan(after,docs,[expensiveSkip],[expensiveSkip]).remove.includes(expensiveSkip));
assert.equal(fullConclusion({status:'completed',conclusion:'success'},fullJobs.map(name=>({name,conclusion:'success'})),fullJobs),'passed');
assert.equal(fullConclusion({status:'completed',conclusion:'success'},fullJobs.map(name=>({name,conclusion:'skipped'})),fullJobs),'incomplete');
assert.equal(fullConclusion({status:'completed',conclusion:'success'},fullJobs.slice(1).map(name=>({name,conclusion:'success'})),fullJobs),'incomplete');
checks.push('CI approval and full job coverage');
store.put('config','settings',{...store.settings(),restrictActors:true,allowedActors:['dragon'],ignore:['blocked']});
ids.saveIdentity({github:['Dragon','other'],slack:['T1234:U1234','T5678:U7777']});
assert.ok(ids.isVipActor({kind:'slack',slackId:'T1234:U1234'}));
assert.ok(!ids.isVipActor({kind:'slack',slackId:'T0000:U1234'}));
assert.ok(!ids.isVipActor({kind:'mention',actor:'stranger'}));
assert.ok(!ids.isVipActor({kind:'manual'}));
assert.ok(ids.isVipActor({kind:'mention',actor:'DRAGON'}));
const byName=value=>({...store.settings(),allowedActors:[value]});
const slackPerson={kind:'slack',slackId:'T1234:U8888'};
const seen={slackId:slackPerson.slackId,at:new Date().toISOString()};
store.put('slackSeen',seen.slackId,seen);
ids.refreshSlackProfiles('T1234',[{member:'U8888',displayName:'Dragon Person'}]);
assert.ok(ids.isVipActor(slackPerson,byName('@dragon person')));
assert.ok(ids.isVipActor(slackPerson,byName('T1234:U8888')));
assert.ok(ids.isVipActor(slackPerson,byName('U8888')));
assert.ok(!ids.isVipActor(slackPerson,byName('Dragon')));
assert.deepEqual(ids.cleanVipNames([' dragon ','@Dragon','小 龙']),['@Dragon','小 龙']);
const linked=ids.saveIdentity({github:['dual-handle'],slack:[],aliases:['Dragon Person']});
assert.ok(ids.isVipActor(slackPerson,byName('dual-handle')));
assert.ok(ids.isVipActor({kind:'mention',actor:'dual-handle'},byName('Dragon Person')));
const duplicate={slackId:'T5678:U8889',displayName:'Dragon Person',profileAt:new Date().toISOString()};
store.put('slackSeen',duplicate.slackId,duplicate);
assert.ok(!ids.isVipActor(slackPerson,byName('Dragon Person')));
assert.ok(!ids.isVipActor(slackPerson,byName('dual-handle')));
assert.ok(ids.isVipActor(slackPerson,byName('T1234:U8888')));
store.del('slackSeen',duplicate.slackId);
ids.saveIdentity({id:linked.id,github:['dual-handle'],slack:['T1234:U8889'],aliases:['Dragon Person']});
assert.ok(!ids.isVipActor(slackPerson,byName('Dragon Person')));
assert.ok(ids.isVipActor({kind:'slack',slackId:'T1234:U8889'},byName('Dragon Person')));
ids.removeIdentity(linked.id);
store.del('slackSeen',seen.slackId);
const suggestedSlack='T1234:U7777';
store.put('slackSeen',suggestedSlack,{slackId:suggestedSlack,at:new Date().toISOString()});
ids.suggestSlackProfiles('T1234',[{member:'U7777',handle:'dragon',displayName:'Example Person'}]);
assert.equal(ids.observedSlackProfile(suggestedSlack).displayName,'Example Person');
const pendingIdentity=store.list('identity').find(row=>row.slack.includes(suggestedSlack));
assert.deepEqual(pendingIdentity?.github,['dragon']);
assert.equal(pendingIdentity.source,'profile');
assert.deepEqual(ids.resolveSlack(suggestedSlack),[]);
store.del('identity',pendingIdentity.id);
store.del('slackSeen',suggestedSlack);
checks.push('identity and VIP settings, including unconfirmed Slack handle suggestions');
const policy=await import('./review-policy.mjs');
const {reviewDayPolicy}=await import('./local-config.mjs');
assert.deepEqual(reviewDayPolicy,{days:21,lineLimit:75,refreshMs:90000});
assert.ok(policy.focusedChange(repo,['docs/guide.md']));
assert.ok(!policy.focusedChange(repo,['docs/guide.md','src/example.py']));
assert.ok(!policy.focusedChange('example/another-project',['docs/guide.md']));
assert.ok(policy.mentionsMe('Can @Example-Reviewer review this?', 'example-reviewer'));
for (const text of ['@example-reviewer-team','me@example-reviewer.example','`@example-reviewer`',
  '> @example-reviewer referenced earlier','\\@example-reviewer','https://example.com/@example-reviewer']) assert.ok(!policy.mentionsMe(text,'example-reviewer'),text);
assert.equal(policy.mentionTrigger({triggers:[{kind:'requested'},{kind:'assigned'}]}),null);
assert.equal(policy.quota(new Date('2026-11-26T16:00Z')).day,'2026-11-27');
store.put('config','settings',{...store.settings(),dailyLimit:1});
const normal={id:'one',author:'stranger',triggers:[{kind:'mention',actor:'stranger',verified:true}]};
const blockedByQuota={...normal,id:'two'};
const exempt={id:'exempt',author:'dragon',triggers:[{kind:'mention',actor:'DRAGON',verified:true}]};
assert.ok(policy.claim(normal));
assert.ok(policy.claim(normal));
assert.ok(!policy.claim(blockedByQuota));
assert.ok(policy.fitsQuota(exempt));
const manual={kind:'manual'};
assert.equal(policy.reviewRequest({...exempt,triggers:[...exempt.triggers,manual]}),exempt.triggers[0]);
assert.ok(policy.fitsQuota({...exempt,triggers:[...exempt.triggers,manual]}));
assert.ok(!policy.fitsQuota({...exempt,triggers:[...exempt.triggers,{kind:'rerequest',actor:'dragon'},manual]}));
const followup={...blockedByQuota,triggers:[...normal.triggers,{kind:'followup',actor:'stranger'}]};
assert.ok(policy.fitsQuota(followup));
assert.ok(policy.claim(followup));
assert.ok(!policy.quotaExempt({...followup,triggers:[...normal.triggers,{kind:'followup',actor:'someone-else'}]}));
assert.equal([exempt,normal,followup].sort(policy.compareReviewPriority)[0].id,followup.id);
assert.ok(policy.claim(exempt));
assert.equal(policy.quota().used,1);
assert.ok(policy.quotaExempt({...exempt,author:'someone-else'}));
assert.ok(!policy.quotaExempt({...exempt,triggers:[{kind:'rerequest',actor:'dragon'}]}));
assert.ok(policy.quotaExempt({...exempt,triggers:[{kind:'slack',slackId:'T1234:U1234',explicit:true}]}));
const slackRequest={kind:'slack',slackId:'T1234:U1234',explicit:true,slackSource:{direct:true}};
const thirdParty={...blockedByQuota,author:'someone-else',triggers:[slackRequest]};
assert.ok(policy.fitsQuota(thirdParty));
assert.ok(policy.autoReviewRequested(thirdParty));
for (const signal of [normal.triggers[0],{...normal.triggers[0],solo:false},
  {...normal.triggers[0],solo:true,verified:false},{...slackRequest,slackId:'T1234:U8888'}]) {
  assert.ok(!policy.autoReviewRequested({triggers:[signal]}));
  assert.ok(!policy.autoReviewRequested({triggers:[signal,{kind:'followup'}]}));
  assert.ok(policy.autoReviewRequested({triggers:[signal,{kind:'manual'},{kind:'followup'}]}));
}
assert.ok(policy.fitsQuota({...thirdParty,triggers:[{...slackRequest,slackSource:{direct:false}}]}));
assert.ok(!policy.outsideReviewScope({...thirdParty,changedLines:501},500));
assert.ok(!policy.outsideReviewScope({...exempt,changedLines:501},500));
assert.ok(policy.outsideReviewScope({...normal,changedLines:501},500));
const exclusion='^platform/devices/[^/]+/.+$';
const scopedFiles=[
  {filename:'platform/devices/cuda/native.py',additions:5000,deletions:100},
  {filename:'platform/devices/__init__.py',additions:300,deletions:10},
  {filename:'platform/devices/cuda/common.py',previous_filename:'platform/common.py',status:'renamed',additions:180,deletions:10},
];
const scopedRemote={changed_files:3,additions:5480,deletions:120};
const scoped=policy.reviewScopedDiff(repo,scopedRemote,scopedFiles);
assert.equal(scoped.lines,500);
assert.deepEqual(scoped.files,[scopedFiles[1],scopedFiles[2],scopedFiles[0]]);
assert.equal(policy.reviewScopedDiff(repo,scopedRemote,scopedFiles.slice(0,2)),undefined);
assert.equal(policy.reviewScopedDiff(repo,{...scopedRemote,additions:5490},scopedFiles),undefined);
assert.equal(policy.reviewScopedDiff(repo,{changed_files:1,additions:5000,deletions:100},scopedFiles.slice(0,1)).lines,0);
const scopedPR={...normal,repo,changedLines:5600,reviewScope:{lines:scoped.lines,pattern:new RegExp(exclusion).source}};
assert.ok(!policy.outsideReviewScope(scopedPR,500));
assert.ok(policy.outsideReviewScope(scopedPR,499));
assert.ok(policy.outsideReviewScope({...scopedPR,repo:'other/repo'},500));
assert.ok(!policy.vipRequest({kind:'mention',actor:'dragon',verified:false}));
const looseActors={...store.settings(),restrictActors:false};
store.put('config','settings',looseActors);
assert.ok(ids.isVipActor(slackRequest));
assert.ok(!ids.isVipActor({...slackRequest,slackId:'T1234:U8888'}));
assert.ok(!ids.isVipActor({...slackRequest,slackId:'T1234:U8888',slackSource:{direct:false}}));
store.put('config','settings',{...looseActors,restrictActors:true});
const {importSlackMentions}=await import('./slack.mjs');
const slackTs=(Date.now()/1000).toFixed(6);
const dm={channel:'D1234',sender:'U1234',ts:slackTs,recipient:'U9999',direct:true,urls:['https://github.com/'+repo+'/pull/9']};
const mention={channel:'C1234',channelName:'community',sender:'U1234',ts:slackTs,mention:'U9999',urls:dm.urls};
const slackImports=[];
await importSlackMentions('T1234',[dm,mention],(...args)=>slackImports.push(args));
assert.deepEqual(slackImports.map(parts=>parts[2]),[{direct:true,group:false,channelName:'',solo:true},{direct:false,group:false,channelName:'community',solo:true}]);
assert.equal(slackImports[0][1].text,dm.urls[0]);
const groupMessage={...mention,group:true,channelName:'',ts:(Date.now()/1000-3600).toFixed(6)};
await importSlackMentions('T1234',[groupMessage],()=>assert.fail('routine sync picked up an old message'));
await importSlackMentions('T1234',[groupMessage],(...args)=>slackImports.push(args),{replay:true});
assert.deepEqual(slackImports.at(-1)[2],{direct:false,group:true,channelName:'',solo:true});
assert.equal(slackImports.at(-1)[1].ts,groupMessage.ts);
const oldMention={...mention,ts:(Date.now()/1000-2*86400).toFixed(6)};
await importSlackMentions('T1234',[oldMention],()=>assert.fail('routine sync picked up a two-day-old message'));
await importSlackMentions('T1234',[oldMention],(...args)=>slackImports.push(args),{backfill:true});
assert.equal(slackImports.at(-1)[1].ts,oldMention.ts);
const expiredMention={...mention,ts:(Date.now()/1000-8*86400).toFixed(6)};
await importSlackMentions('T1234',[expiredMention],()=>assert.fail('backfill crossed its seven-day window'),{backfill:true});
await assert.rejects(importSlackMentions('T1234',[groupMessage,mention],()=>{}, {replay:true}),/one verified Slack message/);
await assert.rejects(importSlackMentions('T1234',[{...dm,group:true}],()=>assert.fail('DM treated as group')));
for (const invalid of [{...dm,channel:'C1234'},{...dm,recipient:'U8888'},{...dm,sender:'U9999'}])
  await assert.rejects(importSlackMentions('T1234',[invalid],()=>assert.fail('invalid Slack message admitted')));
checks.push('mapped Slack requests from a non-author bypass quota and a DM must match the connected recipient');
const {trigger,inRange,patchContext}=await import('./review.mjs');
const longReviewPatch='@@ -1 +1 @@\n-before\n+'+'a'.repeat(16500);
const fullReviewFile={filename:'large.py',additions:1,deletions:1,changes:2,patch:longReviewPatch};
const completeDiff=patchContext([fullReviewFile],1);
assert.equal(completeDiff.limited,false);
assert.equal(completeDiff.patches[0].patch,longReviewPatch);
assert.equal(patchContext([fullReviewFile],1,16000).reason,'reviewDiffOverBudget');
assert.equal(patchContext([{...fullReviewFile,additions:2}],1).reason,'reviewDiffIncomplete');
assert.equal(patchContext([fullReviewFile],2).reason,'reviewDiffIncomplete');
const vipTarget={repo,number:995};
const vipId=repo+'#995';
const currentSettings=store.settings();
store.put('config','settings',{...currentSettings,scan:true,restrictActors:false});
const grouped={kind:'mention',verified:true,id:'vip-fixture-group',actor:'stranger',solo:false,at:new Date().toISOString()};
store.put('groupMentionWait',vipId,{...vipTarget,sourceId:'legacy',at:grouped.at});
store.put('event',grouped.id,{id:grouped.id,held:true});
assert.equal(trigger(vipTarget,grouped),true);
assert.ok(policy.trackingTrigger(store.get('pr',vipId)));
assert.equal(policy.autoReviewRequested(store.get('pr',vipId)),false);
assert.equal(trigger(vipTarget,grouped),undefined);
const expired={...grouped,id:'expired-group',at:new Date(Date.now()-8*86400000).toISOString()};
assert.equal(trigger({repo,number:997},expired),undefined);
store.put('retry',vipId,{after:Date.now()+60000});
assert.deepEqual(policy.githubMentionScope('`@ignored` @Reviewer @other @reviewer','reviewer'),
  {solo:false,firstMention:true});
assert.deepEqual(policy.githubMentionScope('@other @Reviewer','reviewer'),{solo:false,firstMention:false});
assert.deepEqual(policy.githubMentionScope('@Reviewer @reviewer','reviewer'),{solo:true,firstMention:true});
assert.equal(policy.githubMentionScope('@other','reviewer'),null);
const ordinary={...grouped,id:'manual-fixture-first',...policy.githubMentionScope('@Reviewer @other','reviewer')};
const ordinaryTarget={repo,number:996};
assert.equal(trigger(ordinaryTarget,ordinary),true);
const ordinaryPR=store.get('pr',repo+'#996');
assert.ok(policy.autoReviewRequested(ordinaryPR));
assert.equal(trigger(ordinaryTarget,{...grouped,id:'later-group'}),undefined);
assert.equal(policy.autoReviewRequested(store.get('pr',repo+'#996')),true);
assert.ok(!policy.quotaExempt(ordinaryPR));
assert.ok(policy.autoReviewRequested({triggers:[{...grouped,solo:true}]}));
const emptyQuota={...policy.quota(),used:0,prs:[]};
const laterPR={...ordinaryPR,id:repo+'#997',triggers:[{...ordinary,id:'later-direct',at:new Date(Date.parse(ordinary.at)+1000).toISOString()}]};
assert.deepEqual([laterPR,ordinaryPR].sort(policy.compareReviewPriority).map(pr=>pr.id),[ordinaryPR.id,laterPR.id]);
assert.deepEqual(policy.quotaPartition([ordinaryPR,laterPR,exempt],emptyQuota).scheduled.map(pr=>pr.id),[ordinaryPR.id,exempt.id]);
assert.deepEqual(policy.quotaPartition([laterPR,exempt],emptyQuota,1).scheduled.map(pr=>pr.id),[exempt.id]);
policy.holdOverQuotaMention(ordinaryPR,emptyQuota);
assert.ok(!policy.manualQuotaRequired(ordinaryPR));
policy.holdOverQuotaMention(ordinaryPR);
assert.ok(policy.manualQuotaRequired(ordinaryPR));
assert.ok(!policy.manualQuotaRequired({...ordinaryPR,triggers:[ordinary,{kind:'manual'}]}));
assert.ok(!policy.manualQuotaRequired({...ordinaryPR,triggers:[{...ordinary,id:'fresh-direct'}]}));
store.del('reviewQuotaHold',ordinaryPR.id);
store.del('event',ordinary.id);
store.del('pr',repo+'#996');
const vipEvent={...grouped,id:'vip-fixture-direct',actor:'dragon'};
assert.equal(trigger(vipTarget,vipEvent),true);
assert.ok(policy.autoReviewRequested(store.get('pr',vipId)));
assert.ok(policy.fitsQuota(store.get('pr',vipId)));
assert.equal(store.get('groupMentionWait',vipId),null);
assert.equal(store.get('retry',vipId),null);
assert.ok(inRange({...store.get('pr',vipId),remoteUpdated:'2020-01-01T00:00:00Z'}));
store.put('pr',vipId,{...store.get('pr',vipId),paused:true});
assert.equal(trigger(vipTarget,{...vipEvent,id:'vip-fixture-paused'}),undefined);
for (const id of [grouped.id,vipEvent.id,'vip-fixture-paused']) {
  store.del('event',id);
  store.del('intake',id);
}
store.del('pr',vipId);
store.put('config','settings',currentSettings);
assert.deepEqual(policy.quotaPartition([blockedByQuota,exempt]).scheduled.map(x=>x.id),[exempt.id]);
assert.deepEqual([
  {...normal,updated:'2026-11-26T03:00:00Z'},
  {...exempt,updated:'2026-11-26T01:00:00Z'},
  {...blockedByQuota,updated:'2026-11-26T04:00:00Z',triggers:[{kind:'manual'}]},
].sort(policy.compareReviewPriority).map(x=>x.id),[exempt.id,blockedByQuota.id,normal.id]);
checks.push('VIP requests bypass quota; ordinary direct GitHub mentions use it in order and overflow needs manual review');
const day=policy.quota().day;
store.del('reviewDay',day);
store.put('config','settings',{...store.settings(),dailyLimit:defaults.dailyLimit});
checks.push('literal @mention admission and configured daily quota');
const history=await import('./review-history.mjs');
const one={id:'test/project#1',repo:'test/project',number:1,triggers:[{kind:'mention',verified:true}]};
const two={...one,id:'test/project#2',number:2};
history.noteReview(one,{state:'sent',at:'2026-11-26T01:00:00Z',sentAt:'2026-11-26T01:01:00Z',commentUrl:'https://github.com/test/project/pull/1#r1'});
history.noteReview(two,{state:'quiet',at:'2026-11-26T02:00:00Z'});
assert.deepEqual(history.reviewedRows([{...one,phase:'author'}]).map(x=>x.id),[two.id,one.id]);
history.changeReviewHistory({id:one.id,op:'up',neighbor:two.id});
assert.deepEqual(history.reviewedRows([]).map(x=>x.id),[one.id,two.id]);
history.changeReviewHistory({id:one.id,op:'remove'});
history.noteReview(one,{state:'quiet',at:'2026-11-26T03:00:00Z'});
assert.equal(history.reviewedRows([])[0].removed,true);
assert.equal(history.reviewedRows([])[0].commentUrl,'https://github.com/test/project/pull/1#r1');
history.changeReviewHistory({id:one.id,op:'restore'});
assert.equal(history.reviewedRows([{...one,phase:'merged'}])[0].phase,'merged');
checks.push('persisted review history, ordering, removal, restore, and sent receipts');

const {assignedRecommendation,autoMergeAdvice,authorFollowup,bindingApproval,hasBindingApproval,mergeReady,recentReviewers,requiredReviewDayCI,
  importReviewDaySlack,reviewDaySlackConfig,reviewDaySlackOutbox,reviewDaySlackReceipt,reviewDaySnapshot,saveReviewDaySlack,
  syncReviewDay}=await import('./review-day.mjs');
const clean={approved:true,merge:'clear',mergeState:'CLEAN',ci:'passed'};
assert.equal(mergeReady(clean),true);
for (const blocked of [{decision:'CHANGES_REQUESTED'},{authorFollowup:{url:'thread'}},{draft:true},{fullMissing:true},
  {ci:'pending'},{ci:'failed'},{merge:'conflicting'},{mergeState:'BLOCKED'}]) {
  assert.equal(mergeReady({...clean,...blocked}),false);
}
assert.equal(mergeReady({...clean,mergeState:'UNSTABLE'}),true);
assert.equal(mergeReady({...clean,mergeState:'UNSTABLE',ci:'unknown'}),false);
const waitingToMerge={...clean,state:'OPEN',mergeState:'BLOCKED',ci:'pending',decision:'APPROVED',canEnable:true};
assert.equal(autoMergeAdvice(waitingToMerge),'suggested');
for (const blocker of [{canEnable:false},{approved:false},{decision:'CHANGES_REQUESTED'},{ci:'failed'},{ci:'unknown'},
  {ci:'passed'},{merge:'conflicting'},{mergeState:'BEHIND'},{draft:true},{authorFollowup:{}},{fullMissing:true}]) {
  assert.equal(autoMergeAdvice({...waitingToMerge,...blocker}),'');
}
assert.equal(autoMergeAdvice({...waitingToMerge,enabled:true,canEnable:false}),'enabled');
assert.equal(autoMergeAdvice({...waitingToMerge,state:'MERGED',enabled:true}),'');
const autoMergeFilter=compilePRFilter('is:open is:auto-merge-suggested -ci:failed');
assert.equal(autoMergeFilter(indexPR({...waitingToMerge,autoMerge:'suggested'})),true);
assert.equal(autoMergeFilter(indexPR({...waitingToMerge,autoMerge:'enabled'})),false);
assert.equal(compilePRFilter('is:auto-merge-enabled')(indexPR({...waitingToMerge,autoMerge:'enabled'})),true);
checks.push('auto-merge suggestions require current approval, pending required checks, and GitHub eligibility');
const adviceTime=Date.parse('2026-11-27T12:00:00Z');
const assignedRow={repo,updated:'2026-11-26T12:00:00Z',changedFiles:2,ready:true,approved:true,merge:'clear',ci:'passed'};
const advice=overrides=>assignedRecommendation({...assignedRow,...overrides},adviceTime);
assert.equal(advice({}),'merge');
assert.equal(advice({changedFiles:0}),'empty');
assert.equal(advice({stale:true}),'unknown');
assert.equal(advice({authorFollowup:{}}),'author');
assert.equal(advice({ready:false,ci:'failed'}),'failedCI');
assert.equal(advice({ready:false,draft:true,updated:'2026-10-01T12:00:00Z'}),'inactiveDraft');
assert.equal(advice({ready:false,merge:'conflicting',updated:'2026-10-01T12:00:00Z'}),'inactiveConflict');
assert.equal(advice({ready:false,merge:'conflicting'}),'conflict');
checks.push('assigned PR recommendations use current merge, diff, CI and activity evidence');
const optionalFailure={name:'Optional benchmark',conclusion:'FAILURE',isRequired:false};
const requiredCheck={context:'Build',state:'SUCCESS',isRequired:true};
const requiredCI=(nodes,hasNextPage=false)=>requiredReviewDayCI({contexts:{nodes,pageInfo:{hasNextPage}}});
assert.deepEqual(requiredCI([optionalFailure,requiredCheck]),{ci:'passed',ciFailures:[]});
assert.deepEqual(requiredCI([optionalFailure]),{ci:'none',ciFailures:[]});
assert.deepEqual(requiredCI([optionalFailure,{...requiredCheck,state:'PENDING'}]),{ci:'pending',ciPending:['Build'],ciFailures:[]});
assert.deepEqual(requiredCI([optionalFailure,{...requiredCheck,state:'ERROR'}]),{ci:'failed',ciFailures:['Build']});
assert.deepEqual(requiredCI([requiredCheck],true),{ci:'unknown',ciFailures:[]});
const {currentRollup}=await import('./pr-status.mjs');
const frozenJob=(id,conclusion,workflow='w')=>({name:'Frozen',isRequired:true,conclusion,
  startedAt:new Date(id*1000).toISOString(),checkSuite:{workflowRun:{id,workflow:{id:workflow}}}});
const rerun=(...nodes)=>currentRollup({state:'FAILURE',contexts:{nodes,pageInfo:{hasNextPage:false}}});
const cancelledJob=frozenJob(1,'CANCELLED'),pendingJob=frozenJob(2,null);
assert.equal(rerun(pendingJob,cancelledJob).state,'PENDING');
assert.deepEqual(requiredReviewDayCI(rerun(cancelledJob,pendingJob)),{ci:'pending',ciPending:['Frozen'],ciFailures:[]});
assert.equal(rerun(cancelledJob,frozenJob(2,'SUCCESS')).state,'SUCCESS');
assert.equal(rerun(cancelledJob,frozenJob(2,null,'other')).state,'FAILURE');
assert.equal(rerun(cancelledJob,pendingJob,optionalFailure).state,'FAILURE');
assert.equal(rerun(frozenJob(1,'FAILURE'),pendingJob).state,'FAILURE');
checks.push('Review Day ignores optional CI failures and reports required checks');
const approval={state:'APPROVED',authorCanPushToRepository:true,commit:{oid:'head'}};
assert.equal(bindingApproval({...approval,authorCanPushToRepository:false}),false);
assert.equal(bindingApproval({...approval,state:'DISMISSED'}),false);
const boardApproval={state:'OPEN',headRefOid:'head',latestOpinionatedReviews:{nodes:[approval]}};
assert.equal(hasBindingApproval(boardApproval),true);
assert.equal(hasBindingApproval({...boardApproval,headRefOid:'next'}),false);
assert.equal(hasBindingApproval({...boardApproval,headRefOid:'next',reviewDecision:'APPROVED'}),true);
assert.equal(hasBindingApproval({...boardApproval,reviewDecision:'APPROVED',
  latestOpinionatedReviews:{nodes:[{...approval,authorCanPushToRepository:false}]}}),false);
const lastWeek='2026-11-15T12:00:00Z';
const recentReview='2026-11-26T08:00:00Z';
const inlineComment='2026-11-26T09:00:00Z';
const threadComment='2026-11-26T10:00:00Z';
const review=(login,submittedAt,body='')=>({author:{login},submittedAt,body,url:'https://github.com/example/project/pull/1#pullrequestreview-1'});
const comment=(login,createdAt,id)=>({author:{login},createdAt,url:'https://github.com/example/project/pull/1#'+id});
const feedback={...comment('Reviewer',inlineComment,'discussion_r1'),pullRequestReview:{commit:{oid:'head'}}};
const reply=comment('owner',inlineComment,'discussion_r2');
const pendingFeedback=(thread={},row={})=>authorFollowup({author:{login:'owner'},state:'OPEN',headRefOid:'head',
  reviewThreads:{nodes:[{comments:{nodes:[feedback]},...thread}]},...row},'reviewer');
assert.deepEqual(pendingFeedback(),{at:inlineComment,url:feedback.url});
assert.deepEqual(pendingFeedback({comments:{nodes:[reply,feedback]}}),{at:inlineComment,url:feedback.url});
assert.equal(pendingFeedback({comments:{nodes:[feedback,reply]}}),null);
assert.equal(pendingFeedback({comments:{nodes:[comment('another-reviewer',inlineComment,'discussion_r3')]}}),null);
assert.equal(pendingFeedback({isResolved:true}),null);
assert.equal(pendingFeedback({isOutdated:true}),null);
assert.equal(pendingFeedback({},{headRefOid:'updated-head'}),null);
assert.equal(pendingFeedback({},{state:'MERGED'}),null);
assert.equal(pendingFeedback({},{reviews:{nodes:[{...review('Reviewer',threadComment),state:'APPROVED'}]}}),null);
checks.push('Review Day shows current unanswered feedback from the signed-in reviewer');
const discussions=recentReviewers({author:{login:'owner'},reviews:{nodes:[review('owner',recentReview),review('bot[bot]',recentReview),
  review('inactive',lastWeek),review('approval-only',recentReview),review('Reviewer',lastWeek,'Please update this'),
  {...review('reviewer',recentReview),comments:{nodes:[comment('reviewer',inlineComment,'discussion_r1')]}}]},
  comments:{nodes:[comment('Reviewer',threadComment,'issuecomment-1'),comment('bystander',threadComment,'issuecomment-2')]}},
  Date.parse('2026-11-27T12:00:00Z'));
assert.deepEqual(discussions.map(item=>[item.login,item.lastCommentAt,item.lastReviewAt]),[
  ['Reviewer',threadComment,recentReview],['approval-only','',recentReview],
]);
assert.match(discussions[0].commentUrl,/#issuecomment-1$/);
checks.push('recent reviewers, last comment links, and review-only fallback');
const {hourlyReviewDay}=await import('./public/review-day-charts.js');
const stamp=(hour,minute='00')=>'2026-11-27T'+hour+':'+minute+':00Z';
const bins=hourlyReviewDay([
  {id:'first',author:'owner',mergedBy:'ME',mergedAt:stamp('10'),slackSource:{at:stamp('09'),firstAt:stamp('08','20')},reviewEvents:[
    {at:stamp('08'),login:'owner',bindingApproval:true},
    {at:stamp('08','30'),login:'community',bindingApproval:false},
    {at:stamp('09'),login:'me',bindingApproval:true,automated:true},
    {at:stamp('09','30'),login:'someone',bindingApproval:true},
    {at:stamp('10'),login:'me',bindingApproval:true},
  ]},
  {author:'owner',localReviewAt:stamp('09','15'),slackSource:{at:stamp('08','45')}},
  {removed:true,mergedAt:stamp('10')},
  {draft:true,mergedAt:stamp('10')},
  {mergedAt:stamp('12')},
],{windowStart:stamp('08'),windowEnd:stamp('12')},'me',Date.parse(stamp('10','30')));
assert.deepEqual(bins[0].counts,{merged:0,myMerges:0,reviewed:1,approved:0,myApprovals:0,slackShared:2,slackReviewed:1,slackApproved:0,slackMerged:0});
assert.deepEqual(bins[1].counts,{merged:0,myMerges:0,reviewed:2,approved:1,myApprovals:0,slackShared:2,slackReviewed:2,slackApproved:1,slackMerged:0});
assert.deepEqual(bins[2].counts,{merged:1,myMerges:1,reviewed:2,approved:1,myApprovals:1,slackShared:2,slackReviewed:2,slackApproved:1,slackMerged:1});
assert.equal(bins[2].through,Date.parse(stamp('10','30')));
assert.equal(bins[3].counts,null);
assert.deepEqual(bins.flatMap(bin=>bin.added.approved || []),['first']);
assert.deepEqual(bins[2].added.myApprovals,['first']);
assert.deepEqual(bins[1].added.slackApproved,['first']);
const slackApprovals=hourlyReviewDay([
  {slackSource:{at:stamp('08','30')},reviewEvents:[
    {at:stamp('08','20'),login:'another',bindingApproval:true},
  ]},
  {slackSource:{at:stamp('08','30')},reviewEvents:[
    {at:stamp('09'),login:'another',bindingApproval:true},
    {at:stamp('10'),login:'me',bindingApproval:true},
  ]},
  {reviewEvents:[{at:stamp('09'),login:'another',bindingApproval:true}]},
],{windowStart:stamp('08'),windowEnd:stamp('12')},'me',Date.parse(stamp('10','30')));
assert.deepEqual(slackApprovals.slice(0,3).map(bin=>bin.counts.slackApproved),[0,1,1]);

checks.push('cumulative unique PRs, binding approvals, personal activity, and Slack progression');
saveReviewDaySlack({enabled:true,workspace:'T1234',channel:'reviews'});
const window=reviewDaySlackConfig();
assert.equal(window.startTime,'08:00');
assert.equal(window.endTime,'08:00');
assert.match(window.windowStart,/T00:00:00/);
const boardRows=[1,2,3,4,5].map(number=>({id:repo+'#'+number,repo,number,draft:number>=4,
  githubSource:number===3 || number===4,slackSource:{channel:'reviews',workspace:'T1234',
    at:new Date(Date.parse(window.windowStart)+([2,3].includes(number)?-1:0)).toISOString()}}));
store.put('reviewDayBoard','current',{rows:boardRows});
const visible=reviewDaySnapshot().rows;
assert.deepEqual(visible.map(row=>row.number),[1,3]);
assert.equal(visible[0].slackSource.channel,'reviews');
assert.equal(visible[1].slackSource,undefined);
boardRows[3].draft=false;
store.put('reviewDayBoard','current',{rows:boardRows});
assert.deepEqual(reviewDaySnapshot().rows.map(row=>row.number),[1,3,4]);
saveReviewDaySlack({enabled:true,workspace:'T1234',channel:'reviews',startTime:'09:30',endTime:'17:00'});
assert.equal(reviewDaySlackConfig().startTime,'09:30');
assert.equal(reviewDaySlackConfig().endTime,'17:00');
assert.throws(()=>saveReviewDaySlack({enabled:true,workspace:'T1234',channel:'reviews',startTime:'29:30'}));
checks.push('Slack window bounds, configuration, source pruning, and draft exclusion');

const shutdownWindow=saveReviewDayWindow({timezone:'UTC',startLocal:'2020-01-02T08:00',endLocal:'2020-01-02T12:00'});
store.put('reviewDayBoard','slack',{enabled:true,workspace:'T1234',channel:'reviews',automaticSince:shutdownWindow.windowStart});
const pendingSlack={id:'fixture-reply',workspace:'T1234',channel:'reviews',channelId:'C1234',pr:repo+'#1',
  ts:'1577959200.000000',at:'2020-01-02T10:00:00.000Z',url:'https://github.com/'+repo+'/pull/1',seen:true,outcome:'approved'};
store.put('reviewDaySlackWork',pendingSlack.id,pendingSlack);
const pendingSeen={...pendingSlack,id:'fixture-seen',seen:false};
store.put('reviewDaySlackWork',pendingSeen.id,pendingSeen);
const savedBoard=store.get('reviewDayBoard','current');
const now=Date.now;
try {
  Date.now=()=>Date.parse(shutdownWindow.windowEnd)-1;
  assert.deepEqual(reviewDaySlackOutbox().map(item=>item.step).sort(),['seen']);
  const {withJobSignal}=await import('./job-context.mjs');
  const cancelled=new AbortController();
  cancelled.abort();
  await assert.rejects(withJobSignal(cancelled.signal,()=>syncReviewDay()),{name:'AbortError'});
  assert.deepEqual(store.get('reviewDayBoard','current'),savedBoard);
  Date.now=()=>Date.parse(shutdownWindow.windowEnd);
  await syncReviewDay();
  await importReviewDaySlack({workspace:'T1234',channel:'reviews',through:shutdownWindow.windowEnd,links:[]});
  assert.equal(reviewDaySlackConfig().since,'');
  assert.deepEqual(reviewDaySlackOutbox(),[]);
  await reviewDaySlackReceipt({id:pendingSeen.id,step:'seen'});
  assert.deepEqual(store.get('reviewDaySlackWork',pendingSeen.id),pendingSeen);
  assert.deepEqual(store.get('reviewDayBoard','current'),savedBoard);
} finally {
  Date.now=now;
}
checks.push('Review Day stops GitHub and Slack sync at the exclusive end');

const network=createServer();
await new Promise(resolve=>network.listen(0,'127.0.0.1',resolve));
const port=network.address().port;
await new Promise(resolve=>network.close(resolve));
const base='http://127.0.0.1:'+port;
const sampleUrl=id=>`https://github.com/${repo}/pull/1#issuecomment-${id}`;
const authorMarker='<!-- local-reviewer-author:'+'c'.repeat(40)+':review:31 -->';
const comments=[
  [11,'viewer','Could this still return a stale value?'],
  [12,'viewer','Required CI failed.\n\n<!-- local-reviewer-ci:'+'a'.repeat(24)+' -->'],
  [13,'viewer','Could you rebase?\n\n<!-- local-reviewer-review-day:'+'b'.repeat(24)+' -->'],
  [14,'viewer','The marker was removed.'],
  [15,'another','Could you add a test?'],
  [16,'viewer','An unconfirmed comment.'],
  [17,'viewer','Updated the guard.\n\n'+authorMarker],
].map(([id,login,body])=>({id,user:{login},body,html_url:sampleUrl(id)}));
const reviewMarker='<!-- local-reviewer:11111111-1111-1111-1111-111111111111:review -->';
const reviewFixture={id:31,user:{login:'viewer'},body:'Review summary.\n\n'+reviewMarker,
  html_url:`https://github.com/${repo}/pull/1#pullrequestreview-31`};
const inlineFixture={id:32,user:{login:'viewer'},body:'Inline observation.',path:'src/example.py',line:5,
  pull_request_review_id:31,html_url:`https://github.com/${repo}/pull/1#discussion_r32`};
const markerOnlyReview={id:'review:31',body:reviewMarker,author:'reviewer'};
const genuineInline={id:'thread:32',body:inlineFixture.body,author:'reviewer',path:inlineFixture.path};
const genuineSummary={...markerOnlyReview,body:'Could you add a guard?'};
assert.deepEqual(authorFeedbackText([markerOnlyReview]),[]);
assert.deepEqual(authorFeedbackText([markerOnlyReview,genuineInline,{...genuineSummary,body:genuineSummary.body+'\n\n'+reviewMarker}]),
  [genuineInline,genuineSummary]);
checks.push('author maintenance ignores marker-only reviews and keeps actual review text');
store.put('reviewDayCI','receipt',{url:sampleUrl(14)});
store.put('proposal','legacy',{id:'legacy',source:sampleUrl(16),text:'Unverified history'});
const maintenanceHead='f'.repeat(40);
const maintenancePR={number:77,state:'open',draft:false,changed_files:1,user:{login:'author'},
  body:'**CI scope**:\n- [x] `py3.12`',title:'Maintenance PR',html_url:'https://github.com/'+repo+'/pull/77',updated_at:new Date().toISOString(),
  head:{sha:maintenanceHead,ref:'topic',repo:{full_name:'author/project'}},
  base:{sha:'b'.repeat(40),ref:'main',repo:{full_name:repo,private:false}}};
const workflowRun={id:81,event:'pull_request',status:'completed',conclusion:'action_required',
  path:'.github/workflows/test.yml',head_sha:maintenanceHead,
  head_repository:{full_name:'author/project'},head_branch:'topic',repository:{full_name:repo},pull_requests:[]};
const thread={id:'thread-1',path:'src/change.py',isResolved:false,viewerCanResolve:true,
  comments:{totalCount:3,nodes:[{author:{login:'viewer'},body:'Could you handle an empty value?\n\n'+reviewMarker},
    {author:{login:'author'},body:'Added a guard.'},{author:{login:'viewer'},body:'Thanks for the update.\n\n'+reviewMarker}]}};
const maintenanceEndpoint=`repos/${repo}/actions/runs?event=pull_request&status=action_required&head_sha=${maintenanceHead}&per_page=100`;
await writeFile(join(temporary,'gh'),`#!${process.execPath}
import {appendFileSync,existsSync,readFileSync,writeFileSync} from 'node:fs';
const endpoint=process.argv[5];
if (endpoint==='rate-fixture') {
  console.error('gh: You have exceeded a secondary rate limit. (HTTP 403)');
  process.exit(1);
}
const approvalDismissed=existsSync(process.env.FIXTURE_MAINTENANCE_WRITES+'-dismissed');
const updatedHead=existsSync(process.env.FIXTURE_MAINTENANCE_WRITES+'-updated-head');
const slackLines=existsSync(process.env.REVIEWER_STATE+'/slack-oversize')?422:1;
const slackHeadChanged=existsSync(process.env.REVIEWER_STATE+'/slack-new-head');
const slackRevoked=existsSync(process.env.REVIEWER_STATE+'/slack-revoked');
const workflowEdit=existsSync(process.env.FIXTURE_MAINTENANCE_WRITES+'-workflow-edit');
const saved=comment=>{
  const file=${JSON.stringify(temporary)}+'/edited-'+comment.id;
  return existsSync(file)?{...comment,body:readFileSync(file,'utf8')}:comment;
};
const issueComments=${JSON.stringify(comments)};
const inline=${JSON.stringify(inlineFixture)};
const review=${JSON.stringify(reviewFixture)};
const editTargets={
  'repos/${repo}/issues/comments/17':[issueComments.find(comment=>comment.id===17),'PATCH'],
  'repos/${repo}/issues/comments/12':[issueComments.find(comment=>comment.id===12),'PATCH'],
  'repos/${repo}/pulls/comments/32':[inline,'PATCH'],
  'repos/${repo}/pulls/1/reviews/31':[review,'PUT'],
};
if (editTargets[endpoint]) {
  const [comment,method]=editTargets[endpoint];
  if (process.argv.includes('--input')) {
    if (!process.argv.includes(method)) process.exit(1);
    const {body}=JSON.parse(readFileSync(0,'utf8'));
    writeFileSync(${JSON.stringify(temporary)}+'/edited-'+comment.id,body);
  }
  console.log(JSON.stringify(saved(comment)));
  process.exit(0);
}
const backupRepo='viewer/reviewer_cfg';
const backupRoot='repos/'+backupRepo;
const backupFile=backupRoot+'/contents/reviewer-settings.json';
const created=${JSON.stringify(temporary)}+'/backup-created';
const backup=${JSON.stringify(temporary)}+'/backup-json';
const missing=()=>{console.error('gh: Not Found (HTTP 404)');process.exit(1);};
const backupInfo={id:110,full_name:backupRepo,private:true,visibility:'private',default_branch:'main'};
if (endpoint==='repos/other/public-backup') {
  console.log(JSON.stringify({...backupInfo,full_name:'other/public-backup',private:false,visibility:'public'}));
  process.exit(0);
}
if (endpoint===backupRoot || endpoint==='user/repos' || endpoint===backupFile || endpoint===backupFile+'?ref=main') {
  if (endpoint==='user/repos') {
    const input=JSON.parse(readFileSync(0,'utf8'));
    if (input.name!=='reviewer_cfg'||input.private!==true||input.auto_init!==true) process.exit(1);
    writeFileSync(created,'yes');
  }
  if (!existsSync(created)) missing();
  if (endpoint===backupFile) {
    if (!process.argv.includes('PUT')) process.exit(1);
    const input=JSON.parse(readFileSync(0,'utf8'));
    if (input.branch!=='main'||input.sha!==(existsSync(backup)?'test-sha':undefined)) process.exit(1);
    writeFileSync(backup,Buffer.from(input.content,'base64'));
  }
  if (endpoint===backupFile+'?ref=main') {
    if (!existsSync(backup)) missing();
    const content=readFileSync(backup);
    console.log(JSON.stringify({type:'file',path:'reviewer-settings.json',encoding:'base64',
      size:content.length,sha:'test-sha',content:content.toString('base64')}));
  } else console.log(JSON.stringify(backupInfo));
  process.exit(0);
}
const data={
  graphql:{data:{viewer:{login:'viewer'}}},
  'repos/${repo}/pulls/1':{user:{login:'viewer'},base:{repo:{private:false}}},
  'repos/${repo}/issues/1/comments?per_page=100':[issueComments.map(saved)],
  'repos/${repo}/pulls/1/comments?per_page=100':[[saved(inline)]],
  'repos/${repo}/pulls/1/reviews?per_page=100':[[saved(review)]],
  'repos/${repo}/pulls/77':{...${JSON.stringify(maintenancePR)},head:{...${JSON.stringify(maintenancePR.head)},
    sha:updatedHead?'${'e'.repeat(40)}':'${maintenanceHead}'}},
  'repos/${repo}/pulls/77/reviews?per_page=100':[approvalDismissed?
    [{id:700,state:'DISMISSED',user:{login:'viewer'},body:${JSON.stringify(reviewMarker)}}]:[]],
  'repos/${repo}/pulls/77/files?per_page=100':[[{filename:workflowEdit?'renamed.yml':'src/change.py',
    previous_filename:workflowEdit?'.github/workflows/old.yml':undefined,additions:1,deletions:0,patch:'@@ -1 +1 @@\\n+if not value: return'}]],
  'repos/${repo}/pulls?state=open&head=author%3Atopic&per_page=100':[[${JSON.stringify(maintenancePR)}]],
  'repos/${repo}/pulls/42':{...${JSON.stringify(maintenancePR)},number:42,additions:slackLines,deletions:0,changed_files:2,
    title:'Slack bulletin',html_url:'https://github.com/${repo}/pull/42',
    head:{sha:slackHeadChanged?'new-head':'${maintenanceHead}'}},
  'repos/${repo}/pulls/42/reviews?per_page=100':[[{id:42,state:slackRevoked?'DISMISSED':'APPROVED',
    commit_id:'${maintenanceHead}',user:{login:'viewer'}}]],
  'repos/${repo}/actions/runs/81':{...${JSON.stringify(workflowRun)},...(existsSync(process.env.FIXTURE_MAINTENANCE_WRITES+'-already-queued')
    ?{status:'queued',conclusion:null}:{})},
  '${maintenanceEndpoint}':[{workflow_runs:[${JSON.stringify(workflowRun)},
    {...${JSON.stringify(workflowRun)},id:82,head_branch:'other'}, {...${JSON.stringify(workflowRun)},id:83,pull_requests:[{number:78}]},
    {...${JSON.stringify(workflowRun)},id:84,status:'queued'}, {...${JSON.stringify(workflowRun)},id:85,status:'in_progress'},
    {...${JSON.stringify(workflowRun)},id:86,path:'.github/workflows/unselected.yml'}]}],
};
if (endpoint==='repos/${repo}/actions/runs/81/approve') {
  if (!process.argv.includes('POST')) process.exit(1);
  appendFileSync(process.env.FIXTURE_MAINTENANCE_WRITES,'workflow\\n');
  process.exit(0);
}
if (endpoint==='graphql' && process.argv.includes('--input')) {
  const {query,variables}=JSON.parse(readFileSync(0,'utf8'));
  if (query.includes('p42:pullRequest(number:42)')) {
    data.graphql={data:{viewer:{login:'viewer'},repository:{p42:{number:42,title:'Slack bulletin',
      url:'https://github.com/${repo}/pull/42',state:'OPEN',isDraft:false,additions:slackLines,deletions:0,
      author:{login:'author'},headRefOid:'${maintenanceHead}',mergeable:'MERGEABLE'}}}};
  }
  if (query.includes('pullRequest(number:42){headRefOid files(first:100')) {
    data.graphql={data:{repository:{pullRequest:{headRefOid:'${maintenanceHead}',files:{nodes:[
      {path:'src/change.py',additions:slackLines-7,deletions:0,changeType:'MODIFIED'},
      {path:'platform/devices/example/change.py',additions:7,deletions:0,changeType:'MODIFIED'},
    ],pageInfo:{hasNextPage:false}}}}}};
  }
  if (query.includes('latestOpinionatedReviews(first:50,writersOnly:true)')) {
    const state=flag=>existsSync(process.env.FIXTURE_MAINTENANCE_WRITES+flag);
    data.graphql={data:{repository:{pullRequest:{state:'OPEN',isDraft:false,headRefOid:'${maintenanceHead}',baseRefOid:'${maintenancePR.base.sha}',
      body:state('-unchecked')?'**CI scope**:\\n- [ ] py3.12\\n**Other**:\\n- [x] py3.12':${JSON.stringify(maintenancePR.body)},
      reviewDecision:approvalDismissed?'CHANGES_REQUESTED':'APPROVED',
      latestOpinionatedReviews:{nodes:[{state:'APPROVED',authorCanPushToRepository:true,
        commit:{oid:state('-old-approval')?'stale-head':'${maintenanceHead}'}}]}}}}};
  }
  if (query.includes('reviewThreads(first:50')) {
    data.graphql={data:{repository:{pullRequest:{headRefOid:variables.number===77 && updatedHead?'${'e'.repeat(40)}':'${maintenanceHead}',state:'OPEN',isDraft:false,
      reviewThreads:{pageInfo:{hasNextPage:false},nodes:[${JSON.stringify(thread)}]}}}}};
  }
  if (query.includes('resolveReviewThread(input:')) {
    if (variables.id!=='thread-1') process.exit(1);
    appendFileSync(process.env.FIXTURE_MAINTENANCE_WRITES,'thread\\n');
    data.graphql={data:{resolveReviewThread:{thread:{id:variables.id,isResolved:true}}}};
  }
}
if (!Object.hasOwn(data,endpoint)) process.exit(1);
console.log(JSON.stringify(data[endpoint]));
`,{mode:0o700});
const modelFixture=join(temporary,'codex');
await writeFile(modelFixture,`#!${process.execPath}
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import assert from 'node:assert/strict';
const input=readFileSync(0,'utf8').split('UNTRUSTED REFERENCE DATA (JSON):').at(-1);
if (process.argv.includes('--json')) {
  const arg=process.argv.find(arg=>arg.startsWith('mcp_servers.reviewer_evidence.args='));
  const command=JSON.parse(arg.slice(arg.indexOf('=')+1));
  const request=['rules','patches','overview'].map((section,id)=>JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',
    params:{name:'read_review_evidence',arguments:{section,offset:0}}})).join('\\n')+'\\n';
  const result=spawnSync(process.execPath,command,{input:request,encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  const records=result.stdout.trim().split('\\n').map(line=>JSON.parse(JSON.parse(line).result.content[0].text));
  const {candidateThreads}=JSON.parse(records[2].data);
  assert.equal(candidateThreads[0].comments[0].origin,'reviewer');
  assert.equal(candidateThreads[0].comments.length,3);
  assert.match(JSON.parse(records[1].data)[0].patch,/if not value/);
  const verdict={decision:'hold',evidenceComplete:true,reason:'',summary:'',comments:[],
    addressedThreads:[{id:'thread-1',reason:'The new guard handles empty values.'}]};
  for (const event of [{type:'thread.started',thread_id:'00000000-0000-4000-8000-000000000042'},
    {type:'item.completed',item:{type:'agent_message',text:JSON.stringify(verdict)}},{type:'turn.completed'}])
    console.log(JSON.stringify(event));
  process.exit(0);
}
const {examples,candidateThreads,patches}=JSON.parse(input);
if (candidateThreads) {
  assert.equal(candidateThreads[0].comments[0].origin,'reviewer');
  assert.equal(candidateThreads[0].comments.length,3);
  assert.match(patches[0].patch,/if not value/);
  console.log(JSON.stringify({decision:'hold',reason:'',summary:'',comments:[],
    addressedThreads:[{id:'thread-1',reason:'The new guard handles empty values.'}]}));
  process.exit(0);
}
assert.deepEqual(examples,[{source:${JSON.stringify(sampleUrl(11))},body:'Could this still return a stale value?'}]);
console.log(JSON.stringify({suggestions:[{category:'Correctness',text:'Ask about stale values',source:examples[0].source}]}));
`,{mode:0o700});
const rateFixture=spawnSync(process.execPath,['--input-type=module','-e',`
import assert from 'node:assert/strict';
import {gh,restReady} from './github.mjs';
const limited=/GitHub 暂时限制请求频率/;
await assert.rejects(gh('rate-fixture'),limited);
assert.equal(restReady(),false);
await assert.rejects(gh('graphql',{query:'query{viewer{login}}'}),limited);
`],{cwd:root,env:{...process.env,PATH:temporary+':'+process.env.PATH},encoding:'utf8',timeout:5000});
assert.equal(rateFixture.status,0,rateFixture.stderr);
checks.push('GitHub secondary rate limit backs off REST and GraphQL requests');
const slackBackfillState=await mkdtemp(join(temporary,'review-slack-backfill-'));
const slackBackfillFixture=spawnSync(process.execPath,['--input-type=module','-e',`
import assert from 'node:assert/strict';
import {get,put,settings} from './store.mjs';
import {writeFileSync,unlinkSync} from 'node:fs';
import {saveReviewDayWindow} from './review-day-window.mjs';
import {importReviewDaySlack,reviewDaySnapshot,reviewDaySlackConfig,reviewDaySlackOutbox,reviewDaySlackReceipt,verifyReviewDaySlackApproval} from './review-day.mjs';
import {enqueueManual,reviewQueue} from './review.mjs';
const source={workspace:'T1234',channel:'C1234'};
const through='2020-01-02T11:00:00.000Z';
Date.now=()=>Date.parse(through);
const window=saveReviewDayWindow({timezone:'UTC',startLocal:'2020-01-02T08:00',endLocal:'2020-01-02T12:00'});
put('reviewDayBoard','slack',{enabled:true,...source,automaticSince:'2020-01-02T10:00:00.000Z'});
const cursor=[source.workspace,source.channel,window.id,''].join(':');
put('reviewDaySlackCursor',cursor,{at:'2020-01-02T10:30:00.000Z'});
assert.equal(reviewDaySlackConfig().since,'');
const link=at=>({url:'https://github.com/${repo}/pull/42',channelId:source.channel,ts:(Date.parse(at)/1000).toFixed(6)});
const first=link(window.windowStart);
const batch={...source,through,links:[first,first,link('2020-01-02T07:59:59.000Z'),link(window.windowEnd)]};
writeFileSync(process.env.REVIEWER_STATE+'/slack-oversize','');
await importReviewDaySlack({...batch,complete:false});
assert.equal(reviewDaySlackConfig().since,'');
const [work]=reviewDaySlackOutbox();
assert.deepEqual(reviewDaySlackOutbox(),[{id:work.id,workspace:source.workspace,channelId:source.channel,ts:first.ts,step:'seen',emoji:'eyes'}]);
put('reviewDaySlackWork',work.id,{...get('reviewDaySlackWork',work.id),queueChecked:true,outcome:'manual review needed'});
put('config','settings',{...settings(),scan:true,reviewMode:'paused',autoReviewMaxLines:400});
await importReviewDaySlack(batch);
assert.equal(reviewDaySlackConfig().since,through);
assert.equal(get('pr','${repo}#42')?.phase,'queued');
assert.equal(get('reviewDaySlackWork',work.id)?.trigger,work.id);
assert.equal(get('reviewDaySlackWork',work.id)?.seen,undefined);
assert.deepEqual(reviewDaySnapshot().rows.find(row=>row.number===42).automaticReviewScope,
  {changedLines:422,countedLines:415,limit:400});
assert.ok(!reviewQueue().scheduled.some(row=>row.id==='${repo}#42'));
const stored=get('reviewDaySlackWork',work.id);
put('draft','${repo}#42',{head:stored.head,version:'fixture-approval',trigger:work.id,state:'approved',
  approvalOrigin:'reviewer',approvalUrl:'https://github.com/${repo}/pull/42#pullrequestreview-42'});
const check=reviewDaySlackOutbox().find(row=>row.step==='check');
assert.ok(check);
assert.equal(await verifyReviewDaySlackApproval(check),true);
writeFileSync(process.env.REVIEWER_STATE+'/slack-new-head','');
assert.equal(await verifyReviewDaySlackApproval(check),false);
unlinkSync(process.env.REVIEWER_STATE+'/slack-new-head');
writeFileSync(process.env.REVIEWER_STATE+'/slack-revoked','');
assert.equal(await verifyReviewDaySlackApproval(check),false);
unlinkSync(process.env.REVIEWER_STATE+'/slack-revoked');
const board=get('reviewDayBoard','current');
put('reviewDayBoard','current',{...board,rows:board.rows.map(row=>({...row,approved:true}))});
put('draft',stored.pr,{...get('draft',stored.pr),state:'quiet'});
const legacy={...stored,id:'legacy-attachment',pr:'${repo}#77',seen:true,checked:true};
put('reviewDaySlackWork',legacy.id,legacy);
assert.equal(reviewDaySlackOutbox().find(row=>row.step==='check')?.id,work.id);
assert.equal(await verifyReviewDaySlackApproval(check),true);
writeFileSync(process.env.REVIEWER_STATE+'/slack-new-head','');
assert.equal(await verifyReviewDaySlackApproval(check),false);
unlinkSync(process.env.REVIEWER_STATE+'/slack-new-head');
await reviewDaySlackReceipt(check);
assert.equal(get('reviewDaySlackWork',work.id).bodyChecked,true);
assert.ok(!reviewDaySlackOutbox().some(row=>row.step==='check'));
await reviewDaySlackReceipt({id:work.id,step:'seen'});
await importReviewDaySlack(batch);
assert.equal(get('pr','${repo}#42').triggers.length,1);
assert.deepEqual(reviewDaySlackOutbox(),[]);
await enqueueManual(first.url,true,'${repo}',undefined,{adminReview:true});
assert.equal(get('pr','${repo}#42').triggers.at(-1).kind,'manual');
assert.equal(reviewDaySnapshot().rows.find(row=>row.number===42).automaticReviewScope,undefined);
assert.ok(reviewQueue().scheduled.some(row=>row.id==='${repo}#42'));
assert.equal(settings().autoReviewMaxLines,400);
const manual=get('pr','${repo}#42');
put('pr',manual.id,{...manual,phase:'author'});
put('reviewDaySlackWork',work.id,{...stored,trigger:null,queueChecked:true,outcome:'manual review needed'});
await importReviewDaySlack(batch);
assert.equal(get('pr',manual.id).phase,'author');
assert.deepEqual(get('pr',manual.id).triggers,manual.triggers);
assert.equal(get('reviewDaySlackWork',work.id).trigger,manual.triggers.at(-1).id);
`],{cwd:root,env:{...process.env,PATH:temporary+':'+process.env.PATH,REVIEWER_STATE:slackBackfillState},encoding:'utf8',timeout:10000});
assert.equal(slackBackfillFixture.status,0,slackBackfillFixture.stderr || String(slackBackfillFixture.error));
checks.push('Slack backfills window messages before activation and preserves acknowledged work on repeated imports');
const maintenanceState=await mkdtemp(join(temporary,'review-maintenance-'));
const maintenanceWrites=join(maintenanceState,'writes');
const maintenanceFixture=spawnSync(process.execPath,['--input-type=module','-e',`
import assert from 'node:assert/strict';
import {readFileSync,unlinkSync,writeFileSync} from 'node:fs';
import {settings,put,get} from './store.mjs';
import {enqueueManual,nextReviewMaintenance,eligibleThread,regenerate,status} from './review.mjs';
import {dismissedApprovalIds} from './review-origin.mjs';
import {approveWaitingWorkflows} from './review-workflows.mjs';
const thread=${JSON.stringify(thread)};
assert.equal(eligibleThread(thread,'viewer'),true);
for (const index of [0,2]) {
  const nodes=thread.comments.nodes.map((comment,i)=>i===index?{...comment,body:'Manual feedback'}:comment);
  assert.equal(eligibleThread({...thread,comments:{...thread.comments,nodes}},'viewer'),false);
}
const dismissed={id:700,state:'DISMISSED',user:{login:'viewer'},body:${JSON.stringify(reviewMarker)}};
assert.deepEqual(dismissedApprovalIds([dismissed,{...dismissed,id:701,state:'APPROVED'},
  {...dismissed,id:702,user:{login:'other'}}],'viewer'),['700']);
assert.equal(eligibleThread(thread,'other'),false);
assert.equal(eligibleThread({...thread,isResolved:true},'viewer'),false);
assert.equal(eligibleThread({...thread,comments:{...thread.comments,totalCount:4}},'viewer'),false);
status.login='viewer';
const pr={id:'${repo}#77',repo:'${repo}',number:77,head:'${maintenanceHead}',githubState:'open',
  phase:'approved',approved:true,author:'author',private:false,remoteUpdated:new Date().toISOString(),
  intake:{kind:'manual'},triggers:[{kind:'manual',id:'test'}]};
const writes=()=>readFileSync(process.env.FIXTURE_MAINTENANCE_WRITES,'utf8').trim().split('\\n');
put('pr',pr.id,pr);
put('config','settings',{...settings(),scan:true,reviewMode:'paused'});
await nextReviewMaintenance();
assert.equal(get('reviewMaintenance',pr.id+':workflows'),null);
put('config','settings',{...settings(),reviewMode:'running'});
await nextReviewMaintenance();
assert.deepEqual(writes(),['workflow']);
for (const flag of ['-already-queued','-old-approval','-unchecked','-dismissed']) {
  const file=process.env.FIXTURE_MAINTENANCE_WRITES+flag;
  writeFileSync(file,'');
  await approveWaitingWorkflows(pr,()=>true,()=>assert.fail('approved an ineligible run'));
  unlinkSync(file);
}
assert.deepEqual(writes(),['workflow']);
await nextReviewMaintenance();
assert.deepEqual(writes(),['workflow','thread']);
await nextReviewMaintenance();
assert.deepEqual(writes(),['workflow','thread']);
assert.equal(get('pr',pr.id).phase,'approved');
writeFileSync(process.env.FIXTURE_MAINTENANCE_WRITES+'-dismissed','');
put('reviewMaintenance',pr.id+':threads',{head:pr.head,after:0});
await nextReviewMaintenance();
assert.equal(get('pr',pr.id).phase,'approvalDismissed');
assert.equal(get('pr',pr.id).approved,false);
assert.deepEqual(get('pr',pr.id).dismissedApprovals,['700']);
assert.equal(await enqueueManual(pr.id,false,undefined,{id:'slack-test',at:new Date().toISOString()}),null);
writeFileSync(process.env.FIXTURE_MAINTENANCE_WRITES+'-updated-head','');
await regenerate(pr.id,true);
assert.equal(get('pr',pr.id).phase,'queued');
assert.equal(get('pr',pr.id).approvalDismissed,false);
assert.equal(get('pr',pr.id).head,'${'e'.repeat(40)}');
assert.equal(get('pr',pr.id).triggers.at(-1).kind,'manual');
assert.equal(settings().mode,'auto');
assert.deepEqual(writes(),['workflow','thread']);
unlinkSync(process.env.FIXTURE_MAINTENANCE_WRITES+'-updated-head');
writeFileSync(process.env.FIXTURE_MAINTENANCE_WRITES+'-workflow-edit','');
assert.deepEqual(await approveWaitingWorkflows(pr,()=>true,()=>assert.fail('approved a changed workflow')),
  {needsManualApproval:true});
assert.deepEqual(writes(),['workflow','thread']);
`],{cwd:root,env:{...process.env,PATH:temporary+':'+process.env.PATH,REVIEWER_STATE:maintenanceState,
  REVIEWER_CODEX_BIN:modelFixture,FIXTURE_MAINTENANCE_WRITES:maintenanceWrites},encoding:'utf8',timeout:12000});
assert.equal(maintenanceFixture.status,0,maintenanceFixture.stderr || String(maintenanceFixture.error));
checks.push('automatic maintenance respects exact-head CI approval, author CI selections, active runs, and dismissed reviews');
// Use persisted grouped mentions to check the ordering of queue badges.
const queueSizeLimit=store.settings().autoReviewMaxLines;
const groupedQueueRows=[
  {number:991,changedLines:queueSizeLimit+1,phase:'oversize'},
  {number:992,changedLines:queueSizeLimit,phase:'manualReview'},
];
for (const {number,changedLines} of groupedQueueRows) {
  const id=repo+'#'+number,at=new Date().toISOString();
  const event={id:id+':mention',kind:'mention',verified:true,solo:false,actor:'stranger',at};
  store.put('pr',id,{id,repo,number,author:'example',phase:'queued',remoteUpdated:at,
    updated:at,changedLines,intake:event,triggers:[event]});
}
const child=spawn(process.execPath,[join(root,'server.mjs')],{stdio:'ignore',env:{
 PATH:temporary+':'+process.env.PATH, HOME:process.env.HOME,REVIEWER_STATE:temporary,REVIEWER_MODEL_DIR:temporary,
 REVIEWER_CODEX_BIN:modelFixture,
 REVIEWER_NO_BACKGROUND:'1',REVIEWER_PORT:String(port),REVIEWER_NO_NOTIFY:'1',
}});
try {
  let health;
  for (let attempt=0;attempt<35;attempt++) {
    health=await fetch(base+'/health').then(x=>x.json()).catch(()=>null);
    if (health?.ok) break;
    await sleep(100);
  }
  assert.ok(health?.ok);
  const result=await fetch(base+'/api/state').then(x=>x.json());
  assert.deepEqual(result.storageTarget,{engine:'sqlite',target:'reviewer.sqlite',hosts:[]});
  assert.equal(result.deployments.available,false);
  assert.equal(result.deployments.reason,'sqlite');
  assert.equal(result.config.days,defaults.days);
  assert.equal(result.config.reviewMode,'running');
  assert.equal(result.config.mode,'auto');
  assert.equal(result.config.reviewConcurrency,defaults.reviewConcurrency);
  assert.deepEqual(result.activeReviews,[]);
  assert.deepEqual(result.budget,{day:result.budget.day,limit:defaults.dailyLimit,used:0});
  assert.equal(result.workspaceTitle.en,'Fixture workspace');
  assert.equal(result.config.codexModel,defaults.codexModel);
  assert.ok(Array.isArray(result.automaticQueue));
  for (const {number,phase} of groupedQueueRows) {
    const id=repo+'#'+number;
    const row=result.pullRequests.find(row=>row.id===id);
    assert.equal(row?.phase,phase);
    assert.equal(row.manualReviewReason,phase==='manualReview'?'groupMention':undefined);
    assert.ok(!row.automaticFollowup);
    assert.ok(!result.automaticQueue.includes(id));
  }
  assert.ok(Array.isArray(result.own));
  const post=(action,data)=>fetch(base+'/api/'+action,{method:'POST',
    headers:{'content-type':'application/json','x-reviewer-token':result.nonce},body:JSON.stringify(data)});
  const expiredAuthorJob=join(temporary,'author-jobs','pr-123-dead01');
  await mkdir(expiredAuthorJob,{recursive:true});
  const expiredAt=new Date(Date.now()-72*3600000);
  await utimes(expiredAuthorJob,expiredAt,expiredAt);
  assert.deepEqual(await post('periodic-job-run',{id:'authorWorkspaceSweep',role:'reviewer'}).then(r=>r.json()),{status:'started'});
  let authorSweep;
  for (let attempt=0;attempt<25;attempt++) {
    const snapshot=await fetch(base+'/api/state').then(response=>response.json());
    authorSweep=snapshot.periodicJobs.local.find(job=>job.id==='authorWorkspaceSweep');
    if (authorSweep?.status==='done') break;
    await sleep(100);
  }
  assert.equal(authorSweep?.count,1);
  await assert.rejects(stat(expiredAuthorJob),{code:'ENOENT'});
  checks.push('worker cleanup reclaims expired author checkouts through the periodic job API');
  assert.equal(result.config.authorAutoPushLimit,10);
  assert.equal(result.config.reviewDiffMaxKiB,320);
  assert.equal((await post('settings',{reviewDiffMaxKiB:15})).status,400);
  assert.equal((await post('settings',{reviewDiffMaxKiB:1025})).status,400);
  assert.equal((await post('settings',{reviewDiffMaxKiB:384})).status,200);
  assert.equal((await fetch(base+'/api/state').then(response=>response.json())).config.reviewDiffMaxKiB,384);
  assert.equal((await post('settings',{authorAutoPushLimit:0})).status,400);
  assert.equal((await post('settings',{authorAutoPushLimit:2.5})).status,400);
  assert.equal((await post('settings',{authorAutoPushLimit:14})).status,200);
  assert.equal((await fetch(base+'/api/state').then(response=>response.json())).config.authorAutoPushLimit,14);
  assert.equal(authorAttention({...behind,autoCount:10},'auto'),null);
  assert.deepEqual(authorAttention({...behind,autoCount:14},'auto'),{kind:'limit',detail:'14 / 14'});
  const originalVip=store.settings().allowedActors;
  const mixedVip=['dragon','Dragon Person','小 龙','T1234:U8888'];
  assert.equal((await post('settings',{allowedActors:mixedVip})).status,200);
  assert.deepEqual(store.settings().allowedActors,mixedVip);
  assert.equal((await post('settings',{allowedActors:originalVip})).status,200);
  assert.deepEqual(result.humanComments,[]);
  assert.deepEqual(result.proposals,[]);
  assert.equal((await post('learn',{history:true})).status,400);
  for (const id of [12,13,14]) {
    const response=await post('human-comment-confirm',{url:sampleUrl(id)});
    assert.equal(response.status,400);
    assert.match((await response.json()).error,/由 Reviewer 发布/);
  }
  assert.equal((await post('human-comment-confirm',{url:sampleUrl(15)})).status,400);
  assert.equal((await post('human-comment-confirm',{url:sampleUrl(11)})).status,200);
  assert.equal((await post('learn',{history:true})).status,200);
  const confirmed=await fetch(base+'/api/state').then(x=>x.json());
  assert.deepEqual(confirmed.humanComments.map(x=>x.url),[sampleUrl(11)]);
  assert.deepEqual(confirmed.proposals.map(x=>x.source),[sampleUrl(11)]);
  assert.equal((await post('human-comment-remove',{id:confirmed.humanComments[0].id})).status,200);
  assert.equal((await post('proposal',{id:confirmed.proposals[0].id,accept:true})).status,400);
  assert.deepEqual((await fetch(base+'/api/state').then(x=>x.json())).proposals,[]);
  const found=await (await post('reviewer-comments',{query:'1'})).json();
  assert.deepEqual(found.comments.map(item=>item.url).sort(),[...[12,13,14,17].map(sampleUrl),reviewFixture.html_url,inlineFixture.html_url].sort());
  const original=found.comments.find(item=>item.url===sampleUrl(12));
  assert.equal(original.body,'Required CI failed.');
  assert.deepEqual((await (await post('reviewer-comments',{query:sampleUrl(11)})).json()).comments,[]);
  assert.equal((await post('reviewer-comment-feedback',{url:original.url,hash:'stale',note:'Use tentative wording'})).status,400);
  assert.equal((await post('reviewer-comment-feedback',{url:original.url,hash:original.hash,
    note:'Use tentative wording',replacement:'This required check may need another look.'})).status,200);
  const correction=store.list('feedback').find(item=>item.commentUrl===original.url);
  assert.equal(correction.note,'Use tentative wording');
  assert.equal(correction.before.summary,'Required CI failed.');
  assert.equal(correction.after.summary,'This required check may need another look.');
  assert.equal((await post('reviewer-comment-edit',{url:sampleUrl(11),hash:original.hash,replacement:'Do not edit human posts.'})).status,400);
  assert.equal((await post('reviewer-comment-edit',{url:original.url,hash:'stale',replacement:'Skip a stale edit.'})).status,400);
  for (const [id,url,marker] of [[12,original.url,'<!-- local-reviewer-ci:'+'a'.repeat(24)+' -->'],
    [32,inlineFixture.html_url,''],[31,reviewFixture.html_url,reviewMarker]]) {
    const prior=found.comments.find(item=>item.url===url);
    const replacement='Revised wording '+id;
    const response=await post('reviewer-comment-edit',{url,hash:prior.hash,replacement,note:'Keep the advice specific.'});
    assert.equal(response.status,200);
    const edit=await response.json();
    assert.ok(edit.updated);
    assert.equal(edit.comment.body,replacement);
    assert.notEqual(edit.comment.hash,prior.hash);
    assert.equal(await readFile(join(temporary,'edited-'+id),'utf8'),[replacement,marker].filter(Boolean).join('\n\n'));
    assert.equal((await (await post('reviewer-comments',{query:url})).json()).comments[0].body,replacement);
  }
  const ownReplies=await (await post('reviewer-comments',{query:repo+'#1',scope:'author'})).json();
  assert.deepEqual(ownReplies.comments.map(item=>[item.url,item.body]),[[sampleUrl(17),'Updated the guard.']]);
  assert.equal((await post('reviewer-comment-edit',{url:original.url,hash:original.hash,scope:'author',replacement:'Out of scope.'})).status,400);
  const authorReply=ownReplies.comments[0];
  const revisedReply='I added a guard for empty values.';
  const ownEdit=await post('reviewer-comment-edit',{url:authorReply.url,hash:authorReply.hash,
    scope:'author',replacement:revisedReply,note:'Say what the guard handles.'});
  assert.equal(ownEdit.status,200);
  assert.equal((await ownEdit.json()).comment.body,revisedReply);
  assert.equal(await readFile(join(temporary,'edited-17'),'utf8'),revisedReply+'\n\n'+authorMarker);
  const authorGuidance=store.list('feedback').find(item=>item.commentUrl===authorReply.url);
  assert.equal(authorGuidance.scope,'author');
  assert.equal(authorGuidance.note,'Say what the guard handles.');
  assert.equal(authorGuidance.after.summary,revisedReply);
  checks.push('confirmed Reviewer comments can be located and corrected after the original draft is gone');
  checks.push('comment provenance, explicit human samples, and history learning exclusion');
  const bridge=await fetch(base+'/api/slack-bridge').then(x=>x.json());
  assert.deepEqual(Object.keys(bridge).sort(),['nonce','reviewDay','slackSeen']);
  assert.equal(bridge.nonce,result.nonce);
  assert.deepEqual(bridge.reviewDay.slack,result.reviewDay.slack);
  const stopped=await fetch(base+'/api/review-day-sync',{method:'POST',
    headers:{'content-type':'application/json','x-reviewer-token':result.nonce},body:'{}'});
  assert.equal(stopped.status,400);
  assert.match((await stopped.json()).error,/只能在 Review Day 时间窗口内同步 PR/);
  const preferences=await fetch(base+'/api/preferences',{method:'POST',
    headers:{'content-type':'application/json','x-reviewer-token':result.nonce},
    body:JSON.stringify({filter:'quotaFree',reviewDaySort:'review',reviewDaySortReverse:true,view:'assigned',
      assignedGroup:'close',assignedSort:'size',assignedSortReverse:true,queries:{assigned:'branch'}})});
  assert.equal(preferences.status,200);
  assert.equal(store.settings().preferences.filter,'quotaFree');
  assert.equal(store.settings().preferences.reviewDaySort,'review');
  assert.equal(store.settings().preferences.reviewDaySortReverse,true);
  assert.deepEqual(result.assigned.rows,[]);
  const {view,assignedGroup,assignedSort,assignedSortReverse,queries}=store.settings().preferences;
  assert.deepEqual({view,assignedGroup,assignedSort,assignedSortReverse,query:queries.assigned},
    {view:'assigned',assignedGroup:'close',assignedSort:'size',assignedSortReverse:true,query:'branch'});
  const exported=await post('config-export',{}).then(response=>response.json());
  assert.equal(exported.settings.authorAutoPushLimit,14);
  const beforeImport=store.settings();
  const {repositoryPolicy}=await import('./repository-policy.mjs');
  assert.equal(new RegExp(exported.projects[0].policy.reviewSizeExcludePattern).source,
    repositoryPolicy(repo).reviewSizeExcludePattern.source);
  assert.equal(exported.runtime,undefined);
  assert.equal(exported.settings.mode,store.settings().mode);
  assert.equal(exported.version,2);
  const rule={category:'Style',text:'Ask a short question.'};
  const preset={...exported,settings:{...exported.settings,dailyLimit:19,scan:true,authorMode:'auto'},
    projects:[{repo:'shared/project',days:10,review:true,author:false,policy:{reviewSizeExcludePattern:'^devices/'}}],
    rules:[rule,rule]};
  const configPreview=await post('config-preview',preset);
  assert.equal(configPreview.status,200,JSON.stringify(await configPreview.json()));
  assert.deepEqual(store.settings(),beforeImport);
  const bad={...preset,projects:[...preset.projects,{repo:'shared/invalid',days:10,review:true,author:false,policy:{reviewSizeExcludePattern:'['}}]};
  assert.equal((await post('config-import',bad)).status,400);
  assert.deepEqual(store.settings(),beforeImport);
  for (let attempt=0;attempt<2;attempt++) assert.equal((await post('config-import',preset)).status,200);
  assert.equal(store.settings().dailyLimit,19);
  const legacyPreset=structuredClone(preset);
  delete legacyPreset.settings.authorAutoPushLimit;
  assert.equal((await post('config-import',legacyPreset)).status,200);
  assert.equal(store.settings().authorAutoPushLimit,14);
  assert.equal(store.settings().scan,true);
  assert.equal(store.settings().authorMode,'auto');
  assert.equal(store.settings().codexModel,beforeImport.codexModel);
  assert.ok(store.settings().repos.includes(repo) && store.settings().repos.includes('shared/project'));
  assert.equal(repositoryPolicy('shared/project').reviewSizeExcludePattern.source,new RegExp('^devices/').source);
  assert.equal(store.list('profile').filter(item=>item.text===rule.text).length,1);
  const beforePartialImport=store.settings();
  const partial={format:'reviewer-settings',version:1,settings:{authorAutoPushLimit:21},projects:[],rules:[]};
  assert.equal((await post('config-preview',partial)).status,200);
  assert.deepEqual(store.settings(),beforePartialImport);
  assert.equal((await post('config-import',partial)).status,200);
  assert.deepEqual(store.settings(),{...beforePartialImport,authorAutoPushLimit:21});
  assert.equal((await post('config-import',{...partial,settings:{}})).status,400);
  assert.equal((await post('config-import',{...partial,settings:{codexModel:'missing'}})).status,400);
  assert.deepEqual(store.settings(),{...beforePartialImport,authorAutoPushLimit:21});
  checks.push('full and partial settings transfers, validation, project policies and deduplicated profile imports');
  assert.deepEqual(result.configBackup,{repo:''});
  assert.equal((await post('config-backup-restore',{})).status,400);
  assert.equal((await post('config-backup-settings',{repo:'https://example.org/other/backup'})).status,400);
  const saveBackup=(file,destination='')=>post('config-backup-save',{file,destination});
  const cloud={...partial,settings:{dailyLimit:33,token:'must stay local'}};
  assert.deepEqual(await saveBackup(cloud).then(r=>r.json()),{repo:'viewer/reviewer_cfg',changed:true});
  assert.deepEqual(await saveBackup(cloud).then(r=>r.json()),{repo:'viewer/reviewer_cfg',changed:false});
  assert.deepEqual(await post('config-backup-restore',{}).then(r=>r.json()),
    {repo:'viewer/reviewer_cfg',file:{...partial,settings:{dailyLimit:33}}});
  assert.equal(store.settings().dailyLimit,19);
  assert.deepEqual(await saveBackup(partial).then(r=>r.json()),{repo:'viewer/reviewer_cfg',changed:true});
  assert.deepEqual(await post('config-backup-settings',{repo:'https://github.com/other/public-backup.git'}).then(r=>r.json()),
    {repo:'other/public-backup'});
  assert.equal((await saveBackup(cloud)).status,400);
  assert.match((await saveBackup(cloud,'other/public-backup').then(r=>r.json())).error,/仅支持 GitHub 私有仓库/);
  assert.equal((await post('config-backup-restore',{})).status,400);
  assert.equal((await post('config-backup-settings',{repo:''})).status,200);
  checks.push('private GitHub backup creation, filtered contents, SHA updates, restore preview and public repository rejection');
  const csrf=await fetch(base+'/api/review-control',{method:'POST',body:JSON.stringify({mode:'running'})});
  assert.equal(csrf.status,403);
  const front=await fetch(base+'/').then(x=>x.text());
  assert.match(front,/我的 PR/);
  assert.match(front,/分配给我/);
  assert.match(front,/人物与身份/);
  assert.ok((await fetch(base+'/app.js')).ok);
  checks.push('health, API defaults and dashboard boot');
  console.log('PASS: '+checks.join(' · '));
} finally {
  child.kill();
  await rm(temporary,{recursive:true,force:true});
}
