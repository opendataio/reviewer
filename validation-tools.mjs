import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {mkdir} from 'node:fs/promises';
const run=promisify(execFile);
let provision;
// Install only the known validation tool in a worker-owned venv. Repository
// hooks and tests still run normally; failures are never turned into passes.
export async function preCommitCommand(state,options,execute=run) {
  try {await execute('pre-commit',['--version'],options);return ['pre-commit',[]];}
  catch(error) {if(error.code!=='ENOENT') throw error;}
  try {await execute('python3',['-I','-m','pre_commit','--version'],options);return ['python3',['-I','-m','pre_commit']];}
  catch(error) {if(!/No module named ['"]?pre_commit/.test(error.stderr || '')) throw error;}
  const directory=join(state,'validation-tools','pre-commit');
  const python=join(directory,process.platform==='win32'?'Scripts/python.exe':'bin/python');
  provision ??= (async()=>{
    try {await execute(python,['-I','-m','pre_commit','--version'],options);return;}
    catch(error) {if(error.code!=='ENOENT' && !/No module named ['"]?pre_commit/.test(error.stderr || '')) throw error;}
    await mkdir(join(state,'validation-tools'),{recursive:true,mode:0o700});
    await execute('python3',['-m','venv',directory],options);
    await execute(python,['-I','-m','pip','install','--disable-pip-version-check','pre-commit'],{...options,timeout:180000});
    await execute(python,['-I','-m','pre_commit','--version'],options);
  })().finally(()=>{provision=undefined;});
  await provision;
  return [python,['-I','-m','pre_commit']];
}
