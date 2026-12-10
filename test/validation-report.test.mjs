import assert from 'node:assert/strict';
import {test} from 'node:test';
import {preCommitFailure,inheritedFormattingHooks,ownUnsignedTip} from '../validation-report.mjs';
test('failed hook is preserved after thousands of passing lines and across stderr',()=>{
 const report=preCommitFailure({stdout:'First hook........Passed\n'.repeat(200)+'rust-clippy........Failed\n- hook id: rust-clippy\n- exit code: 101\n',stderr:'error: io-uring is not supported here',code:1});
 assert.match(report.summary,/rust-clippy/);assert.doesNotMatch(report.summary,/First hook/);
 assert.match(report.details,/io-uring/);
});
test('keeps the first actionable diagnostic from a failed hook within the summary budget',()=>{
  const output=[
    'Earlier verbose hook........Passed',
    'error: unrelated output from a passing hook',
    'rust-clippy........Failed',
    '- hook id: rust-clippy',
    '- exit code: 101',
    'error: could not compile fixture',
    'error[E0308]: mismatched types',
    'error[E0599]: no method found',
  ].join('\n');
  const report=preCommitFailure({stdout:output,code:1});
  assert.match(report.summary,/rust-clippy.*error\[E0308\]: mismatched types/);
  assert.doesNotMatch(report.summary,/unrelated output|could not compile|E0599/);
  const long=preCommitFailure({stdout:output.replace('rust-clippy........Failed','heading '.repeat(60)+'........Failed'),
    stderr:'error: additional diagnostic',killed:true,code:'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'});
  assert.match(long.summary,/校验输出超过上限.*校验未完成.*error\[E0308\]: mismatched types/);
  const prefix='本地候选 pre-commit 校验受阻 · ';
  assert.ok(long.summary.length<=prefix.length+300);
});

test('keeps a fatal diagnostic from a non-Rust failed hook',()=>{
  const report=preCommitFailure({stdout:'type checks........Error\n- hook id: type-checks\n- exit code: 1',
    stderr:'fatal: missing project configuration',code:1});
  assert.match(report.summary,/type-checks.*fatal: missing project configuration/);
});
test('keeps Ruff and pytest diagnostics instead of only the failed hook ID',()=>{
  for (const [hook,line,expected] of [
    ['ruff','src/main.py:4:3: F401 [*] unused import',/F401 \[\*\] unused import/],
    ['pytest','E    RuntimeError: invalid cache state',/RuntimeError: invalid cache state/],
  ]) {
    const report=preCommitFailure({stdout:`Check........Failed\n- hook id: ${hook}\n${line}`,code:1});
    assert.match(report.summary,expected);
  }
});
test('keeps the full actionable attribute name after a long source path',()=>{
  const attribute='required_cache_registration_identifier_with_public_api_metadata';
  const diagnostic=`${'src/'.repeat(55)}fixture.py:14:8: error: object has no attribute "${attribute}"`;
  const report=preCommitFailure({stdout:`Check........Failed\n- hook id: mypy\n- exit code: 1\n${diagnostic}`,code:1});
  assert.ok(report.summary.includes(attribute));
  assert.ok(report.details.includes(diagnostic));
});
test('a partial passing output is not described as a completed code failure',()=>{
 const report=preCommitFailure({stdout:'First hook........Passed',killed:true,code:null});
 assert.match(report.summary,/校验未完成/);assert.equal(report.timedOut,true);
});
test('only the authenticated commit author can be signed off automatically',()=>{
 const commit={author:{login:'owner'},commit:{author:{name:'Owner',email:'owner@example.test'},message:'Merge branch'}};
 assert.equal(Boolean(ownUnsignedTip(commit,'OWNER')),true);
 assert.equal(Boolean(ownUnsignedTip(commit,'other')),false);
 assert.equal(Boolean(ownUnsignedTip({...commit,commit:{...commit.commit,message:'Fix\n\nSigned-off-by: Owner <owner@example.test>'}},'owner')),false);
});

test('recovery knowledge requires actual validation and the confirmed candidate head',async()=>{
 const {verifiedRecoveryLesson}=await import('../recovery-learning.mjs');
 const pr={repo:'example/project',head:'source',followThrough:{attempts:1}};
 const candidate={head:'candidate',base:'base',recoveryActions:['signoff-own-tip','verified-local-validation','invented'],validation:{checks:'pre-commit',testStatus:'passed'}};
 const lesson=verifiedRecoveryLesson(pr,candidate,'candidate',null,'now');
 assert.deepEqual(lesson.recipe,['signoff-own-tip','verified-local-validation']);
 assert.equal(lesson.successfulRuns,1);
 assert.equal(verifiedRecoveryLesson(pr,candidate,'source',null,'now'),null);
 assert.equal(verifiedRecoveryLesson({...pr,followThrough:null},candidate,'candidate',null,'now'),null);
 assert.equal(verifiedRecoveryLesson(pr,{...candidate,validation:{checks:'pre-commit',testStatus:'failed'}},'candidate',null,'now'),null);
});

test('only Rust hooks are skipped on unrelated candidates; deleted or renamed Rust inputs still require Rust', async()=>{
  const {rustValidationScope}=await import('../rust-validation.mjs');
  const config='    - id: rust-fmt\n    - id: "rust-clippy"\n    - id: ruff\n';
  assert.deepEqual(rustValidationScope(['docs/example.md','lmcache/worker.py'],config),
    {hooks:['rust-fmt','rust-clippy'],required:false});
  for(const path of ['rust/raw_block/build.rs','other/build.rs','Cargo.lock','.cargo/config.toml','rust-toolchain.toml','.pre-commit-config.yaml'])
    assert.equal(rustValidationScope([path],config).required,true,path);
  assert.deepEqual(rustValidationScope(['rust/build.rs'],'    - id: ruff\n'),{hooks:[],required:false});
});

test('failed Rust hooks show the missing command instead of the passing prefix',()=>{
  const report=preCommitFailure({stdout:'Check types........Passed\nrust-fmt........Failed\n- hook id: rust-fmt\n- exit code: 127\ncargo: command not found',code:1});
  assert.match(report.summary,/rust-fmt.*cargo: command not found/);
  assert.doesNotMatch(report.summary,/Check types/);
});

test('missing Rust provisions an isolated toolchain and verifies both hook components',async()=>{
  const {ensureRust}=await import('../rust-validation.mjs');
  const {mkdtemp,rm}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const state=await mkdtemp(join(tmpdir(),'reviewer-rust-test-'));
  const calls=[];
  let installed=false;
  try {
    const env=await ensureRust(state,{cwd:'/candidate',env:{PATH:'/usr/bin'}},async(tool,args,options)=>{
      calls.push([tool,args]);
      assert.notEqual(options.cwd,'/candidate');
      if(tool==='/bin/sh') installed=true;
      if(tool==='cargo' && !installed) throw Object.assign(Error('missing'),{code:'ENOENT'});
      return {stdout:'cargo 1.90.0'};
    });
    assert.equal(env.CARGO_HOME,join(state,'validation-tools','rust','cargo'));
    assert.match(env.PATH,/cargo\/bin/);
    assert.ok(calls.some(([tool,args])=>tool==='/bin/sh' && args.includes('rustfmt') && args.includes('clippy')));
    assert.deepEqual(calls.slice(-3),[['cargo',['--version']],['cargo',['fmt','--version']],['cargo',['clippy','--version']]]);
  } finally {await rm(state,{recursive:true,force:true});}
});

test('detects only completed runs with exclusively inherited formatter failures',()=>{
  const details=['fix end of files........Failed','- hook id: end-of-file-fixer',
    '- exit code: 1','- files were modified by this hook','',
    'trim trailing whitespace........Failed','- hook id: trailing-whitespace',
    '- files were modified by this hook','','lint........Passed',''].join('\n');
  const report={details,exitCode:1};
  assert.deepEqual(inheritedFormattingHooks(report),['end-of-file-fixer','trailing-whitespace']);
  assert.deepEqual(inheritedFormattingHooks({...report,timedOut:true}),[]);
  assert.deepEqual(inheritedFormattingHooks({...report,details:details+'lint........Failed\n- hook id: ruff\n'}),[]);
});
