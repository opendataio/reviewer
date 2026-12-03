import {storageExitCode} from './service-supervisor.mjs';
export function watchStorage(failure,{interval=1000,schedule}={}) {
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
  const tick=()=>{if(failure()) recover();};
  const stop=schedule?schedule('databaseRecovery',interval,tick,{immediate:false}):
    (()=>{const timer=setInterval(tick,interval);timer.unref();return ()=>clearInterval(timer);})();
  return ()=>{stop();process.off('uncaughtExceptionMonitor',monitor);};
}
