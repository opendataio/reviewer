// Render the real workspace with synthetic demo data. Never connects to production MongoDB.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const browser=process.env.REVIEWER_TEST_CHROME;
if (!browser) throw Error('Set REVIEWER_TEST_CHROME to a Chrome or Chromium executable');
const temp=await mkdtemp(join(tmpdir(),'reviewer-browser-'));
const children=[];
let socket;
async function until(check) {
  for (let attempt=0;attempt<100;attempt++) {
    const result=await check().catch(()=>null);
    if (result) return result;
    await wait(75);
  }
  throw Error('Timed out waiting for fixture');
}
try {
  const portFinder=createServer();
  await new Promise(resolve=>portFinder.listen(0,'127.0.0.1',resolve));
  const {port}=portFinder.address();
  await new Promise(resolve=>portFinder.close(resolve));
  process.env.REVIEWER_STATE=temp;
  process.env.REVIEWER_CONFIG=join(temp,'config.json');
  process.env.REVIEWER_STORAGE='sqlite';
  process.env.REVIEWER_MODE='reviewer';
  delete process.env.REVIEWER_MONGODB_URI;
  delete process.env.REVIEWER_INTERNAL_TOKEN;
  const config=JSON.parse(await readFile(new URL('../config.example.json',import.meta.url),'utf8'));
  const repo='example/project';
  config.runtime.port=port;
  config.runtime.quotaTimeZone='Asia/Shanghai';
  config.defaults.repos=[repo];
  config.defaults.preferences={...config.defaults.preferences,view:'assigned',language:'en'};
  await writeFile(process.env.REVIEWER_CONFIG,JSON.stringify(config));
  const {put}=await import('../store.mjs');
  const at=new Date().toISOString();
  put('assignedPRs','current',{at,login:'demo-reviewer',rows:[
    {id:repo+'#18',repo,number:18,title:'Add bounded retries to the cache client',
      url:'https://github.com/'+repo+'/pull/18',updated:at,state:'OPEN',draft:false,
      labels:['needs review'],merge:'clear',ci:'passed',approved:true,decision:'APPROVED',
      ready:true,changedFiles:2,additions:42,deletions:8},
    {id:repo+'#24',repo,number:24,title:'Handle an empty cache response',
      url:'https://github.com/'+repo+'/pull/24',updated:at,state:'OPEN',draft:false,
      labels:[],merge:'clear',ci:'failed',approved:true,decision:'APPROVED',
      ready:false,changedFiles:1,additions:16,deletions:4},
  ]});
  await writeFile(join(temp,'gh'),'#!/bin/sh\nexit 1\n',{mode:0o700});
  children.push(spawn(process.execPath,['server.mjs'],{stdio:'ignore',env:{...process.env,
    PATH:temp+':'+process.env.PATH,REVIEWER_NO_BACKGROUND:'1'}}));
  const base='http://127.0.0.1:'+port;
  await until(()=>fetch(base+'/health').then(response=>response.ok?response.json():null));
  children.push(spawn(browser,['--headless=new','--remote-debugging-port=0','--user-data-dir='+join(temp,'chrome'),'--no-first-run','about:blank'],
    {stdio:'ignore'}));
  const debugPort=(await until(()=>readFile(join(temp,'chrome','DevToolsActivePort'),'utf8'))).split('\n')[0];
  const targets=await until(()=>fetch('http://127.0.0.1:'+debugPort+'/json/list').then(response=>response.json()));
  socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);
  await once(socket,'open');
  let sequence=0;
  const requests=new Map();
  socket.addEventListener('message',event=>{
    const {id,result,error}=JSON.parse(event.data);
    const request=requests.get(id);
    if (!request) return;
    requests.delete(id);
    if (error) request.reject(Error(error.message));
    else request.resolve(result);
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++sequence;
    requests.set(id,{resolve,reject});
    socket.send(JSON.stringify({id,method,params}));
  });
  const evaluate=async expression=>{
    const {result,exceptionDetails}=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };

  await mkdir(new URL('../docs/images/',import.meta.url),{recursive:true});
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument',{source:`
    const nativeFetch=window.fetch;
    window.fetch=async (...args)=>{
      const response=await nativeFetch(...args);
      if(args[0]!=='/api/state' || !response.ok) return response;
      const state=await response.json();
      return new Response(JSON.stringify({...state,mode:'admin',workerOnline:true,
        storage:'mongodb',storageTarget:{engine:'mongodb',target:'reviewer.records',hosts:['cluster.example.test']},
        deployments:{available:true,currentId:'demo-admin',machineCount:3,onlineMachineCount:2,onlineInstanceCount:2,instances:[
          {id:'demo-admin',machine:'Cloud administrator',mode:'admin',platform:'linux',pid:101,port:8080,online:true,lastHeartbeat:new Date().toISOString(),startedAt:new Date().toISOString(),version:{commit:'71f6f5e8aa5f'}},
          {id:'demo-worker',machine:'Home worker',mode:'reviewer',platform:'darwin',pid:202,port:4317,online:true,lastHeartbeat:new Date().toISOString(),startedAt:new Date().toISOString(),version:{commit:'71f6f5e8aa5f'}},
          {id:'demo-offline',machine:'Previous deployment',mode:'admin',platform:'linux',pid:303,port:8080,online:false,lastHeartbeat:new Date(Date.now()-3600000).toISOString(),startedAt:new Date(Date.now()-7200000).toISOString(),version:null}
        ]}}),{headers:{'Content-Type':'application/json'}});
    };
  `});
  const capture=async name=>{
    await evaluate('document.fonts.ready');
    const {data}=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await writeFile(new URL('../docs/images/'+name,import.meta.url),Buffer.from(data,'base64'));
  };
  await send('Emulation.setDeviceMetricsOverride',{width:1600,height:1000,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:base});
  await until(()=>evaluate("document.querySelector('.assigned-table .pr-title')?.textContent"));
  await capture('workspace-desktop.png');
  await evaluate("document.querySelector('[data-tab=deployments]').click()");
  await until(()=>evaluate("document.querySelector('.instance-table')"));
  await capture('deployments-desktop.png');
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await until(()=>evaluate("document.querySelector('.instance-columns')"));
  await evaluate("document.querySelector('.instance-columns').scrollIntoView({block:'start'})");
  await capture('workspace-mobile.png');
  console.log('Saved documentation screenshots using synthetic, isolated fixture data.');
} finally {
  socket?.close();
  for (const child of children) {
    if (child.exitCode!==null || child.signalCode!==null) continue;
    const exited=once(child,'exit');
    child.kill();
    await exited;
  }
  await rm(temp,{recursive:true,force:true});
}
