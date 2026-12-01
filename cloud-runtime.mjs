import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {createServer} from 'node:net';
import {once} from 'node:events';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {MongoClient} from 'mongodb';

const root=fileURLToPath(new URL('.',import.meta.url));
const permitted=new Set(['retrywrites','w','replicaset','authsource','readpreference','appname','tls','ssl',
  'authmechanism','maxidletimems','connecttimeoutms','serverselectiontimeoutms']);

export function validateMongoURI(uri) {
  if (typeof uri!=='string' || uri.length>4096 || !/^mongodb(?:\+srv)?:\/\//.test(uri) || /[\s\x00-\x1f\x7f]/.test(uri))
    throw Error('Enter a MongoDB connection string. Percent-encode special characters in credentials.');
  const query=new URLSearchParams(uri.includes('?')?uri.slice(uri.indexOf('?')+1):'');
  for (const [name,value] of query) {
    if (!permitted.has(name.toLowerCase())) throw Error('This MongoDB connection option is not supported by the cloud administrator.');
    if (['tls','ssl'].includes(name.toLowerCase()) && value!=='true') throw Error('MongoDB TLS verification must stay enabled.');
  }
  let client;
  try {
    client=new MongoClient(uri);
    if (!client.options.tls || client.options.hosts?.some(host=>host.socketPath)) throw Error();
    return uri;
  } catch { throw Error('Use mongodb+srv:// or mongodb:// with tls=true and a valid server address.'); }
}

export async function startAdminRuntime(uri, state, {caFile,signal}={}) {
  validateMongoURI(uri);
  await mkdir(state,{recursive:true,mode:0o700});
  // Cloud administrators use their own minimal runtime configuration, never a local review workspace.
  const config=JSON.parse(await readFile(join(root,'config.example.json'),'utf8'));
  await writeFile(join(state,'config.json'),JSON.stringify(config)+'\n',{mode:0o600});
  const listener=createServer();
  await new Promise((resolve,reject)=>listener.once('error',reject).listen(0,'127.0.0.1',resolve));
  const {port}=listener.address();
  await new Promise(resolve=>listener.close(resolve));
  signal?.throwIfAborted();
  const querySeparator=uri.includes('?')?'&':'?';
  const connection=caFile?uri+querySeparator+'tlsCAFile='+encodeURIComponent(caFile):uri;
  const token=randomBytes(32).toString('hex');
  const child=spawn(process.execPath,[join(root,'server.mjs')],{
    cwd:root, stdio:'ignore', env:{PATH:process.env.PATH || '',REVIEWER_STATE:state,REVIEWER_PORT:String(port),
      REVIEWER_MODE:'admin',REVIEWER_STORAGE:'mongodb',REVIEWER_MONGODB_URI:connection,REVIEWER_INTERNAL_TOKEN:token},
  });
  let ended=false;
  let monitor;
  let checking=false;
  let onExit=()=>{};
  child.once('exit',()=>{ended=true;clearInterval(monitor);onExit();});
  child.once('error',()=>{ended=true;onExit();});
  async function close() {
    clearInterval(monitor);
    onExit=()=>{};
    if (ended) return;
    child.kill('SIGTERM');
    await Promise.race([once(child,'exit').catch(()=>{}),wait(2500,undefined,{ref:false})]);
    if (!ended) {
      child.kill('SIGKILL');
      await once(child,'exit').catch(()=>{});
    }
  }
  try {
    for (let attempt=0;attempt<120;attempt++) {
      signal?.throwIfAborted();
      if (ended) throw Error();
      const health=await fetch('http://127.0.0.1:'+port+'/health',{headers:{'x-reviewer-internal-token':token},signal:AbortSignal.timeout(500)})
        .then(response=>response.ok?response.json():null).catch(()=>null);
      if (health?.ok && health.mode==='admin' && health.storage==='mongodb') {
        monitor=setInterval(async()=>{
          if (checking || ended) return;
          checking=true;
          const healthy=await fetch('http://127.0.0.1:'+port+'/health?database=1',{
            headers:{'x-reviewer-internal-token':token},signal:AbortSignal.timeout(8000),
          }).then(response=>response.ok).catch(()=>false);
          checking=false;
          if (!healthy && !ended) {const notify=onExit;await close();notify();}
        },5000);
        monitor.unref();
        return {port,token,close, alive:()=>!ended,onExit(callback) { onExit=callback; }};
      }
      await wait(200);
    }
    throw Error();
  } catch {
    await close();
    throw Error('Could not connect. Check MongoDB credentials, database access, TLS certificates, and the server IP allowlist.');
  }
}

export async function databaseController({store,state,start=startAdminRuntime,caFile}) {
  let uri=await store.read();
  let active;
  let busy=false;
  let closed=false;
  let timer;
  let retry=0;
  let error='';
  let pendingConnect;
  let cancellation;
  function schedule() {
    if (closed || !uri || timer || busy) return;
    timer=setTimeout(()=>{timer=undefined;void connect();},Math.min(60000,2000*2**Math.min(retry++,5)));
    timer.unref();
  }
  async function performConnect(replacement) {
    if (closed || busy) return false;
    busy=true;
    clearTimeout(timer);timer=undefined;
    let candidate;
    try {
      const next=replacement || uri;
      if (!next) return false;
      validateMongoURI(next);
      cancellation=new AbortController();
      candidate=await start(next,state,{caFile,signal:cancellation.signal});
      if (closed || !candidate.alive()) throw Error();
      if (replacement) await store.write(next);
      const previous=active;
      active=candidate;candidate=undefined;uri=next;error='';retry=0;
      const current=active;
      active.onExit(()=>{if (active!==current) return;active=undefined;error='Database connection stopped. Reconnecting.';schedule();});
      await previous?.close();
      return true;
    } catch {
      await candidate?.close();
      error='Could not connect. Check MongoDB credentials, database access, TLS certificates, and the server IP allowlist.';
      return false;
    } finally {
      busy=false;
      cancellation=undefined;
      if (!active) schedule();
    }
  }
  function connect(replacement) {
    if (closed || busy) return Promise.resolve(false);
    const task=performConnect(replacement);
    pendingConnect=task;
    return task.finally(()=>{if (pendingConnect===task) pendingConnect=undefined;});
  }
  return {
    status:()=>({configured:Boolean(uri),connected:Boolean(active?.alive()),connecting:busy,error,
      // The URI, user name, password and query string are never returned to browsers.
      database:'reviewer'}),
    port:()=>active?.alive()?active.port:null,
    token:()=>active?.token,
    connect,
    async close() {closed=true;clearTimeout(timer);cancellation?.abort();await pendingConnect;await active?.close();},
  };
}
