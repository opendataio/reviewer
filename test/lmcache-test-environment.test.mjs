import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareLMCacheTests,missingNativeTestEnvironment} from '../lmcache-test-environment.mjs';
async function fixture(body) {
 const directory=await mkdtemp(join(tmpdir(),'reviewer-native-init-'));
 try {
  for(const file of ['setup_extensions/build_profiles/__init__.py','requirements/build.txt','requirements/common.txt','requirements/test.txt']) {
   await mkdir(join(directory,file,'..'),{recursive:true});await writeFile(join(directory,file),'NO_GPU_EXT');
  }
  return await body(directory);
 } finally {await rm(directory,{recursive:true,force:true});}
}
test('CPU recipe installs declared dependencies and builds inside each exact test checkout',()=>fixture(async directory=>{
 const env={VIRTUAL_ENV:join(directory,'private-python'),PATH:'/private/python/bin',SSL_CERT_FILE:'/trusted-ca'};
 await mkdir(env.VIRTUAL_ENV);
 const calls=[];
 const execute=async(binary,args,options)=>{calls.push({binary,args,options});return {stdout:''};};
 const ready=await prepareLMCacheTests('LMCache/LMCache','base',{cwd:directory,env},execute,'darwin');
 assert.equal(ready.NO_GPU_EXT,'1');assert.equal(ready.MAX_JOBS,'1');assert.equal(ready.SSL_CERT_FILE,'/trusted-ca');
 const install=calls.find(x=>x.args.includes('-r'));
 assert.deepEqual(install.args.filter((x,i,a)=>a[i-1]==='-r'),['requirements/build.txt','requirements/common.txt','requirements/test.txt']);
 assert.equal(install.options.cwd,directory);assert.equal(install.options.env.VIRTUAL_ENV,env.VIRTUAL_ENV);
 assert.ok(calls.some(x=>x.args.includes('--no-deps') && x.args.includes('--no-build-isolation') && x.args.includes('-e')));
 assert.ok(calls.some(x=>x.args.some(a=>a.includes('commonpath'))),'native origin is checked against this test checkout');
 assert.equal(env.NO_GPU_EXT,undefined,'caller environment is not mutated');
}));
test('identical requirements reuse installed dependencies but rebuild the native module',()=>fixture(async directory=>{
 const env={VIRTUAL_ENV:join(directory,'private-python')};
 await mkdir(env.VIRTUAL_ENV);
 let tree='tree-a',installed='packages-a',fail=false;
 const calls=[];
 const execute=async(binary,args)=>{
  calls.push(args);
  if (args.includes('HEAD:requirements')) return {stdout:tree};
  if (args.some(arg=>arg.includes('importlib.metadata'))) return {stdout:installed};
  if (fail && args.includes('-r')) throw Error('interrupted install');
  return {stdout:''};
 };
 const prepare=extra=>prepareLMCacheTests('LMCache/LMCache','base',{cwd:directory,env,...extra},execute,'darwin');
 await prepare();
 await prepare();
 assert.equal(calls.filter(args=>args.includes('-r')).length,1);
 assert.equal(calls.filter(args=>args.includes('-e')).length,2);
 installed='packages-b';
 await prepare();
 assert.equal(calls.filter(args=>args.includes('-r')).length,2);
 tree='tree-b';fail=true;
 await assert.rejects(prepare(),/interrupted install/);
 tree='tree-a';fail=false;
 await prepare();
 assert.equal(calls.filter(args=>args.includes('-r')).length,4);
 await prepare({reuseDependencies:false});
 assert.equal(calls.filter(args=>args.includes('-r')).length,5);
}));
test('changed build configuration is rejected before pip runs',()=>fixture(async directory=>{
 let pip=false;
 const execute=async(binary)=>{if(binary==='python3')pip=true;return {stdout:'requirements/test.txt\n'};};
 await assert.rejects(prepareLMCacheTests('LMCache/LMCache','base',{cwd:directory,env:{VIRTUAL_ENV:'/private'}},execute,'darwin'),/改变了测试初始化/);
 assert.equal(pip,false);
}));
test('other repositories and non-macOS deployments keep their existing setup',async()=>{
 const env={};const execute=()=>{throw Error('must not execute');};
 assert.equal(await prepareLMCacheTests('example/project','base',{env},execute,'darwin'),env);
 assert.equal(await prepareLMCacheTests('LMCache/LMCache','base',{env},execute,'linux'),env);
});
test('explicit missing-native skip is an environment gap, never a passing test or generic assertion failure',()=>{
 assert.equal(missingNativeTestEnvironment({testDetail:'Skipped: lmcache.lmcache_native extension is not available'}),true);
 assert.equal(missingNativeTestEnvironment({testDetail:'AssertionError: returned wrong value'}),false);
});
