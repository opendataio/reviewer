import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join, delimiter} from 'node:path';

const run=promisify(execFile);
const rustPath=/(?:\.rs$|(?:^|\/)(?:rust|\.cargo)(?:\/|$)|(?:^|\/)(?:Cargo\.(?:toml|lock)|rust-toolchain(?:\.toml)?|\.?rustfmt\.toml|\.?clippy\.toml|\.pre-commit-config\.yaml)$)/i;
export function rustValidationScope(changed,config) {
  const hooks=[...new Set([...config.matchAll(/^\s*-?\s*id:\s*['"]?(rust-fmt|rust-clippy)['"]?\s*(?:#.*)?$/gm)].map(match=>match[1]))];
  return {hooks,required:hooks.length>0 && changed.some(path=>rustPath.test(path))};
}

export async function ensureRust(state,options,execute=run) {
  const root=join(state,'validation-tools','rust');
  const cargoHome=join(root,'cargo');
  const managed={...options.env,CARGO_HOME:cargoHome,RUSTUP_HOME:join(root,'rustup'),
    RUSTUP_TOOLCHAIN:'stable',PATH:join(cargoHome,'bin')+delimiter+options.env.PATH};
  // Probe outside the checkout so project toolchain overrides cannot trigger downloads.
  const check=async env=>{
    const probe={...options,cwd:root,env,timeout:10000};
    const {stdout}=await execute('cargo',['--version'],probe);
    const version=/^cargo (\d+)\.(\d+)/.exec(stdout);
    if(!version || Number(version[1])<1 || Number(version[1])===1 && Number(version[2])<85)
      throw Error('Rust 1.85+ required');
    await execute('cargo',['fmt','--version'],probe);
    await execute('cargo',['clippy','--version'],probe);
  };
  try {
    await mkdir(root,{recursive:true,mode:0o700});
    // Prefer the isolated toolchain for reproducible hooks. Existing global Rust is
    // left alone, including versions installed by the account owner.
    try {await check(managed);return managed;} catch {}
    const temporary=await mkdtemp(join(root,'install-'));
    try {
      const installer=join(temporary,'rustup-init.sh');
      const install={...options,cwd:temporary,env:managed,timeout:300000};
      await execute('/usr/bin/curl',['--disable','--fail','--silent','--show-error','--location','--proto','=https',
        '--proto-redir','=https','--output',installer,'https://sh.rustup.rs'],{...install,timeout:60000});
      await execute('/bin/sh',[installer,'-y','--no-modify-path','--profile','minimal',
        '--default-toolchain','stable','--component','rustfmt','--component','clippy'],install);
    } finally {await rm(temporary,{recursive:true,force:true});}
    await check(managed);
    return managed;
  } catch(error) {
    throw Object.assign(Error('执行器 Rust 工具链不可用 · '+String(error.stderr || error.message).trim().slice(-240),{cause:error}),
      {authorKind:'environment'});
  }
}
