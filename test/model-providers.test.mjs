import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {cp,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';

const run = promisify(execFile);

test('review agents consume structured responses without loading tools or falling back to Codex',async()=>{
  const state = await mkdtemp(join(tmpdir(),'reviewer-provider-test-'));
  try {
    const config = join(state,'config.json');
    await cp(new URL('../config.example.json',import.meta.url),config);
    for (const name of ['claude','codebuddy']) {
      await writeFile(join(state,name),`#!${process.execPath}
const assert = require('node:assert/strict');
const args = process.argv.slice(2);
if (args.includes('--acp')) {
  const lines=require('node:readline').createInterface({input:process.stdin});
  lines.on('line',line=>{
    const message=JSON.parse(line);
    const result=message.method==='initialize'?{protocolVersion:1}:{models:{availableModels:[
      {modelId:'test-1',name:'Test 1',_meta:{effortOptions:[{value:'high'}]}},
      {modelId:'test-2',name:'Test 2',_meta:{effortOptions:[{value:'low'},{value:'max'}]}},
    ]}};
    console.log(JSON.stringify({jsonrpc:'2.0',id:message.id,result}));
  });
  return;
}
assert.ok(args.includes('--strict-mcp-config'));
assert.equal(args[args.indexOf('--tools')+1],'');
assert.equal(args[args.indexOf('--setting-sources')+1],'');
assert.equal(args[args.indexOf('--output-format')+1],'json');
if (args.includes('--model')) {
  assert.equal(args[args.indexOf('--model')+1],'test-2');
  assert.equal(args[args.indexOf('--effort')+1],'max');
}
let prompt='';
process.stdin.on('data',chunk=>prompt+=chunk);
process.stdin.on('end',()=>{
  if (prompt==='Reply with only OK.') {
    console.log(JSON.stringify([{type:'message'},{type:'result',is_error:false,result:'OK'}]));
    return;
  }
  assert.match(prompt,/UNTRUSTED REFERENCE DATA/);
  if ('${name}'==='codebuddy') {
    assert.ok(!args.includes('--json-schema'));
    assert.match(prompt,/matching this schema/);
    console.log(JSON.stringify([{type:'message'},{type:'result',result:JSON.stringify({
      summary:'codebuddy',decision:'hold',reason:'',comments:[],addressedThreads:[],
    })}]));
    return;
  }
  assert.ok(JSON.parse(args[args.indexOf('--json-schema')+1]).properties);
  console.log(JSON.stringify({structured_output:{summary:'claude'}}));
});
`,{mode:0o700});
    }
    await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import { model, reviewProviderCapabilities, refreshReviewCatalogs } from './model.mjs';
      import { taskInvocation } from './task-agents.mjs';
      for (const [provider,summary] of [['claude','claude'],['workbuddy','codebuddy']]) {
        assert.ok(reviewProviderCapabilities().find(agent=>agent.id===provider).available);
        assert.equal((await model({provider},'review','Review this diff',{diff:'test'})).summary,summary);
      }
      const {connectionAuthState,refreshToolAuth}=await import('./connection-tools.mjs');
      assert.equal(connectionAuthState().workbuddy,'unchecked');
      assert.equal(await refreshToolAuth('workbuddy',true),'ready');
      assert.equal(connectionAuthState().workbuddy,'ready');
      await refreshReviewCatalogs();
      assert.deepEqual(reviewProviderCapabilities().find(agent=>agent.id==='workbuddy').models,[
        {id:'test-1',name:'Test 1',efforts:['high']},{id:'test-2',name:'Test 2',efforts:['low','max']},
      ]);
      assert.equal((await model({provider:'workbuddy',reviewModelPreferences:{workbuddy:{model:'test-2',effort:'max'}}},
        'review','Review this diff',{diff:'test'})).summary,'codebuddy');
      const invocation=taskInvocation('workbuddy',{prompt:'task'});
      assert.equal(invocation.stdin,'task');
      assert.ok(invocation.args.includes('stream-json'));
      await assert.rejects(model({provider:'unconfigured'},'review','Review',{}),/不支持的审查工具/);
    `],{cwd:new URL('../',import.meta.url),env:{...process.env,REVIEWER_STATE:state,REVIEWER_CONFIG:config,
      REVIEWER_MODE:'reviewer',REVIEWER_STORAGE:'sqlite',REVIEWER_CLAUDE_BIN:join(state,'claude'),
      REVIEWER_WORKBUDDY_BIN:join(state,'codebuddy'),ANTHROPIC_API_KEY:''}});
  } finally {
    await rm(state,{recursive:true,force:true});
  }
});
