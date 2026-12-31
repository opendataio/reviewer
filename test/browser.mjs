import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const browser=process.env.REVIEWER_TEST_CHROME;
if (!browser) throw Error('Set REVIEWER_TEST_CHROME to a Chrome or Chromium executable');
const temp=await mkdtemp(join(tmpdir(),'reviewer-browser-'));
const children=[];
let socket;
async function until(check) {
  for (let attempt=0;attempt<100;attempt++) {
    const result=await check().catch(()=>null);
    if (result) return result;
    await wait(75);
  }
  throw Error('Timed out waiting for fixture');
}
try {
  // The fixture tools use CommonJS even when the sandbox's temp directory
  // lives under the project's ESM package.
  await writeFile(join(temp,'package.json'),'{"type":"commonjs"}');
  const portFinder=createServer();
  await new Promise(resolve=>portFinder.listen(0,'127.0.0.1',resolve));
  const {port}=portFinder.address();
  await new Promise(resolve=>portFinder.close(resolve));
  process.env.REVIEWER_STATE=temp;
  process.env.REVIEWER_CONFIG=join(temp,'config.json');
  process.env.REVIEWER_STORAGE='sqlite';
  process.env.REVIEWER_MODE='reviewer';
  const config=JSON.parse(await readFile(new URL('../config.example.json',import.meta.url),'utf8'));
  const repo='example/project';
  config.runtime.port=port;
  config.runtime.quotaTimeZone='Asia/Shanghai';
  config.defaults.repos=[repo];
  config.defaults.preferences={...config.defaults.preferences,view:'assigned',language:'en'};
  await writeFile(process.env.REVIEWER_CONFIG,JSON.stringify(config));
  const {del,get,list,put,settings}=await import('../store.mjs');
  const {saveIdentity}=await import('../identity.mjs');
  const at='2026-11-27T10:15:00Z';
  const seed=title=>put('assignedPRs','current',{at,login:'viewer',rows:[
    {id:repo+'#1',repo,number:1,title,url:'https://github.com/'+repo+'/pull/1',updated:at,state:'OPEN',draft:false,
      labels:['needs review'],merge:'clear',ci:'passed'},
  ]});
  seed('Original title');
  put('reviewDayBoard','current',{at,rows:[
    {id:repo+'#4',repo,number:4,title:'Ready after CI',reviewEvents:[{at:'2020-11-28T01:15:00Z',login:'other',bindingApproval:true}],url:'https://github.com/'+repo+'/pull/4',updated:at,state:'OPEN',head:'gate-head',
      merge:'clear',ci:'pending',approved:true,autoMerge:'suggested'},
    {id:repo+'#5',repo,number:5,title:'Auto-merge already enabled',url:'https://github.com/'+repo+'/pull/5',updated:at,state:'OPEN',
      merge:'clear',ci:'pending',approved:true,autoMerge:'enabled'},
  ]});
  const summary={background:'Background',changes:'Changes',validation:'Validation'};
  const approvalId=repo+'#2';
  put('approval',approvalId,{id:approvalId,repo,number:2,head:'fixture-head',title:'Approved fixture',summary:{en:summary,zh:summary},checked:at});
  put('approvalReviewEvidence',approvalId,{head:'fixture-head',version:2,status:'ok',checked:at,attempted:new Date().toISOString(),
    assessments:{'https://github.com/example/project/pull/2#discussion_r123':{status:'addressed',en:'Replaced legacy request',
      zh:'已替换旧请求',path:'app.js',quote:'+ return readConfig();'}},
    reviewers:[{login:'other-reviewer',comments:[],threads:[
      {resolved:false,outdated:true,text:'Please check the new path',url:'https://github.com/example/project/pull/2#discussion_r123'},
      {resolved:true,text:'Please check the old path',url:'https://github.com/example/project/pull/2#discussion_r124'},
    ]}]});
  put('ciOccurrence','fixture-run',{id:'fixture-run',group:'fixture-group',repo,number:1,pr:repo+'#1',head:'fixture-head',
    at:new Date().toISOString(),active:true,kind:'flaky',signature:'econnreset',check:{name:'Required fixture',
      url:'https://github.com/example/project/actions/runs/1/job/2',conclusion:{origin:'transient'}}});
  put('repositoryPolicy',repo,{ciTriage:{goodSecondIssue:'https://github.com/example/project/issues/7'}});
  await writeFile(join(temp,'gh'),`#!${process.execPath}
const fs=require('node:fs'),args=process.argv;
const flag=${JSON.stringify(join(temp,'sub-issue-linked'))};
if(args.includes('repos/example/project/issues/7/sub_issues')) {fs.writeFileSync(flag,'yes');console.log('{}');}
else if(args.includes('repos/example/project/issues/4/parent')) {if(!fs.existsSync(flag)) {console.error('HTTP 404');process.exit(1);}console.log(JSON.stringify({html_url:'https://github.com/example/project/issues/7'}));}
else if(args.includes('repos/example/project/issues/7')) console.log(JSON.stringify({state:'open'}));
else if(args.includes('repos/example/project/issues')) {let text='';process.stdin.on('data',s=>text+=s);process.stdin.on('end',()=>{const number=JSON.parse(text).title.startsWith('[good-second-issue]')?4:3;console.log(JSON.stringify({id:1000+number,number,html_url:'https://github.com/example/project/issues/'+number}));});}
else process.exit(1);
`,{mode:0o700});
  await writeFile(join(temp,'codebuddy'),`#!${process.execPath}
const lines=require('node:readline').createInterface({input:process.stdin});
lines.on('line',line=>{
  const {id,method}=JSON.parse(line);
  const result=method==='initialize'?{protocolVersion:1}:{models:{availableModels:[
    {modelId:'buddy-one',name:'Buddy One',_meta:{effortOptions:[{value:'high'}]}},
    {modelId:'buddy-two',name:'Buddy Two',_meta:{effortOptions:[{value:'low'},{value:'max'}]}},
  ]}};
  console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
});
`,{mode:0o700});
  children.push(spawn(process.execPath,['server.mjs'],{stdio:'ignore',env:{...process.env,
    PATH:temp+':'+process.env.PATH,REVIEWER_CODEX_BIN:join(temp,'gh'),REVIEWER_WORKBUDDY_BIN:join(temp,'codebuddy'),REVIEWER_NO_BACKGROUND:'1'}}));
  const base='http://127.0.0.1:'+port;
  const health=await until(()=>fetch(base+'/health').then(response=>response.ok?response.json():null));
  const chromeArgs=['--headless=new','--remote-debugging-port=0','--user-data-dir='+join(temp,'chrome'),'--no-first-run'];
  if (process.env.REVIEWER_TEST_CHROME_ISOLATED==='1') chromeArgs.push('--no-sandbox','--disable-gpu');
  children.push(spawn(browser,[...chromeArgs,'about:blank'],{stdio:'ignore'}));
  const debugPort=(await until(()=>readFile(join(temp,'chrome','DevToolsActivePort'),'utf8'))).split('\n')[0];
  const targets=await until(()=>fetch('http://127.0.0.1:'+debugPort+'/json/list').then(response=>response.json()));
  socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
  await once(socket,'open');
  let sequence=0;
  const requests=new Map();
  const runtimeErrors=[];
  socket.addEventListener('message',event=>{
    const {id,result,error,method}=JSON.parse(event.data);
    if (method==='Runtime.exceptionThrown') runtimeErrors.push(method);
    const request=requests.get(id);
    if (!request) return;
    requests.delete(id);
    if (error) request.reject(Error(error.message));
    else request.resolve(result);
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++sequence;
    requests.set(id,{resolve,reject});
    socket.send(JSON.stringify({id,method,params}));
  });
  const evaluate=async expression=>{
    const {result,exceptionDetails}=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  await send('Page.enable');
  await send('Emulation.setFocusEmulationEnabled',{enabled:true});
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    const original=window.setInterval;
    window.setInterval=(fn,delay,...args)=>{
      if(delay!==6500) return original(fn,delay,...args);
      window.fixtureRefresh=fn;
      return 0;
    };
  `});
  await send('Emulation.setTimezoneOverride',{timezoneId:'America/Los_Angeles'});
  await send('Page.navigate',{url:base});
  await until(()=>evaluate("document.querySelector('.assigned-table .pr-title')?.textContent"));
  assert.match(await evaluate("document.querySelector('#storage-status').innerText"), /Current storage.*Local SQLite · reviewer\.sqlite/);
  assert.equal(await evaluate("document.querySelector('#service-mode').textContent"),'Reviewer worker mode');
  const versionText=await evaluate("document.querySelector('#app-version').textContent");
  if (health.version) {
    assert.match(versionText,new RegExp('^Commit '+health.version.commit.slice(0,12)+' .*GMT\\+8$'));
    assert.equal(await evaluate("document.querySelector('#app-version').title"),health.version.commit);
  } else assert.equal(versionText,'Deployment version unverified');
  const updateState=await (await fetch(base+'/api/state')).json();
  await evaluate("document.querySelector('[data-tab=updates]').click()");
  await until(()=>evaluate("document.querySelector('h1')?.textContent==='Update log'"));
  assert.equal(await evaluate("document.querySelector('[data-tab=updates]').getAttribute('aria-current')"),'page');
  const {history,repository}=updateState.updateLog;
  assert.equal(await evaluate("document.querySelectorAll('.update-log li').length"),history.length);
  if (history.length) {
    if (history[0].committer) {
      assert.equal(await evaluate("document.querySelector('.update-log [data-committer]').textContent"),history[0].committer);
      assert.match(await evaluate("document.querySelector('.update-log li .description').textContent"),/Committer/);
    }
    assert.equal(history[0].commit,health.version.commit);
    assert.equal(await evaluate("document.querySelector('.update-log li strong').textContent"),history[0].subject);
    assert.match(await evaluate("document.querySelector('.update-log li time').textContent"),/GMT\+8$/);
    if (repository) assert.equal(await evaluate("document.querySelector('.update-log li a').href"),
      'https://github.com/'+repository+'/commit/'+health.version.commit);
  } else assert.match(await evaluate("document.querySelector('#content').textContent"),/No commit history for this deployment/);
  await until(async()=>((await (await fetch(base+'/api/state')).json()).config.preferences.view==='updates'));
  await evaluate(`(() => {
    const original=window.fetch;
    window.beforeReleaseFixture=original;
    window.confirm=()=>true;
    const current='${health.version?.commit || 'a'.repeat(40)}',latest='b'.repeat(40);
    window.fetch=async (url,options)=>{
      if(url==='/api/update-install') {
        window.fixtureSelectedCommit=JSON.parse(options.body).commit;
        return Response.json({}, {status:202});
      }
      const response=await original(url,options);
      if(url!=='/api/state' || !response.ok) return response;
      const state=await response.json();
      const commit=(sha,subject)=>({commit:sha,subject,committedAt:'2026-12-03T00:00:00Z'});
      return Response.json({...state,version:{commit:current,committedAt:'2026-12-03T00:00:00Z'},
        releaseUpdate:{supported:true,configurable:true,config:{enabled:false,delayMinutes:2},notice:{},
          upstream:{rows:[commit(latest,'Upstream fixture'),commit(current,'Running fixture')],status:'done',lastAt:Date.now()}}});
    };
    window.fixtureRefresh();
  })()`);
  await until(()=>evaluate("document.querySelector('.running-release')?.textContent.includes('Running fixture')"));
  assert.match(await evaluate("document.querySelector('.running-release').textContent"),/Running version/i);
  await evaluate("document.querySelector('[data-action=update-deploy]').click()");
  await until(()=>evaluate("window.fixtureSelectedCommit==='b'.repeat(40) && !document.querySelector('[data-action=update-deploy]')?.disabled"));
  await evaluate("(async()=>{window.fetch=window.beforeReleaseFixture;await window.fixtureRefresh();document.querySelector('[data-tab=activity]').click();})()");
  assert.match(await evaluate("document.querySelector('#content').textContent"),/Periodic jobs/);
  await evaluate("document.querySelector('[data-tab=assigned]').click()");
  await until(()=>evaluate("document.querySelector('.assigned-table .pr-title')?.textContent"));
  const title=()=>evaluate("document.querySelector('.assigned-table .pr-title').textContent");
  assert.match(await evaluate("document.querySelector('.assigned-table tbody tr').cells[6].textContent"),/18:15/);
  await evaluate("document.querySelector('#queue-search').focus()");
  seed('Updated title');
  await evaluate('fixtureRefresh()');
  assert.match(await title(),/Original title/);
  await evaluate("document.querySelector('#queue-search').blur()");
  await evaluate('fixtureRefresh()');
  assert.match(await title(),/Updated title/);
  const query=async value=>evaluate(`(() => {
    const input=document.querySelector('#queue-search');
    input.value=${JSON.stringify(value)};
    input.dispatchEvent(new Event('input',{bubbles:true}));
    return document.querySelector('.assigned-table tbody tr').hidden;
  })()`);
  assert.equal(await query('is:open assignee:@me ci:passed label:"needs review" -is:draft'),false);
  assert.equal(await query('is:open ci:failed'),true);
  assert.equal(await evaluate('document.querySelector("[data-search-empty]").hidden'),false);
  assert.equal(await query(''),false);
  await evaluate("document.querySelector('#queue-search').blur(); document.querySelector('#queue-search').focus()");
  assert.equal(await evaluate("document.querySelector('#queue-search').getAttribute('aria-expanded')"),'true');
  await query('ci:pa');
  await evaluate(`(() => {
    const input=document.querySelector('#queue-search');
    for (const key of ['ArrowDown','Enter']) input.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key}));
  })()`);
  assert.equal(await evaluate("document.querySelector('#queue-search').value"),'ci:passed ');
  await query('is:open label:nee');
  await evaluate("document.querySelector('#pr-filter-options [role=option]').click()");
  assert.equal(await evaluate("document.querySelector('#queue-search').value"),'is:open label:"needs review" ');
  assert.equal(await evaluate("document.querySelector('.assigned-table tbody tr').hidden"),false);
  await evaluate("document.querySelector('#queue-search').dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,key:'Escape'}))");
  assert.equal(await evaluate("document.querySelector('#pr-filter-options').hidden"),true);
  await query('');
  await evaluate("document.querySelector('#queue-search').blur()");
  await evaluate(`window.originalFetch=fetch; window.fetch=(url,...args)=>url==='/api/state'
    ? Promise.reject(Error('Fixture disconnected')) : originalFetch(url,...args)`);
  await evaluate('fixtureRefresh()');
  assert.equal(await evaluate("document.querySelector('#connection-status').hidden"),false);
  await evaluate('window.fetch=originalFetch; fixtureRefresh()');
  assert.equal(await evaluate("document.querySelector('#connection-status').hidden"),true);
  const savedApproval=get('approval',approvalId);
  const briefStatus={state:'open',head:'current-head',ready:true,autoMerge:false,requiredCI:{ci:'passed'},ciRollup:'SUCCESS',checkedAt:at};
  put('approval',approvalId,{...savedApproval,prStatus:briefStatus});
  put('own',approvalId,{id:approvalId,repo,number:2,head:'current-head',phase:'watching',remoteUpdated:new Date().toISOString()});
  const otherBriefs=[
    {number:61,title:'Merged fixture',prStatus:{...briefStatus,state:'merged',mergedAt:'2026-12-17T05:53:03Z'}},
    {number:62,title:'Pending auto-merge fixture',prStatus:{...briefStatus,ready:false,autoMerge:true,requiredCI:{ci:'pending'},ciRollup:'PENDING'}},
    {number:63,title:'Blocked fixture',prStatus:{...briefStatus,ready:false,requiredCI:{ci:'failed',ciFailures:['Buildkite fixture']},ciRollup:'FAILURE'}},
    {number:64,title:'Legacy status fixture'},
    {number:65,title:'Closed fixture',prStatus:{...briefStatus,state:'closed'}},
  ];
  for (const entry of otherBriefs) {
    const id=repo+'#'+entry.number;
    put('approval',id,{...savedApproval,...entry,id});
  }
  await evaluate("document.querySelector('[data-tab=approvals]').click(); fixtureRefresh()");
  const approvalRow=number=>evaluate(`document.querySelector('[data-approval-row="${repo}#${number}"]')?.innerText`);
  await until(async()=>(await approvalRow(2))?.includes('Needs manual merge'));
  assert.match(await approvalRow(2),/My PR · Reviewed by others[\s\S]*Needs manual merge[\s\S]*Auto-merge off[\s\S]*Overall CI passed/);
  assert.match(await approvalRow(61),/Merged fixture[\s\S]*Merged at · 12\/17/);
  assert.match(await approvalRow(62),/Auto-merge enabled[\s\S]*Required checks pending/);
  assert.match(await approvalRow(63),/Required checks failed[\s\S]*Buildkite fixture[\s\S]*Overall CI failed/);
  assert.match(await approvalRow(64),/Awaiting confirmation[\s\S]*Auto-merge unknown/);
  assert.match(await approvalRow(65),/Closed fixture[\s\S]*Closed at · —/);
  const hideMerged='[data-action=approval-hide-merged]';
  await evaluate(`document.querySelector('${hideMerged}').click()`);
  assert.equal(await evaluate(`document.querySelector('${hideMerged}').getAttribute('aria-pressed')`),'true');
  assert.equal(await approvalRow(61),undefined);
  assert.match(await approvalRow(65),/Closed fixture/);
  assert.match(await approvalRow(64),/Legacy status fixture/);
  assert.match(await evaluate("document.querySelector('[data-action=approval-filter][data-id=all]').textContent"),/· 5/);
  await evaluate("document.querySelector('[data-action=approval-filter][data-id=mine]').click()");
  assert.equal(await evaluate("document.querySelectorAll('[data-approval-row]').length"),1);
  await evaluate("document.querySelector('[data-action=approval-filter][data-id=needsMe]').click()");
  assert.equal(await evaluate("document.querySelectorAll('[data-approval-row]').length"),1);
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await evaluate("document.querySelector('[data-action=language]').click()");
  await until(async()=>(await approvalRow(2))?.includes('需要人工合并'));
  assert.match(await evaluate(`document.querySelector('${hideMerged}').textContent`),/忽略已合并的 PR/);
  await evaluate("document.querySelector('[data-action=language]').click()");
  await until(async()=>(await approvalRow(2))?.includes('Needs manual merge'));
  await send('Emulation.clearDeviceMetricsOverride');
  await evaluate("document.querySelector('[data-action=approval-filter][data-id=all]').click()");
  assert.equal(await approvalRow(61),undefined);
  await evaluate(`document.querySelector('${hideMerged}').click()`);
  assert.match(await approvalRow(61),/Merged fixture/);
  await evaluate(`document.querySelector('[data-approval-row="${approvalId}"] [data-action=approval-detail]').click()`);
  const evidence=()=>evaluate("document.querySelector('[data-approval-review]').textContent");
  assert.match(await evidence(),/@other-reviewer/);
  assert.match(await evidence(),/1 open · 1 resolved/);
  assert.match(await evidence(),/Outdated/);
  assert.match(await evidence(),/Addressed in the diff/);
  assert.ok(await evaluate("Boolean(document.querySelector('[data-approval-review] a[href$=discussion_r123]'))"));
  del('own',approvalId);
  put('approval',approvalId,savedApproval);
  for (const entry of otherBriefs) del('approval',repo+'#'+entry.number);
  await evaluate("document.querySelector('#detail').close(); document.querySelector('[data-tab=failedCI]').click()");
  await evaluate("document.querySelector('[data-action=ci-incident-filter][data-id=flaky]').click()");
  await evaluate("document.querySelector('.ci-incident summary').click()");
  assert.match(await evaluate("document.querySelector('.ci-incident').textContent"),/Likely flaky/);
  assert.ok(await evaluate("document.querySelector('.ci-incident [disabled]').textContent.includes('Submit fix PR')"));
  await evaluate("document.querySelector('[data-action=ci-incident-issue]').click()");
  await until(()=>evaluate("Boolean(document.querySelector('.ci-incident a[href$=\"/issues/3\"]'))"));
  await evaluate("document.querySelector('[data-action=ci-incident-good-second]').click()");
  await until(()=>evaluate("Boolean(document.querySelector('.ci-incident a[href$=\"/issues/4\"]'))"));
  await until(()=>evaluate("!document.querySelector('[data-action=ci-incident-good-second]')"));
  await evaluate("document.querySelector('[data-action=ci-jira-config]').click()");
  await evaluate(`(() => {
    const form=document.querySelector('[data-form=ci-jira-settings]');
    form.elements.url.value='https://example.atlassian.net';
    form.elements.project.value='ENG';
    form.requestSubmit(form.querySelector('button'));
  })()`);
  await until(()=>evaluate("Boolean(document.querySelector('[data-action=ci-incident-jira]'))"));
  await evaluate("document.querySelector('[data-action=ci-incident-jira]').click()");
  const jira=await until(()=>fetch(base+'/api/ci-jira-outbox').then(r=>r.json()));
  assert.equal(jira.project,'ENG');
  assert.equal(jira.issueType,'Bug');
  await evaluate("document.querySelector('[data-tab=reviewDay]').click()");
  const boardRows=()=>evaluate("Array.from(document.querySelectorAll('tr[data-pr-search]:not([hidden])'), row=>row.textContent)");
  assert.ok((await boardRows()).some(text=>text.includes('Auto-merge suggested')));
  assert.ok((await boardRows()).some(text=>text.includes('Auto-merge enabled')));
  await evaluate("document.querySelector('[data-action=review-day-group][data-id=autoMerge]').click()");
  assert.equal((await boardRows()).length,1);
  assert.match((await boardRows())[0],/Ready after CI/);
  await until(()=>fetch(base+'/api/state').then(r=>r.json()).then(s=>s.config.preferences.reviewDayGroup==='autoMerge'));
  const gatesId=repo+'#4';
  const manual={id:gatesId,repo,number:4,title:'Ready after CI',head:'gate-head',githubState:'open',
    checked:at,intake:{kind:'manual'},triggers:[{kind:'manual',id:'manual-review',head:'gate-head'}]};
  put('pr',gatesId,{...manual,phase:'ready'});
  put('draft',gatesId,{id:gatesId,head:manual.head,trigger:'manual-review',state:'draft',approve:true,at});
  await evaluate("fixtureRefresh()");
  const readyRow=await until(()=>boardRows().then(rows=>rows.find(row=>row.includes('View draft'))));
  assert.match(readyRow,/Draft ready/);
  assert.doesNotMatch(readyRow,/Queued for review|Pending review/);
  put('pr',gatesId,{...manual,phase:'approved'});
  put('draft',gatesId,{id:gatesId,head:manual.head,trigger:'manual-review',state:'approved',approve:true,at});
  await evaluate("fixtureRefresh()");
  const approvedRow=await until(()=>boardRows().then(rows=>rows.find(row=>row.includes('You approved'))));
  assert.doesNotMatch(approvedRow,/Queue for review|Pending review|View draft/);
  del('draft',gatesId);
  put('pr',gatesId,{id:gatesId,repo,number:4,title:'Ready after CI',head:'gate-head',githubState:'open',phase:'quiet',
    checked:new Date().toISOString(),remoteUpdated:new Date().toISOString(),intake:{kind:'manual'},triggers:[{kind:'manual',id:'gate-trigger'}],
    lmcachePolicy:{head:'gate-head',base:'gate-base',design:true,benchmark:true},
    lmcacheBenchmark:{head:'gate-head',base:'gate-base',status:'queued'}});
  await evaluate("fixtureRefresh()");
  const gateRow=await until(()=>boardRows().then(rows=>rows.find(row=>row.includes('Waiting for design confirmation'))));
  assert.match(gateRow,/core maintainer must confirm the public interface design for this commit/);
  assert.match(gateRow,/Waiting for end-to-end validation.*baseline and PR runs, plus the launch script.*tmbench runner is not configured/s);
  assert.doesNotMatch(gateRow,/Pending review/);
  del('pr',gatesId);
  await evaluate("fixtureRefresh()");
  await evaluate("document.querySelector('[data-action=review-day-group][data-id=all]').click()");
  await evaluate(`(() => {
    const field=document.querySelector('#queue-search');
    field.value='is:auto-merge-enabled';
    field.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  assert.equal((await boardRows()).length,1);
  assert.match((await boardRows())[0],/Auto-merge already enabled/);
  await evaluate("document.querySelector('[data-action=clear-search]').click()");
  const windowForm='[data-form=review-day-window]';
  const syncDisabled=()=>evaluate("document.querySelector('[data-action=review-day-sync]').disabled");
  const dateValues=()=>evaluate(`Array.from(document.querySelectorAll('${windowForm} fieldset :is(input,select)'), field=>field.value)`);
  assert.deepEqual(await dateValues(),['','','','','','']);
  assert.equal(await syncDisabled(),true);
  assert.equal(await evaluate(`document.querySelector('${windowForm} [name=startDate]').type`),'date');
  assert.equal(await evaluate(`document.querySelector('${windowForm} [name=startHour]').options[24].value`),'23');
  assert.equal(await evaluate(`document.querySelector('${windowForm} [name=endMinute]').options[60].value`),'59');
  await evaluate(`(() => {
    const form=document.querySelector('[data-form=review-day-window]');
    form.elements.timezone.value='America/Los_Angeles';
    form.elements.startDate.value='2020-11-27';
    form.elements.startHour.value='16';
    form.elements.startMinute.value='07';
    form.elements.endDate.value='2020-11-28';
    form.elements.endHour.value='00';
    form.elements.endMinute.value='53';
    form.elements.wiki.value='https://example.atlassian.net/wiki/spaces/EX/pages/123';
    form.elements.destination.value='https://example.atlassian.net/wiki/spaces/EX/pages/456';
    form.elements.repo.value='example/project';
    form.elements.displayName.value='Reviewer test';
    form.elements.autoReport.checked=true;
    form.requestSubmit(form.querySelector('button'));
  })()`);
  const window=await until(()=>fetch(base+'/api/state').then(r=>r.json()).then(s=>s.reviewDay.window.id && s.reviewDay.window));
  assert.equal(window.windowStart,'2020-11-28T00:07:00.000Z');
  assert.equal(window.windowEnd,'2020-11-28T08:53:00.000Z');
  assert.equal(window.autoReport,true);
  const expectedDates=JSON.stringify(['2020-11-27','16','07','2020-11-28','00','53']);
  await until(async()=>JSON.stringify(await dateValues())===expectedDates);
  assert.equal(await syncDisabled(),true);
  await send('Page.reload');
  await until(async()=>JSON.stringify(await dateValues())===expectedDates);
  assert.equal(await syncDisabled(),true);
  await until(()=>evaluate('!!document.querySelector("[data-trend-key=approved]:enabled")'));
  await evaluate(`(()=>{
    const canvas=document.querySelector('[data-review-day-series=approved]').closest('section').querySelector('canvas');
    const rect=canvas.getBoundingClientRect();
    canvas.dispatchEvent(new MouseEvent('click',{clientX:rect.left+517*rect.width/540,clientY:rect.top+13*rect.height/170}));
  })()`);
  assert.equal(await evaluate("document.querySelectorAll('.review-day-table tbody tr').length"),1);
  assert.match(await evaluate("document.querySelector('.review-day-table').innerText"),/Ready after CI/);
  await evaluate("document.querySelector('[data-action=clear-trend]').click()");
  assert.equal(await evaluate("document.querySelectorAll('.review-day-table tbody tr').length"),2);
  await evaluate("document.querySelector('[data-trend-key=approved]').click()");
  assert.equal(await evaluate("document.querySelectorAll('.review-day-table tbody tr').length"),1);
  await evaluate("document.querySelector('[data-action=clear-trend]').click()");
  const ownDate=new Date().toISOString();
  const own={repo,headRef:'feature',remoteUpdated:ownDate,phase:'needs',ciScopeKnown:true,canPush:true,conflict:true,feedback:[]};
  put('config','settings',{...config.defaults,authorEnabled:true,authorMode:'auto'});
  put('own',repo+'#6',{...own,id:repo+'#6',number:6,title:'Still queued',conflict:false,behind:true,checks:[]});
  put('own',repo+'#7',{...own,id:repo+'#7',number:7,title:'Needs CI access',ciScopeKnown:false});
  put('own',repo+'#8',{...own,id:repo+'#8',number:8,title:'Git transfer interrupted',phase:'error',
    error:'Command failed: git -c core.hooksPath=/dev/null fetch --no-tags https://github.com/example/project.git refs/heads/dev'});
  const terminal={...own,phase:'closed',checksPending:true,behind:true,error:'Expired maintenance error'};
  put('own',repo+'#9',{...terminal,id:repo+'#9',number:9,title:'Merged example',merged:true});
  put('own',repo+'#10',{...terminal,id:repo+'#10',number:10,title:'Closed example',merged:false});
  await evaluate('fixtureRefresh()');
  await evaluate("document.querySelector('[data-tab=author]').click()");
  const authorRows=()=>evaluate("Array.from(document.querySelectorAll('tr[data-pr-search]'), row=>row.textContent)");
  assert.ok((await authorRows()).some(row=>row.includes('Still queued') && row.includes('Queued for maintenance')));
  assert.ok((await authorRows()).some(row=>row.includes('Needs CI access') && row.includes('Needs your attention')));
  assert.ok((await authorRows()).some(row=>row.includes('Git transfer interrupted') && row.includes('Waiting to retry Git fetch')));
  for (const [number,status] of [[6,'Queued for maintenance'],[7,'Needs your attention'],[8,'Waiting to retry Git fetch']]) {
    await evaluate(`document.querySelector('[data-action=own-detail][data-id="example/project#${number}"]').click()`);
    assert.equal(await evaluate("document.querySelector('#detail .drawer-title .chip').textContent"),status);
    await evaluate("document.querySelector('#detail').close()");
  }
  await evaluate(`(() => {
    const field=document.querySelector('#own-filter');
    field.value='needs';
    field.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  assert.equal((await authorRows()).length,1);
  assert.match((await authorRows())[0],/Could not verify required CI checks/);
  await evaluate(`(() => {
    const field=document.querySelector('#own-filter');
    field.value='history';
    field.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  const terminalRows=await authorRows();
  assert.ok(terminalRows.some(row=>/Merged example[\s\S]*Merged/.test(row)));
  assert.ok(terminalRows.some(row=>/Closed example[\s\S]*Closed/.test(row)));
  assert.ok(terminalRows.every(row=>!/Waiting for CI|Conflicts|Behind base/.test(row)));
  await evaluate(`document.querySelector('[data-action=own-detail][data-id="example/project#9"]').click()`);
  assert.equal(await evaluate("document.querySelector('#detail .drawer-title .chip').textContent"),'Merged');
  assert.doesNotMatch(await evaluate("document.querySelector('#detail').textContent"),/Expired maintenance error|Review now|Pause maintenance/);
  await evaluate("document.querySelector('#detail').close()");
  await evaluate(`(() => {
    const field=document.querySelector('#own-filter');
    field.value='needs';
    field.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  const humanUrl='https://github.com/example/project/pull/1#issuecomment-1';
  put('humanComment',humanUrl,{id:humanUrl,url:humanUrl,at});
  await evaluate('fixtureRefresh()');
  await evaluate("document.querySelector('[data-tab=profile]').click()");
  await until(()=>evaluate("Boolean(document.querySelector('[data-form=human-comment-confirm]'))"));
  assert.match(await evaluate("document.querySelector('[data-form=human-comment-confirm]').textContent"),/I wrote this/);
  await until(()=>evaluate("Boolean(document.querySelector('[data-action=human-comment-remove]'))"));
  assert.ok(await evaluate("Boolean(document.querySelector('a[href$=issuecomment-1]'))"));
  await evaluate("document.querySelector('[data-action=human-comment-remove]').click()");
  await until(()=>evaluate("!document.querySelector('[data-action=human-comment-remove]')"));
  assert.match(await evaluate("document.querySelector('#content').textContent"),/No confirmed comments yet/);
  put('config','settings',{...settings(),dailyLimit:1});
  const queuePR=(number,title,offset,urgent=false)=>{
    const id=repo+'#'+number;
    const at=new Date(Date.now()+offset).toISOString();
    const signal={kind:'manual',id:'trigger-'+number};
    put('pr',id,{id,repo,number,title,author:'contributor',phase:'queued',remoteUpdated:at,updated:at,
      intake:signal,triggers:[signal],urgentReview:urgent});
    return id;
  };
  const retryId=queuePR(20,'Delayed review',0);
  const readyId=queuePR(21,'Ready review',-2000);
  const deferredId=queuePR(22,'Quota wait',-4000);
  const priorityId=queuePR(23,'Priority review',-6000,true);
  put('pr',readyId,{...get('pr',readyId),changedLines:0});
  put('pr',priorityId,{...get('pr',priorityId),changedLines:1234});
  const retryAt=Date.now()+600000;
  put('retry',retryId,{count:1,after:retryAt});
  const readQueue=()=>fetch(base+'/api/state').then(r=>r.json());
  const queue=await readQueue();
  assert.deepEqual(queue.automaticQueue,[priorityId,readyId]);
  assert.deepEqual(queue.deferredQueue,[deferredId]);
  assert.deepEqual(queue.retryingQueue,[{id:retryId,after:retryAt}]);
  await evaluate("fixtureRefresh()");
  await evaluate("document.querySelector('[data-tab=queue]').click()");
  await evaluate("document.querySelector('[data-action=show-automatic]').click()");
  const queueTitles=()=>evaluate("Array.from(document.querySelectorAll('tbody tr .pr-title'), title=>title.textContent)");
  assert.deepEqual(await queueTitles(),['Priority review','Ready review']);
  const queueSizes=()=>evaluate("Array.from(document.querySelectorAll('tbody .pr-changed-lines'), size=>size.textContent)");
  assert.deepEqual(await queueSizes(),['Changed lines 1,234','Changed lines 0']);
  await evaluate("document.querySelector('[data-action=show-retrying]').click()");
  assert.equal((await boardRows()).length,1);
  assert.deepEqual(await queueSizes(),['Changed lines —']);
  assert.match((await boardRows())[0],/Delayed review.*Waiting to retry.*Earliest retry/s);
  await until(()=>readQueue().then(state=>state.config.preferences.filter==='retrying'));
  put('retry',retryId,{count:1,after:Date.now()-1});
  const afterRetry=await readQueue();
  assert.deepEqual(afterRetry.automaticQueue,[priorityId,retryId]);
  assert.deepEqual(afterRetry.deferredQueue,[readyId,deferredId]);
  assert.deepEqual(afterRetry.retryingQueue,[]);
  saveIdentity({github:['trusted-sender'],slack:['T1234:U1234']});
  put('config','settings',{...settings(),allowedActors:['trusted-sender']});
  for (const [number,title,direct] of [[24,'Slack DM request',true],[25,'Slack channel request',false]]) {
    const id=queuePR(number,title,-8000);
    const signal={id:'slack-'+number,kind:'slack',explicit:true,slackId:'T1234:U1234',
      slackSource:{direct,workspaceName:'Fixture workspace',channelName:direct?'':'community'},
      label:direct?'Slack 私聊':'Slack @你'};
    put('pr',id,{...get('pr',id),changedLines:1000,intake:signal,triggers:[signal]});
  }
  await evaluate('fixtureRefresh()');
  await evaluate("document.querySelector('[data-action=show-quota-free]').click()");
  const slackRows=await boardRows();
  assert.ok(slackRows.some(row=>/Slack DM request.*Slack direct message.*Fixture workspace.*VIP priority/s.test(row)));
  assert.ok(slackRows.some(row=>/Slack channel request.*Slack @mention.*Fixture workspace.*#community.*VIP priority/s.test(row)));
  assert.ok(slackRows.every(row=>!row.includes('Outside automatic review scope')));
  const sortByTitle=()=>evaluate("document.querySelector('[data-action=table-sort][data-id=pr]').click()");
  const sortDirection=()=>evaluate("document.querySelector('th[aria-sort]')?.getAttribute('aria-sort')");
  await sortByTitle();
  assert.equal(await sortDirection(),'ascending');
  assert.ok((await queueTitles()).indexOf('Slack channel request')<(await queueTitles()).indexOf('Slack DM request'));
  await sortByTitle();
  assert.equal(await sortDirection(),'descending');
  assert.ok((await queueTitles()).indexOf('Slack channel request')>(await queueTitles()).indexOf('Slack DM request'));
  await until(()=>readQueue().then(state=>state.config.preferences.tableSorts?.queue?.reverse===true));
  await evaluate("document.querySelector('[data-tab=author]').click()");
  await sortByTitle();
  assert.equal(await sortDirection(),'ascending');
  await evaluate("document.querySelector('[data-tab=approvals]').click()");
  await sortByTitle();
  assert.equal(await sortDirection(),'ascending');
  await until(()=>readQueue().then(state=>state.config.preferences.tableSorts?.approvals?.key==='pr'));
  put('reviewHistory',readyId,{id:readyId,repo,number:21,title:'Ready review',reviewedAt:at,result:'sent',sentAt:at,
    reviewSession:{id:'review-session-fixture',codexThreadId:'00000000-0000-4000-8000-000000000042',incomplete:true,sources:[{path:'src/worker.js',revision:'head',status:'read'}]}});
  await evaluate("fixtureRefresh()");
  await evaluate("document.querySelector('nav [data-action=show-reviewed]').click()");
  assert.ok((await queueSizes()).includes('Changed lines 0'));
  const sessionDetails=await evaluate("Array.from(document.querySelectorAll('tbody details')).find(item=>item.querySelector('summary')?.textContent==='Review session')?.textContent");
  assert.match(sessionDetails,/review-session-fixture/);
  assert.match(sessionDetails,/src\/worker\.js/);
  assert.equal(await evaluate("document.querySelector('tbody details a[href^=\"codex://threads/\"]')?.getAttribute('href')"),
    'codex://threads/00000000-0000-4000-8000-000000000042');
  await sortByTitle();
  assert.equal(await sortDirection(),'ascending');
  await evaluate("document.querySelector('[data-action=table-sort-reset][data-id=reviewed]').click()");
  assert.equal(await sortDirection(),undefined);
  await until(()=>readQueue().then(state=>state.config.preferences.filter==='reviewed' && !state.config.preferences.tableSorts?.reviewed));
  await evaluate(`(() => {
    const nativeFetch=window.fetch;
    const url='https://github.com/example/project/pull/21#issuecomment-42';
    window.fetch=async (endpoint,options)=>{
      if (endpoint==='/api/reviewer-comments') return Response.json({comments:[{url,body:'Original published feedback.',hash:'first'}]});
      if (endpoint==='/api/reviewer-comment-edit') {
        window.editedComment=JSON.parse(options.body);
        return Response.json({comment:{url,body:window.editedComment.replacement,hash:'second'},updated:true});
      }
      return nativeFetch(endpoint,options);
    };
    document.querySelector('[data-review-id] .pr-title').click();
  })()`);
  await until(()=>evaluate("document.querySelector('[data-pr-reviewer-comments] blockquote')?.textContent"));
  assert.equal(await evaluate("document.querySelector('[data-pr-reviewer-comments] blockquote').textContent"),'Original published feedback.');
  await evaluate(`(() => {
    const form=document.querySelector('[data-pr-reviewer-comments] form');
    form.closest('details').open=true;
    form.elements.replacement.value='Corrected published feedback.';
    form.elements.note.value='Give the exact case.';
    form.requestSubmit(form.querySelector('[value=github]'));
  })()`);
  await until(()=>evaluate("document.querySelector('[data-pr-reviewer-comments] blockquote').textContent==='Corrected published feedback.'"));
  assert.deepEqual(await evaluate('window.editedComment'),{url:'https://github.com/example/project/pull/21#issuecomment-42',
    hash:'first',note:'Give the exact case.',replacement:'Corrected published feedback.'});
  await evaluate("document.querySelector('#detail').close()");
  await evaluate("document.querySelector('[data-action=reviewer-comments][data-id=\"\"]').click()");
  assert.equal(await evaluate("document.querySelector('[data-form=reviewer-comments] label').textContent"),'PR number or GitHub comment link');
  await evaluate(`(() => {
    document.querySelector('#detail').close();
    document.querySelector('[data-tab=author]').click();
    const nativeFetch=window.fetch;
    const url='https://github.com/example/project/pull/7#discussion_r42';
    window.fetch=async (endpoint,options)=>{
      if (endpoint==='/api/reviewer-comments') {
        window.ownCommentQuery=JSON.parse(options.body);
        return Response.json({comments:[{url,body:'Original author reply.',hash:'own-first'}]});
      }
      return nativeFetch(endpoint,options);
    };
    document.querySelector('[data-action="own-detail"][data-id$="#7"].pr-title').click();
  })()`);
  await until(()=>evaluate("document.querySelector('[data-pr-reviewer-comments] blockquote')?.textContent==='Original author reply.'"));
  assert.deepEqual(await evaluate('window.ownCommentQuery'),{query:repo+'#7',scope:'author'});
  await evaluate(`(() => {
    const form=document.querySelector('[data-pr-reviewer-comments] form');
    form.closest('details').open=true;
    form.elements.replacement.value='Corrected author reply.';
    form.elements.note.value='Name the changed behavior.';
    form.requestSubmit(form.querySelector('[value=github]'));
  })()`);
  await until(()=>evaluate("document.querySelector('[data-pr-reviewer-comments] blockquote').textContent==='Corrected author reply.'"));
  assert.equal(await evaluate('window.editedComment.scope'),'author');
  assert.equal(await evaluate('window.editedComment.note'),'Name the changed behavior.');
  const manualId=queuePR(26,'Ordinary Slack DM',-10000);
  const ordinary={kind:'slack',id:'ordinary',label:'Slack 私聊',explicit:true,slackId:'T1234:U7777',
    slackSource:{direct:true,workspaceName:'Fixture workspace'}};
  put('pr',manualId,{...get('pr',manualId),changedLines:296,intake:ordinary,triggers:[ordinary]});
  const groupId=queuePR(27,'Grouped GitHub request',-11000);
  const group={kind:'mention',id:'group',verified:true,solo:false,actor:'ordinary-sender'};
  put('pr',groupId,{...get('pr',groupId),changedLines:296,intake:group,triggers:[group]});
  const followupId=queuePR(28,'Automatic follow-up waiting for author',-12000);
  const direct={...group,id:'direct',solo:true};
  put('pr',followupId,{...get('pr',followupId),phase:'author',changedLines:10,intake:direct,triggers:[direct]});
  put('approval',manualId,{id:manualId,repo,number:26,title:'Ordinary Slack DM',checked:at});
  const manualQueue=await readQueue();
  assert.equal(manualQueue.pullRequests.find(pr=>pr.id===manualId).phase,'manualReview');
  assert.ok(!manualQueue.automaticQueue.includes(manualId) && !manualQueue.quotaExempt.includes(manualId));
  assert.ok(!manualQueue.automaticQueue.includes(followupId));
  await evaluate("document.querySelector('#detail').close(); fixtureRefresh()");
  await evaluate("document.querySelector('[data-tab=queue]').click(); document.querySelector('[data-filter=manualReview]').click()");
  assert.ok((await boardRows()).some(row=>/Ordinary Slack DM.*Needs manual review.*Slack direct message.*Fixture workspace/s.test(row)));
  assert.ok((await queueSizes()).includes('Changed lines 296'));
  assert.ok((await boardRows()).some(row=>/Grouped GitHub request.*mentioned several people.*Review is optional/s.test(row)));
  await evaluate("document.querySelector('[data-filter=automaticFollowup]').click()");
  const followupRows=await boardRows();
  assert.ok(followupRows.some(row=>row.includes('Automatic follow-up waiting for author')));
  assert.ok(followupRows.every(row=>!row.includes('Grouped GitHub request') && !row.includes('Ordinary Slack DM')));
  await until(()=>readQueue().then(state=>state.config.preferences.filter==='automaticFollowup'));
  const handledId=queuePR(29,'Handled author reply',-13000);
  const handledReply={kind:'followup',id:handledId+':followup:99',label:'作者回复',actor:'contributor',at,replyTo:98};
  const handledPR=get('pr',handledId);
  put('pr',handledId,{...handledPR,phase:'quiet',url:'https://github.com/'+repo+'/pull/29',triggers:[...handledPR.triggers,handledReply]});
  put('draft',handledId,{id:handledId,trigger:handledReply.id,state:'quiet',at,comments:[],summary:''});
  const foreignId=queuePR(30,'Another reviewer owns the discussion',-14000);
  const foreignPR=get('pr',foreignId);
  put('pr',foreignId,{...foreignPR,phase:'approved',otherReview:{at,reviewer:'teammate'}});
  await evaluate("fixtureRefresh()");
  assert.ok((await queueTitles()).includes('Handled author reply'));
  assert.ok(!(await queueTitles()).includes('Another reviewer owns the discussion'));
  assert.doesNotMatch((await boardRows()).find(row=>row.includes('Handled author reply')),/priority/);
  assert.match((await boardRows()).find(row=>row.includes('Handled author reply')),/No review action needed/);
  assert.doesNotMatch((await boardRows()).find(row=>row.includes('Handled author reply')),/Author reply · Handled/);
  await evaluate(`document.querySelector('[data-action=detail][data-id="${handledId}"]').click()`);
  assert.match(await evaluate("document.querySelector('#detail').textContent"),/Author reply · Handled/);
  assert.ok(await evaluate("Boolean(document.querySelector('#detail a[href$=discussion_r99]'))"));
  await evaluate("document.querySelector('#detail').close()");
  put('pr',handledId,{...get('pr',handledId),phase:'quiet',
    pendingAuthorReply:{at,url:'https://github.com/'+repo+'/pull/29#discussion_r100'}});
  await evaluate("fixtureRefresh()");
  await until(()=>evaluate("Boolean(document.querySelector('tbody a[href$=discussion_r100]'))"));
  assert.match((await boardRows()).find(row=>row.includes('Handled author reply')),/Waiting for the author to reply/);
  await evaluate("document.querySelector('[data-filter=all]').click()");
  assert.ok((await boardRows()).some(row=>/Another reviewer owns the discussion.*Waiting for the author to mention you again/s.test(row)));
  await until(()=>readQueue().then(state=>state.config.preferences.filter==='all'));
  const renewed={...direct,id:'renewed',actor:'contributor',at:new Date(Date.parse(at)+1000).toISOString()};
  put('pr',foreignId,{...get('pr',foreignId),triggers:[...foreignPR.triggers,renewed]});
  await evaluate("fixtureRefresh()");
  await evaluate("document.querySelector('[data-filter=automaticFollowup]').click()");
  await until(()=>queueTitles().then(titles=>titles.includes('Another reviewer owns the discussion')));
  await evaluate("document.querySelector('[data-tab=approvals]').click()");
  const approvalRows=await evaluate("Array.from(document.querySelectorAll('tbody tr'), row=>row.textContent)");
  assert.ok(approvalRows.some(row=>/Ordinary Slack DM.*Slack direct message.*Fixture workspace/s.test(row)),JSON.stringify(approvalRows));
  await send('Browser.setDownloadBehavior',{behavior:'allow',downloadPath:temp});
  await evaluate(`(() => {
    const previous=window.fetch;
    window.connectionVerifications=0;
    window.fetch=(url,options)=>{
      if (url==='/api/connection-verify-now') window.connectionVerifications++;
      return previous(url,options);
    };
    document.querySelector('[data-tab=settings]').click();
  })()`);
  await until(()=>evaluate("window.connectionVerifications===1"));
  await evaluate("fixtureRefresh()");
  assert.equal(await evaluate("window.connectionVerifications"),1);
  const changeSetting=(name,value)=>evaluate(`(()=>{
    const field=document.querySelector('[name='+${JSON.stringify(name)}+']');
    field.value=${JSON.stringify(value)};
    field.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await changeSetting('reviewRoundLimit',3);
  await until(async()=>settings().reviewRoundLimit===3);
  assert.equal(await evaluate("document.querySelector('[name=secondOpinion]').checked"),true);
  await changeSetting('provider','workbuddy');
  await until(()=>evaluate("Boolean(document.querySelector('[name=reviewModel] option[value=buddy-two]'))"));
  await changeSetting('reviewModel','buddy-two');
  await until(()=>evaluate("Boolean(document.querySelector('[name=reviewEffort] option[value=max]'))"));
  assert.deepEqual(await evaluate("Array.from(document.querySelector('[name=reviewEffort]').options,o=>o.value)"),['','low','max']);
  await changeSetting('reviewEffort','max');
  await until(async()=>settings().reviewModelPreferences?.workbuddy?.effort==='max');
  await changeSetting('reviewModel','buddy-one');
  await until(()=>evaluate("Boolean(document.querySelector('[name=reviewEffort] option[value=high]'))"));
  assert.deepEqual(settings().reviewModelPreferences.workbuddy,{model:'buddy-one',effort:''});
  await changeSetting('provider','codex');
  await until(()=>evaluate("Boolean(document.querySelector('[name=codexModel]'))"));
  await until(()=>evaluate("document.querySelector('.storage-target')?.textContent==='Local SQLite · reviewer.sqlite'"));
  await evaluate("document.querySelector('[data-action=connection][data-id=\"Claude Code\"]').click()");
  assert.match(await evaluate("document.querySelector('#detail').textContent"),/claude auth login/);
  assert.match(await evaluate("document.querySelector('#detail').textContent"),/ask an AI tool/);
  assert.equal(await evaluate("/[\\p{Script=Han}]/u.test(document.querySelector('#detail').innerText)"),false);
  await evaluate("document.querySelector('#detail').close()");
  const pushLimitInput='document.querySelector("[name=authorAutoPushLimit]")';
  assert.equal(await evaluate(pushLimitInput+'.value'),'10');
  assert.match(await evaluate(pushLimitInput+'.closest("label").textContent'),/Automatic push limit per PR/);
  await evaluate(`(() => { const input=${pushLimitInput}; input.value='12'; input.dispatchEvent(new Event('change',{bubbles:true})); })()`);
  await until(async()=>settings().authorAutoPushLimit===12);
  await evaluate("document.querySelector('[data-action=config-backup-open]').click()");
  await until(()=>evaluate("document.querySelector('[data-form=config-backup-save] [type=submit]')?.textContent==='Back up selected configuration'"));
  await evaluate("document.querySelector('[data-action=config-select][data-id=none]').click()");
  assert.equal(await evaluate("document.querySelector('[data-form=config-backup-save] [type=submit]').disabled"),true);
  await evaluate("document.querySelector('#detail [data-action=close]').click()");
  await evaluate("document.querySelector('[data-action=config-export]').click()");
  await until(()=>evaluate("document.querySelector('[data-form=config-download]')?.isConnected"));
  await evaluate("document.querySelector('[data-action=config-select][data-id=none]').click()");
  assert.equal(await evaluate("document.querySelector('[data-form=config-download] [type=submit]').disabled"),true);
  await evaluate(`for (const selector of ['[value=authorAutoPushLimit]','[value=dailyLimit]','[value=codexModel]','[name=project]'])
    document.querySelector('[data-form=config-download] '+selector).click();
    document.querySelector('[data-form=config-download] [type=submit]').click()`);
  const transferPath=join(temp,'reviewer-settings.json');
  const shared=await until(()=>readFile(transferPath,'utf8').then(JSON.parse));
  assert.equal(shared.format,'reviewer-settings');
  assert.deepEqual(Object.keys(shared.settings).sort(),['authorAutoPushLimit','codexModel','dailyLimit','reasoningEffort']);
  assert.equal(shared.settings.authorAutoPushLimit,12);
  assert.deepEqual(shared.projects.map(project=>project.repo),[repo]);
  assert.equal(Object.hasOwn(shared.settings,'mode'),false);
  assert.equal(Object.hasOwn(shared,'identities'),false);
  shared.settings.dailyLimit=17;
  shared.settings.codexModel='unavailable-model';
  shared.settings.authorAutoPushLimit=20;
  shared.projects[0].days=23;
  shared.rules=[{category:'Style',text:'Use a short question.'},{category:'Style',text:'Skip this rule.'}];
  shared.projects.push({repo:'example/shared',days:12,review:true,author:false,
    policy:{reviewSizeExcludePattern:'^devices/'}});
  await writeFile(transferPath,JSON.stringify(shared));
  await evaluate("document.querySelector('[data-action=config-picker]').click()");
  const {root:documentNode}=await send('DOM.getDocument');
  const {nodeId}=await send('DOM.querySelector',{nodeId:documentNode.nodeId,selector:'input[name=preset]'});
  await send('DOM.setFileInputFiles',{nodeId,files:[transferPath]});
  await evaluate("document.querySelector('[data-form=config-preview]').requestSubmit()");
  await until(()=>evaluate("document.querySelector('[data-form=config-import] [type=submit]')?.textContent==='Confirm import'"));
  assert.match(await evaluate("document.querySelector('#detail').textContent"),/selected model will be restored/);
  assert.notEqual(settings().dailyLimit,17);
  const originalProjectDays=settings().projects[repo.toLowerCase()]?.days;
  await evaluate(`for (const selector of ['[value=authorAutoPushLimit]','[value=codexModel]','[name=project][value="0"]','[name=rule][value="1"]'])
    document.querySelector('[data-form=config-import] '+selector).click()`);
  assert.equal(await evaluate("document.querySelector('[data-config-model-warning]').hidden"),true);
  await evaluate("document.querySelector('[data-form=config-import] [type=submit]').click()");
  await until(()=>evaluate("document.querySelector('input[name=dailyLimit]')?.value==='17'"));
  assert.equal(settings().projects['example/shared'].days,12);
  assert.equal(settings().projects[repo.toLowerCase()]?.days,originalProjectDays);
  assert.equal(settings().authorAutoPushLimit,12);
  assert.ok(list('profile').some(rule=>rule.text==='Use a short question.'));
  assert.ok(!list('profile').some(rule=>rule.text==='Skip this rule.'));
  assert.equal(get('repositoryPolicy','example/shared').reviewSizeExcludePattern,'^devices/');
  assert.equal(settings().mode,config.defaults.mode);
  assert.equal(settings().scan,config.defaults.scan);
  assert.equal(settings().codexModel,config.defaults.codexModel);
  const statusId=queuePR(6362,'Approved with required CI failure',0);
  put('pr',statusId,{...get('pr',statusId),phase:'approved',approved:true,head:'current-head',ciStatusHead:'current-head',
    requiredCI:{ci:'failed',ciFailures:['buildkite/k3-multiprocess-test']},autoMergeEnabled:true});
  put('reviewHistory',statusId,{id:statusId,repo,number:6362,title:'Approved with required CI failure',reviewedAt:at,result:'approved'});
  await evaluate("fixtureRefresh(); document.querySelector('[data-tab=queue]').click()");
  await evaluate("document.querySelector('[data-filter=all]').click(); const search=document.querySelector('#queue-search'); search.value=''; search.dispatchEvent(new Event('input',{bubbles:true}))");
  const statusRow=()=>evaluate("Array.from(document.querySelectorAll('tbody tr')).find(row=>row.textContent.includes('Approved with required CI failure'))?.textContent");
  await until(()=>statusRow().then(text=>text?.includes('Required CI failed')));
  assert.match(await statusRow(),/Approved[\s\S]*Required CI failed[\s\S]*Auto-merge enabled[\s\S]*buildkite\/k3-multiprocess-test/);
  await evaluate(`document.querySelector('[data-action=detail][data-id="${statusId}"]').click()`);
  assert.match(await evaluate("document.querySelector('#detail').textContent"),/Required CI failed[\s\S]*Auto-merge enabled/);
  await evaluate("document.querySelector('#detail').close(); document.querySelector('nav [data-action=show-reviewed]').click()");
  await until(async()=>settings().preferences.filter==='reviewed');
  await until(()=>statusRow().then(text=>text?.includes('Required CI failed')));
  assert.match(await statusRow(),/Auto-merge enabled/);
  put('pr',statusId,{...get('pr',statusId),requiredCI:{ci:'passed',ciFailures:[]},autoMergeEnabled:false,
    mergeConflict:true,mergeStatusHead:'current-head'});
  await evaluate('fixtureRefresh()');
  await until(()=>statusRow().then(text=>text?.includes('Required CI passed')));
  assert.doesNotMatch(await statusRow(),/Required CI failed|Auto-merge enabled/);
  assert.match(await statusRow(),/Approved[\s\S]*Conflicts[\s\S]*Required CI passed/);
  await evaluate("document.querySelector('[data-tab=queue]').click(); document.querySelector('[data-filter=all]').click()");
  assert.match(await statusRow(),/Waiting for the author to resolve merge conflicts/);
  await until(async()=>settings().preferences.filter==='all');
  put('pr',statusId,{...get('pr',statusId),head:'new-head'});
  await evaluate('fixtureRefresh()');
  await until(()=>statusRow().then(text=>text?.includes('Required CI unknown')));
  assert.doesNotMatch(await statusRow(),/Conflicts/);
  assert.doesNotMatch(await statusRow(),/Required CI passed/);
  const conflictId=queuePR(7095,'Slack request with conflicts',0);
  const slackRequest={kind:'slack',explicit:true,solo:false,id:'conflict-slack',label:'Slack mention'};
  const conflictFixture={...get('pr',conflictId),intake:slackRequest,triggers:[slackRequest],
    head:'conflicting-head',mergeStatusHead:'conflicting-head',mergeConflict:true};
  put('pr',conflictId,conflictFixture);
  const conflictRow=()=>evaluate(`document.querySelector('[data-action=detail][data-id="${conflictId}"]')?.closest('tr').textContent`);
  await evaluate("fixtureRefresh(); document.querySelector('[data-filter=author]').click()");
  await until(()=>conflictRow().then(text=>text?.includes('Waiting for the author to resolve merge conflicts')));
  assert.doesNotMatch(await conflictRow(),/Needs manual review/);
  await evaluate("document.querySelector('[data-filter=review]').click()");
  assert.equal(await conflictRow(),undefined);
  await evaluate("document.querySelector('[data-filter=manualReview]').click()");
  assert.equal(await conflictRow(),undefined);
  await until(async()=>settings().preferences.filter==='manualReview');
  put('pr',conflictId,{...conflictFixture,head:'updated-head'});
  await evaluate('fixtureRefresh()');
  await until(()=>conflictRow().then(text=>text?.includes('Needs manual review')));
  assert.doesNotMatch(await conflictRow(),/resolve merge conflicts/);
  del('pr',conflictId);
  await evaluate("document.querySelector('[data-filter=all]').click()");
  await evaluate(`(() => {
    const original=window.fetch;
    window.fetch=async (url,options)=>{
      if(url==='/api/deployment-profile-select') {
        window.selectedDeployment=JSON.parse(options.body);
        return new Response(JSON.stringify({status:'preparing'}),{status:202});
      }
      if(url==='/api/instance-cleanup') {
        window.cleanedInstances=JSON.parse(options.body).ids;
        window.fixtureCleaned=true;
        return new Response(JSON.stringify({deleted:1}));
      }
      const response=await original(url,options);
      if (url!=='/api/state' || !response.ok) return response;
      const state=await response.json();
      const deployments={available:true,currentId:'fixture-admin',machineCount:2,onlineMachineCount:1,onlineInstanceCount:1,
        instances:[
          {id:'fixture-admin',machine:'Admin Mac',mode:'admin',platform:'darwin',pid:123,port:4317,online:true,
            lastHeartbeat:'2026-11-30T16:32:10Z',startedAt:'2026-11-30T16:30:00Z',version:{commit:'1234567890ab'}},
          {id:'fixture-worker',machine:'Worker Mac',mode:'reviewer',platform:'darwin',pid:456,port:4317,online:false,
            lastHeartbeat:'2026-11-30T16:30:05Z',startedAt:'2026-11-30T16:00:00Z',version:null},
        ]};
      if(window.fixtureCleaned) deployments.instances=deployments.instances.filter(row=>row.online);
      const deploymentProfile={supported:true,current:'admin',mongoConfigured:true,
        notice:window.selectedDeployment?{status:'draining',selection:window.selectedDeployment.selection}:{}};
      return new Response(JSON.stringify({...state,mode:'admin',workerOnline:false,trackingPaused:true,deployments,deploymentProfile}));
    };
    window.fixtureRefresh();
  })()`);
  await until(()=>evaluate("document.querySelector('#service-mode').textContent==='Administrator mode'"));
  assert.match(await evaluate("document.querySelector('#admin-banner').textContent"),/Worker offline/);
  await evaluate("document.querySelector('[data-tab=settings]').click()");
  assert.match(await evaluate("document.querySelector('#content').innerText"),/These app connections belong to the worker/);
  assert.equal(await evaluate("document.querySelectorAll('[data-action=connection-install]').length"),0);
  await evaluate("document.querySelector('[data-action=connection][data-id=Slack]').click()");
  assert.equal(await evaluate("document.querySelectorAll('#detail input[type=password]').length"),0);
  await evaluate("document.querySelector('#detail').close()");

  assert.equal(await evaluate("document.querySelector('#tracking-toggle').getAttribute('aria-pressed')"),'true');
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.top [data-action=sync]')).display"),'none');
  await evaluate("document.querySelector('[data-tab=deployments]').click()");
  await until(()=>evaluate("document.querySelector('.instance-table')"));
  assert.equal(await evaluate("document.querySelector('#deployment-count').textContent"),'1');
  assert.equal(await evaluate("document.querySelector('[data-action=deployment-profile-select][data-id=admin]').disabled"),true);
  await evaluate("document.querySelector('[data-action=deployment-profile-select][data-id=local]').click()");
  await until(()=>evaluate("document.querySelector('.deployment-profile-controls [role=status]')?.textContent.includes('Waiting for running work')"));
  assert.deepEqual(await evaluate('window.selectedDeployment'),{selection:'local'});
  assert.equal(await evaluate("document.querySelector('[data-action=deployment-profile-select][data-id=worker]').disabled"),true);
  assert.match(await evaluate("document.querySelector('[data-instance-id=fixture-admin]').innerText"),/Admin Mac.*Current instance[\s\S]*Administrator[\s\S]*Online/);
  assert.match(await evaluate("document.querySelector('[data-instance-id=fixture-worker]').innerText"),/Worker Mac[\s\S]*Worker[\s\S]*Offline/);
  assert.match(await evaluate("document.querySelector('[data-instance-id=fixture-admin] time').textContent"),/00:32:10.*GMT\+8/);
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.instance-table tbody tr')).display"),'grid');
  assert.equal(await evaluate("document.querySelector('[data-instance-id=fixture-admin] .instance-label').innerText"),'Last heartbeat');
  assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"),true);
  await evaluate("document.querySelector('[data-tab=queue]').click()");
  await until(()=>evaluate("document.querySelector('.queue-table tbody tr')"));
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.queue-table tbody tr')).display"),'grid');
  assert.equal(await evaluate("document.querySelector('#tracking-toggle').getBoundingClientRect().height>=44"),true);
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await evaluate("document.querySelector('[data-tab=deployments]').click()");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.instance-columns')).gridTemplateColumns.split(' ').length"),1);
  assert.equal(await evaluate("document.querySelectorAll('[data-instance-group=online] tbody tr').length"),1);
  assert.equal(await evaluate("document.querySelector('[data-instance-group=offline]').getBoundingClientRect().top>=document.querySelector('[data-instance-group=online]').getBoundingClientRect().bottom"),true);
  assert.equal(await evaluate("document.querySelectorAll('[data-instance-group=offline] tbody tr').length"),1);
  assert.equal(await evaluate("document.querySelectorAll('[data-instance-group=online] input[type=checkbox]').length"),0);
  assert.equal(await evaluate("document.querySelector('[data-action=instances-cleanup]').disabled"),true);
  await evaluate("document.querySelector('[data-instance-select=fixture-worker]').click()");
  assert.equal(await evaluate("document.querySelector('[data-action=instances-cleanup]').disabled"),false);
  await evaluate('fixtureRefresh()');
  await until(()=>evaluate("document.querySelector('[data-instance-select=fixture-worker]')?.checked"));
  await evaluate("document.querySelector('[data-action=instances-select-none]').click()");
  assert.equal(await evaluate("document.querySelector('[data-action=instances-cleanup]').disabled"),true);
  await evaluate("document.querySelector('[data-action=instances-select-all]').click()");
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.instance-columns')).gridTemplateColumns.split(' ').length"),1);
  await evaluate("document.querySelector('[data-action=instances-cleanup]').click()");
  await until(()=>evaluate("document.querySelectorAll('[data-instance-group=offline] tbody tr').length===0"));
  assert.deepEqual(await evaluate('window.cleanedInstances'),['fixture-worker']);
  assert.equal(await evaluate("document.querySelectorAll('[data-instance-group=online] tbody tr').length"),1);
  await evaluate(`(() => {
    const original=window.fetch;
    window.prContextCalls=[];
    window.fetch=async (endpoint,options)=>{
      if (['/api/pr-details','/api/pr-ci-refresh','/api/pr-ci-watch','/api/pr-ci-repair','/api/own-review'].includes(endpoint)) {
        const input=JSON.parse(options.body);window.prContextCalls.push({endpoint,input});
        if (endpoint!='/api/pr-details') return Response.json({ok:true});
        return Response.json({id:input.id,head:'context-head',watch:['optional'],watchNames:{optional:'Optional test'},next:input.offset?null:50,
          activity:[{id:'event-'+(input.offset || 0),at:'2026-12-02T00:00:00Z',text:input.offset?'Earlier PR activity':'Specific PR activity'}],
          ci:{head:'context-head',at:'2026-12-02T00:00:00Z',checks:[
            {id:'required',name:'Required test',result:'FAILURE',required:true},
            {id:'optional',name:'Optional test',result:'FAILURE',required:false}]} });
      }
      return original(endpoint,options);
    };
  })()`);
  for (const [tab,selector] of [['assigned','[data-action=detail]'],['reviewDay','[data-action=detail]'],
    ['approvals','[data-action=approval-detail]'],['author','[data-action=own-detail]'],['failedCI','[data-action=detail]'],['queue','[data-action=detail]']]) {
    await evaluate(`document.querySelector('#detail').close();document.querySelector('[data-tab=${tab}]').click();`);
    await until(()=>evaluate(`Boolean(document.querySelector('#content ${selector}'))`));
    await evaluate(`document.querySelector('#content ${selector}').click()`);
    try {await until(()=>evaluate("document.querySelector('[data-pr-activity]')?.textContent.includes('Specific PR activity')"));} catch(error) {console.log(tab,await evaluate("({heading:document.querySelector('#breadcrumb').textContent,calls:window.prContextCalls,drawer:document.querySelector('#detail').textContent,content:document.querySelector('#content').textContent.slice(0,300)})"));throw error;}
    assert.equal(await evaluate("document.querySelectorAll('[data-pr-context] input[name=repair]').length"),2);
    assert.equal(await evaluate("document.querySelectorAll('[data-pr-context] input[name=watch]').length"),1);
  }
  await evaluate("document.querySelector('[data-action=pr-activity-more]').click()");
  await until(()=>evaluate("document.querySelector('[data-pr-activity]')?.textContent.includes('Earlier PR activity')"));
  assert.match(await evaluate("document.querySelector('[data-pr-activity]').textContent"),/Specific PR activity/);
  await evaluate("document.querySelector('input[name=repair][value=optional]').click();document.querySelector('[data-action=pr-ci-repair]').click()");
  await until(()=>evaluate("window.prContextCalls.some(call=>call.endpoint==='/api/pr-ci-repair')"));
  assert.deepEqual(await evaluate("window.prContextCalls.find(call=>call.endpoint==='/api/pr-ci-repair').input.checks"),['optional']);
  assert.equal(await evaluate("window.prContextCalls.find(call=>call.endpoint==='/api/pr-ci-repair').input.head"),'context-head');
  await until(()=>evaluate("!document.querySelector('[data-action=pr-ci-watch]').disabled"));
  await evaluate("document.querySelector('[data-action=pr-ci-watch]').click()");
  await until(()=>evaluate("window.prContextCalls.some(call=>call.endpoint==='/api/pr-ci-watch')"));
  assert.deepEqual(await evaluate("window.prContextCalls.find(call=>call.endpoint==='/api/pr-ci-watch').input.checks"),['optional']);
  assert.equal(await evaluate("document.querySelector('#detail').scrollWidth<=document.querySelector('#detail').clientWidth"),true);
  await evaluate("document.querySelector('#detail').close();document.querySelector('[data-tab=author]').click()");
  await until(()=>evaluate("Boolean(document.querySelector('[data-action=own-review]'))"));
  await evaluate("document.querySelector('[data-action=own-review]').click()");
  await until(()=>evaluate("window.prContextCalls.some(call=>call.endpoint==='/api/own-review')"));

  await evaluate(`(() => {
    const original=window.fetch;window.chatCalls=[];window.failChatOnce=true;
    window.chatFixture=Array.from({length:20},(_,i)=>({id:'chat-'+i,at:'2026-12-03T00:00:00Z',status:'done',
      text:i?'Question '+i:'<img src=x onerror="window.chatXSS=1">',reply:i?'Answer '+i:'<script>window.chatXSS=1</script>'}));
    window.fetch=async (endpoint,options)=>{
      if(endpoint==='/api/ai-task-history') return Response.json({messages:window.chatFixture});
      if(endpoint==='/api/ai-task-cancel') {window.chatFixture[0].status='cancelled';return Response.json({ok:true});}
      if(endpoint==='/api/ai-task-send') {
        const input=JSON.parse(options.body);window.chatCalls.push(input);
        if(window.failChatOnce) {window.failChatOnce=false;throw Error('Network lost after send');}
        window.chatFixture=[{...input,at:'2026-12-03T00:01:00Z',status:'pending'},...window.chatFixture].slice(0,20);
        return Response.json({chatId:input.id},{status:202});
      }
      return original(endpoint,options);
    };
    document.querySelector('#detail').close();document.querySelector('[data-tab=codexChat]').click();
  })()`);
  await until(()=>evaluate("document.querySelectorAll('[data-chat-id]').length===20"));
  assert.equal(await evaluate("document.querySelector('h1').textContent"),'AI tasks');
  assert.equal(await evaluate("document.querySelector('[data-chat-id] pre').textContent"),'<img src=x onerror="window.chatXSS=1">');
  assert.equal(await evaluate("document.querySelectorAll('[data-chat-history] img,[data-chat-history] script').length"),0);
  assert.equal(await evaluate("Boolean(window.chatXSS)"),false);
  assert.equal(await evaluate("document.querySelector('[data-form=codex-chat] [name=provider]').value"),'');
  assert.match(await evaluate("document.querySelector('[data-form=codex-chat] [name=provider]').selectedOptions[0].textContent"),/Follow Reviewer settings/);
  const changeTaskOption=(name,value)=>evaluate(`(()=>{
    const field=document.querySelector('[data-form=codex-chat] [name='+${JSON.stringify(name)}+']');
    field.value=${JSON.stringify(value)};
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.dispatchEvent(new Event('change',{bubbles:true}));
  })()`);
  await changeTaskOption('provider','workbuddy');
  await changeTaskOption('model','buddy-two');
  assert.deepEqual(await evaluate("Array.from(document.querySelector('[data-form=codex-chat] [name=effort]').options,o=>o.value)"),['','low','max']);
  await changeTaskOption('effort','max');
  await evaluate(`(() => {
    const form=document.querySelector('[data-form=codex-chat]');
    form.elements.message.value='A multiline message\\n第二行';form.elements.message.dispatchEvent(new Event('input',{bubbles:true}));
    form.elements.context.checked=false;form.elements.context.dispatchEvent(new Event('input',{bubbles:true}));
    form.requestSubmit(form.querySelector('[type=submit]'));
  })()`);
  await until(()=>evaluate("document.querySelector('[data-chat-notice]').textContent.includes('Network lost')"));
  await evaluate("document.querySelector('[data-form=codex-chat]').requestSubmit(document.querySelector('[data-form=codex-chat] [type=submit]'))");
  await until(()=>evaluate("window.chatCalls.length===2 && !document.querySelector('[data-form=codex-chat] [type=submit]').disabled"));
  assert.equal(await evaluate("window.chatCalls[0].id===window.chatCalls[1].id"),true);
  assert.equal(await evaluate("window.chatCalls[1].context"),false);
  assert.equal(await evaluate("window.chatCalls[1].mode"),'task');
  assert.equal(await evaluate("window.chatCalls[1].timeoutMinutes"),60);
  assert.deepEqual(await evaluate("(({provider,model,effort})=>({provider,model,effort}))(window.chatCalls[1])"),
    {provider:'workbuddy',model:'buddy-two',effort:'max'});
  assert.equal(await evaluate("document.querySelector('[data-form=codex-chat] [name=provider]').value"),'');
  assert.equal(await evaluate("document.querySelector('[data-form=codex-chat] textarea').value"),'');
  await until(()=>evaluate("document.querySelector('[data-chat-id] header .chip:last-child').textContent==='Waiting for worker'"));
  await evaluate("window.chatFixture[0].status='running';document.querySelector('[data-action=codex-chat-refresh]').click()");
  await until(()=>evaluate("document.querySelector('[data-chat-id] header .chip:last-child').textContent==='AI is executing'"));
  await evaluate("window.chatFixture[0].status='done';window.chatFixture[0].reply='Returned from worker Codex';document.querySelector('[data-action=codex-chat-refresh]').click()");
  await until(()=>evaluate("document.querySelector('[data-chat-id]').textContent.includes('Returned from worker Codex')"));
  assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"),true);
  await evaluate("window.chatFixture[0].status='running';document.querySelector('[data-action=codex-chat-refresh]').click()");
  await until(()=>evaluate("Boolean(document.querySelector('[data-action=codex-task-cancel]'))"));
  await evaluate("document.querySelector('[data-action=codex-task-cancel]').click()");
  await until(()=>evaluate("document.querySelector('[data-chat-id] header .chip:last-child').textContent==='Cancelled'"));
  await evaluate(`(() => {
    const previous=window.fetch;
    window.fetch=async (url,options)=>{
      const response=await previous(url,options);
      if(url!=='/api/state' || !response.ok) return response;
      return Response.json({...await response.json(),aiTasksSupported:false,taskAgents:[]});
    };
    window.fixtureRefresh();
  })()`);
  await until(()=>evaluate("document.querySelector('[data-form=codex-chat] [type=submit]').disabled"));
  assert.match(await evaluate("document.querySelector('[data-form=codex-chat]').textContent"),/worker version does not support AI tasks/i);



  await evaluate(`(() => {
    const previous=window.fetch;window.storageCalls=[];window.fixtureData=[{id:'row-1',label:'GitHub 请求失败 × 100',bytes:200,at:'2026-12-03T00:00:00Z'}];
    window.confirm=()=>true;
    window.fetch=async (url,options)=>{
      if(url==='/api/storage-summary') return Response.json({usage:{available:true,usedBytes:151000000,budgetBytes:500000000,remainingBytes:349000000,ratio:.302,scope:'cluster'},collections:[{collection:'admin_commands',count:1,maxEntries:230}],records:{buckets:[{bucket:'activity',count:window.fixtureData.length,bytes:200,policy:{maxEntries:150,ttlDays:14}}]}});
      if(url==='/api/storage-list') {window.storageCalls.push({url,input:JSON.parse(options.body)});return Response.json({rows:window.fixtureData,next:null});}
      if(url==='/api/retention-save') {window.savedRetention=JSON.parse(options.body);return Response.json({ok:true});}
      if(url==='/api/storage-delete-records') {window.deletedData=JSON.parse(options.body);window.fixtureData=[];return Response.json({deleted:1});}
      return previous(url,options);
    };
    document.querySelector('[data-action=open-storage]').click();
  })()`);
  await until(()=>evaluate("document.querySelector('[data-storage-rows]')?.textContent.includes('row-1')"));
  await evaluate("document.querySelector('[data-storage-source]').value='records:activity';document.querySelector('[data-storage-source]').dispatchEvent(new Event('change',{bubbles:true}))");
  await until(()=>evaluate("window.storageCalls.at(-1)?.input.collection==='records' && Boolean(document.querySelector('[data-storage-id]'))"));
  assert.equal(await evaluate("document.querySelector('h1').textContent"),'Data management');
  assert.match(await evaluate("document.querySelector('[data-storage-usage]').textContent"),/151.00 MB.*500.00 MB/);
  assert.equal(await evaluate("document.querySelector('[data-form=retention] input[name=maxEntries]').value"),'150');
  await evaluate("document.querySelector('[data-form=retention] input[name=maxEntries]').value='100';document.querySelector('[data-form=retention]').requestSubmit()");
  await until(()=>evaluate("Boolean(window.savedRetention)"));
  assert.deepEqual(await evaluate('window.savedRetention'),{bucket:'activity',maxEntries:100,ttlDays:14});
  await evaluate("document.querySelector('[data-action=storage-select-page]').click()");
  await until(()=>evaluate("document.querySelector('[data-storage-id]')?.checked"));
  await evaluate("document.querySelector('[data-action=storage-delete-selected]').click()");
  await until(()=>evaluate("Boolean(window.deletedData)"));
  assert.deepEqual(await evaluate('window.deletedData.ids'),['row-1']);
  await until(()=>evaluate("document.querySelectorAll('[data-storage-id]').length===0"));
  assert.equal(await evaluate("document.documentElement.scrollWidth<=innerWidth"),true);
  await evaluate(`(() => {
    const previous=window.fetch;
    const commit='b'.repeat(40);
    const notice={commit,status:'scheduled',dueAt:Date.now()+120000};
    window.fetch=async (url,options)=>{
      if (url==='/api/update-cancel') {
        window.cancelledRelease=JSON.parse(options.body).commit;
        notice.status='cancelled';
        return Response.json({ok:true});
      }
      const response=await previous(url,options);
      if (url!=='/api/state' || !response.ok) return response;
      return Response.json({...await response.json(),releaseUpdate:{
        supported:true,configurable:true,config:{enabled:true,delayMinutes:2},notice,
      }});
    };
    window.fixtureRefresh();
  })()`);
  await until(()=>evaluate("document.querySelector('#release-update-dialog').open"));
  assert.match(await evaluate("document.querySelector('[data-update-countdown]').textContent"),/Update starts in .* seconds/);
  await evaluate("document.querySelector('[data-action=update-cancel]').click()");
  await until(()=>evaluate("window.cancelledRelease && !document.querySelector('#release-update-dialog').open"));
  assert.equal(await evaluate("window.cancelledRelease"),'b'.repeat(40));
  await evaluate("document.querySelector('[data-tab=evolution]').click()");
  await until(()=>evaluate("document.querySelector('[data-evolution-panel=plans]:not([hidden])')"));
  assert.equal(await evaluate("document.querySelector('h1').textContent"),'Self-improvement');
  await evaluate(`(() => {
    const previous=window.fetch;
    const id='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    const bilingual={zh:'检查结果',en:'Verified result'};
    const result={zh:'**检查结果**\\n- 发现问题',en:'**Verified result**\\n- Evidence <img src=x onerror=alert(1)>'};
    const plan={id:'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb',at:'2026-12-03T12:00:00Z',
      runId:id,title:{zh:'修复排序',en:'Fix ranking'},category:'bugfix',status:'merged',mainCommit:'a'.repeat(40),
      change:bilingual,verification:bilingual,checkIds:['check-1'],sources:['incident:cccccccccccccccccccccccc']};
    window.fetch=async (url,options)=>{
      if(url==='/api/evolution-feedback') {window.feedbackSubmitted=JSON.parse(options.body).note;return Response.json({id});}
      const response=await previous(url,options);
      if(url!=='/api/state' || !response.ok) return response;
      return Response.json({...await response.json(),
        evolution:[{id,at:new Date().toISOString(),status:'reviewed',title:bilingual,checks:[{id:'check-1',name:bilingual,result,outcome:'finding'}]}],
        troubleshooting:[{id:'cccccccccccccccccccccccc',at:new Date().toISOString(),outcome:'logged',recovery:'unconfirmed',path:'/fixture',error:'UnbrokenLog'.repeat(100)}],
        evolutionWork:{schedule:{enabled:true,paused:false,nextAt:Date.now()+3600000},plans:[plan],
          feedback:window.feedbackSubmitted?[{id,note:window.feedbackSubmitted,at:new Date().toISOString(),plans:[],assessment:{runId:id}}]:[]},
      });
    };
    window.fixtureRefresh();
  })()`);
  await evaluate("document.querySelector('button[data-evolution-view=reports]').click()");
  await until(()=>evaluate("document.querySelector('[data-evolution-panel=reports]:not([hidden])')?.innerText.includes('Verified result')"));
  assert.equal(await evaluate("document.querySelector('[data-evolution-panel=reports]').textContent.includes('UnbrokenLog')"),false);
  assert.equal(await evaluate("document.querySelector('.evolution-checks .evolution-markdown[lang=en] strong').textContent"),'Verified result');
  assert.equal(await evaluate("document.querySelector('.evolution-markdown img')"),null);
  assert.match(await evaluate("document.querySelector('.evolution-checks .evolution-links').innerText"),/Fix ranking.*Bug fix.*Landed on main/s);
  await evaluate("document.querySelector('.evolution-checks .evolution-links a').click()");
  assert.equal(await evaluate("document.querySelector('.evolution-plan time').dateTime"),'2026-12-03T12:00:00.000Z');
  await evaluate("document.querySelector('button[data-evolution-view=troubleshooting]').click()");
  assert.equal(await evaluate("document.querySelector('[data-evolution-panel=troubleshooting]:not([hidden]) h2').textContent"),'Troubleshooting');
  assert.equal(await evaluate("document.querySelector('[data-evolution-panel=troubleshooting]').textContent.includes('Verified result')"),false);
  assert.match(await evaluate("document.querySelector('[data-evolution-panel=troubleshooting]').innerText"),/30 minutes.*result unconfirmed.*Fix ranking/s);
  const troubleshootingRow="document.querySelector('[data-evolution-panel=troubleshooting] .timeline > li')";
  assert.equal(await evaluate(`getComputedStyle(${troubleshootingRow}).gridTemplateColumns.split(' ').length`),1);
  assert.equal(await evaluate(`${troubleshootingRow}.scrollWidth<=${troubleshootingRow}.clientWidth`),true);
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  assert.equal(await evaluate(`getComputedStyle(${troubleshootingRow}).gridTemplateColumns.split(' ').length`),2);
  await evaluate("document.querySelector('[data-action=language]').click()");
  await until(()=>evaluate("document.querySelector('[data-evolution-panel=troubleshooting]:not([hidden]) h2')?.textContent==='故障排查'"));
  await evaluate("document.querySelector('button[data-evolution-view=feedback]').click()");
  await evaluate(`(() => {
    const form=document.querySelector('[data-form=evolution-feedback]');
    form.elements.note.value='Track the next update.';
    form.requestSubmit(form.querySelector('button'));
  })()`);
  await until(()=>evaluate("document.querySelector('[id^=evolution-feedback-]')?.innerText.includes('Track the next update.')"));
  await evaluate("document.querySelector('[data-evolution-panel=feedback] a[data-evolution-view=reports]').click()");
  await until(()=>evaluate("document.querySelector('[data-evolution-panel=reports]:not([hidden])')?.innerText.includes('检查结果')"));
  assert.equal(await evaluate("document.querySelector(':target')?.id"),'evolution-run-aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa');
  await evaluate("document.querySelector('[data-tab=projects]').click()");
  await evaluate(`document.querySelector('[data-action=project-edit][data-id="${repo}"]').click()`);
  const followupForm="document.querySelector('[data-form=project]')";
  assert.equal(await evaluate(`${followupForm}.elements.draft.value`),'readyAfterFix');
  assert.equal(await evaluate(`${followupForm}.elements.reviewRequest.value`),'addressedReviewers');
  await evaluate(`(() => {
    const form=${followupForm};
    form.elements.draft.value='keepDraft';
    form.elements.reviewRequest.value='off';
    form.requestSubmit(form.querySelector('button'));
  })()`);
  await until(()=>fetch(base+'/api/state').then(r=>r.json()).then(s=>s.authorFollowupPolicies[repo]?.draft==='keepDraft' &&
    s.authorFollowupPolicies[repo]?.reviewRequest==='off'));
  await until(()=>evaluate("!document.querySelector('#detail').open"));
  await evaluate(`(async()=>{
    const previous=window.fetch;
    window.fetch=async (url,options)=>{
      const response=await previous(url,options);
      return url==='/api/state' && response.ok?Response.json({...await response.json(),mode:'reviewer'}):response;
    };
    await window.fixtureRefresh();
    document.querySelector('[data-tab=activity]').click();
  })()`);

  const jobRow=`document.querySelector('[data-periodic-job="reviewer:connectionAuth"]')`;
  await until(()=>evaluate(`Boolean(${jobRow})`));
  assert.ok(await evaluate(`(${jobRow}).querySelector(".job-name").title`));
  assert.ok(await evaluate(`Boolean((${jobRow}).querySelector("[data-action=periodic-job-run]"))`));
  assert.ok(await evaluate(`Boolean((${jobRow}).querySelector(".job-traffic"))`));
  await evaluate(`(${jobRow}).querySelector('[data-action=periodic-interval-edit]').click()`);
  const intervalForm="document.querySelector('[data-form=periodic-interval-save]')";
  await evaluate(`(() => {
    const form=${intervalForm};
    form.elements.seconds.value='180';
    form.requestSubmit(form.querySelector('button[value=save]'));
  })()`);
  const connectionJob=()=>fetch(base+'/api/state').then(r=>r.json()).then(state=>
    state.periodicJobs.local.find(row=>row.id==='connectionAuth'));
  await until(async()=>(await connectionJob())?.interval===180000);
  assert.equal(get('config','periodicIntervals')?.reviewer?.connectionAuth,180000);
  await until(()=>evaluate(`document.querySelector('#detail').open===false`));
  await evaluate(`(${jobRow}).querySelector('[data-action=periodic-interval-edit]').click()`);
  await evaluate(`(${intervalForm}).requestSubmit((${intervalForm}).querySelector('button[value=default]'))`);
  await until(async()=>(await connectionJob())?.interval===120000);
  assert.equal(get('config','periodicIntervals')?.reviewer?.connectionAuth,undefined);
  await until(()=>evaluate(`document.querySelector('#detail').open===false`));
  await evaluate(`(() => {
    const previous=window.fetch;
    const minute=Math.floor(Date.now()/60000)*60000;
    window.fetch=(url,options)=>String(url).startsWith('/api/traffic?')
      ? Promise.resolve(Response.json({source:'fixture',status:'live',at:Date.now(),since:minute-60000,historyMinutes:1440,
        totals:{up:1200,down:4200},rates:{up:12,down:42},
        samples:[{at:minute-60000,up:1000,down:2000,ms:60000},{at:minute,up:200,down:2200,ms:2000}]}))
      : previous(url,options);
    document.querySelector('[data-tab=traffic]').click();
  })()`);
  await until(()=>evaluate("document.querySelector('#traffic-content canvas')"));
  assert.match(await evaluate("document.querySelector('#traffic-content').innerText"),/42 B\/(?:s|秒)/);
  await evaluate("document.querySelector('[data-action=traffic-range][data-id=\"1440\"]').click()");
  assert.equal(await evaluate("document.querySelector('[data-action=traffic-range][data-id=\"1440\"]').getAttribute('aria-pressed')"),'true');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await evaluate("document.querySelector('[data-action=language]').click()");
  await until(()=>evaluate("document.querySelector('#traffic-content canvas')?.clientWidth>0"));
  assert.equal(await evaluate("document.querySelector('#traffic-content').scrollWidth<=document.querySelector('#traffic-content').clientWidth"),true);
  await evaluate(`(async()=>{
    window.fetchBeforeSlackWarning=window.fetch;
    window.slackPollFixture=[];
    window.fetch=async (url,options)=>{
      const response=await window.fetchBeforeSlackWarning(url,options);
      if (url!=='/api/state' || !response.ok) return response;
      const data=await response.json();
      data.mode='admin';
      data.workerOnline=true;
      data.trackingPaused=false;
      data.reviewDay.window={...data.reviewDay.window,windowActive:true};
      data.reviewDay.slack={...data.reviewDay.slack,enabled:true,channel:'pr-reviews',since:new Date().toISOString()};
      data.periodicJobs.worker=window.slackPollFixture;
      return Response.json(data);
    };
    await window.fixtureRefresh();
    document.querySelector('[data-tab=reviewDay]').click();
  })()`);
  const slackWarning="document.querySelector('.slack-intake-warning')";
  await until(()=>evaluate(`Boolean(${slackWarning})`));
  assert.match(await evaluate(`(${slackWarning}).innerText`),/pr-reviews/);
  await evaluate("document.querySelector('[data-tab=queue]').click()");
  await until(()=>evaluate(`Boolean(${slackWarning})`));
  await evaluate(`(async()=>{
    window.slackPollFixture=[{id:'syncSlackCodex',interval:900000,status:'done',summary:'slackCodexScanned'}];
    await window.fixtureRefresh();
  })()`);
  await until(()=>evaluate(`!${slackWarning}`));
  await evaluate(`(async()=>{window.fetch=window.fetchBeforeSlackWarning;await window.fixtureRefresh();})()`);
  if (process.env.REVIEWER_WORKSPACE_AUDIT==='1') {
    const pages=await evaluate("Array.from(document.querySelectorAll('nav button[data-tab]'),button=>button.dataset.tab)");
    assert.ok(pages.length>0 && pages.length<30);
    pages.push('reviewed');
    const snapshots=[];
    await send('Runtime.enable');
    for (const [viewport,width,height] of [['desktop',1440,900],['mobile',390,844]]) {
      await send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:viewport==='mobile'});
      for (const locale of ['en','zh']) {
        if (!(await evaluate("document.documentElement.lang")).startsWith(locale))
          await evaluate("document.querySelector('[data-action=language]').click()");
        await until(()=>evaluate("document.documentElement.lang").then(value=>value.startsWith(locale)));
        for (const page of pages) {
          const errorCount=runtimeErrors.length;
          const selector=page==='reviewed'?'nav .reviewed-nav':'nav [data-tab="'+page+'"]';
          await evaluate("document.querySelector("+JSON.stringify(selector)+").click()");
          const snapshot=await evaluate("(() => {" +
            "const content=document.querySelector('#content');" +
            (['reviewDay','failedCI'].includes(page) ? "for(const details of content.querySelectorAll('details')) details.open=true;" : "") +
            "const controls=[...content.querySelectorAll('button,input:not([type=hidden]),select,textarea,a[href]')]" +
            ".filter(control=>control.checkVisibility({visibilityProperty:true,contentVisibilityAuto:true}));" +
            "const name=control=>(control.getAttribute('aria-label')||control.getAttribute('title')||" +
            "control.getAttribute('aria-labelledby')||[...(control.labels||[])].map(label=>label.innerText).join(' ')||" +
            "control.innerText||control.getAttribute('placeholder')||'').trim();" +
            "return {active:document.querySelector('nav [aria-current=page]')?.dataset.tab || (document.querySelector('nav .reviewed-nav[aria-current=page]')?'reviewed':'')," +
            "title:content.querySelector('h1')?.innerText||'',controls:controls.length," +
            "unnamed:controls.filter(control=>!name(control)).length," +
            "unnamedControls:controls.filter(control=>!name(control)).slice(0,20).map(control=>[control.localName,control.id,control.name,control.getAttribute('type'),control.getAttribute('data-action')].filter(Boolean).join(':'))," +
            "labels:controls.map(name).filter(Boolean).slice(0,10).map(label=>label.slice(0,75))," +
            "horizontalOverflow:Math.max(0,content.scrollWidth-content.clientWidth)}})()");
          assert.equal(snapshot.active,page);
          snapshots.push({page,locale,viewport,...snapshot,runtimeErrors:runtimeErrors.length-errorCount});
        }
      }
    }
    console.log('Reviewer workspace audit: '+JSON.stringify(snapshots));
  }
  console.log('PASS: browser filters, PR evidence, review samples, retry queue, Slack request sources, configuration transfer, update log, self-improvement panels, and traffic');
} finally {
  socket?.close();
  for (const child of children) {
    if (child.exitCode!==null || child.signalCode!==null) continue;
    const exited=once(child,'exit');
    child.kill();
    await exited;
  }
  await rm(temp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
