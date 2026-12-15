export function preCommitFailure(error) {
  const output=[error.stdout,error.stderr].filter(Boolean).join('\n').replace(/\x1b\[[0-9;]*m/g,'');
  const lines=output.split('\n');
  const failures=lines.filter(line=>/\.{3,}\s*(?:\([^)]*\)\s*)?(?:Failed|Error)\s*$|^- hook id:|^- exit code:|files were modified by this hook|command not found|No such file or directory/.test(line));
  if (error.code==='ENOSPC' || /\bENOSPC\b|no space left on device/i.test(output)) {
    failures.unshift('磁盘空间不足，整轮校验未完成');
  }
  if(error.killed) failures.unshift('执行超时或被终止，整轮校验未完成');
  if(error.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER') failures.unshift('校验输出超过上限，整轮结果未确认');
  let failedHook=false,diagnostic;
  for (const line of lines) {
    const result=line.match(/\.{3,}\s*(?:\([^)]*\)\s*)?(Passed|Failed|Error|Skipped)\s*$/)?.[1];
    if (result) {
      failedHook=result==='Failed' || result==='Error';
      continue;
    }
    if (!failedHook) continue;
    const message=line.trim().replace(/^E\s{2,}(?=[\w.]*(?:Error|Exception):)/, '');
    if (message !== line.trim()) {
      diagnostic=line;
      break;
    }
    if (/^error:\s+(?:could not compile|aborting due to)\b/i.test(message)) continue;
    const ruffDiagnostic = /^(?:.+:\d+:\d+:\s+)?[A-Z]{1,5}\d{3,4}\s+(?:\[\*\]\s+)?\S/.test(message);
    if (ruffDiagnostic || /^(?:.+:\d+(?::\d+)?:\s+)?(?:error(?:\[[\w-]+\])?|fatal(?: error)?):\s+\S|\bENOENT\b|command not found|No such file or directory/i.test(message)) {
      diagnostic=line;
      break;
    }
  }
  const summary=failures.length ? failures.filter(line=>line!==diagnostic)
    .map(line=>line.replace(/\.{3,}\s*((?:\([^)]*\)\s*)?(?:Failed|Error))\s*$/, ' $1')).join(' · ') :
    lines.filter(line=>line!==diagnostic && /error:|fatal:|Traceback|Error|ENOENT|not found/i.test(line)).slice(-4).join(' · ') ||
    (diagnostic?'':output.trim()?output.trim().slice(-250):error.message);
  const separator=' · ';
  const bodyLimit=300;
  let excerpt=diagnostic?.trim() || '';
  let context=excerpt?summary:'';
  if (context && context.length+separator.length+excerpt.length>bodyLimit) {
    const hook=failures.find(line=>line.startsWith('- hook id:'))?.slice(0,70);
    context=failures.filter(line=>/^执行超时|^校验输出超过上限/.test(line)).concat(hook || []).join(separator);
  }
  if (excerpt.length + (context?context.length+separator.length:0)>bodyLimit) {
    excerpt=excerpt.replace(/^.+?:\d+(?::\d+)?:\s+(?=(?:error(?:\[[\w-]+\])?|fatal(?: error)?):|[A-Z]+\d{3,}\s)/i,'');
  }
  const body=(excerpt?[context,excerpt].filter(Boolean).join(separator):summary).slice(0,bodyLimit);
  return {summary:'本地候选 pre-commit 校验受阻 · '+body,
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
