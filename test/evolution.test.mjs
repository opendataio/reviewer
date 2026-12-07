import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {designEvidence,hardcodedCopy,localizedActionMigration,workspaceAudit,publishAuditFindings} from '../evolution-audit.mjs';

const run=promisify(execFile);
test('the design audit finds literal copy on recognized render surfaces',async()=>{
  const source=`const navNames = {overview:'Overview',failed:'Failed CI'};
action('Review now','own-review')
toast('无法连接')
element.textContent='A hardcoded status';
action(uiCopy("ui.review-now"),'own-review')
<button><span aria-hidden="true">✓</span> Untranslated heading</button>
<p>{{localized.value}}</p>`;
  assert.deepEqual(hardcodedCopy('public/app.js',source).map(row=>row.text).sort(),
    ['A hardcoded status','Failed CI','Overview','Review now','Untranslated heading','无法连接'].sort());
  const root=fileURLToPath(new URL('..',import.meta.url));
  const audit=await designEvidence(root);
  assert.ok(audit.designs.some(item=>item.path==='docs/design/internationalization.md'));
  assert.equal(audit.localeKeyDifferenceCount,0);
  const deployment=audit.designs.find(item=>item.path==='docs/design/deployment-profiles.md');
  assert.ok(deployment.sources.some(item=>item.path==='deployment-profile.mjs'));
  assert.deepEqual(hardcodedCopy('public/app.js','<input placeholder="PROJECT"><button>PROJECT</button>')
    .map(row=>row.text),['PROJECT']);
  const current="action('Review now','own-review')";
  const translated="action(uiCopy('ui.review-now'),'own-review')";
  assert.equal(await localizedActionMigration(root,current,translated),true);
  assert.equal(await localizedActionMigration(root,current,translated.replace("'own-review'","'other'")),false);
});

test('measured audit findings reuse GitHub issue receipts and preserve provenance',async()=>{
  const requests=[];
  const checks=[
    {auditKey:'page:reviewDay',outcome:'finding',auditEvidence:'14 unnamed controls.',sources:['audit:page:reviewDay']},
    {auditKey:'i18n',outcome:'finding',auditEvidence:'One locale key differs.',sources:['design:internationalization.md']},
    {outcome:'finding',result:{en:'Model-only finding'},sources:[]},
  ];
  const base='a'.repeat(40);
  const args={checks,base,runId:'fixture-run',repository:'opendataio/reviewer',
    request:async(path,payload)=>{
      requests.push([path,payload]);
      if (!payload) return [{number:43,title:'Existing issue',state:'open',body:'<!-- reviewer-audit:i18n -->'}];
      return {number:44,state:'open'};
    }};
  const result=await publishAuditFindings(args);
  assert.equal(requests.length,2);
  assert.match(requests[1][1].body,/<!-- reviewer-audit:page:reviewDay -->/);
  assert.ok(requests[1][1].body.includes(base));
  assert.match(requests[1][1].body,/fixture-run.*\n/);
  assert.ok(requests[1][1].body.includes('test/browser.mjs'));
  assert.deepEqual(result.checks.map(check=>check.sources.at(-1)),['issue:44','issue:43',undefined]);
  assert.equal(result.failed,false);
  assert.deepEqual((await publishAuditFindings({...args,previous:[{checks:result.checks}],
    request:()=>assert.fail('Known issues must not be recreated')})).checks,result.checks);
  const offline=await publishAuditFindings({...args,request:async()=>{throw Error('offline');}});
  assert.equal(offline.failed,true);
  assert.deepEqual(offline.checks,checks);
});

test('workspace audit requires both locales at both viewport sizes',()=>{
  const rows=['en','zh'].flatMap(locale=>['mobile','desktop'].map(viewport=>({
    page:'queue',active:'queue',title:'Review queue',locale,viewport,labels:[],controls:3,unnamed:0,horizontalOverflow:0,runtimeErrors:0,
  })));
  const encoded=rows=>'Reviewer workspace audit: '+JSON.stringify(rows);
  assert.deepEqual(workspaceAudit(encoded(rows)),rows);
  assert.throws(()=>workspaceAudit(encoded(rows.slice(0,3))),/evolutionInvalidReport/);
  assert.throws(()=>workspaceAudit(encoded([...rows.slice(1),rows[1]])),/evolutionInvalidReport/);
});
test('evolution preserves feedback, bilingual sources and plan decisions',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'reviewer-evolution-test-'));
  try {
    const receipt={sha:'b'.repeat(40),commit:{message:'Fix\n\n(cherry picked from commit '+'a'.repeat(40)+')',
      committer:{date:'2026-12-03T12:00:00Z'}}};
    await writeFile(join(directory,'gh'),`#!${process.execPath}
if (process.argv[5]==='repos/opendataio/reviewer/commits?sha=main&per_page=100')
  console.log(JSON.stringify(${JSON.stringify([receipt])}));
else process.exit(1);
`,{mode:0o700});
    await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {get,list,record,put} from './store.mjs';
      import {readFileSync} from 'node:fs';
      import {canMergeAuditedPlan,captureTrouble,checkedEvolution,directEvolutionFix,editsPresent,evolve,evolutionDashboard,evolutionFailure,evolutionMainReceipt,retryEvolutionPlan,reviewEvolutionPlans,troubleshoot,troubleshootingInterval} from './evolution.mjs';
      const candidateHead='f'.repeat(40),candidateBase='a'.repeat(40),candidateBranch='reviewer/evolution-patch-fixture';
      const candidatePlan={autoMerge:true,uncertain:false,validation:'Browser and design evidence',
        head:candidateHead,base:candidateBase,branch:candidateBranch};
      const repositoryRef={full_name:'opendataio/reviewer'};
      const pull={state:'open',draft:false,mergeable:true,review_comments:0,
        head:{ref:candidateBranch,sha:candidateHead,repo:repositoryRef},
        base:{ref:'main',sha:candidateBase,repo:repositoryRef}};
      const githubCheck={headRefOid:candidateHead,mergeStateStatus:'CLEAN',reviewDecision:'',
        comments:[],statusCheckRollup:[{status:'COMPLETED',conclusion:'SUCCESS'}]};
      assert.ok(canMergeAuditedPlan(candidatePlan,pull,githubCheck));
      for(const changed of [{draft:true},{head:{...pull.head,sha:'e'.repeat(40)}},
        {base:{...pull.base,sha:'b'.repeat(40)}},{review_comments:1}])
        assert.ok(!canMergeAuditedPlan(candidatePlan,{...pull,...changed},githubCheck));
      assert.ok(!canMergeAuditedPlan(candidatePlan,pull,{...githubCheck,statusCheckRollup:[{status:'IN_PROGRESS'}]}));
      assert.ok(!canMergeAuditedPlan({...candidatePlan,linkedPull:true},pull,githubCheck));
      const filter='public/pr-filter.js';
      const source=readFileSync(filter,'utf8');
      const anchor='      .map(value=>';
      const changed=source.replace(anchor,'      .sort((a,b)=>a.localeCompare(b))\\n'+anchor);
      assert.notEqual(changed,source);
      const direct=(plan,body)=>directEvolutionFix(plan,{[filter]:source},{[filter]:body},[{old:'old sort',replacement:'new sort'}]);
      assert.equal(direct({category:'bugfix'},changed),true);
      assert.equal(direct({category:'bugfix',uncertain:true},changed),false);
      assert.equal(direct({category:'bugfix'},source.replace('row.text.includes(value)','row.text.startsWith(value)')),false);
      const line=source.split('\\n').find(line=>line.startsWith('const commonlyUsed'));
      const oldLine=line.replace(",'ready-for-review','paused','queued'",'');
      const differentOrder=line.replace("'ready-for-review','paused','queued'","'paused','queued','ready-for-review'");
      const before=source.replace(line,oldLine);
      const edit={path:filter,old:oldLine,replacement:differentOrder};
      assert.equal(directEvolutionFix({category:'usability'},{[filter]:before},{[filter]:source},[edit]),true);
      assert.equal(editsPresent({[filter]:source},[edit]),true);
      assert.equal(editsPresent({[filter]:before},[edit]),false);
      assert.equal(directEvolutionFix({category:'usability'},{[filter]:before},{[filter]:source.replace("'queued'],","'invented'],")},[edit]),false);
      const chart='public/review-day-charts.js',chartFix=readFileSync(chart,'utf8');
      const chartOld=chartFix.replace("      const reviewer=typeof review.login==='string'?review.login.toLowerCase():'';\\n",'')
        .replace("reviewer && reviewer===row.author?.toLowerCase()","review.login.toLowerCase()===row.author?.toLowerCase()")
        .replace("!review.automated && reviewer===mine","!review.automated && review.login.toLowerCase()===mine");
      assert.equal(directEvolutionFix({category:'bugfix'},{[chart]:chartOld},{[chart]:chartFix},[edit]),true);
      assert.equal(directEvolutionFix({category:'bugfix'},{[chart]:chartOld},{[chart]:chartFix.replace("add('approved',at)","add('reviewed',at)")},[edit]),false);
      const validator='validation-report.mjs',report=readFileSync(validator,'utf8');
      assert.equal(directEvolutionFix({category:'bugfix'},{[validator]:report.replaceAll('failures.unshift','failures.push')},{[validator]:report},[edit]),true);

      const feedback=record('evolutionFeedback',{note:'Break the report into paragraphs'});
      const body={zh:'改进报告',en:'Improve reports'};
      const evidence={recentProductFeedback:[feedback],comparisons:[],issues:[],incidents:[]};
      const raw={title:body,checks:[{name:body,result:body,outcome:'finding',sources:[feedback.id,'fake']}],plan:[
        {title:body,change:body,verification:body,category:'ui',uncertain:false,sources:[feedback.id,'made-up'],checkNumbers:[1,1,10],edits:[]},
        {title:body,change:body,verification:body,category:'uncertain',uncertain:false,sources:[],edits:[]},
      ],feedback:[{id:feedback.id,result:body}]};
      const result=checkedEvolution(raw,evidence);
      assert.equal(result.checks[0].result.zh,'改进报告');
      assert.equal(result.checks[0].outcome,'finding');
      assert.deepEqual(result.checks[0].sources,[feedback.id]);
      assert.deepEqual(result.plans[0].checkIds,['check-1']);
      assert.deepEqual(result.plans[0].sources,[feedback.id]);
      assert.equal(result.plans[0].uncertain,false);
      assert.equal(result.plans[1].uncertain,true);
      assert.throws(()=>checkedEvolution({...raw,title:{en:'Incomplete'}},evidence),/evolutionInvalidReport/);
      const plan='aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
      put('evolutionPlan',plan,{...result.plans[0],id:plan,status:'needsDecision'});
      assert.deepEqual(evolutionDashboard().feedback[0].plans.map(item=>item.id),[plan]);
      assert.equal(evolutionDashboard().plans[0].edits,undefined);
      reviewEvolutionPlans({ids:[plan],decision:'approve'});
      assert.equal(evolutionDashboard().plans[0].status,'queued');
      assert.throws(()=>reviewEvolutionPlans({ids:[plan],decision:'reject'}),/evolutionEditStale/);
      put('config','evolution-schedule',{at:'2026-12-03T00:00:00Z'});
      assert.equal(evolutionDashboard().schedule.nextAt,Date.parse('2026-12-04T00:00:00Z'));
      const head='a'.repeat(40), sha='b'.repeat(40);
      const main=[{sha,commit:{message:'Fix\\n\\n(cherry picked from commit '+head+')'}}];
      assert.equal(evolutionMainReceipt({id:plan,head},main).sha,sha);
      assert.equal(evolutionMainReceipt({id:plan,head:'c'.repeat(40)},main),undefined);
      assert.equal(evolutionFailure('fatal: Could not resolve host: github.com'),'network');
      assert.equal(evolutionFailure('file:///tmp/test/browser.mjs:93 Timed out waiting for fixture'),'fixture');
      assert.equal(evolutionFailure('evolutionValidationNodeUnavailable'),'environment');
      const sandboxError="sandbox-exec: execvp() of '/Applications/ChatGPT.app/Contents/Resources/cua_node/bin/node' failed: Operation not permitted";
      assert.equal(evolutionFailure(sandboxError),'environment');
      assert.equal(evolutionFailure('xcrun: error: unable to load libxcrun (file system sandbox blocked open())'),'environment');
      assert.equal(evolutionFailure('git: error: unable to locate xcodebuild'),'environment');
      assert.equal(evolutionFailure('evolutionEditScope'),'validation');
      assert.equal(troubleshootingInterval,30*60000);
      put('evolutionPlan',plan,{...get('evolutionPlan',plan),status:'failed',uncertain:true,approved:false});
      assert.throws(()=>retryEvolutionPlan({id:plan}),/evolutionEditStale/);
      put('evolutionPlan',plan,{...get('evolutionPlan',plan),approved:true,failureKind:'staleEdit',edits:[{}]});
      assert.deepEqual(retryEvolutionPlan({id:plan}).edits,[]);
      assert.equal(get('evolutionPlan',plan).status,'queued');
      captureTrouble('pollAuthor','example/project#42 · GitHub 请求失败');
      captureTrouble('pollAuthor','example/project#99 · GitHub 请求失败');
      assert.equal(list('diagnostic').length,1);
      await troubleshoot(async()=> 'recovered');
      assert.equal(list('troubleshooting')[0].recovery,'verified');
      put('evolutionPlan',plan,{...get('evolutionPlan',plan),status:'closed',head,branch:'reviewer/evolution-'+plan,pull:8});
      const failed='cccccccc-cccc-4ccc-accc-cccccccccccc';
      put('evolutionPlan',failed,{...result.plans[0],id:failed,status:'failed',error:'Could not resolve host'});
      put('config','evolution-schedule',{at:new Date().toISOString()});
      const legacy='dddddddd-dddd-4ddd-addd-dddddddddddd';
      const candidate=[{path:'public/pr-filter.js',old:'old sort',replacement:'new sort'}];
      put('evolutionPlan',legacy,{...result.plans[0],id:legacy,status:'failed',failureKind:'validation',
        error:sandboxError,retryHint:sandboxError,retryAttempts:3,edits:candidate});
      await evolve();
      const recovered=get('evolutionPlan',legacy);
      assert.equal(recovered.status,'retrying');
      assert.equal(recovered.failureKind,'environment');
      assert.equal(recovered.retryAttempts,1);
      assert.equal(recovered.retryHint,null);
      assert.deepEqual(recovered.edits,candidate);
      assert.ok(recovered.nextRetryAt>Date.now());
      await evolve();
      assert.equal(get('evolutionPlan',legacy).nextRetryAt,recovered.nextRetryAt);
      assert.equal(get('evolutionPlan',plan).status,'merged');
      assert.equal(get('evolutionPlan',plan).mainCommit,sha);
      assert.equal(get('evolutionPlan',failed).status,'retrying');
      assert.ok(get('evolutionPlan',failed).nextRetryAt>Date.now());
    `],{cwd:new URL('..',import.meta.url),env:{...process.env,REVIEWER_STORAGE:'sqlite',REVIEWER_MODE:'reviewer',
      REVIEWER_STATE:directory,PATH:directory+':'+process.env.PATH,REVIEWER_CONFIG:fileURLToPath(new URL('../config.example.json',import.meta.url))}});
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('publication checks main and open pull contents before releasing a candidate',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'reviewer-evolution-publication-'));
  try {
    const origin=join(directory,'origin'),work=join(directory,'work'),worker=join(directory,'worker');
    await mkdir(origin);
    const git=async(cwd,...args)=>(await run('git',['-c','user.name=Reviewer Test','-c','user.email=test@example.invalid',
      '-c','commit.gpgsign=false',...args],{cwd})).stdout.trim();
    await git(origin,'init','--bare','--initial-branch=main');
    await git(directory,'clone','file://'+origin,work);
    const old='context above\ncheck before\ncontext below\n';
    const fixed=old.replace('check before','check after');
    await writeFile(join(work,'behavior.txt'),old);
    await git(work,'add','behavior.txt');
    await git(work,'commit','-m','Baseline');
    await git(work,'push','origin','main');
    const base=await git(work,'rev-parse','HEAD');
    await git(directory,'clone','--depth=1','file://'+origin,worker);
    await writeFile(join(worker,'behavior.txt'),fixed);
    const patch=join(worker,'.git','candidate.patch');
    await git(worker,'diff','--binary','--output='+patch,base);

    // A fork PR may contain the same fix alongside an unrelated change.
    await writeFile(join(work,'behavior.txt'),fixed);
    await writeFile(join(work,'unrelated.txt'),'Different change\n');
    await git(work,'add','.');
    await git(work,'commit','-m','Different PR title');
    const head=await git(work,'rev-parse','HEAD');
    await git(work,'push','origin','HEAD:refs/pull/17/head');
    await writeFile(join(directory,'gh'),`#!${process.execPath}
if (process.argv[5]==='repos/opendataio/reviewer/pulls?state=open&base=main&per_page=100')
  console.log(JSON.stringify([[{number:17,head:{sha:${JSON.stringify(head)}}}]]));
else process.exit(1);
`,{mode:0o700});

    const inspect=()=>run(process.execPath,['--input-type=module','-e',
      "import {publicationSnapshot} from './evolution.mjs'; console.log(JSON.stringify(await publicationSnapshot(...process.argv.slice(1))));",
      worker,base,patch],{cwd:new URL('..',import.meta.url),env:{...process.env,REVIEWER_STATE:directory,REVIEWER_MODE:'reviewer',
        REVIEWER_STORAGE:'sqlite',REVIEWER_CONFIG:fileURLToPath(new URL('../config.example.json',import.meta.url)),
        PATH:directory+':'+process.env.PATH}}).then(({stdout})=>JSON.parse(stdout));
    assert.deepEqual(await inspect(),{status:'existingPR',fields:{pull:17,
      url:'https://github.com/opendataio/reviewer/pull/17',linkedPull:true,linkedHead:head}});
    await git(work,'checkout','--detach',base);
    await writeFile(join(work,'main-only.txt'),'Main advanced without the fix\n');
    await git(work,'add','main-only.txt');
    await git(work,'commit','-m','Unrelated main update');
    await git(work,'push','origin','HEAD:main');
    await assert.rejects(inspect,/evolutionMainMoved/);
    await writeFile(join(work,'behavior.txt'),fixed);
    await git(work,'commit','-am','Land the fix separately');
    await git(work,'push','origin','HEAD:main');
    assert.deepEqual(await inspect(),{status:'alreadyOnMain',fields:{checkedMain:await git(work,'rev-parse','HEAD')}});
    assert.equal(await git(worker,'rev-parse','HEAD'),base);
  } finally {await rm(directory,{recursive:true,force:true});}
});
