import {storageExitCode} from './service-supervisor.mjs';
// The child owns a dedicated process group. A killed supervisor must not leave
// an executor (or its subprocesses) behind when launchd starts a replacement.
process.once('disconnect',()=>{
  if(process.platform!=='win32') process.kill(-process.pid,'SIGKILL');
  else process.exit(storageExitCode);
});
try {await import('./server.mjs');}
catch(error) {
  if(error?.code==='REVIEWER_STORAGE_UNAVAILABLE') {
    console.error('Reviewer database connection unavailable; waiting to reconnect.');
    process.exit(storageExitCode);
  }
  throw error;
}
