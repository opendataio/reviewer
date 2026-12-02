import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {concludeCI} from '../author-ci-policy.mjs';
const run=promisify(execFile);
test('flaky evidence allows one rerun; ordinary assertions and introduced defects stay held',()=>{
  const log={tail:'AssertionError: expected 5 but got 4\nFAILED tests/test_rpc.py::test_exchange'};
  assert.equal(concludeCI(log,[],[], 'base',null,'head').action,'hold');
  const witness={kind:'same-head',sha:'head',success:true,url:'https://github.com/example/project/actions/runs/10/job/11'};
  assert.equal(concludeCI(log,[witness],[],'base',null,'other-head').action,'hold');
  const flaky=concludeCI(log,[witness],[],'base',null,'head');
  assert.equal(flaky.action,'retry'); assert.equal(flaky.flaky,true);
  assert.equal(concludeCI(log,[witness],[],'base',{reason:'New binding is missing.',path:'extension.cc'},'head').action,'repair');
  assert.equal(concludeCI({tail:'ECONNRESET\nFAILED tests/test_rpc.py::test_exchange'},[],[],'base').action,'retry');
  assert.equal(concludeCI({tail:log.tail+'\nECONNRESET'},[],[],'base').action,'hold');
});
test('tracked PR retry validates head and provider attempts and persists a once-only intent across concurrent calls',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-ci-retry-'));
  const root=new URL('../',import.meta.url);
  try {
    await writeFile(join(state,'config.json'),await readFile(new URL('config.example.json',root)));
    await writeFile(join(state,'provider.json'),JSON.stringify({head:'head',attempt:1}));
    await writeFile(join(state,'gh'),`#!${process.execPath}
const fs=require('node:fs'),args=process.argv.slice(2),p=JSON.parse(fs.readFileSync(${JSON.stringify(join(state,'provider.json'))},'utf8'));
const endpoint=args.find(x=>x.startsWith('repos/'));
if(endpoint==='repos/example/project/pulls/42') console.log(JSON.stringify({state:'open',draft:false,head:{sha:p.head},user:{login:'author'},base:{ref:'main'}}));
else if(endpoint==='repos/example/project/actions/runs/10') console.log(JSON.stringify({status:'completed',head_sha:p.head,run_attempt:p.attempt}));
else if(endpoint==='repos/example/project/actions/jobs/11') console.log(JSON.stringify({run_id:10,conclusion:'failure'}));
else if(endpoint==='repos/example/project/actions/jobs/11/rerun') {fs.appendFileSync(${JSON.stringify(join(state,'writes'))},'rerun\\n');if(p.fail)process.exit(1);}
else process.exit(1);
`,{mode:0o700});
    await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {writeFileSync,existsSync,readFileSync} from 'node:fs';
      import {retryCI} from './author.mjs';
      const provider=x=>writeFileSync(process.env.REVIEWER_STATE+'/provider.json',JSON.stringify(x));
      const pr={id:'example/project#42',repo:'example/project',number:42,head:'head',author:'author',baseRef:'main'};
      const check=()=>({name:'test',url:'https://github.com/example/project/actions/runs/10/job/11',conclusion:{origin:'transient',action:'retry'}});
      const fresh=(p,s)=>p.state==='open'&&!p.draft&&p.head.sha===s.head&&p.base.ref===s.baseRef&&p.user.login===s.author;
      await retryCI(pr,[check()],()=>false,fresh);
      assert.equal(existsSync(process.env.REVIEWER_STATE+'/writes'),false);
      provider({head:'new-head',attempt:1}); await retryCI(pr,[check()],()=>true,fresh);
      assert.equal(existsSync(process.env.REVIEWER_STATE+'/writes'),false);
      provider({head:'head',attempt:2}); await retryCI(pr,[check()],()=>true,fresh);
      assert.equal(existsSync(process.env.REVIEWER_STATE+'/writes'),false);
      provider({head:'head',attempt:1});
      await Promise.all([retryCI(pr,[check()],()=>true,fresh),retryCI(pr,[check()],()=>true,fresh)]);
      await retryCI(pr,[check()],()=>true,fresh);
      assert.equal(readFileSync(process.env.REVIEWER_STATE+'/writes','utf8'),'rerun\\n');
      // A failed response is persisted before transmission and cannot be retried blindly.
      provider({head:'head',attempt:1,fail:true});
      const uncertain=()=>({...check(),name:'other-test'});
      await retryCI(pr,[uncertain()],()=>true,fresh);await retryCI(pr,[uncertain()],()=>true,fresh);
      assert.equal(readFileSync(process.env.REVIEWER_STATE+'/writes','utf8'),'rerun\\nrerun\\n');
    `],{cwd:root,env:{...process.env,REVIEWER_STATE:state,REVIEWER_CONFIG:join(state,'config.json'),
      REVIEWER_MODE:'reviewer',REVIEWER_STORAGE:'sqlite',PATH:state+':'+process.env.PATH},timeout:15000});
  } finally {await rm(state,{recursive:true,force:true});}
});
