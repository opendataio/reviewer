import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const run=promisify(execFile);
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
      import {captureTrouble,checkedEvolution,directEvolutionFix,evolve,evolutionDashboard,evolutionFailure,evolutionMainReceipt,retryEvolutionPlan,reviewEvolutionPlans,troubleshoot,troubleshootingInterval} from './evolution.mjs';
      const filter='public/pr-filter.js';
      const source=readFileSync(filter,'utf8');
      const anchor='      .map(value=>({value:sign+key+';
      const changed=source.replace(anchor,'      .sort((a,b)=>a.localeCompare(b))\\n'+anchor);
      assert.notEqual(changed,source);
      const direct=(plan,body)=>directEvolutionFix(plan,{[filter]:source},{[filter]:body},[{old:'old sort',replacement:'new sort'}]);
      assert.equal(direct({category:'bugfix'},changed),true);
      assert.equal(direct({category:'bugfix',uncertain:true},changed),false);
      assert.equal(direct({category:'bugfix'},source.replace('row.text.includes(value)','row.text.startsWith(value)')),false);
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
      await evolve();
      assert.equal(get('evolutionPlan',plan).status,'merged');
      assert.equal(get('evolutionPlan',plan).mainCommit,sha);
      assert.equal(get('evolutionPlan',failed).status,'retrying');
      assert.ok(get('evolutionPlan',failed).nextRetryAt>Date.now());
    `],{cwd:new URL('..',import.meta.url),env:{...process.env,REVIEWER_STORAGE:'sqlite',REVIEWER_MODE:'reviewer',
      REVIEWER_STATE:directory,PATH:directory+':'+process.env.PATH,REVIEWER_CONFIG:fileURLToPath(new URL('../config.example.json',import.meta.url))}});
  } finally {await rm(directory,{recursive:true,force:true});}
});
