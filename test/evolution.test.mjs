import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const run=promisify(execFile);
test('evolution preserves feedback, bilingual sources and plan decisions',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'reviewer-evolution-test-'));
  try {
    await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {record,put} from './store.mjs';
      import {readFileSync} from 'node:fs';
      import {checkedEvolution,directEvolutionFix,evolutionDashboard,reviewEvolutionPlans} from './evolution.mjs';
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
      const raw={title:body,checks:[{name:body,result:body}],plan:[
        {title:body,change:body,verification:body,category:'ui',uncertain:false,sources:[feedback.id,'made-up'],edits:[]},
        {title:body,change:body,verification:body,category:'uncertain',uncertain:false,sources:[],edits:[]},
      ],feedback:[{id:feedback.id,result:body}]};
      const result=checkedEvolution(raw,evidence);
      assert.equal(result.checks[0].result.zh,'改进报告');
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
    `],{cwd:new URL('..',import.meta.url),env:{...process.env,REVIEWER_STORAGE:'sqlite',REVIEWER_MODE:'reviewer',
      REVIEWER_STATE:directory,REVIEWER_CONFIG:fileURLToPath(new URL('../config.example.json',import.meta.url))}});
  } finally {await rm(directory,{recursive:true,force:true});}
});
