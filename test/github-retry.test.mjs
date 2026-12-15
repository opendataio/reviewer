import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {runInJob} from '../job-context.mjs';
import {transientActivity} from '../retention-policy.mjs';
import {setLanguage,text,translate} from '../public/i18n.js';

const directory=await mkdtemp(join(tmpdir(),'reviewer-github-retry-'));
const calls=join(directory,'calls');
after(()=>rm(directory,{recursive:true,force:true}));
process.env.PATH=directory+delimiter+process.env.PATH;
process.env.FIXTURE_GH_CALLS=calls;
await writeFile(join(directory,'gh'),String.raw`#!/usr/bin/env node
const {appendFileSync,existsSync,readFileSync}=require('node:fs');
let key=process.argv[5];
if(key==='graphql'){
  const {query}=JSON.parse(readFileSync(0,'utf8'));
  key=query.includes('viewer{login}')?'viewer':query.includes('search(type:ISSUE')?'search':
    'graphql-'+(query.startsWith('query')?'query':'mutation');
}
if(key.startsWith('notifications?')) key='notifications';
const path=process.env.FIXTURE_GH_CALLS;
const prior=existsSync(path)?readFileSync(path,'utf8').split('\n').filter(call=>call===key).length:0;
appendFileSync(path,key+'\n');
if(key==='unauthorized'){
  console.error('gh: Bad credentials (HTTP 401) ghp_fixture-secret');
  process.exit(1);
}
if(key==='viewer') {
  console.log('{"data":{"viewer":{"login":"fixture-reviewer"}}}');
} else if(key==='search') {
  console.log('{"data":{"search":{"nodes":[]}}}');
} else if(key==='notifications' && prior>=3) {
  console.log('[[]]');
} else if(key==='temporary' && prior>=2 || key==='graphql-query' && prior>=1) {
  console.log('{"ok":true}');
} else {
  console.error('Post "https://api.github.com/graphql": EOF ghp_fixture-secret');
  process.exit(1);
}
`,{mode:0o700});
const {gh,githubFailureReason}=await import('../github.mjs');

const tally=async key=>(await readFile(calls,'utf8')).trim().split('\n').filter(call=>call===key).length;

test('temporary REST and GraphQL reads retry, without replaying writes',async()=>{
  assert.deepEqual(await gh('temporary'),{ok:true});
  assert.equal(await tally('temporary'),3);
  assert.deepEqual(await gh('graphql',{query:'query { viewer { login } }'}),{ok:true});
  assert.equal(await tally('graphql-query'),2);
  await assert.rejects(gh('graphql',{query:'mutation { example }'}),error=>{
    assert.ok(error.retryable && transientActivity(error.message));
    assert.equal(error.message,text('github.connectionEOF','zh'));
    setLanguage('en');
    assert.equal(translate('LMCache/LMCache#7115 · '+error.message),'LMCache/LMCache#7115 · '+text('github.connectionEOF','en'));
    return true;
  });
  assert.equal(await tally('graphql-mutation'),1);
  await assert.rejects(gh('write',{body:'comment'}),{retryable:true});
  assert.equal(await tally('write'),1);
});

test('authentication errors keep their status and expose a localized reason without raw output',async()=>{
  await assert.rejects(gh('unauthorized'),error=>{
    assert.equal(error.message,'GitHub 401');
    assert.equal(githubFailureReason(error),'GitHub HTTP 401 · '+text('github.authentication','zh'));
    assert.ok(!error.retryable);
    return true;
  });
  assert.equal(await tally('unauthorized'),1);
});

test('cancelled jobs do not launch another read',async()=>{
  const controller=new AbortController();
  await assert.rejects(runInJob({signal:controller.signal,account:()=>setTimeout(()=>controller.abort(),25)},
    ()=>gh('cancel',{},false,{method:'GET'})), {name:'AbortError'});
  assert.equal(await tally('cancel'),1);
});

test('queue sync clears its previous error after recovery without recording poll failures as activity',async()=>{
  const config=JSON.parse(await readFile(new URL('../config.example.json',import.meta.url),'utf8'));
  config.defaults.scan=true;
  config.defaults.repos=['example/project'];
  process.env.REVIEWER_STATE=directory;
  process.env.REVIEWER_CONFIG=join(directory,'config.json');
  process.env.REVIEWER_MODE='reviewer';
  process.env.REVIEWER_STORAGE='sqlite';
  await writeFile(process.env.REVIEWER_CONFIG,JSON.stringify(config));
  const {poll,status}=await import('../review.mjs');
  const {list}=await import('../store.mjs');
  const run=()=>runInJob({signal:new AbortController().signal,account:()=>{}},poll);
  assert.deepEqual(await run(),{status:'failed',summary:'failed'});
  assert.equal(status.githubError,text('github.notifications','zh')+' · '+text('github.connectionEOF','zh'));
  assert.equal(await tally('notifications'),3);
  const recovered=run();
  assert.ok(status.githubError);
  await recovered;
  assert.equal(status.githubError,'');
  assert.equal(await tally('notifications'),4);
  assert.deepEqual(list('activity'),[]);
});
