import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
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
  const args=['--headless=new','--remote-debugging-port=0','--user-data-dir='+join(temporary,'chrome'),'--no-first-run'];
  if (process.env.REVIEWER_TEST_CHROME_ISOLATED==='1') args.push('--no-sandbox','--disable-gpu');
  child=spawn(chrome,[...args,'about:blank'],{stdio:'ignore'});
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
  await send('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
  await send('Page.navigate',{url:base+'/'});
  await until(()=>visible('#login'));
  const manifestURL=await evaluate("document.querySelector('link[rel=manifest]').href");
  const response=await fetch(manifestURL);
  assert.equal(response.headers.get('content-type'),'application/manifest+json');
  const manifest=await response.json();
  assert.equal(manifest.display,'standalone');
  assert.equal(manifest.start_url,'/');
  for (const icon of manifest.icons) {
    const image=await fetch(base+icon.src);
    assert.equal(image.headers.get('content-type'),'image/png');
    const bytes=Buffer.from(await image.arrayBuffer());
    assert.equal(bytes.readUint32BE(16),Number(icon.sizes.split('x')[0]));
    assert.equal(bytes.readUint32BE(20),Number(icon.sizes.split('x')[1]));
  }
  await evaluate("localStorage.setItem('reviewer-cloud-language','en');location.reload()");
  await until(()=>evaluate("document.querySelector('#title')?.textContent==='Sign in to your workspace'"));
  assert.equal(await evaluate("document.querySelector('#password').type"),'password');
  await fill('#username','owner');await fill('#password','incorrect');await submit('#login');
  await until(()=>evaluate("document.querySelector('#message')?.textContent==='Invalid username or password.'"));
  assert.equal(await evaluate("document.querySelector('#password').value"),'');
  await fill('#password',secret);await submit('#login');await until(()=>visible('#database'));
  assert.equal(await evaluate("document.querySelector('#uri').required"),true);
  await fill('#uri',uri);await click('#show-uri');assert.equal(await evaluate("document.querySelector('#uri').type"),'text');
  await submit('#database-form');await until(()=>visible('#workspace'));
  assert.equal(await evaluate("document.querySelector('#uri').value"),'');
  assert.equal(await evaluate("document.querySelector('#uri').type"),'password');
  assert.equal(await store.read(),uri);
  assert.equal((await readFile(join(temporary,'cloud-mongodb.enc.json'),'utf8')).includes('browser-database-secret'),false);
  assert.equal(await evaluate("JSON.stringify(localStorage).includes('browser-database-secret')"),false);
  await click('#workspace');await until(()=>evaluate("document.querySelector('h1')?.textContent==='Workspace fixture'"));
  await send('Page.navigate',{url:base+'/admin/'});await until(()=>visible('#database'));
  assert.equal(await evaluate("document.querySelector('#uri').value"),'');
  assert.equal(await visible('#saved-help'),true);
  await fill('#uri','mongodb+srv://fixture:bad@invalid.example.test/');await submit('#database-form');
  await until(()=>evaluate("document.querySelector('#message')?.textContent.startsWith('Could not connect.')"));
  assert.equal(await store.read(),uri);assert.equal(await visible('#workspace'),true);
  await send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await click('#language');
  assert.equal(await evaluate("document.querySelector('#title').textContent"),'连接审查工作台');
  assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'),true);
  assert.ok(await evaluate("document.querySelector('#uri').getBoundingClientRect().width")<390);
  await click('#logout');await until(()=>visible('#login'));
  assert.equal(await evaluate("document.querySelector('#uri').value"),'');
  assert.equal(await evaluate("fetch('/api/state').then(r=>r.status)"),401);
  assert.equal(await evaluate('document.documentElement.scrollWidth<=window.innerWidth'),true);
  console.log('PASS: desktop/mobile login, wrong-password handling, encrypted setup, workspace entry, failed replacement, language switching, and sign-out');
} finally {
  socket?.close();
  if (child && child.exitCode===null) {const ended=once(child,'exit');child.kill('SIGTERM');await ended;}
  if (gateway) {gateway.closeAllConnections();await new Promise(resolve=>gateway.close(resolve));}
  await database?.close();
  if (backend) {backend.closeAllConnections();await new Promise(resolve=>backend.close(resolve));}
  await rm(temporary,{recursive:true,force:true});
}
