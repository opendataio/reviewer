import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
test('configuration round trip preserves automation switches, unknown model names, preferences and paged extra records',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-config-transfer-'));
  try {
    const config=JSON.parse(await readFile(new URL('../config.example.json',import.meta.url),'utf8'));
    await writeFile(join(state,'config.json'),JSON.stringify(config));
    await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {put,get,settings,del} from './store.mjs';
      import {exportConfiguration,importConfiguration} from './config-transfer.mjs';
      const expected={...settings(),repos:['*','example/repo'],mode:'auto',provider:'doubao',authorMode:'auto',maintenance:'repair',reviewMode:'paused',scan:true,learn:true,notify:true,private:true,authorEnabled:true,codexModel:'custom-account-model',reasoningEffort:'high',preferences:{language:'zh',theme:'dark',view:'author'}};
      put('config','settings',expected);
      for(let i=0;i<61;i++) put('prCIPolicy','example/repo#'+i,{checks:['optional test']});
      put('config','retention',{policies:{activity:{maxEntries:100,ttlDays:7}}});
      put('ciJiraConfig','example/repo',{url:'https://example.atlassian.net',project:'CI',issueType:'Task'});
      const followup={draft:'keepDraft',reviewRequest:'off',protectedTitlePattern:'^Work in progress'};
      put('repositoryPolicy','example/repo',{authorFollowup:followup});
      const intervals={reviewer:{poll:45000},admin:{releaseHistory:300000}};
      put('config','periodicIntervals',intervals);
      const file=JSON.parse(JSON.stringify(exportConfiguration()));
      assert.equal(file.sections.filter(row=>row.bucket==='prCIPolicy').length,61);
      put('config','settings',{...settings(),mode:'draft',scan:false,authorMode:'observe',codexModel:'default'});
      assert.deepEqual(file.projects[0].policy.authorFollowup,followup);
      del('config','periodicIntervals');
      del('repositoryPolicy','example/repo');
      del('ciJiraConfig','example/repo');del('config','retention');
      const before=settings();importConfiguration(file);assert.deepEqual(settings(),before);
      importConfiguration(file,true);
      for(const [key,value] of Object.entries(file.settings)) assert.deepEqual(settings()[key],value,key);
      assert.deepEqual(get('config','retention').policies.activity,{maxEntries:100,ttlDays:7});
      assert.deepEqual(get('config','periodicIntervals'),intervals);
      assert.throws(()=>importConfiguration({...file,sections:[{bucket:'config',id:'periodicIntervals',value:{reviewer:{workerHeartbeat:120000}}}]},true));
      assert.deepEqual(get('repositoryPolicy','example/repo').authorFollowup,followup);
      assert.throws(()=>importConfiguration({...file,projects:[{...file.projects[0],policy:{authorFollowup:{draft:'invalid'}}}]},true));
      assert.equal(get('ciJiraConfig','example/repo').project,'CI');
      assert.throws(()=>importConfiguration({...file,sections:[{bucket:'runtime',id:'worker',value:{}}]},true));
      assert.throws(()=>importConfiguration({...file,sections:[{bucket:'identity',id:'bad',value:{}}]},true));
      assert.equal(exportConfiguration().runtime,undefined);
    `],{cwd:new URL('../',import.meta.url),env:{...process.env,REVIEWER_STATE:state,REVIEWER_CONFIG:join(state,'config.json'),REVIEWER_STORAGE:'sqlite',REVIEWER_MODE:'reviewer'},timeout:30000});
  }finally{await rm(state,{recursive:true,force:true});}
});
