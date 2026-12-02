import {setTimeout as wait} from 'node:timers/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import {join,isAbsolute,sep} from 'node:path';
import {mkdir,writeFile,realpath} from 'node:fs/promises';
const run=promisify(execFile);
const installing=new Map();
const missingImport=error=>/No module named ['"]?[A-Za-z_]/.test(error.stderr || '');

// Only a registry requirement for pytest is accepted, never a URL, option, or
// package name inferred from an exception or PR text.
export function pytestRequirement(text='') {
  for(const line of text.split('\n')) {
    const match=line.trim().match(/^["']?(pytest(?:\s*(?:==|!=|~=|>=|<=|>|<)\s*[0-9][\w.*+!-]*(?:\s*,\s*(?:==|!=|~=|>=|<=|>|<)\s*[0-9][\w.*+!-]*)*)?)["']?\s*,?\s*(?:#.*)?$/);
    if(match) return match[1].replace(/\s/g,'');
  }
  return 'pytest';
}

export async function ensurePytest(state,options,requirement='pytest',execute=run,{isolated=false}={}) {
  const req=pytestRequirement(requirement);
  const probeOptions={...options,timeout:15000};
  if(!isolated) {
    try {await execute('python3',['-I','-c','import pytest'],probeOptions);return options.env;}
    catch(error) {if(!missingImport(error)) throw error;}
  }
  const {stdout}=await execute('python3',['-I','-c',
    'import json,sys,site; print(json.dumps([sys.executable,sys.prefix,site.getsitepackages()]))'],probeOptions);
  const [source,prefix,sites]=JSON.parse(stdout);
  if(!isAbsolute(source) || !Array.isArray(sites)) throw Error('Cannot identify validation Python');
  const key=createHash('sha256').update(JSON.stringify([source,prefix,sites,req])).digest('hex').slice(0,16);
  const directory=join(state,'validation-tools','pytest-'+key);
  const bin=join(directory,process.platform==='win32'?'Scripts':'bin');
  const python=join(bin,process.platform==='win32'?'python.exe':'python3');
  const env={...options.env,PATH:bin+':'+options.env.PATH,VIRTUAL_ENV:directory};
  const local={...options,env,timeout:15000};
  let pending=installing.get(directory);
  if(!pending) {
    pending=(async()=>{
      try {await execute(python,['-I','-c','import pytest'],local);return;}
      catch(error) {if(error.code!=='ENOENT' && !missingImport(error)) throw error;}
      await mkdir(join(state,'validation-tools'),{recursive:true,mode:0o700});
      await execute(source,['-I','-m','venv','--system-site-packages',directory],{...options,timeout:60000});
      // Retain packages in a configured parent venv (for example pinned Torch)
      // without installing into that venv or the system interpreter.
      const {stdout:library}=await execute(python,['-I','-c','import sysconfig; print(sysconfig.get_path("purelib"))'],local);
      const libraryPath=library.trim();
      if(!isAbsolute(libraryPath) || !(await realpath(libraryPath)).startsWith((await realpath(directory))+sep)) throw Error('Cannot identify isolated Python packages');
      const inherited=sites.filter(path=>typeof path==='string' && isAbsolute(path) && !/[\r\n]/.test(path));
      await writeFile(join(libraryPath,'reviewer-base-sites.pth'),inherited.join('\n')+'\n',{mode:0o600});
      for(let attempt=0;;attempt++) {
        try {
          await execute(python,['-I','-m','pip','install','--disable-pip-version-check','--no-cache-dir',req],{...local,timeout:180000});
          break;
        } catch(error) {
          if(attempt>=2 || !/IncompleteRead|Connection broken|Connection.*reset|ReadTimeout|timed out|Temporary failure|\b429\b|\b5\d\d\b/i.test(error.stderr || error.message)) throw error;
          await wait(1000*2**attempt);
        }
      }
      await execute(python,['-I','-c','import pytest'],local);
    })().finally(()=>installing.delete(directory));
    installing.set(directory,pending);
  }
  await pending;
  return env;
}
