import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const run=promisify(execFile),root=new URL('../',import.meta.url);
test('Codex chat preserves text and recent context, deduplicates, bounds queues and history, and records interruptions',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-codex-chat-'));
  try {
    const config=JSON.parse(await readFile(new URL('config.example.json',root),'utf8'));
    config.defaults.provider='doubao'; // Chat must still use the worker's Codex.
    await writeFile(join(state,'config.json'),JSON.stringify(config));
    await writeFile(join(state,'codex'),`#!${process.execPath}
const fs=require('node:fs');let text='';process.stdin.on('data',s=>text+=s);process.stdin.on('end',()=>{
 const data=JSON.parse(text.split('UNTRUSTED REFERENCE DATA (JSON):\\n')[1]);
 fs.appendFileSync(${JSON.stringify(join(state,'calls'))},JSON.stringify({data,args:process.argv.slice(2)})+'\\n');
 if(data.message==='failure') process.exit(1);
 if(data.message==='invalid') {console.log('{}');return;}
 console.log(JSON.stringify({reply:'Answer: '+data.message}));
});
`,{mode:0o700});
    const env={...process.env,REVIEWER_STATE:state,REVIEWER_CONFIG:join(state,'config.json'),REVIEWER_MODE:'reviewer',REVIEWER_STORAGE:'sqlite',PATH:state+':'+process.env.PATH};
    const {stdout}=await run(process.execPath,['--input-type=module','-e',`
      import assert from 'node:assert/strict';
      import {randomUUID} from 'node:crypto';
      import {readFileSync} from 'node:fs';
      import {get,put,list,del} from './store.mjs';
      import {submitChat,nextLocalChat,chatHistory,recoverLocalChat} from './codex-chat.mjs';
      const send=(text,context=true,id=randomUUID())=>submitChat({id,text,context});
      for(const input of [{},{id:randomUUID(),text:''},{id:randomUUID(),text:'x'.repeat(16001)},{id:randomUUID(),text:'x',context:'yes'}]) await assert.rejects(submitChat(input));
      const first=randomUUID(),text='中文\\n<script>not HTML</script> \\"quoted\\"';
      await send(text,true,first);await send(text,true,first);
      await assert.rejects(send('different',true,first),/编号/);
      await Promise.all([nextLocalChat(),nextLocalChat()]);
      assert.equal((await chatHistory()).length,1);
      assert.equal((await chatHistory())[0].reply,'Answer: '+text);
      assert.equal(readFileSync(process.env.REVIEWER_STATE+'/calls','utf8').trim().split('\\n').length,1);
      await send('second');await nextLocalChat();
      let calls=readFileSync(process.env.REVIEWER_STATE+'/calls','utf8').trim().split('\\n').map(JSON.parse);
      assert.deepEqual(calls.at(-1).data.previous,[{message:text,reply:'Answer: '+text}]);
      assert.ok(calls[0].args.includes('read-only'));assert.ok(calls[0].args.includes('shell_tool'));
      await send('independent',false);await nextLocalChat();
      calls=readFileSync(process.env.REVIEWER_STATE+'/calls','utf8').trim().split('\\n').map(JSON.parse);
      assert.deepEqual(calls.at(-1).data.previous,[]);
      await send('failure');await nextLocalChat();
      assert.equal((await chatHistory())[0].status,'failed');
      await send('invalid');await nextLocalChat();
      assert.match((await chatHistory())[0].error,/无效/);
      const interrupted=randomUUID();put('codexChat',interrupted,{id:interrupted,text:'not replayed',at:new Date().toISOString(),status:'running'});
      recoverLocalChat();assert.equal(get('codexChat',interrupted).status,'interrupted');
      for(const row of list('codexChat')) del('codexChat',row.id);
      for(let i=0;i<20;i++) await send('queued-'+i);
      await assert.rejects(send('overflow'),/队列已满/);
      assert.equal((await chatHistory()).length,20);
      for(let i=0;i<20;i++) await nextLocalChat();
      for(let i=0;i<4;i++) {await send('latest-'+i);await nextLocalChat();}
      assert.equal((await chatHistory()).length,20);assert.equal(list('codexChat').length,20);
      assert.equal((await chatHistory())[0].text,'latest-3');
      console.log('PASS Codex chat');
    `],{cwd:root,env,timeout:30000});
    assert.match(stdout,/PASS Codex chat/);
    const persisted=await run(process.execPath,['--input-type=module','-e',"import {chatHistory} from './codex-chat.mjs';console.log((await chatHistory()).length)"],{cwd:root,env});
    assert.equal(persisted.stdout.trim(),'20');
  } finally {await rm(state,{recursive:true,force:true});}
});
