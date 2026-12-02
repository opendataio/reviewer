import {storageExitCode} from './service-supervisor.mjs';
export function watchStorage(failure,{interval=1000}={}) {
  let ending=false;
  const recover=()=>{
    if(ending) return;
    ending=true;
    console.error('Reviewer database state cannot be confirmed; reconnecting with a fresh snapshot.');
    process.exit(storageExitCode);
  };
  // Preserve normal Node handling for unrelated exceptions.
  const monitor=error=>{if(error?.code==='REVIEWER_STORAGE_UNAVAILABLE' || failure()) recover();};
  process.on('uncaughtExceptionMonitor',monitor);
  const timer=setInterval(()=>{if(failure()) recover();},interval);
  timer.unref();
  return ()=>{clearInterval(timer);process.off('uncaughtExceptionMonitor',monitor);};
}
