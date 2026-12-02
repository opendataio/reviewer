import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {followThrough,contextSymbols,transientPublicationFailure,awaitingAuthorEvidence,authorCheckEvidence,retainAuthorHold} from '../follow-through.mjs';
import {preCommitCommand} from '../validation-tools.mjs';
const pr={phase:'needs',canPush:true,behind:true,intervention:{kind:'operation',detail:'pre-commit 未通过 · spawn pre-commit ENOENT',fingerprint:'head/base'}};
const options={fingerprint:'head/base',now:1000};
test('missing tool and insufficient-context holds continue with fresh evidence and bounded backoff',()=>{
  assert.equal(followThrough(pr,'auto',options).action,'rebase');
  const noFix={...pr,behind:false,intervention:{...pr.intervention,kind:'noFix',detail:'Missing `ping_registered` context'}};
  assert.equal(followThrough(noFix,'auto',options),null);
  assert.equal(awaitingAuthorEvidence(noFix,options.fingerprint),true);
  const waiting={...pr,followThrough:{fingerprint:'head/base',attempts:3,nextAt:2000}};
  assert.equal(followThrough(waiting,'auto',options).due,false);
  assert.equal(followThrough(waiting,'auto',{...options,now:2000}).due,true);
  assert.equal(followThrough({...waiting,followThrough:{...waiting.followThrough,attempts:99}},'auto',options).delay,6*3600000);
  assert.deepEqual(contextSymbols('Missing `ping_registered`; ignore `../../secrets` and `ping_registered`'),['ping_registered']);
});
test('reassessment never overrides user intent, authorization, scope or push budget',()=>{
  for(const change of [{paused:true},{protectedIntent:true},{canPush:false},{phase:'closed'},{phase:'old'},{autoCount:10},
    ...['patchScope','publish','protected','limit','manual','branch'].map(kind=>({intervention:{...pr.intervention,kind}})),
    {intervention:{...pr.intervention,detail:'GitHub 403'}},
    {intervention:{...pr.intervention,detail:'PR diff 包含 AGENTS.md'}}]) {
    assert.equal(followThrough({...pr,...change},'auto',options),null,JSON.stringify(change));
  }
  assert.equal(followThrough(pr,'observe',options),null);
  assert.equal(followThrough(pr,'draft',options),null);
  assert.equal(followThrough(pr,'auto',{...options,fingerprint:'new-head'}),null);
});
test('use configured Python module when pre-commit executable is missing',async()=>{
  const execute=async(binary,args)=>{
    if(binary==='pre-commit') throw Object.assign(Error('not found'),{code:'ENOENT'});
    assert.equal(binary,'python3');assert.deepEqual(args,['-I','-m','pre_commit','--version']);
  };
  assert.deepEqual(await preCommitCommand('/unused',{env:{}},execute),['python3',['-I','-m','pre_commit']]);
});
test('repair absent pre-commit in isolated venv, without replacing validation Python or bypassing hooks',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-tools-test-'));
  const calls=[];
  let installed=false;
  const execute=async(binary,args)=>{
    calls.push([binary,args]);
    if(binary==='pre-commit') throw Object.assign(Error(),{code:'ENOENT'});
    if(args.includes('--version') && !installed) throw Object.assign(Error(),{stderr:'No module named pre_commit'});
    if(args.includes('install')) installed=true;
    return {stdout:'ok'};
  };
  try {
    const [binary,args]=await preCommitCommand(state,{env:{PATH:'/chosen/python/bin'}},execute);
    assert.equal(binary,join(state,'validation-tools','pre-commit',process.platform==='win32'?'Scripts/python.exe':'bin/python'));
    assert.deepEqual(args,['-I','-m','pre_commit']);
    assert.ok(calls.some(([tool,args])=>tool==='python3' && args[0]==='-m' && args[1]==='venv'));
    assert.ok(calls.some(([,args])=>args.includes('install') && args.at(-1)==='pre-commit'));
  } finally {await rm(state,{recursive:true,force:true});}
});
test('existing tool errors are surfaced, never hidden by installing another copy',async()=>{
  await assert.rejects(preCommitCommand('/unused',{},async()=>{throw Object.assign(Error('bad interpreter'),{code:1});}),/bad interpreter/);
});

test('transient publication failures remain recoverable without reopening authorization failures',()=>{
  for(const message of ['GitHub 503','GitHub 请求失败','GitHub 429','fetch failed','ECONNRESET'])
    assert.equal(transientPublicationFailure(message),true);
  for(const message of ['GitHub 403','GitHub 422','评论结构无效','GitHub 401 network'])
    assert.equal(transientPublicationFailure(message),false);
});

test('old Python is replaced with a verified private shim, without changing global or project configuration',async()=>{
  const {validationPython}=await import('../validation-tools.mjs');
  const state=await mkdtemp(join(tmpdir(),'reviewer-python-test-'));
  const env={PATH:'/usr/bin',HOME:'/isolated/validator-home'};
  const execute=async(binary,args)=>{
    if(binary==='uv') throw Error('not installed');
    if(binary==='python3') return {stdout:JSON.stringify(['/usr/bin/python3',3,9])};
    if(binary==='/opt/homebrew/opt/python@3.12/bin/python3.12') return {stdout:JSON.stringify([binary,3,12])};
    if(binary.endsWith('/bin/python3')) return {stdout:'3.12.9'};
    throw Error('unexpected probe');
  };
  try {
    const result=await validationPython(state,{env},[3,12],execute);
    assert.ok(result.PATH.startsWith(state+'/validation-tools/python-'));
    assert.equal(result.HOME,env.HOME);
    assert.equal(env.PATH,'/usr/bin');
  } finally {await rm(state,{recursive:true,force:true});}
});

test('obsolete truncated pre-commit evidence gets one immediate retry, then respects backoff',()=>{
  const candidate={...pr,intervention:{...pr.intervention,detail:'pre-commit 未通过 · SPDX..........Passed'},
    followThrough:{fingerprint:'head/base',attempts:4,nextAt:2000}};
  const recovered=followThrough(candidate,'auto',options);
  assert.equal(recovered.due,true);
  assert.equal(recovered.attempts,0);
  assert.equal(followThrough({...candidate,paused:true},'auto',options),null);
  assert.equal(followThrough({...candidate,localValidation:{summary:'new failure'}},'auto',options).due,false);
  candidate.followThrough.retryRevision=recovered.retryRevision;
  assert.equal(followThrough(candidate,'auto',options).due,false);
});


test('a no-fix result sleeps across poll ticks and wakes on new completed evidence',()=>{
  const running={name:'k3',status:'IN_PROGRESS',detailsUrl:'run/1'};
  const passed={...running,status:'COMPLETED',conclusion:'SUCCESS'};
  const hold={kind:'noFix',fingerprint:'head/base',detail:'No actionable changes'};
  const waiting=authorCheckEvidence([running],{state:'running'});
  const migrated=retainAuthorHold(hold,'head/base',waiting);
  assert.equal(migrated.checkEvidence,waiting);
  assert.deepEqual(retainAuthorHold(migrated,'head/base',authorCheckEvidence([{...running,status:'QUEUED'}])),migrated);
  assert.equal(retainAuthorHold(migrated,'head/base',authorCheckEvidence([passed])),null);
  assert.equal(retainAuthorHold(migrated,'new-head',waiting),null);
  assert.equal(authorCheckEvidence([passed,running,passed]),authorCheckEvidence([running,passed]));
});
