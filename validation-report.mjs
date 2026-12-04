export function preCommitFailure(error) {
  const output=[error.stdout,error.stderr].filter(Boolean).join('\n').replace(/\x1b\[[0-9;]*m/g,'');
  const lines=output.split('\n');
  const failures=lines.filter(line=>/\.{3,}\s*(?:Failed|Error)\b|^- hook id:|^- exit code:|files were modified by this hook|command not found|No such file or directory/.test(line));
  const hookSections=output.split(/(?=^[^\r\n]*\.{3,}[ \t]*(?:\(no files to check\)[ \t]*)?(?:Passed|Failed|Error|Skipped)[ \t]*\r?$)/m);
  for (const section of hookSections) {
    const [heading,...body]=section.split('\n');
    if (!/\.{3,}[ \t]*(?:Failed|Error)[ \t]*\r?$/.test(heading) ||
        !body.some(line=>/^- hook id: rust-clippy[ \t]*\r?$/.test(line))) continue;
    const diagnostic=body.find(line=>/^[ \t]*error(?:\[E\d{4}\])?:[ \t]+\S/.test(line));
    if (diagnostic) {
      failures.unshift(diagnostic.trim());
      break;
    }
  }
  if(error.killed) failures.unshift('执行超时或被终止，整轮校验未完成');
  if(error.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') failures.unshift('校验输出超过上限，整轮结果未确认');
  const summary=failures.length ? failures.map(line=>line.replace(/\.{3,}\s*(Failed|Error)\s*$/, ' $1')).join(' · ') :
    lines.filter(line=>/error:|fatal:|Traceback|Error|ENOENT|not found/i.test(line)).slice(-4).join(' · ') ||
    (output.trim()?output.trim().slice(-250):error.message);
  return {summary:'本地候选 pre-commit 校验受阻 · '+summary.slice(0,300),
    details:output.slice(-24000),exitCode:error.code ?? null,timedOut:Boolean(error.killed)};
}
export function ownUnsignedTip(commit,login) {
  return Boolean(login) && commit?.author?.login?.toLowerCase()===login.toLowerCase() &&
    commit?.commit?.author?.name && commit?.commit?.author?.email &&
    !/[\r\n<>]/.test(commit.commit.author.name+commit.commit.author.email) &&
    !/^Signed-off-by: .+ <[^>]+>$/im.test(commit.commit.message || '');
}

const formattingHooks=new Set(['end-of-file-fixer','trailing-whitespace']);
export function inheritedFormattingHooks(report) {
  if (report.exitCode!==1 || report.timedOut) return [];
  const failed=[...report.details.matchAll(/^.*?\.{3,}\s*(Failed|Error)\s*\n([\s\S]*?)(?=^.*?\.{3,}\s*(?:Passed|Failed|Error|Skipped)\s*$|(?![\s\S]))/gm)];
  if (!failed.length) return [];
  const ids=failed.map(([,state,detail])=>{
    const id=detail.match(/^- hook id: ([\w-]+)\s*$/m)?.[1];
    return state==='Failed' && formattingHooks.has(id) && /^- files were modified by this hook\s*$/m.test(detail) ? id : null;
  });
  return ids.includes(null)?[]:[...new Set(ids)];
}
