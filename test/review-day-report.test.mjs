import {test} from 'node:test';
import assert from 'node:assert/strict';
import {publishReviewDayReport,runQueuedReviewDayReport} from '../review-day-report.mjs';
import {summarizePRs} from '../review-day-report-github.mjs';
import {collectReviewDaySlack} from '../review-day-report-slack.mjs';

const job={id:'example',start:'2026-12-07T00:00:00Z',end:'2026-12-08T00:00:00Z',timezone:'Asia/Shanghai',
  repo:'Example/Example',displayName:'Duty',login:'dutyperson',wiki:'https://example.atlassian.net/wiki/pages/1',
  destination:'https://example.atlassian.net/wiki/pages/2',status:'pending'};
const actor=(login,__typename='User')=>({login,__typename});
const collection=(...nodes)=>({nodes,pageInfo:{hasPreviousPage:false}});
const review=(login,state,submittedAt)=>({author:actor(login),state,submittedAt});
const report=summarizePRs([{
  number:1,title:'<unsafe> title',state:'OPEN',author:actor('author'),
  reviews:collection(review('dutyperson','APPROVED',job.start),review('other','APPROVED','2026-12-06T10:00:00Z'),
    review('dutyperson','COMMENTED',job.end)),
  comments:collection({author:actor('author'),createdAt:job.start},{author:actor('robot','Bot'),createdAt:job.start}),
  reviewThreads:collection(),
}],job);

test('report counts distinct PRs, uses exact windows and removes authors and bots from participants',()=>{
  assert.deepEqual(report.totals,{merged:0,approved:1,commented:1,closed:0});
  assert.deepEqual(report.entries[0].people,[['Duty','✅'],['other','✅']]);
  assert.equal(report.entries[0].icon,'✅✅');
});

test('report preserves history and recovers receipts without submitting another update',async()=>{
  const old='<h1>Guide</h1><h1>2026-12-06 @Prior</h1><p>Previous report</p>';
  let content=old,version=4,writes=0,previews=0;
  const call=async (method,args)=>{
    if (method==='atlassian.executeRead') return {data:{body:'Guide'}};
    if (args.contentUrl===job.wiki) return {data:{body:{value:'Template'}}};
    if (method==='atlassian.getConfluenceContent') return {data:{id:'2',snapshotToken:args.draft?'draft':'v:'+version,
      body:{value:content},metadata:{version:{number:version},hasSpaceInstructions:false}}};
    assert.equal(method,'atlassian.updateConfluenceContent');
    assert.equal(args.snapshotToken,'draft');
    assert.match(args.body.value,/<h1>Guide<\/h1><h1>2026-12-07 @Duty<\/h1>/);
    assert.match(args.body.value,/Previous report/);
    assert.match(args.body.value,/&lt;unsafe&gt; title/);
    if (args.dryRun) {previews++;return {data:{ok:true,body:args.body}};}
    writes++;
    version++;
    content=args.body.value;
    return {data:{ok:true}};
  };
  const options={active:()=>true,collectGitHub:async()=>report};
  assert.deepEqual(await publishReviewDayReport(call,job,options),{url:job.destination,version:5});
  assert.deepEqual(await publishReviewDayReport(call,job,options),{url:job.destination,version:5});
  assert.equal(previews,1);
  assert.equal(writes,1);
});

test('a queued report is claimed and a connector failure is shown in report history',async()=>{
  const updates=[];
  const worker={next:()=>job,save:value=>updates.push(value),active:()=>true,
    publish:async()=>{throw Error('reportSlackIncomplete');}};
  await assert.rejects(runQueuedReviewDayReport(worker),/reportSlackIncomplete/);
  assert.deepEqual(updates,[{id:job.id,status:'running'},{id:job.id,status:'blocked',error:'reportSlackIncomplete'}]);
  const controller=new AbortController();
  controller.abort();
  updates.length=0;
  await runQueuedReviewDayReport({...worker,signal:controller.signal});
  assert.equal(updates.at(-1).status,'pending');
});

test('Slack distinguishes thread replies from the duty member’s reactions',async()=>{
  const channels=[{name:'reviews',id:'C123',workspace:'Workspace',linkId:'link_123456789012345678901234',userId:'U123'}];
  const messages=['1796601700.000001','1796601800.000001','1796601900.000001'].map((time,index)=>
    `=== Message from User (U987) at 2026-12-07 ===\nMessage TS: ${time}\n> Please review\n> Reactions: eyes (1)${index===0?'\n> Thread: 1 reply':''}`).join('\n');
  const rows=await collectReviewDaySlack(async (method,args)=>{
    if (method==='slack.slack_read_channel') return {messages,pagination_info:'End of results'};
    if (method==='slack.slack_read_thread') return {
      messages:'--- Reply 1 of 1 ---\nFrom: Duty (U123)\nTime: 2026-12-07\nMessage TS: 1796602000.000001',
      pagination_info:'There are no more messages in this thread.',
    };
    return {result:`:eyes: × 1 — Participant (${args.message_ts==='1796601800.000001'?'U123':'U999'})`};
  },channels,job);
  assert.deepEqual(rows,[{workspace:'Workspace',name:'reviews',actionable:3,handled:2,replied:1,excluded:[]}]);
});

test('a historical final report with a different end time counts as already published',async()=>{
  const historical='<h1>2026-12-07 <a href="https://github.com/dutyperson">@Old alias</a></h1>'+
    '<p>Time window: 2026-12-07 08:00–2026-12-08 10:02:55 (Asia/Shanghai)</p>';
  const call=async method=>{
    assert.equal(method,'atlassian.getConfluenceContent');
    return {data:{id:'2',snapshotToken:'v:58',body:{value:historical},metadata:{version:{number:58}}}};
  };
  assert.deepEqual(await publishReviewDayReport(call,job,{active:()=>true,collectGitHub:assert.fail}),
    {url:job.destination,version:58});
});
