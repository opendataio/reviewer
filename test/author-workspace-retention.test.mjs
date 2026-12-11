import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp,mkdir,readdir,rm,symlink,utimes,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {authorWorkspaceRetention,checkedAuthorWorkspaceRetention,retainedAuthorWorkspaces} from '../author-workspace-retention.mjs';

const hour=3600000;
async function fixture(t) {
  const parent=await mkdtemp(join(tmpdir(),'reviewer-author-gc-'));
  t.after(()=>rm(parent,{recursive:true,force:true}));
  const root=join(parent,'author-jobs');
  await mkdir(root);
  const now=Date.now();
  async function checkout(name,age=0,bytes=0) {
    const path=join(root,name);
    await mkdir(path);
    if (bytes) await writeFile(join(path,'content'),randomBytes(bytes));
    await utimes(path,new Date(now-age*hour),new Date(now-age*hour));
    return path;
  }
  return {parent,root,now,checkout};
}

test('workspace cleanup drains expired and excess checkouts while preserving unpublished work',async t=>{
  const {root,parent,now,checkout}=await fixture(t);
  const protectedCandidate=await checkout('pr-1-aaaaaa',64);
  await checkout('pr-2-bbbbbb',1);
  await checkout('pr-3-cccccc',2);
  await checkout('pr-4-dddddd',60);
  const unrelated=await checkout('unrelated',60);
  await mkdir(join(parent,'other'));
  await symlink(join(parent,'other'),join(root,'pr-5-eeeeee'),'dir');
  const rows=[
    {head:'head',baseSha:'base',candidate:{source:'head',base:'base',head:'draft',directory:protectedCandidate}},
    {pendingPublish:{head:'pending'},workspace:protectedCandidate},
    {head:'new',baseSha:'base',candidate:{source:'old',base:'base',head:'stale',directory:unrelated}},
  ];
  const gc=authorWorkspaceRetention(root,checkedAuthorWorkspaceRetention({maxEntries:2}),{
    clock:()=>now,busy:()=>false,protectedPaths:()=>retainedAuthorWorkspaces(rows),
  });
  assert.deepEqual(await gc.sweep(),{status:'done',summary:'authorWorkspacesClean',count:2});
  assert.deepEqual((await readdir(root)).sort(),['pr-1-aaaaaa','pr-2-bbbbbb','pr-5-eeeeee','unrelated']);
  assert.deepEqual(await gc.sweep(),{status:'done',summary:'authorWorkspacesClean',count:0});
});

test('byte budget uses disk allocation and protects a recoverable publish',async t=>{
  const {root,now,checkout}=await fixture(t);
  const protectedJob=await checkout('pr-1-aaaaaa',1,2*1024*1024);
  await checkout('pr-2-bbbbbb',2,2*1024*1024);
  const retention=authorWorkspaceRetention(root,checkedAuthorWorkspaceRetention({maxMiB:1}),{
    clock:()=>now,busy:()=>false,protectedPaths:()=>[protectedJob],
  });
  assert.deepEqual(await retention.sweep(),{status:'skipped',summary:'authorWorkspacesProtected',count:1});
  assert.throws(retention.assertCapacity,/authorWorkspacesProtected/);
  assert.deepEqual(await readdir(root),['pr-1-aaaaaa']);
});

test('new workspace activity during measurement prevents concurrent deletion',async t=>{
  const {root,now,checkout}=await fixture(t);
  const check=await checkout('pr-1-aaaaaa',1);
  let busy=false;
  const retention=authorWorkspaceRetention(root,checkedAuthorWorkspaceRetention({maxMiB:1}),{
    clock:()=>now,busy:()=>busy,protectedPaths:()=>[],
    measure:async()=>{busy=true;return new Map([[check,2048]]);},
  });
  assert.deepEqual(await retention.sweep(),{status:'skipped',summary:'busy',count:0});
  assert.deepEqual(await readdir(root),['pr-1-aaaaaa']);
});
