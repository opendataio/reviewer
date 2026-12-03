import {createServer, request as httpRequest} from 'node:http';
import {readFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {credentialStore, loginLimiter, passwordVerifier, sessions} from './cloud-security.mjs';
import {databaseController, validateMongoURI} from './cloud-runtime.mjs';

const assets=new Map([
  ['/admin/',['cloud-admin.html','text/html; charset=utf-8']],
  ['/admin/app.js',['cloud-admin.js','text/javascript; charset=utf-8']],
  ...['zh','en'].map(locale=>['/admin/locale-'+locale+'.js',['locale-'+locale+'.js','text/javascript; charset=utf-8']]),
  ['/admin/style.css',['cloud-admin.css','text/css; charset=utf-8']],
  ['/admin/manifest.webmanifest',['cloud-admin.webmanifest','application/manifest+json']],
  ['/admin/icon-192.png',['cloud-admin-192.png','image/png']],
  ['/admin/icon-512.png',['cloud-admin-512.png','image/png']],
]);
const json=(res,code,value)=>{res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
const redirect=(res,path)=>{res.writeHead(303,{Location:path});res.end();};

async function readBody(req,limit=8192) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw Error('Expected JSON.');
  let size=0;
  const chunks=[];
  for await (const chunk of req) {
    size+=chunk.length;
    if (size>limit) throw Error('Request is too large.');
    chunks.push(chunk);
  }
  const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!value || typeof value!=='object' || Array.isArray(value)) throw Error('Expected an object.');
  return value;
}

export function cloudOrigin(value) {
  let origin;
  try { origin=new URL(value); } catch { throw Error('Set REVIEWER_PUBLIC_ORIGIN to the public HTTPS origin.'); }
  const local=origin.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(origin.hostname);
  if ((!local && origin.protocol!=='https:') || origin.origin!==value || origin.username || origin.password)
    throw Error('REVIEWER_PUBLIC_ORIGIN must be an HTTPS origin, or HTTP on loopback for local development.');
  return {origin:value,host:origin.host,secure:!local,local};
}

export function createCloudServer({publicOrigin,username,verify,database,sessionLifetime,loginLimits}) {
  const site=cloudOrigin(publicOrigin);
  const auth=sessions({secure:site.secure,lifetime:sessionLifetime});
  const limiter=loginLimiter(loginLimits);
  let verifying=0;
  const server=createServer((req,res)=>{void handle(req,res).catch(()=>{
    if (!res.headersSent) json(res,400,{error:'Invalid request.'});
    else res.destroy();
  });});
  server.headersTimeout=15000;
  server.requestTimeout=20000;
  server.maxHeadersCount=64;
  async function handle(req,res) {
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    if (site.secure) res.setHeader('Strict-Transport-Security','max-age=31536000');
    if (req.headers.host!==site.host) return json(res,403,{error:'Invalid host.'});
    const url=new URL(req.url,site.origin);
    if (url.origin!==site.origin || !req.url.startsWith('/') || req.url.startsWith('//')) return json(res,403,{error:'Invalid URL.'});
    if (!['GET','POST','HEAD'].includes(req.method)) return json(res,405,{error:'Method not allowed.'});
    if (req.method==='POST' && (req.headers.origin!==site.origin ||
        ![undefined,'same-origin','none'].includes(req.headers['sec-fetch-site'])))
      return json(res,403,{error:'Invalid request origin.'});
    if (req.method==='GET' && url.pathname==='/health') return json(res,200,{ok:true,service:'reviewer-cloud-admin'});
    const session=auth.find(req);
    if (req.method==='GET' && url.pathname==='/admin/session')
      return json(res,200,session?{authenticated:true,username,csrf:session.csrf,...database.status()}:{authenticated:false});
    if (req.method==='POST' && url.pathname==='/admin/login') {
      const address=req.socket.remoteAddress;
      if (verifying>=4 || !limiter.accept(address)) {
        res.setHeader('Retry-After','900');
        return json(res,429,{error:'Too many login attempts. Try again later.'});
      }
      const input=await readBody(req,4096);
      verifying++;
      let valid;
      try {valid=await verify(input.username,input.password);} finally {verifying--;}
      if (!valid) return json(res,401,{error:'Invalid username or password.'});
      limiter.clear(address);
      res.setHeader('Set-Cookie',auth.create(req));
      return json(res,200,{ok:true});
    }
    if (assets.has(url.pathname) && req.method==='GET') {
      const [name,type]=assets.get(url.pathname);
      res.writeHead(200,{'Content-Type':type});
      return res.end(await readFile(new URL('public/'+name,import.meta.url)));
    }
    if (url.pathname==='/admin' && req.method==='GET') return redirect(res,'/admin/');
    if (!session) {
      if (req.method==='GET' && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/admin/')) return redirect(res,'/admin/');
      return json(res,401,{error:'Please sign in.',loginRequired:true});
    }
    if (req.method==='POST' && url.pathname.startsWith('/admin/')) {
      if (!auth.csrf(req,session)) return json(res,403,{error:'Invalid session token.'});
      if (url.pathname==='/admin/logout') {
        res.setHeader('Set-Cookie',auth.remove(req));
        return json(res,200,{ok:true});
      }
      if (url.pathname==='/admin/database') {
        if (database.status().connecting) return json(res,409,{error:'A database connection is already being tested.'});
        const {uri}=await readBody(req);
        try {if (uri) validateMongoURI(uri);} catch (error) {return json(res,400,{error:error.message});}
        if (!uri && !database.status().configured) return json(res,400,{error:'Enter a MongoDB connection string.'});
        const connected=await database.connect(uri);
        return json(res,connected?200:400,{ok:connected,...database.status()});
      }
    }
    if (url.pathname.startsWith('/admin/')) return json(res,404,{error:'Not found.'});
    const port=database.port();
    if (!port) {
      if (req.method==='GET' && !url.pathname.startsWith('/api/')) return redirect(res,'/admin/');
      return json(res,503,{error:'Database is not connected.',databaseSetup:true});
    }
    // Never forward browser credentials or user-controlled proxy headers to the loopback administrator.
    const headers={host:'127.0.0.1:'+port};
    if (database.token?.()) headers['x-reviewer-internal-token']=database.token();
    for (const name of ['content-type','accept','x-reviewer-token']) if (req.headers[name]) headers[name]=req.headers[name];
    if (req.method==='POST') headers.origin='http://127.0.0.1:'+port;
    // Buffer only bounded JSON bodies so aborted uploads cannot leave partial commands upstream.
    const data=req.method==='POST'?JSON.stringify(await readBody(req,256*1024)):undefined;
    if (data) headers['content-length']=Buffer.byteLength(data);
    const proxy=httpRequest({hostname:'127.0.0.1',port,path:url.pathname+url.search,method:req.method,headers},response=>{
      if (res.destroyed) return response.destroy();
      res.setHeader('X-Reviewer-Cloud','1');
      res.writeHead(response.statusCode,{'Content-Type':response.headers['content-type'] || 'application/json'});
      response.on('error',()=>res.destroy());
      response.pipe(res);
    });
    proxy.setTimeout(35000,()=>proxy.destroy());
    proxy.on('error',()=>{
      if (!res.headersSent) json(res,503,{error:'Administrator connection is unavailable.',databaseSetup:true});
      else res.destroy();
    });
    res.on('close',()=>proxy.destroy());
    proxy.end(data);
  }
  return server;
}

export async function startCloudAdmin(env=process.env) {
  const site=cloudOrigin(env.REVIEWER_PUBLIC_ORIGIN);
  const username=env.REVIEWER_ADMIN_USERNAME || 'admin';
  if (!env.REVIEWER_ADMIN_PASSWORD_HASH_FILE || !env.REVIEWER_CLOUD_KEY_FILE)
    throw Error('Configure REVIEWER_ADMIN_PASSWORD_HASH_FILE and REVIEWER_CLOUD_KEY_FILE. Run npm run cloud:init first.');
  const [passwordHash,key]=await Promise.all([
    readFile(env.REVIEWER_ADMIN_PASSWORD_HASH_FILE,'utf8'),readFile(env.REVIEWER_CLOUD_KEY_FILE,'utf8'),
  ]);
  const verify=passwordVerifier(passwordHash.trim(),username);
  const state=resolve(env.REVIEWER_STATE || '.reviewer-cloud');
  const store=await credentialStore(state,key.trim());
  const database=await databaseController({store,state:join(state,'admin-runtime'),caFile:env.REVIEWER_CLOUD_MONGODB_CA_FILE});
  const port=Number(env.REVIEWER_CLOUD_PORT || 8080);
  if (!Number.isInteger(port) || port<1 || port>65535) throw Error('Invalid REVIEWER_CLOUD_PORT.');
  const server=createCloudServer({publicOrigin:site.origin,username,verify,database});
  const host=site.local?(new URL(site.origin).hostname==='[::1]'?'::1':'127.0.0.1'):(env.REVIEWER_CLOUD_HOST || '0.0.0.0');
  await new Promise((resolve,reject)=>server.once('error',reject).listen(port,host,resolve));
  void database.connect();
  const close=async()=>{
    server.close();server.closeAllConnections();await database.close();
  };
  return {server,database,close};
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    const app=await startCloudAdmin();
    console.log('Reviewer cloud administrator listening. Open the configured public origin to sign in.');
    let stopping=false;
    for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{
      if (stopping) return;stopping=true;
      void app.close().then(()=>process.exit(0));
    });
  } catch {
    console.error('Could not start cloud administrator. Check the public origin, secret files, encryption key, state directory and port.');
    process.exitCode=1;
  }
}
