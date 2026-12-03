import assert from 'node:assert/strict';
import {readFile,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {delimiter,join} from 'node:path';
import {test} from 'node:test';
import {addToolPaths,installedToolPaths,installConnectionTool} from '../connection-tools.mjs';
import {taskAgentCapabilities} from '../task-agents.mjs';

test('worker installs only a supported tool into its private directory and discovers it without restarting',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-install-test-'));
  const oldPath=process.env.PATH;
  try {
    await writeFile(join(state,'npm'),`#!${process.execPath}
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const args=process.argv.slice(2);
assert.equal(args.at(-1),'@anthropic-ai/claude-code');
assert.ok(args.includes('--registry=https://registry.npmjs.org/'));
const prefix=args[args.indexOf('--prefix')+1];
const bin=path.join(prefix,'node_modules','.bin');
fs.mkdirSync(bin,{recursive:true});
fs.appendFileSync(path.join(prefix,'install.log'),'installed');
fs.writeFileSync(path.join(bin,'claude'),'#!/bin/sh\\nprintf "fixture 1.0\\\\n"\\n',{mode:0o700});
`,{mode:0o700});
    process.env.PATH=state+delimiter+oldPath;
    addToolPaths(state);
    await assert.rejects(installConnectionTool(state,'../arbitrary'),/connectionInstallUnavailable/);
    assert.deepEqual(await installConnectionTool(state,'claude'),{installed:true});
    assert.ok(taskAgentCapabilities().find(agent=>agent.id==='claude').available);
    assert.equal(installedToolPaths(state).claude,join(state,'connection-tools','claude','node_modules','.bin','claude'));
    await installConnectionTool(state,'claude');
    assert.equal(await readFile(join(state,'connection-tools','claude','install.log'),'utf8'),'installed');
  } finally {
    process.env.PATH=oldPath;
    await rm(state,{recursive:true,force:true});
  }
});

test('login checks distinguish Doubao sign-in requirements from unavailable providers and verify GitHub without exposing output',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-auth-test-'));
  const oldPath=process.env.PATH;
  try {
    const doubao=join(state,'doubao');
    await writeFile(doubao,'#!/bin/sh\nprintf "login_required\n" >&2\nexit 4\n',{mode:0o700});
    await writeFile(join(state,'gh'),'#!/bin/sh\nprintf "test-user\n"\n',{mode:0o700});
    process.env.PATH=state+delimiter+oldPath;
    const {refreshToolAuth,connectionAuthState}=await import('../connection-tools.mjs');
    assert.equal(await refreshToolAuth('doubao',true),'login');
    assert.equal(await refreshToolAuth('github',true),'ready');
    assert.equal(connectionAuthState().doubao,'login');
    await writeFile(doubao,'#!/bin/sh\nprintf "connection timeout\n" >&2\nexit 2\n',{mode:0o700});
    assert.equal(await refreshToolAuth('doubao',true),'unavailable');
    await writeFile(doubao,'#!/bin/sh\nprintf "verified\n"\n',{mode:0o700});
    assert.equal(await refreshToolAuth('doubao',true),'ready');
  } finally {
    process.env.PATH=oldPath;
    await rm(state,{recursive:true,force:true});
  }
});

test('Homebrew CLI installation uses the approved formulas and verifies the resulting binaries',async()=>{
  const state=await mkdtemp(join(tmpdir(),'reviewer-gh-install-test-'));
  const oldPath=process.env.PATH;
  try {
    await writeFile(join(state,'brew'),`#!${process.execPath}
const assert=require('node:assert/strict'),fs=require('node:fs');
const [command,formula]=process.argv.slice(2);
assert.equal(command,'install');
const bin={gh:'gh','atlassian/acli/acli':'acli','buildkite/buildkite/bk@3':'bk'}[formula];
assert.ok(bin);
assert.equal(process.env.HOMEBREW_NO_AUTO_UPDATE,'1');
fs.writeFileSync(${JSON.stringify(state)}+'/'+bin,'#!/bin/sh\\nprintf "fixture version\\\\n"\\n',{mode:0o700});
`,{mode:0o700});
    process.env.PATH=state;
    for (const id of ['github','jira','buildkite']) assert.deepEqual(await installConnectionTool(state,id),{installed:true});
  } finally {
    process.env.PATH=oldPath;
    await rm(state,{recursive:true,force:true});
  }
});
