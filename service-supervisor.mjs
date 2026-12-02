import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export const storageExitCode=75;
export function supervise({entry=fileURLToPath(new URL('./service-child.mjs',import.meta.url)),
  env=process.env,minDelay=2000,maxDelay=60000,stableAfter=60000}={}) {
  let child,timer,stopping=false,attempt=0,started=0;
  let finish;
  const done=new Promise(resolve=>{finish=resolve;});
  const signal=(processHandle,kind)=>{
    try {
      if(!processHandle.pid) return;
      if(process.platform==='win32') processHandle.kill(kind);
      else process.kill(-processHandle.pid,kind);
    } catch(error) {if(error.code!=='ESRCH') throw error;}
  };
  function launch() {
    if(stopping) return;
    started=Date.now();
    child=spawn(process.execPath,[...process.execArgv.filter(arg=>/^--(?:max-old-space-size|max-semi-space-size|stack-size)=/.test(arg)),entry],{
      env,detached:process.platform!=='win32',stdio:['inherit','inherit','inherit','ipc'],
    });
    const current=child;
    current.once('error',()=>{if(!stopping) finish(1);});
    current.once('exit',(code)=>{
      // All old asynchronous jobs must be gone before a fresh state is loaded.
      signal(current,'SIGKILL');
      if(stopping) {finish(0);return;}
      if(code!==storageExitCode) {finish(code || 1);return;}
      if(Date.now()-started>=stableAfter) attempt=0;
      const delay=Math.min(maxDelay,minDelay*2**Math.min(attempt++,10));
      console.error('Reviewer database unavailable; reconnecting in '+Math.round(delay/1000)+'s.');
      timer=setTimeout(launch,delay);
    });
  }
  async function stop() {
    if(stopping) return done;
    stopping=true;clearTimeout(timer);
    if(!child || child.exitCode!==null || child.signalCode!==null) finish(0);
    else {
      const current=child;
      signal(current,'SIGTERM');
      const force=setTimeout(()=>signal(current,'SIGKILL'),5000);
      force.unref();
      current.once('exit',()=>clearTimeout(force));
    }
    return done;
  }
  launch();
  return {done,stop};
}
