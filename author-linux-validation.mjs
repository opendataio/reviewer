import { createReadStream } from 'node:fs';
import { mkdtemp,readFile,rm } from 'node:fs/promises';
import { homedir,tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { checkJobCancellation,execFile } from './job-context.mjs';

const run=promisify(execFile);
const hostAlias=/^[a-z\d][a-z\d._-]{0,99}$/i;
const sshOptions=['-T','-o','BatchMode=yes','-o','StrictHostKeyChecking=yes',
  '-o','ConnectTimeout=5','-o','ClearAllForwardings=yes','-o','ForwardAgent=no'];
const linuxProbe=`test "$(uname -s)" = Linux || exit 78
for tool in git tar timeout cargo rustc pre-commit python3; do command -v "$tool" >/dev/null || exit 78; done
python3 -c 'import sys; raise SystemExit(sys.version_info < (3, 12))' &&
cargo fmt --version >/dev/null && cargo clippy --version >/dev/null`;
const quoted=value=>"'"+value.replaceAll("'","'\"'\"'")+"'";

export async function linuxValidationHosts(configured,configPath=join(homedir(),'.ssh','config')) {
  const config=await readFile(configPath,'utf8').catch(()=> '');
  const declared=config.split(/\r?\n/).flatMap(line=>
    (/^\s*Host\s+([^#]+)/i.exec(line)?.[1].trim().split(/\s+/) || []).filter(host=>host.startsWith('reviewer-linux-')));
  return [...new Set([...(Array.isArray(configured)?configured:[]),...declared])]
    .filter(host=>typeof host==='string' && hostAlias.test(host)).slice(0,5);
}

export function linuxOnlyRustFailure(details) {
  return /(?:could not compile `io-uring`|io-uring-[^/]+\/src\/)/i.test(details) &&
    /MAP_POPULATE|MADV_DONTFORK|SYS_io_uring_|target_os\s*=\s*"linux"/.test(details);
}

const linuxChecks=tests=>`
set -eu
test "$(uname -s)" = Linux || exit 78
umask 077
work=$(mktemp -d) || exit 78
trap 'rm -rf -- "$work"' EXIT
trap 'exit 78' HUP INT TERM
cd "$work"
tar -xf - || exit 78
git init -q && git add -f -A &&
    git -c core.hooksPath=/dev/null -c user.name=Reviewer -c user.email=reviewer@localhost commit -qm snapshot || exit 78
unset SKIP
${tests.length?"python3 -c 'import pytest' || exit 78":''}
if ! timeout 480 pre-commit run --all-files; then
  exit 65
fi
${tests.length?`timeout 360 python3 -m pytest -q --tb=line -- ${tests.map(quoted).join(' ')} || exit 65`:''}
`;

async function streamArchive(host,archive,script) {
  const child=run('ssh',[...sshOptions,host,script],{timeout:900000,maxBuffer:3*1024*1024});
  const input=createReadStream(archive);
  const stdin=child.child.stdin;
  input.on('error',error=>stdin.destroy(error));
  stdin.on('error',()=>input.destroy());
  input.pipe(stdin);
  try {return await child;} finally {input.destroy();}
}

export async function validateOnLinux(directory,head,tests,configuredHosts) {
  const hosts=await linuxValidationHosts(configuredHosts);
  const ready=[];
  for (const host of hosts) {
    try {await run('ssh',[...sshOptions,host,linuxProbe],{timeout:8000,maxBuffer:4096});ready.push(host);}
    catch {checkJobCancellation();}
  }
  if (!ready.length) return null;
  const workspace=await mkdtemp(join(tmpdir(),'reviewer-linux-validation-'));
  try {
    const archive=join(workspace,'candidate.tar');
    await run('git',['archive','--format=tar','--output='+archive,head],{cwd:directory,timeout:30000});
    for (const host of ready) {
      try {
        const {stdout}=await streamArchive(host,archive,linuxChecks(tests));
        return {checks:'pre-commit',testStatus:tests.length?'passed':'none',validationOrigin:'linux',details:stdout.slice(-6000)};
      } catch(error) {
        checkJobCancellation();
        if (error.code===65) throw error;
      }
    }
    return null;
  } finally {await rm(workspace,{force:true,recursive:true});}
}
