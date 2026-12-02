import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {ensurePytest,pytestRequirement} from '../pytest-environment.mjs';
const run=promisify(execFile);
test('only a plain pytest registry requirement is accepted',()=>{
  assert.equal(pytestRequirement('numpy\npytest>=8.1,<9 # tests\n'), 'pytest>=8.1,<9');
  assert.equal(pytestRequirement('  "pytest==8.3.5",'),'pytest==8.3.5');
  for(const text of ['pytest @ https://untrusted.test/pkg','pytest-xdist==1','--index-url https://untrusted.test','pytest; os_name == "x"'])
    assert.equal(pytestRequirement(text),'pytest');
});
test('an available pytest keeps the selected validation environment',async()=>{
  const env={PATH:'/chosen/python/bin'};
  assert.equal(await ensurePytest('/unused',{env},'pytest',async()=>({stdout:''})),env);
});
test('non-import failures are not hidden by a package installation',async()=>{
  await assert.rejects(ensurePytest('/unused',{env:{}},'pytest',async()=>{throw Error('interpreter crashed');}),/interpreter crashed/);
});

test('real missing pytest is installed in isolation, retains parent packages, reruns tests and preserves failures',{
  skip:!process.env.REVIEWER_TEST_PYTHON && 'Set REVIEWER_TEST_PYTHON to run the real venv/pip integration',timeout:180000,
},async()=>{
  const temporary=await mkdtemp(join(tmpdir(),'reviewer-pytest-'));
  try {
    const base=join(temporary,'base');
    await run(process.env.REVIEWER_TEST_PYTHON,['-m','venv',base]);
    const bin=join(base,'bin'),python=join(bin,'python3');
    const env={...process.env,PATH:bin+':'+process.env.PATH};
    await assert.rejects(run(python,['-I','-c','import pytest'],{env}),/No module named 'pytest'/);
    const {stdout:lib}=await run(python,['-I','-c','import sysconfig;print(sysconfig.get_path("purelib"))']);
    await writeFile(join(lib.trim(),'reviewer_parent_marker.py'),'VALUE = 42\n');
    const options={cwd:temporary,env};
    const managed=await ensurePytest(temporary,options,'pytest>=8,<9');
    assert.notEqual(managed.PATH,env.PATH);
    await run('python3',['-I','-c','import pytest, reviewer_parent_marker; assert reviewer_parent_marker.VALUE == 42'],{env:managed});
    await assert.rejects(run(python,['-I','-c','import pytest'],{env}),/No module named 'pytest'/,
      'the selected parent interpreter is unchanged');
    const passing=join(temporary,'test_pass.py');
    await writeFile(passing,'import reviewer_parent_marker\ndef test_value():\n    assert reviewer_parent_marker.VALUE == 42\n');
    assert.match((await run('python3',['-m','pytest','-q',passing],{env:managed})).stdout,/1 passed/);
    await writeFile(passing,'def test_value():\n    assert False\n');
    await assert.rejects(run('python3',['-m','pytest','-q',passing],{env:managed}),error=>error.code===1 && /1 failed/.test(error.stdout));
    let installed=false;
    await ensurePytest(temporary,options,'pytest>=8,<9',async(binary,args,opts)=>{
      if(args.includes('install')) installed=true;
      return run(binary,args,opts);
    });
    assert.equal(installed,false,'the existing isolated environment is reused without pip');
  } finally {await rm(temporary,{recursive:true,force:true});}
});

test('download failure retries the isolated install and a recovered environment is reused',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-pytest-retry-'));
  let installed=false,attempts=0;
  const missing=()=>Object.assign(Error('missing'),{stderr:"No module named 'pytest'"});
  const execute=async(binary,args)=>{
    if(args.includes('import pytest')) {if(binary==='python3' || !installed) throw missing();return {stdout:''};}
    if(args.some(x=>x.includes('site.getsitepackages'))) return {stdout:JSON.stringify(['/usr/bin/python3','/usr',[]])};
    if(args.includes('venv')) {await mkdir(args.at(-1),{recursive:true});return {stdout:''};}
    if(args.some(x=>x.includes('sysconfig.get_path'))) {
      const lib=join(binary.split('/bin/')[0],'lib');await mkdir(lib,{recursive:true});return {stdout:lib};
    }
    if(args.includes('install')) {
      attempts++;assert.ok(binary.startsWith(state+'/validation-tools/'));
      assert.equal(args.at(-1),'pytest');
      if(attempts===1) throw Object.assign(Error('download interrupted'),{stderr:'IncompleteRead'});
      installed=true;
    }
    return {stdout:''};
  };
  try {
    await ensurePytest(state,{env:{PATH:'/usr/bin'}},'pytest',execute);
    assert.equal(attempts,2);
    await ensurePytest(state,{env:{PATH:'/usr/bin'}},'pytest',execute);
    assert.equal(attempts,2);
  } finally {await rm(state,{recursive:true,force:true});}
});
