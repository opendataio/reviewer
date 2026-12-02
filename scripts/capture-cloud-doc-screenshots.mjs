// Real login/setup UI with disposable credentials and a test runtime; no production data.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {createCloudServer} from '../cloud-admin.mjs';
import {credentialStore, hashPassword, passwordVerifier} from '../cloud-security.mjs';
import {databaseController} from '../cloud-runtime.mjs';

const chrome=process.env.REVIEWER_TEST_CHROME;
if (!chrome) throw Error('Set REVIEWER_TEST_CHROME to Chrome or Chromium.');
const temporary=await mkdtemp(join(tmpdir(),'reviewer-cloud-browser-'));
const secret='browser-fixture-password';
const uri='mongodb+srv://fixture:browser-database-secret@cluster.example.test/';
let child,socket,gateway,database,backend;
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(server.address().port)));
async function until(check) {
  for (let attempt=0;attempt<160;attempt++) {
    const result=await check().catch(()=>null);
    if (result) return result;
    await wait(50);
  }
  throw Error('Timed out waiting for cloud browser fixture');
}
try {
  backend=createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end('<!doctype html><h1>Workspace fixture</h1>');});
  const backendPort=await listen(backend);
  const store=await credentialStore(temporary,randomBytes(32).toString('base64'));
  database=await databaseController({store,state:temporary,start:async connection=>{
    if (connection.includes('invalid.example.test')) throw Error();
    return {port:backendPort,alive:()=>true,close:async()=>{},onExit(){}};
  }});
  // Reserve the gateway port before deriving its exact origin.
  const reservation=createServer();const port=await listen(reservation);await new Promise(resolve=>reservation.close(resolve));
  const base='http://127.0.0.1:'+port;
  gateway=createCloudServer({publicOrigin:base,username:'owner',database,verify:passwordVerifier(await hashPassword(secret),'owner')});
  await new Promise(resolve=>gateway.listen(port,'127.0.0.1',resolve));
  child=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+join(temporary,'chrome'),'--no-first-run','about:blank'],{stdio:'ignore'});
  const debugPort=(await until(()=>readFile(join(temporary,'chrome','DevToolsActivePort'),'utf8'))).split('\n')[0];
  const targets=await until(()=>fetch('http://127.0.0.1:'+debugPort+'/json/list').then(r=>r.json()));
  socket=new WebSocket(targets.find(target=>target.type==='page').webSocketDebuggerUrl);await once(socket,'open');
  let sequence=0;
  const pending=new Map();
  socket.addEventListener('message',event=>{
    const {id,result,error}=JSON.parse(event.data);const task=pending.get(id);if (!task) return;
    pending.delete(id);error?task.reject(Error(error.message)):task.resolve(result);
  });
  const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{
    const {result,exceptionDetails}=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
    if (exceptionDetails) throw Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const visible=selector=>evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}) && !document.querySelector(${JSON.stringify(selector)}).hidden)`);
  const click=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const fill=(selector,value)=>evaluate(`document.querySelector(${JSON.stringify(selector)}).value=${JSON.stringify(value)}`);
  const submit=selector=>evaluate(`document.querySelector(${JSON.stringify(selector)}).requestSubmit()`);

  await send('Page.enable');
  const capture=async name=>{
    await evaluate('document.fonts.ready');
    const {data}=await send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
    await writeFile(new URL('../docs/images/'+name,import.meta.url),Buffer.from(data,'base64'));
  };
  await send('Emulation.setDeviceMetricsOverride',{width:1200,height:820,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:base+'/admin/'});
  await until(()=>visible('#login'));
  await evaluate("localStorage.setItem('reviewer-cloud-language','en');location.reload()");
  await until(()=>evaluate("document.querySelector('#title')?.textContent==='Sign in to your workspace'"));
  await capture('admin-login.png');
  await fill('#username','owner');await fill('#password',secret);await submit('#login');
  await until(()=>visible('#database'));
  await capture('admin-database.png');
  console.log('Saved cloud login/setup screenshots using a disposable gateway fixture.');
} finally {
  socket?.close();
  if (child && child.exitCode===null) {const ended=once(child,'exit');child.kill('SIGTERM');await ended;}
  if (gateway) {gateway.closeAllConnections();await new Promise(resolve=>gateway.close(resolve));}
  await database?.close();
  if (backend) {backend.closeAllConnections();await new Promise(resolve=>backend.close(resolve));}
  await rm(temporary,{recursive:true,force:true});
}
