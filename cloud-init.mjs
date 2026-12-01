import {randomBytes} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {emitKeypressEvents} from 'node:readline';
import {hashPassword} from './cloud-security.mjs';

async function password(prompt) {
  process.stdout.write(prompt);
  emitKeypressEvents(process.stdin);
  process.stdin.setRawMode(true);process.stdin.resume();
  return new Promise((resolve,reject)=>{
    let value='';
    function finish(error) {
      process.stdin.removeListener('keypress',key);process.stdin.setRawMode(false);process.stdin.pause();
      process.stdout.write('\n');error?reject(error):resolve(value);
    }
    function key(text,info) {
      if (info?.ctrl && info.name==='c') return finish(Error('Cancelled.'));
      if (info?.name==='return') return finish();
      if (info?.name==='backspace') value=value.slice(0,-1);
      else if (text && !info?.ctrl && !/[\r\n\x00-\x1f]/.test(text) && value.length<1025) value+=text;
    }
    process.stdin.on('keypress',key);
  });
}

try {
  const directory=resolve(process.argv[2] || 'cloud-secrets');
  let value;
  if (process.stdin.isTTY) {
    value=await password('Administrator password (at least 12 characters): ');
    if (value!==await password('Confirm password: ')) throw Error('Passwords did not match.');
  } else {
    const chunks=[];let size=0;
    for await (const chunk of process.stdin) {size+=chunk.length;if (size>4096) throw Error('Password input is too large.');chunks.push(chunk);}
    value=Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/,'');
  }
  const hash=await hashPassword(value);
  await mkdir(directory,{mode:0o700});
  // Never overwrite a key: losing it makes an existing database configuration unreadable.
  await writeFile(join(directory,'encryption-key'),randomBytes(32).toString('base64')+'\n',{flag:'wx',mode:0o600});
  await writeFile(join(directory,'password-hash'),hash+'\n',{flag:'wx',mode:0o600});
  console.log('Created cloud secret files. Keep the encryption key outside the application data backup.');
} catch (error) {
  console.error(error.code==='EEXIST'?'Secret files already exist. Use a new directory; existing secrets were not overwritten.':error.message);
  process.exitCode=1;
}
