import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {cp, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const mongod = process.env.REVIEWER_TEST_MONGOD;

async function availablePort() {
  const socket = createServer();
  await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port;
  await new Promise(resolve => socket.close(resolve));
  return port;
}

test('SQLite default and MongoDB persistence, ordering, rollback, and failed writes', {
  skip:!mongod && 'Set REVIEWER_TEST_MONGOD to an installed mongod executable', timeout:180_000,
}, async () => {
  const {MongoClient} = await import('mongodb');
  const temporary = await mkdtemp(join(tmpdir(), 'reviewer-mongo-'));
  const state = join(temporary, 'state');
  const data = join(temporary, 'data');
  const config = join(state, 'config.json');
  await mkdir(state);
  await mkdir(data);
  await cp(join(root, 'config.example.json'), config);
  const port = await availablePort();
  const host = '127.0.0.1:'+port;
  const uri = 'mongodb://'+host+'/?replicaSet=reviewer-test';
  const daemonArgs = [
    '--dbpath', data, '--port', String(port), '--bind_ip', '127.0.0.1',
    '--replSet', 'reviewer-test', '--logpath', join(temporary, 'mongod.log'),
  ];
  let daemon = spawn(mongod, daemonArgs, {stdio:'ignore'});
  let daemonExit = once(daemon, 'exit');
  let client;
  let app;
  let appExit;
  let adminApp;
  let adminExit;

  async function inspect(code, env) {
    const {stdout} = await run(process.execPath, ['--input-type=module', '--eval',
      `import assert from 'node:assert/strict';
       import {get,list,put,del,transaction,storage,storageFailure} from './store.mjs';
       assert.equal(process.env.REVIEWER_MONGODB_URI, undefined);
       ${code}`],
    {cwd:root, env:{...process.env, REVIEWER_STATE:state, REVIEWER_CONFIG:config,
      REVIEWER_MODE:'reviewer', REVIEWER_STORAGE:undefined, REVIEWER_MONGODB_URI:uri, ...env}, timeout:35_000});
    return stdout;
  }
  const atlas = {REVIEWER_STORAGE:'mongodb'};

  try {
    for (let attempt=0; ; attempt++) {
      client = new MongoClient('mongodb://'+host+'/?directConnection=true', {serverSelectionTimeoutMS:700});
      try { await client.db('admin').command({ping:1}); break; }
      catch (error) {
        await client.close();
        if (attempt===29 || daemon.exitCode!==null) throw error;
        await sleep(200);
      }
    }
    await client.db('admin').command({replSetInitiate:{_id:'reviewer-test', members:[{_id:0, host}]}});
    await client.close();
    client = new MongoClient(uri, {serverSelectionTimeoutMS:15_000});
    await client.db('admin').command({ping:1});
    const records = client.db('reviewer').collection('records');
    await inspect("assert.equal(storage,'sqlite'); put('fixture','local',{local:true});");
    const sqlite = await readFile(join(state, 'reviewer.sqlite'));
    assert.equal(await records.countDocuments(), 0);
    await inspect(`
      assert.equal(storage,'mongodb');
      assert.equal(get('fixture','local'),null);
      transaction(() => {
        put('fixture','first',{n:1});
        put('fixture','second',{n:2});
        put('fixture','first',{n:3});
        assert.deepEqual(list('fixture'),[{n:2},{n:3}]);
      });
      assert.throws(() => transaction(() => {
        del('fixture','first');
        put('fixture','rolled-back',{n:0});
        throw Error('rollback');
      }), /rollback/);
      assert.equal(get('fixture','rolled-back'),null);
      assert.equal(get('fixture','first').n,3);
    `, atlas);
    // Values equal to old file defaults must remain explicit shared MongoDB settings.
    await inspect("const {settings}=await import('./store.mjs');put('config','settings',{...settings(),mode:'draft',dailyLimit:10});",atlas);
    const originalConfig=await readFile(config,'utf8');
    const differentDefaults=JSON.parse(originalConfig);differentDefaults.defaults.mode='auto';differentDefaults.defaults.dailyLimit=77;
    await writeFile(config,JSON.stringify(differentDefaults));
    await inspect("const {settings}=await import('./store.mjs');assert.equal(settings().mode,'draft');assert.equal(settings().dailyLimit,10);",atlas);
    await writeFile(config,originalConfig);
    const indexes = await records.indexes();
    assert.ok(indexes.some(index => index.name==='bucket_1_id_1' && index.unique));
    assert.ok(indexes.some(index => index.name==='bucket_1_sequence_-1'));
    assert.equal(await records.countDocuments({bucket:'fixture'}), 2);
    await inspect(`
      assert.deepEqual(list('fixture'),[{n:2},{n:3}]);
      del('fixture','first');
      assert.equal(get('fixture','first'),null);
    `, atlas);
    assert.equal(await records.countDocuments({bucket:'fixture',id:'first'}), 0);
    assert.deepEqual(await readFile(join(state, 'reviewer.sqlite')), sqlite);
    await inspect("assert.deepEqual(list('fixture'),[{local:true}]);", {REVIEWER_STORAGE:'sqlite'});

    // A server-side write rejection must leave the local view unavailable.
    await client.db('reviewer').command({collMod:'records', validator:{bucket:{$ne:'rejected'}}});
    await inspect(`
      assert.throws(() => transaction(() => {
        put('fixture','partial',{n:8});
        put('rejected','id',{n:9});
      }), /write was not confirmed/);
      assert.ok(storageFailure());
      assert.throws(() => list('fixture'), /Reconnecting automatically/);
    `, atlas);
    assert.equal(await records.countDocuments({bucket:'fixture',id:'partial'}), 0);
    assert.equal(await records.countDocuments({bucket:'rejected'}), 0);
    await assert.rejects(inspect('', {...atlas, REVIEWER_MONGODB_URI:undefined}), /Set REVIEWER_MONGODB_URI/);
    const adminPort=await availablePort();
    const adminBase='http://127.0.0.1:'+adminPort;
    const adminDirectory=join(temporary,'admin');
    await mkdir(adminDirectory);
    await cp(config,join(adminDirectory,'config.json'));
    const unexpectedGithub=join(temporary,'unexpected-admin-github');
    await writeFile(join(adminDirectory,'gh'),
      '#!/bin/sh\ntouch "'+unexpectedGithub+'"\nexit 1\n',{mode:0o700});
    const beforeAdmin=await records.find().sort({sequence:1}).toArray();
    adminApp=spawn(process.execPath,['start.mjs',adminDirectory],{cwd:root,stdio:'ignore',env:{
      ...process.env, REVIEWER_MODE:'admin',REVIEWER_STORAGE:'mongodb',REVIEWER_MONGODB_URI:uri,
      REVIEWER_CONFIG:undefined,REVIEWER_NO_BACKGROUND:undefined,REVIEWER_PORT:String(adminPort),
      PATH:adminDirectory+':'+process.env.PATH,
    }});
    adminExit=once(adminApp,'exit');
    async function until(check) {
      for (let attempt=0;attempt<900;attempt++) {
        const result=await check();
        if (result) return result;
        await sleep(100);
      }
      throw Error('Reviewer fixture did not reach the expected state');
    }
    const stateAt = url => fetch(url+'/api/state').then(response=>response.ok?response.json():null).catch(()=>null);
    let adminState=await until(()=>stateAt(adminBase));
    assert.equal(adminState.mode,'admin');
    assert.equal(adminState.workerOnline,false);
    const adminPresence=await until(async()=>{
      const snapshot=await stateAt(adminBase);
      return snapshot?.deployments.instances.find(row=>row.id===snapshot.deployments.currentId);
    });
    assert.equal(adminPresence.mode,'admin');
    assert.equal(adminPresence.online,true);
    assert.ok(Date.parse(adminPresence.lastHeartbeat));
    assert.deepEqual(await records.find().sort({sequence:1}).toArray(),beforeAdmin);
    const commands=client.db('reviewer').collection('admin_commands');
    assert.equal(await commands.countDocuments(),0);
    const adminRequest=(action,data)=>fetch(adminBase+'/api/'+action,{method:'POST',headers:{
      'Content-Type':'application/json','X-Reviewer-Token':adminState.nonce,
    },body:JSON.stringify(data)});
    async function submit(action,input) {
      const response=await adminRequest(action,input);
      assert.equal(response.status,202);
      return (await response.json()).commandId;
    }
    async function completed(id) {
      return until(async()=>{
        const response=await adminRequest('admin-command-status',{id});
        assert.equal(response.status,200);
        const receipt=await response.json();
        assert.notEqual(receipt.status,'failed',receipt.error);
        return receipt.status==='done'?receipt:false;
      });
    }
    assert.equal((await adminRequest('sync',{})).status,400);
    assert.equal((await adminRequest('publish',{})).status,400);
    assert.equal((await adminRequest('connection-save',{app:'slack'})).status,400);
    await adminRequest('diagnostic',{path:'public/app.js',error:'fixture error'});
    const chatId='12345678-1234-1234-1234-123456789012';
    const chatPayload={id:chatId,text:'Queued while the worker is offline. 中文',context:true,mode:'task'};
    const unsupportedChat=await adminRequest('ai-task-send',chatPayload);
    assert.equal(unsupportedChat.status,400);assert.match((await unsupportedChat.json()).error,/Worker 版本不支持/);
    assert.equal(await commands.countDocuments({action:'codex-chat-run'}),0);
    await client.db('reviewer').collection('runtime').updateOne({_id:'worker'},{$set:{taskAgents:[{id:'codex',label:'Codex',available:true}],seenAt:new Date(0)}},{upsert:true});
    await stateAt(adminBase);
    const chatSubmitted=await adminRequest('ai-task-send',chatPayload);
    assert.equal(chatSubmitted.status,202);assert.equal((await chatSubmitted.json()).chatId,chatId);
    assert.equal((await adminRequest('codex-chat-send',chatPayload)).status,202);
    assert.equal(await commands.countDocuments({action:'codex-chat-run'}),1);
    assert.equal((await adminRequest('codex-chat-send',{...chatPayload,text:'different'})).status,400);
    const queuedChat=await adminRequest('codex-chat-history',{}).then(response=>response.json());
    assert.equal(queuedChat.messages[0].status,'pending');assert.equal(queuedChat.messages[0].text,chatPayload.text);
    const registry=client.db('reviewer').collection('instances');
    const expiredId='a'.repeat(64),offlineId='b'.repeat(64),revivedId='c'.repeat(64);
    const sample={machine:'Offline fixture',machineId:'fixture-machine',mode:'reviewer',platform:'darwin',port:1234,pid:1};
    await registry.insertMany([
      {_id:expiredId,...sample,lastHeartbeat:new Date(Date.now()-49*3600000)},
      {_id:offlineId,...sample,lastHeartbeat:new Date(Date.now()-24*3600000)},
      {_id:revivedId,...sample,lastHeartbeat:new Date(Date.now()-30000)},
    ]);
    const retained=(await stateAt(adminBase)).deployments.instances;
    assert.ok(!retained.some(row=>row.id===expiredId));
    assert.equal(await registry.countDocuments({_id:expiredId}),0);
    assert.ok(retained.some(row=>row.id===offlineId && !row.online));
    assert.equal((await adminRequest('instance-cleanup',{ids:['invalid']})).status,400);
    assert.equal((await adminRequest('instance-cleanup',{ids:[]})).status,400);
    // A stale selected row has recovered since it was shown. Server time wins.
    await registry.updateOne({_id:revivedId},{$currentDate:{lastHeartbeat:true}});
    const cleaned=await adminRequest('instance-cleanup',{ids:[offlineId,revivedId,adminPresence.id]});
    assert.equal(cleaned.status,200);
    assert.equal((await cleaned.json()).deleted,1);
    assert.equal(await registry.countDocuments({_id:offlineId}),0);
    assert.equal(await registry.countDocuments({_id:revivedId}),1);
    assert.equal(await registry.countDocuments({_id:adminPresence.id}),1);
    await registry.deleteOne({_id:revivedId});
    const rule=await submit('rule-save',{category:'Style',text:'Use a concise question.'});
    assert.equal((await commands.findOne({_id:rule})).status,'pending');
    assert.deepEqual(await records.find().sort({sequence:1}).toArray(),beforeAdmin);
    const workerConfig=JSON.parse(await readFile(config,'utf8'));
    workerConfig.defaults.repos=['example/project'];
    await inspect("const {settings}=await import('./store.mjs');put('config','settings',{...settings(),repos:['example/project']});",atlas);
    await writeFile(config,JSON.stringify(workerConfig));
    await writeFile(join(state,'gh'),`#!${process.execPath}
const args=process.argv.slice(2);
const {readFileSync,existsSync}=require('node:fs');
const turnPath=${JSON.stringify(join(state,'turn.json'))};
const turn=existsSync(turnPath)?JSON.parse(readFileSync(turnPath,'utf8')):{comments:[],reviews:[]};
if (args.includes('user')) console.log(JSON.stringify({login:'worker-fixture'}));
else if (args.includes('repos/example/project/pulls/42/reviews'))
  console.log(JSON.stringify({html_url:'https://github.com/example/project/pull/42#pullrequestreview-1',
    state:'COMMENTED',commit_id:'fresh-head',submitted_at:new Date().toISOString()}));
else if (args.includes('graphql')) console.log(JSON.stringify({data:{viewer:{login:'worker-fixture'}}}));
else if (args.includes('repos/example/project/pulls/42')) console.log(JSON.stringify({
  number:42,title:'Manually requested PR',state:'open',draft:false,user:{login:'fixture-author'},
  base:{ref:'main',repo:{full_name:'example/project',private:false}},head:{sha:'fresh-head'},changed_files:1,
  html_url:'https://github.com/example/project/pull/42',updated_at:new Date().toISOString(),additions:1,deletions:0,
}));
else if (args.includes('repos/example/project/pulls/42/files?per_page=100'))
  console.log(JSON.stringify([[{filename:'change.js',patch:'@@ -0,0 +1 @@\\n+newCode();'}]]));
else if (args.includes('repos/example/project/issues/42/comments?per_page=100')) console.log(JSON.stringify([turn.comments]));
else if (args.includes('repos/example/project/pulls/42/reviews?per_page=100')) console.log(JSON.stringify([turn.reviews]));
else if (args.includes('repos/example/project/pulls/42/comments?per_page=100')) console.log('[[]]');
else if (args[0]==='pr' && args[1]==='view') console.log(JSON.stringify({headRefOid:'fresh-head',statusCheckRollup:[]}));
else if (args[0]==='pr' && args[1]==='checks') console.log('[]');
else process.exit(1);
`,{mode:0o700});
    await writeFile(join(state,'review-model'),`#!${process.execPath}
let taskInput='';process.stdin.on('data',part=>taskInput+=part);
process.stdin.once('end',()=>{
 if(process.argv.includes('--output-last-message') && taskInput.includes('long task fixture')) {console.log(JSON.stringify({type:'item.started',item:{id:'long',type:'command_execution',command:'long fixture',status:'in_progress'}}));setTimeout(()=>process.exit(0),15000);return;}
 if(process.argv.includes('--output-last-message')) {require('node:fs').writeFileSync(process.argv[process.argv.indexOf('--output-last-message')+1],'Worker Codex reply');console.log(JSON.stringify({type:'turn.completed'}));return;}
 console.log(JSON.stringify({
  summary:'Could you add a test for the empty input case?',comments:[],decision:'hold',reason:'Missing test coverage.',
}));});
`,{mode:0o700});
    await writeFile(join(state, 'connections.env'), 'REVIEWER_STORAGE=mongodb\nREVIEWER_MONGODB_URI="'+uri+'"\n');
    const appPort = await availablePort();
    app = spawn(process.execPath, ['start.mjs', state], {cwd:root, stdio:'ignore',
      env:{...process.env, REVIEWER_MODE:'reviewer', REVIEWER_STORAGE:undefined, REVIEWER_MONGODB_URI:undefined,
        REVIEWER_CONFIG:undefined, REVIEWER_PORT:String(appPort), REVIEWER_NO_BACKGROUND:'1',
        REVIEWER_CODEX_BIN:join(state,'review-model'),PATH:state+':'+process.env.PATH}});
    appExit = once(app, 'exit');
    const base = 'http://127.0.0.1:'+appPort;
    let health;
    for (let attempt=0; attempt<100; attempt++) {
      health = await fetch(base+'/health').then(response=>response.json()).catch(()=>null);
      if (health || app.exitCode!==null) break;
      await sleep(100);
    }
    assert.equal(health?.storage,'mongodb');
    const snapshot = await fetch(base+'/api/state').then(response=>response.json());
    assert.deepEqual(snapshot.storageTarget,{engine:'mongodb',target:'reviewer.records',hosts:[host]});
    await completed(rule);
    adminState=await stateAt(adminBase);
    assert.equal(adminState.workerOnline,true);
    await until(async()=>{
      const history=await adminRequest('codex-chat-history',{}).then(response=>response.json());
      return history.messages[0]?.status==='done';
    });
    const answeredChat=await adminRequest('codex-chat-history',{}).then(response=>response.json());
    assert.equal(answeredChat.messages[0].reply,'Worker Codex reply');
    const storedChat=await commands.findOne({_id:chatId});
    assert.equal(storedChat.input.text,chatPayload.text);assert.equal(storedChat.expiresAt,undefined);
    assert.equal((await adminRequest('codex-chat-send',chatPayload)).status,202);
    assert.equal(await commands.countDocuments({action:'codex-chat-run'}),1);

    const presence=await until(async()=>{
      const snapshot=await stateAt(base);
      return snapshot?.deployments.instances.length===2?snapshot.deployments:false;
    });
    assert.equal(presence.machineCount,1);
    assert.equal(presence.onlineMachineCount,1);
    assert.equal(presence.onlineInstanceCount,2);
    assert.deepEqual(presence.instances.map(row=>row.mode).sort(),['admin','reviewer']);
    assert.equal(presence.instances.find(row=>row.id===presence.currentId).mode,'reviewer');
    assert.deepEqual(adminState.config.repos,['example/project']);
    assert.ok(adminState.profile.some(item=>item.text==='Use a concise question.'));
    assert.ok((await stateAt(base)).profile.some(item=>item.text==='Use a concise question.'));
    const usage=await adminRequest('storage-summary',{force:true}).then(response=>response.json());
    assert.equal(usage.usage.available,true);assert.equal(usage.usage.budgetBytes,500000000);
    assert.equal(usage.usage.scope,'database');
    assert.ok(usage.records.buckets.every(row=>row.policy.maxEntries>0));
    const rulesPage=await adminRequest('storage-list',{collection:'records',bucket:'profile'}).then(response=>response.json());
    assert.ok(rulesPage.rows.length>0);
    await completed(await submit('retention-save',{bucket:'feedback',maxEntries:100,ttlDays:14}));
    assert.equal(JSON.parse((await records.findOne({bucket:'config',id:'retention'})).value).policies.feedback.maxEntries,100);
    await completed(await submit('retention-save',{collection:'instances',maxEntries:80,ttlDays:1}));
    const policies=await adminRequest('storage-summary',{}).then(response=>response.json());
    assert.deepEqual(policies.collections.find(row=>row.collection==='instances').policy,{maxEntries:80,ttlDays:1});
    await completed(await submit('retention-save',{collection:'instances',maxEntries:100,ttlDays:2}));

    const commandsPage=await adminRequest('storage-list',{collection:'admin_commands'}).then(response=>response.json());
    assert.ok(commandsPage.rows.some(row=>row.id===chatId));
    const removedChat=await adminRequest('storage-delete',{collection:'admin_commands',ids:[chatId]}).then(response=>response.json());
    assert.equal(removedChat.deleted,1);assert.equal(await commands.countDocuments({_id:chatId}),0);
    await completed(await submit('rule-save',{category:'Style',text:'Storage cleanup fixture'}));
    const cleanupRules=await adminRequest('storage-list',{collection:'records',bucket:'profile'}).then(response=>response.json());
    const cleanupRule=cleanupRules.rows.find(row=>row.label==='Storage cleanup fixture');assert.ok(cleanupRule);
    await completed(await submit('storage-delete-records',{bucket:'profile',ids:[cleanupRule.id]}));
    assert.equal(await records.countDocuments({bucket:'profile',id:cleanupRule.id}),0);

    await commands.insertMany(Array.from({length:25},(_,i)=>({_id:'chat-history-'+i,action:'codex-chat-run',status:'done',priority:false,
      createdAt:new Date(Date.now()+i),input:{text:'history-'+i,context:true},result:{reply:'answer-'+i}})));
    await until(async()=>await commands.countDocuments({action:'codex-chat-run'})===20);
    const retainedChats=await adminRequest('codex-chat-history',{}).then(response=>response.json());
    assert.equal(retainedChats.messages.length,20);assert.equal(retainedChats.messages[0].text,'history-24');
    await commands.insertOne({_id:'interrupted-chat',action:'codex-chat-run',status:'running',priority:false,worker:'old-worker',
      createdAt:new Date(Date.now()+100),startedAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+86400000),input:{text:'interrupted',context:false}});
    await until(async()=>((await commands.findOne({_id:'interrupted-chat'}))?.status==='interrupted'));
    assert.equal((await commands.findOne({_id:'interrupted-chat'})).expiresAt,undefined);
    const longTask='22222222-2222-2222-2222-222222222222';
    await adminRequest('codex-chat-send',{id:longTask,text:'long task fixture',context:false,mode:'task'});
    await until(async()=>((await commands.findOne({_id:longTask}))?.status==='running'));
    await completed(await submit('settings',{dailyLimit:6}));
    assert.equal((await stateAt(base)).config.dailyLimit,6);
    assert.equal((await stateAt(adminBase)).config.dailyLimit,6);
    assert.equal((await commands.findOne({_id:longTask})).status,'running','Control lane must finish while the task is still running');
    const protectedTask=await adminRequest('storage-delete',{collection:'admin_commands',ids:[longTask]}).then(response=>response.json());
    assert.equal(protectedTask.deleted,0);assert.equal(protectedTask.blocked,1);

    const pendingTask='33333333-3333-3333-3333-333333333333';
    await adminRequest('codex-chat-send',{id:pendingTask,text:'must not execute',context:false,mode:'task'});
    await adminRequest('codex-chat-cancel',{id:pendingTask});
    assert.equal((await commands.findOne({_id:pendingTask})).status,'cancelled');
    await adminRequest('codex-chat-cancel',{id:longTask});
    await until(async()=>((await commands.findOne({_id:longTask}))?.status==='cancelled'));

    await completed(await submit('track',{pr:'example/project#42'}));
    const id='example/project#42';
    const detailResponse=await fetch(adminBase+'/api/pr-details',{method:'POST',headers:{'Content-Type':'application/json','x-reviewer-token':(await stateAt(adminBase)).nonce},body:JSON.stringify({id})});
    assert.equal(detailResponse.status,200);
    assert.ok((await detailResponse.json()).activity.some(entry=>entry.pr===id));
    await completed(await submit('pr-ci-refresh',{id}));
    const detailCI=await fetch(adminBase+'/api/pr-details',{method:'POST',headers:{'Content-Type':'application/json','x-reviewer-token':(await stateAt(adminBase)).nonce},body:JSON.stringify({id})}).then(response=>response.json());
    assert.equal(detailCI.ci.head,'fresh-head');
    await completed(await submit('pr-ci-watch',{id,head:'fresh-head',checks:[]}));

    await completed(await submit('generate',{id,urgent:true}));
    const generated=await until(async()=>(await stateAt(base))?.drafts[id]);
    assert.equal(generated.state,'draft');
    assert.notEqual(generated.autoBlocked,true);
    assert.match(generated.summary,/empty input/);
    // Automatic mode cannot publish while scanning is disabled.
    await completed(await submit('settings',{mode:'auto',confirmAuto:true,scan:false}));
    await completed(await submit('generate',{id,urgent:true}));
    const held=await until(async()=>{
      const draft=(await stateAt(base))?.drafts[id];
      return draft?.version!==generated.version && draft?.state==='draft'?draft:false;
    });
    assert.notEqual(held.autoBlocked,true);
    await completed(await submit('settings',{scan:true}));
    await until(async()=>(await stateAt(base))?.drafts[id]?.state==='sent');
    // An explicit admin review must also publish its newly generated result.
    await completed(await submit('generate',{id,urgent:true}));
    const published=await until(async()=>{
      const draft=(await stateAt(base))?.drafts[id];
      return draft?.version!==held.version && draft?.state==='sent'?draft:false;
    });
    assert.match(published.commentUrl,/#pullrequestreview-1$/);
    assert.notEqual(published.autoBlocked,true);
    const previousReview={id:1,user:{login:'worker-fixture'},body:'Please check the test failure.',
      state:'COMMENTED',commit_id:'older-head',submitted_at:'2026-01-01T00:00:00Z'};
    await writeFile(join(state,'turn.json'),JSON.stringify({reviews:[previousReview],comments:[]}));
    await completed(await submit('generate',{id,urgent:true}));
    const waiting=await until(async()=>{
      const draft=(await stateAt(base))?.drafts[id];
      return draft?.version!==published.version && draft?.state==='quiet'?draft:false;
    });
    assert.equal(waiting.suppressed,'awaiting-reply');
    assert.equal(waiting.commentUrl,undefined);
    await writeFile(join(state,'turn.json'),JSON.stringify({reviews:[previousReview],comments:[{
      id:2,user:{login:'fixture-author'},body:'The issue is now fixed.',created_at:'2026-01-02T00:00:00Z',
    }]}));
    await completed(await submit('generate',{id,urgent:true}));
    await until(async()=>{
      const draft=(await stateAt(base))?.drafts[id];
      return draft?.version!==waiting.version && draft?.state==='sent';
    });
    await completed(await submit('pause',{id,paused:true}));
    assert.equal((await stateAt(adminBase)).pullRequests.find(pr=>pr.id===id).phase,'paused');
    assert.equal((await stateAt(base)).pullRequests.find(pr=>pr.id===id).phase,'paused');
    await completed(await submit('tracking-control',{paused:true}));
    assert.equal((await stateAt(base)).trackingPaused,true);
    assert.equal((await stateAt(adminBase)).trackingPaused,true);
    await completed(await submit('tracking-control',{paused:false}));
    assert.equal((await stateAt(base)).trackingPaused,false);
    await assert.rejects(readFile(unexpectedGithub),{code:'ENOENT'});
    await until(async()=>{
      const snapshot=await stateAt(base);
      return snapshot?.deployments.instances.some(row=>row.id===adminPresence.id &&
        Date.parse(row.lastHeartbeat)>Date.parse(adminPresence.lastHeartbeat));
    });
    adminApp.kill();
    await adminExit;
    await client.db('reviewer').collection('instances').updateOne({_id:adminPresence.id},
      {$set:{lastHeartbeat:new Date(Date.now()-30_000)}});
    const afterStop=(await stateAt(base)).deployments;
    assert.equal(afterStop.onlineInstanceCount,1);
    assert.equal(afterStop.machineCount,1);
    assert.equal(afterStop.instances.find(row=>row.id===adminPresence.id).online,false);
    async function changeTheme() {
      return fetch(base+'/api/preferences', {method:'POST', headers:{
        'Content-Type':'application/json', 'X-Reviewer-Token':snapshot.nonce,
      }, body:JSON.stringify({theme:'dark'})});
    }
    assert.equal((await changeTheme()).status, 200);
    assert.equal(JSON.parse((await records.findOne({bucket:'config',id:'settings'})).value).preferences.theme,'dark');
    await client.db('reviewer').command({collMod:'records', validator:{bucket:{$ne:'config'}}});
    assert.equal((await changeTheme()).status, 503);
    assert.equal((await fetch(base+'/health')).status, 503);
    assert.equal((await fetch(base+'/api/state')).status, 503);
    await client.db('reviewer').command({collMod:'records', validator:{}});
    const recovered=await until(async()=>{
      const response=await fetch(base+'/health').catch(()=>null);
      if(!response?.ok) return false;
      const value=await response.json();
      return value.pid!==health.pid?value:false;
    });
    assert.equal(recovered.mode,'reviewer');
    assert.equal(app.exitCode,null,'supervisor stays alive');
    const durableBefore=await records.find().sort({sequence:1}).toArray();
    const restored=await stateAt(base);
    assert.equal(restored.config.dailyLimit,6);
    assert.equal(restored.pullRequests.find(pr=>pr.id===id).phase,'paused');
    assert.equal(restored.drafts[id].state,'sent');
    // Lose the actual database, including existing connections, then trigger a
    // synchronous write timeout. Restore the same database without touching app.
    daemon.kill();
    await daemonExit;
    const interrupted=await fetch(base+'/api/preferences',{method:'POST',headers:{
      'Content-Type':'application/json','X-Reviewer-Token':restored.nonce,
    },body:JSON.stringify({theme:'light'})}).catch(()=>null);
    assert.ok(!interrupted || interrupted.status===503);
    await sleep(1500);
    assert.equal(app.exitCode,null);
    daemon=spawn(mongod,daemonArgs,{stdio:'ignore'});
    daemonExit=once(daemon,'exit');
    const reconnected=await until(async()=>{
      const response=await fetch(base+'/health').catch(()=>null);
      if(!response?.ok) return false;
      const value=await response.json();
      return value.pid!==recovered.pid?value:false;
    });
    assert.equal(reconnected.mode,'reviewer');
    assert.equal(app.exitCode,null,'network recovery does not require restarting supervisor');
    assert.deepEqual(await records.find().sort({sequence:1}).toArray(),durableBefore,
      'unconfirmed preference write and sent review are not replayed');
    const fresh=await stateAt(base);
    assert.equal(fresh.config.dailyLimit,6);
    assert.equal(fresh.drafts[id].state,'sent');
    assert.equal(fresh.workerOnline,true);
    await assert.rejects(readFile(unexpectedGithub),{code:'ENOENT'});

  } catch (error) {
    if (daemon.exitCode!==null) {
      const log = await readFile(join(temporary, 'mongod.log'), 'utf8').catch(()=>'');
      throw Error('Temporary mongod exited with code '+daemon.exitCode+'\n'+log.slice(-3000), {cause:error});
    }
    throw error;
  } finally {
    adminApp?.kill();
    await adminExit;
    app?.kill();
    await appExit;
    await client?.close();
    daemon.kill();
    await daemonExit;
    await rm(temporary, {recursive:true, force:true});
  }
});
