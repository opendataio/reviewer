import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile);
test('good second issues use internal issue IDs, verify parent links and reuse created issues after attachment failure',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-good-second-'));
  try {
    await writeFile(join(state,'config.json'),await readFile(new URL('../config.example.json',import.meta.url)));
    await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {get} from './store.mjs';
      import {goodSecondParent,saveGoodSecondParent,createGoodSecondIssue} from './ci-good-second.mjs';
      assert.equal(goodSecondParent('LMCache/LMCache').number,5751);
      saveGoodSecondParent({repo:'example/project',url:'https://github.com/example/project/issues/7'});
      let created=0,linked=false,attempts=0,body;
      const api=async(endpoint,payload)=>{
        if(endpoint==='repos/example/project/issues/7') return {state:'open'};
        if(endpoint==='repos/example/project/issues') {created++;body=payload;return {id:123456,number:99,html_url:'https://github.com/example/project/issues/99'};}
        if(endpoint==='repos/example/project/issues/99/parent') {if(!linked) throw Error('GitHub 404');return {html_url:'https://github.com/example/project/issues/7'};}
        if(endpoint==='repos/example/project/issues/7/sub_issues') {assert.deepEqual(payload,{sub_issue_id:123456});if(++attempts===1) throw Error('GitHub 403');linked=true;return {};}
        throw Error('Unexpected request '+endpoint);
      };
      const group={id:'group',repo:'example/project',canIssue:true,rows:[{private:false}]},ticket={summary:'CI: failed job',lines:['Required check: job','https://github.com/example/project/pull/1']};
      await assert.rejects(createGoodSecondIssue(group,ticket,api),/403/);
      assert.equal(get('ciTriageReceipt','group:good-second').number,99);
      assert.equal((await createGoodSecondIssue(group,ticket,api)).linked,true);
      await createGoodSecondIssue(group,ticket,api);assert.equal(created,1);assert.equal(attempts,2);
      assert.match(body.title,/^\\[good-second-issue\\]/);assert.match(body.body,/Refs https:\\/\\/github.com\\/example\\/project\\/issues\\/7/);
      await assert.rejects(createGoodSecondIssue({...group,id:'private',rows:[{private:true}]},ticket,api),/私有/);
      assert.equal(created,1);
    `],{cwd:new URL('../',import.meta.url),env:{...process.env,REVIEWER_STATE:state,REVIEWER_CONFIG:join(state,'config.json'),REVIEWER_STORAGE:'sqlite',REVIEWER_MODE:'reviewer'},timeout:30000});
  }finally{await rm(state,{recursive:true,force:true});}
});
