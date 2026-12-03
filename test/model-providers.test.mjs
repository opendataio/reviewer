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
assert.ok(args.includes('--strict-mcp-config'));
assert.equal(args[args.indexOf('--tools')+1],'');
assert.equal(args[args.indexOf('--setting-sources')+1],'');
assert.equal(args[args.indexOf('--output-format')+1],'json');
assert.ok(JSON.parse(args[args.indexOf('--json-schema')+1]).properties);
let prompt='';
process.stdin.on('data',chunk=>prompt+=chunk);
process.stdin.on('end',()=>{
  assert.match(prompt,/UNTRUSTED REFERENCE DATA/);
  console.log(JSON.stringify({structured_output:{summary:'${name}'}}));
});
`,{mode:0o700});
    }
    await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import { model, reviewProviderCapabilities } from './model.mjs';
      import { taskInvocation } from './task-agents.mjs';
      for (const [provider,summary] of [['claude','claude'],['workbuddy','codebuddy']]) {
        assert.ok(reviewProviderCapabilities().find(agent=>agent.id===provider).available);
        assert.deepEqual(await model({provider},'review','Review this diff',{diff:'test'}),{summary});
      }
      const invocation=taskInvocation('workbuddy',{prompt:'task'});
      assert.equal(invocation.stdin,'task');
      assert.ok(invocation.args.includes('stream-json'));
      await assert.rejects(model({provider:'unconfigured'},'review','Review',{}),/不支持的审查工具/);
    `],{cwd:new URL('../',import.meta.url),env:{...process.env,REVIEWER_STATE:state,REVIEWER_CONFIG:config,
      REVIEWER_MODE:'reviewer',REVIEWER_STORAGE:'sqlite',REVIEWER_CLAUDE_BIN:join(state,'claude'),
      REVIEWER_WORKBUDDY_BIN:join(state,'codebuddy')}});
  } finally {
    await rm(state,{recursive:true,force:true});
  }
});
