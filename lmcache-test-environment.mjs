import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile,realpath,rm,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
const run=promisify(execFile);
export const missingNativeTestEnvironment = validation =>
  /Skipped:\s*lmcache\.lmcache_native extension is not available/.test(validation?.testDetail || '');

async function installLMCacheDependencies(requirements,options,execute,reuse) {
  const receipt=join(options.env.VIRTUAL_ENV,'.reviewer-lmcache-dependencies');
  const fingerprint=async()=>{
    // The requirements tree includes files referenced by -r or -c.
    const {stdout:tree}=await execute('git',['rev-parse','HEAD:requirements'],options);
    const {stdout:installed}=await execute('python3',['-I','-c',
      'import importlib.metadata as m,json,sys; print(json.dumps([sys.version,sorted((d.metadata.get("Name",""),d.version) for d in m.distributions() if d.metadata.get("Name","").lower()!="lmcache")]))'],options);
    return createHash('sha256').update(JSON.stringify([tree,installed])).digest('hex');
  };
  const previous=reuse && await readFile(receipt,'utf8').catch(()=>null);
  if (previous && previous===await fingerprint()) return;
  // A partial install can change packages even when pip exits unsuccessfully.
  await rm(receipt,{force:true});
  await execute('python3',['-I','-m','pip','install','--disable-pip-version-check','--no-cache-dir','--progress-bar','off',
    ...requirements.flatMap(file=>['-r',file])],options);
  if (reuse) await writeFile(receipt,await fingerprint(),{mode:0o600});
}

// This CPU recipe was validated on the exact LMCache candidate. It executes
// inside each disposable test checkout; no compiled module is borrowed from a
// different commit or the original author workspace.
export async function prepareLMCacheTests(repo,base,options,execute=run,platform=process.platform) {
  if(repo?.toLowerCase()!=='lmcache/lmcache' || platform!=='darwin') return options.env;
  const directory=options.cwd;
  const profile='setup_extensions/build_profiles/__init__.py';
  const source=await readFile(join(directory,profile),'utf8').catch(()=>null);
  if(!source?.includes('NO_GPU_EXT')) return options.env;
  if(!options.env.VIRTUAL_ENV) throw Error('LMCache test setup requires an isolated Python environment');
  const trusted=['requirements','pyproject.toml','setup.py','setup_extensions'];
  const {stdout:changed}=await execute('git',['diff','--name-only',base,'HEAD','--',...trusted],options);
  if(changed.trim()) throw Error('候选提交改变了测试初始化配置，不能直接复用基线构建配方');
  const requirements=['requirements/build.txt','requirements/common.txt','requirements/test.txt'];
  const root=await realpath(directory);
  for(const file of [profile,...requirements]) {
    if(await realpath(join(directory,file))!==join(root,file)) throw Error('测试初始化文件不能链接到 checkout 外部');
  }
  const env={...options.env,NO_GPU_EXT:'1',MAX_JOBS:'1',OMP_NUM_THREADS:'1',MKL_NUM_THREADS:'1',
    SETUPTOOLS_SCM_PRETEND_VERSION_FOR_LMCACHE:'0.0.0'};
  const local={...options,env,timeout:360000,maxBuffer:3*1024*1024};
  try {
    await installLMCacheDependencies(requirements,local,execute,options.reuseDependencies!==false);
  } catch(error) {throw Object.assign(error,{testEnvironmentFailure:true});}
  await execute('python3',['-I','-m','pip','install','--disable-pip-version-check','--no-deps','--no-build-isolation','-e','.'],local);
  const generator='lmcache/v1/transport/grpc/_proto_gen/_generate.py';
  if(await readFile(join(directory,generator)).then(()=>true,()=>false)) {
    const {stdout}=await execute('git',['diff','--name-only',base,'HEAD','--',generator],local);
    if(stdout.trim() || await realpath(join(directory,generator))!==join(root,generator))
      throw Error('候选提交改变了 proto 初始化脚本');
    await execute('python3',[generator],local);
  }
  await execute('python3',['-c',
    'import os,lmcache.lmcache_native as native; root=os.path.realpath(os.getcwd()); path=os.path.realpath(native.__file__); assert os.path.commonpath([root,path]) == root, path; print(path)'],local);
  return env;
}
