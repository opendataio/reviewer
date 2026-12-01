import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {createServer, request as httpRequest} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {credentialStore, hashPassword, loginLimiter, passwordVerifier, sessions} from '../cloud-security.mjs';
import {cloudOrigin, createCloudServer, startCloudAdmin} from '../cloud-admin.mjs';
import {databaseController, validateMongoURI} from '../cloud-runtime.mjs';

const uri='mongodb+srv://user:fixture-secret@cluster.example.test/?retryWrites=true&w=majority';
const otherURI='mongodb://user:another-secret@db.example.test:27017/?tls=true';
const listen=server=>new Promise(resolve=>server.listen(0,'127.0.0.1',()=>resolve(server.address().port)));
async function close(server) {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}

test('passwords are salted, bounded, verified, and never accept an unknown login',async()=>{
  const password='a long test password';
  const hash=await hashPassword(password);
  assert.notEqual(hash,await hashPassword(password));
  const verify=passwordVerifier(hash,'owner');
  assert.equal(await verify('owner',password),true);
  assert.equal(await verify('someone-else',password),false);
  assert.equal(await verify('owner','incorrect'),false);
  assert.equal(await verify({},password),false);
  assert.equal(await verify('owner','x'.repeat(1025)),false);
  await assert.rejects(hashPassword('short'));
  assert.throws(()=>passwordVerifier('invalid','owner'));
});

test('database secrets use authenticated encryption, private permissions, and recover with the matching key',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'reviewer-encryption-'));
  try {
    const key=randomBytes(32).toString('base64');
    const store=await credentialStore(directory,key);
    assert.equal(await store.read(),null);
    await store.write(uri);
    const path=join(directory,'cloud-mongodb.enc.json');
    const original=await readFile(path,'utf8');
    assert.equal(original.includes('fixture-secret'),false);
    assert.equal(original.includes('cluster.example.test'),false);
    assert.equal((await stat(path)).mode & 0o777,0o600);
    assert.equal(await (await credentialStore(directory,key)).read(),uri);
    await assert.rejects((await credentialStore(directory,randomBytes(32).toString('base64'))).read(),/Cannot decrypt/);
    const changed=JSON.parse(original);changed.tag=randomBytes(16).toString('base64');
    await writeFile(path,JSON.stringify(changed));
    await assert.rejects(store.read(),/Cannot decrypt/);
    await assert.rejects(credentialStore(directory,'bad'));
  } finally {await rm(directory,{recursive:true,force:true});}
});

test('session cookies expire, rotate, revoke, and require their own CSRF token',()=>{
  let now=1000;
  const auth=sessions({secure:true,lifetime:2000,now:()=>now});
  const initial={headers:{}};
  const cookie=auth.create(initial);
  assert.match(cookie,/^__Host-reviewer-session=/);
  assert.match(cookie,/HttpOnly; SameSite=Strict/);
  assert.match(cookie,/; Secure$/);
  const req={headers:{cookie:cookie.split(';')[0]}};
  const session=auth.find(req);
  assert.ok(session);
  assert.equal(auth.csrf(req,session),false);
  req.headers['x-reviewer-csrf']=session.csrf;
  assert.equal(auth.csrf(req,session),true);
  const replacement=auth.create(req);
  assert.equal(auth.find(req),undefined);
  const fresh={headers:{cookie:replacement.split(';')[0]}};
  assert.ok(auth.find(fresh));
  now=3000;
  assert.equal(auth.find(fresh),undefined);
  const logout={headers:{cookie:auth.create(initial).split(';')[0]}};
  assert.match(auth.remove(logout),/Max-Age=0/);
  assert.equal(auth.find(logout),undefined);
});

test('rate limits expire and public origins and MongoDB TLS options fail closed',()=>{
  let now=0;
  const limiter=loginLimiter({now:()=>now,limit:2,windowMs:10});
  assert.equal(limiter.accept('one'),true);assert.equal(limiter.accept('one'),true);
  assert.equal(limiter.accept('one'),false);assert.equal(limiter.accept('two'),true);
  now=11;assert.equal(limiter.accept('one'),true);
  for (const origin of ['http://public.example','https://example.test/','https://user:pass@example.test','ftp://example.test'])
    assert.throws(()=>cloudOrigin(origin));
  assert.equal(cloudOrigin('http://127.0.0.1:8080').local,true);
  assert.equal(cloudOrigin('https://example.test').secure,true);
  assert.equal(validateMongoURI(uri),uri);assert.equal(validateMongoURI(otherURI),otherURI);
  for (const connection of ['http://example.test',uri+'&tls=false',uri+'&tlsInsecure=true',uri+'&tlsAllowInvalidCertificates=true',
    uri+'&tlsCAFile=/private/key.pem',uri+'&tlsCertificateKeyFile=/secret.pem',uri+'&proxyHost=internal',
    'mongodb://localhost:27017/','mongodb://%2Ftmp%2Fmongodb.sock/?tls=true'])
    assert.throws(()=>validateMongoURI(connection));
});

test('a replacement must start and persist before switching; failures preserve the current database',async()=>{
  let saved=null,failSave=false,failStart=false,starts=0,closes=0;
  const runtimes=[];
  const store={read:async()=>saved,write:async value=>{if (failSave) throw Error();saved=value;}};
  const start=async()=>{
    starts++;if (failStart) throw Error('untrusted '+uri);
    let callback=()=>{};
    const runtime={port:41000+starts,alive:()=>true,close:async()=>{closes++;},onExit:fn=>{callback=fn;},exit:()=>callback()};
    runtimes.push(runtime);return runtime;
  };
  const db=await databaseController({store,state:'unused',start});
  try {
    assert.equal(await db.connect(uri),true);const port=db.port();
    assert.equal(saved,uri);
    failStart=true;assert.equal(await db.connect(otherURI),false);
    assert.equal(saved,uri);assert.equal(db.port(),port);
    assert.equal(JSON.stringify(db.status()).includes('fixture-secret'),false);
    failStart=false;failSave=true;assert.equal(await db.connect(otherURI),false);
    assert.equal(db.port(),port);assert.equal(closes,1);
    failSave=false;assert.equal(await db.connect(otherURI),true);
    assert.equal(saved,otherURI);assert.notEqual(db.port(),port);assert.equal(closes,2);
    const switched=db.port();runtimes[0].exit();assert.equal(db.port(),switched);
    runtimes.at(-1).exit();assert.equal(db.port(),null);
  } finally {await db.close();}
});

test('concurrent connection changes are rejected and shutdown cancels an in-flight runtime start',async()=>{
  let started;
  const ready=new Promise(resolve=>{started=resolve;});
  let writes=0;
  const db=await databaseController({store:{read:async()=>null,write:async()=>{writes++;}},state:'unused',
    start:async(_,__,{signal})=>{started();await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error()),{once:true}));}});
  const connection=db.connect(uri);
  await ready;
  assert.equal(await db.connect(otherURI),false);
  await db.close();
  assert.equal(await connection,false);assert.equal(writes,0);assert.equal(db.port(),null);
  assert.equal(await db.connect(uri),false);
});

test('HTTP gateway gates all workspace routes, checks origin and CSRF, and forwards only authenticated requests',async()=>{
  const origin='https://reviewer.example.test';
  const received=[];
  const backend=createServer((req,res)=>{
    received.push({url:req.url,headers:req.headers});
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,mode:'admin'}));
  });
  const backendPort=await listen(backend);
  let connected=false,busy=false,connections=0;
  const database={status:()=>({configured:connected,connected,connecting:busy}),port:()=>connected?backendPort:null,token:()=> 'internal-fixture-token',
    connect:async value=>{assert.equal(value,uri);connections++;connected=true;return true;}};
  let verified=0;
  const gateway=createCloudServer({publicOrigin:origin,username:'owner',database,loginLimits:{limit:3},
    verify:async(name,password)=>{verified++;return name==='owner' && password==='fixture-password';}});
  const port=await listen(gateway);
  const base='http://127.0.0.1:'+port;
  const request=(path,{method='GET',cookie,csrf,originHeader=origin,host='reviewer.example.test',body,headers={}}={})=>
    new Promise((resolve,reject)=>{const req=httpRequest(base+path,{method,headers:{host,...(method==='POST'?{origin:originHeader,'content-type':'application/json'}:{}),
      ...(cookie?{cookie}:{}),...(csrf?{'x-reviewer-csrf':csrf}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)});
      req.on('response',res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>
        resolve(new Response(Buffer.concat(chunks),{status:res.statusCode,headers:res.headers})));});
      req.on('error',reject);req.end(body===undefined?undefined:JSON.stringify(body));});
  try {
    assert.equal((await request('/health')).status,200);
    assert.equal((await request('/api/state')).status,401);
    assert.equal((await request('/api/state',{headers:{'x-forwarded-for':'127.0.0.1','x-forwarded-host':'reviewer.example.test'}})).status,401);
    assert.equal((await request('/')).headers.get('location'),'/admin/');
    assert.equal((await request('/app.js')).status,303);
    assert.equal((await request('/admin/')).status,200);
    assert.equal((await request('/api/state',{host:'evil.test'})).status,403);
    assert.deepEqual(await (await request('/admin/session')).json(),{authenticated:false});
    const login={username:'owner',password:'fixture-password'};
    assert.equal((await request('/admin/login',{method:'POST',body:login,originHeader:'https://evil.test'})).status,403);
    assert.equal(verified,0);
    assert.equal((await request('/admin/login',{method:'POST',body:{...login,password:'bad'}})).status,401);
    const response=await request('/admin/login',{method:'POST',body:login});
    assert.equal(response.status,200);
    const cookie=response.headers.get('set-cookie').split(';')[0];
    const status=await (await request('/admin/session',{cookie})).json();
    assert.equal(status.authenticated,true);const csrf=status.csrf;
    assert.equal((await request('/admin/database',{method:'POST',cookie,body:{uri}})).status,403);
    assert.equal((await request('/admin/database',{method:'POST',cookie,csrf,body:{uri},originHeader:'https://evil.test'})).status,403);
    assert.equal((await request('/admin/database',{method:'POST',cookie,csrf,body:{uri:uri+'&tls=false'}})).status,400);
    assert.equal(connections,0);
    busy=true;assert.equal((await request('/admin/database',{method:'POST',cookie,csrf,body:{uri}})).status,409);busy=false;
    assert.equal((await request('/admin/database',{method:'POST',cookie,csrf,body:{uri}})).status,200);
    assert.equal(connections,1);
    const state=await request('/api/state',{cookie,headers:{authorization:'secret','x-forwarded-for':'evil'}});
    assert.equal(state.headers.get('x-reviewer-cloud'),'1');assert.equal((await state.json()).mode,'admin');
    assert.equal(received[0].headers.cookie,undefined);assert.equal(received[0].headers.authorization,undefined);
    assert.equal(received[0].headers['x-forwarded-for'],undefined);
    assert.equal(received[0].headers['x-reviewer-internal-token'],'internal-fixture-token');
    const operation=await request('/api/tracking-control',{method:'POST',cookie,body:{paused:true},headers:{'x-reviewer-token':'nonce'}});
    assert.equal(operation.status,200);
    assert.equal(received.at(-1).headers.origin,'http://127.0.0.1:'+backendPort);
    assert.equal(received.at(-1).headers['x-reviewer-token'],'nonce');
    assert.equal((await request('/admin/logout',{method:'POST',cookie})).status,403);
    assert.equal((await request('/admin/logout',{method:'POST',cookie,csrf,body:{}})).status,200);
    assert.equal((await request('/api/state',{cookie})).status,401);
    for (let i=0;i<3;i++) assert.equal((await request('/admin/login',{method:'POST',body:{}})).status,401);
    assert.equal((await request('/admin/login',{method:'POST',body:login})).status,429);
  } finally {await close(gateway);await close(backend);}
});

test('cloud startup needs valid secrets and never starts a public HTTP listener',async()=>{
  await assert.rejects(startCloudAdmin({REVIEWER_PUBLIC_ORIGIN:'http://public.example'}));
  await assert.rejects(startCloudAdmin({REVIEWER_PUBLIC_ORIGIN:'https://example.test'}),/cloud:init/);
});
