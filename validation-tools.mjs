import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {mkdir,symlink} from 'node:fs/promises';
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

export async function validationPython(state,options,minimum=[3,12],execute=run) {
  const probe=async binary=>{
    try {
      const {stdout}=await execute(binary,['-I','-c','import json,sys;print(json.dumps([sys.executable,*sys.version_info[:2]]))'],{...options,timeout:5000});
      const [path,major,minor]=JSON.parse(stdout);
      return major>minimum[0] || major===minimum[0] && minor>=minimum[1] ? path : null;
    } catch {return null;}
  };
  if(await probe('python3')) return options.env;
  const candidates=['/opt/homebrew/opt/python@3.12/bin/python3.12','/opt/homebrew/bin/python3.12',
    '/usr/local/bin/python3.12','/usr/bin/python3.12'];
  try {
    const {stdout}=await execute('uv',['python','find','--no-python-downloads','3.12'],{...options,timeout:5000,
      env:{...options.env,HOME:process.env.HOME}});
    candidates.unshift(stdout.trim());
  } catch {}
  for(const binary of candidates) {
    const target=await probe(binary);
    if(!target) continue;
    const key=createHash('sha256').update(target).digest('hex').slice(0,12);
    const bin=join(state,'validation-tools','python-'+key,'bin');
    await mkdir(bin,{recursive:true,mode:0o700});
    for(const name of ['python','python3']) await symlink(target,join(bin,name)).catch(error=>{if(error.code!=='EEXIST') throw error;});
    const env={...options.env,PATH:bin+':'+options.env.PATH};
    const checked=await execute(join(bin,'python3'),['-I','-c','import sys;print(sys.version)'],{...options,env,timeout:5000});
    if(!checked.stdout.trim()) throw Error('验证 Python 无法启动');
    return env;
  }
  throw Object.assign(Error('执行器缺少 Python '+minimum.join('.')+'+；不能用旧解释器判断 PR 代码失败'),{authorKind:'environment'});
}
