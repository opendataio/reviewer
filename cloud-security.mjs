import {createCipheriv, createDecipheriv, createHash, randomBytes, scrypt, timingSafeEqual} from 'node:crypto';
import {mkdir, readFile, rename, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';

const derive = promisify(scrypt);
const passwordOptions = {N:32768, r:8, p:1, maxmem:64*1024*1024};
const digest = value => createHash('sha256').update(value).digest();
const same = (a, b) => timingSafeEqual(digest(a), digest(b));

export async function hashPassword(password) {
  if (typeof password!=='string' || password.length<12 || password.length>1024)
    throw Error('Use a password between 12 and 1024 characters.');
  const salt=randomBytes(16).toString('hex');
  const key=await derive(password,salt,64,passwordOptions);
  return 'scrypt-v1:'+salt+':'+key.toString('hex');
}

export function passwordVerifier(encoded, username) {
  if (!/^scrypt-v1:[a-f0-9]{32}:[a-f0-9]{128}$/.test(encoded) || !/^[\w.@-]{1,100}$/.test(username))
    throw Error('Invalid cloud administrator login configuration.');
  const [,salt,key]=encoded.split(':');
  return async (name,password) => {
    if (typeof name!=='string' || typeof password!=='string' || name.length>100 || password.length>1024) return false;
    const actual=await derive(password,salt,64,passwordOptions);
    return timingSafeEqual(actual,Buffer.from(key,'hex')) && same(name,username);
  };
}

export function sessions({secure, lifetime=8*60*60*1000, now=Date.now}={}) {
  const entries=new Map();
  const cookieName=secure?'__Host-reviewer-session':'reviewer-dev-session';
  const cookie=(value,age)=>`${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure?'; Secure':''}`;
  function sweep() {
    for (const [id,session] of entries) if (session.expires<=now()) entries.delete(id);
  }
  function find(req) {
    sweep();
    const values=String(req.headers.cookie || '').split(';').map(item=>item.trim());
    const token=values.find(item=>item.startsWith(cookieName+'='))?.slice(cookieName.length+1);
    return token && /^[a-f0-9]{64}$/.test(token)?entries.get(digest(token).toString('hex')):undefined;
  }
  return {
    find,
    create(req) {
      this.remove(req);
      sweep();
      if (entries.size>=128) entries.delete(entries.keys().next().value);
      const token=randomBytes(32).toString('hex');
      entries.set(digest(token).toString('hex'),{csrf:randomBytes(32).toString('hex'),expires:now()+lifetime});
      return cookie(token,Math.floor(lifetime/1000));
    },
    remove(req) {
      const session=find(req);
      for (const [id,value] of entries) if (value===session) entries.delete(id);
      return cookie('',0);
    },
    csrf(req,session) {
      const token=req.headers['x-reviewer-csrf'];
      return session && typeof token==='string' && token.length===64 && same(token,session.csrf);
    },
  };
}

export async function credentialStore(directory, encodedKey) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(encodedKey) || Buffer.from(encodedKey,'base64').length!==32)
    throw Error('Cloud encryption key must be a base64-encoded 32-byte key.');
  const key=Buffer.from(encodedKey,'base64');
  const file=join(directory,'cloud-mongodb.enc.json');
  await mkdir(directory,{recursive:true,mode:0o700});
  return {
    async read() {
      let source;
      try { source=await readFile(file,'utf8'); } catch (error) { if (error.code==='ENOENT') return null; throw error; }
      try {
        const data=JSON.parse(source);
        if (data.version!==1) throw Error();
        const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(data.iv,'base64'));
        decipher.setAAD(Buffer.from('reviewer-cloud-mongodb-v1'));
        decipher.setAuthTag(Buffer.from(data.tag,'base64'));
        return Buffer.concat([decipher.update(Buffer.from(data.data,'base64')),decipher.final()]).toString('utf8');
      } catch { throw Error('Cannot decrypt cloud database configuration. Restore the original encryption key and configuration.'); }
    },
    async write(uri) {
      const iv=randomBytes(12);
      const cipher=createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(Buffer.from('reviewer-cloud-mongodb-v1'));
      const data=Buffer.concat([cipher.update(uri,'utf8'),cipher.final()]);
      const temp=file+'.'+randomBytes(8).toString('hex')+'.tmp';
      await writeFile(temp,JSON.stringify({version:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),
        data:data.toString('base64')})+'\n',{flag:'wx',mode:0o600});
      await rename(temp,file);
    },
  };
}

export function loginLimiter({now=Date.now, limit=10, windowMs=15*60000}={}) {
  const attempts=new Map();
  return {
    accept(address) {
      for (const [key,value] of attempts) if (value.expires<=now()) attempts.delete(key);
      const entry=attempts.get(address) || {count:0,expires:now()+windowMs};
      if (entry.count>=limit || (!attempts.has(address) && attempts.size>=4096)) return false;
      entry.count++;
      attempts.set(address,entry);
      return true;
    },
    clear(address) { attempts.delete(address); },
  };
}
