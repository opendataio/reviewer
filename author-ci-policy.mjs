const transientPattern = /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|TLS handshake timeout|connection reset by peer|temporary failure in name resolution|the runner has lost communication|agent (?:was )?lost|runner (?:was )?disconnected|HTTP(?: error)? (?:502|503|504)|(?:502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout))\b/i;
const deterministicPattern = /\b(?:AssertionError|ImportError|ModuleNotFoundError|AttributeError|SyntaxError|TypeError|undefined reference|undefined symbol|no member named|cannot find symbol)\b|\b(?:fatal error:|error:\s+.+\s+(?:not found|does not exist)|FAILED\s+\S+::|CONFLICT \([^)]+\):)|\[FAIL\]\s+L2 performance verification FAILED/i;
const normalize = line => line.trim().replace(/^\d{4}-\d\d-\d\dT\S+\s+/, '')
  .replace(/^\s*(?:##\[error\]|E\s{2,})\s*/, '').replace(/^.*?\b(?=(?:AssertionError|ImportError|ModuleNotFoundError|AttributeError|SyntaxError|TypeError):)/i, '')
  .replace(/\b[0-9a-f]{12,40}\b/gi,'<sha>').replace(/\.py:\d+\b/g,'.py').replace(/\s+/g,' ').trim();

export function ciSignals(tail) {
  const lines=String(tail || '').split('\n').filter(line=>line.length<=1000);
  const deterministic=[...new Set(lines.filter(line=>deterministicPattern.test(line)).map(normalize))]
    .filter(line=>line.length>=16 && !/^(?:AssertionError|TypeError):?$/i.test(line));
  const transient=lines.map(line=>line.match(transientPattern)?.[0]).filter(Boolean);
  return {deterministic:deterministic.slice(-16),transient:[...new Set(transient.map(x=>x.toLowerCase()))]};
}

export const compareBuildkiteFailurePriority = (a,b) =>
  Number(['failed','timed_out'].includes(b.state))-Number(['failed','timed_out'].includes(a.state)) ||
  Number(Boolean(b.started_at))-Number(Boolean(a.started_at));

export function concludeCI(log, samples, files, baseSha, introducedBinding, head) {
  const signals=ciSignals(log.tail);
  const sameError = line => !/^(?:FAILED\s+\S+::\S+$|CONFLICT\s)/i.test(line) && signals.deterministic.includes(line);
  const matching=samples.filter(sample=>ciSignals(sample.tail).deterministic.some(sameError));
  const base=matching.find(sample=>sample.kind==='base');
  const peers=matching.filter(sample=>sample.kind==='peer');
  const flaky=samples.find(sample=>sample.kind==='same-head' && sample.sha===head && sample.success);
  if (!introducedBinding && flaky) return {origin:'transient',action:'retry',reason:'The same job passed on this PR commit.',
    flaky:true,witnesses:[{kind:flaky.kind,url:flaky.url,sha:flaky.sha}]};
  if (base || peers.length) {
    const witness=base || peers[0];
    const signature=ciSignals(witness.tail).deterministic.find(sameError);
    return {origin:base?'base':'shared',action:'hold',reason:signature.slice(0,320),signature,
      witnesses:matching.map(({kind,url,sha})=>({kind,url,sha})),
      onCurrentBase:matching.some(sample=>sample.kind==='base' && sample.sha===baseSha)};
  }
  if (introducedBinding)
    return {origin:'pr',action:'repair',reason:introducedBinding.reason.slice(0,320),changedFile:introducedBinding.path,witnesses:[]};
  const passing=samples.find(sample=>sample.kind==='base' && sample.sha===baseSha && sample.success);
  const local=String(log.tail || '').split('\n').find(line=>deterministicPattern.test(line) &&
    !/\bCONFLICT \(/i.test(line) && files.some(file=>line.includes(file)));
  if (passing && local) return {origin:'pr',action:'repair',reason:normalize(local).slice(0,320),
    changedFile:files.find(file=>local.includes(file)),witnesses:[{kind:'base',url:passing.url,sha:passing.sha}]};
  if (signals.transient.length && signals.deterministic.every(line=>/^FAILED\s+\S+::/i.test(line)))
    return {origin:'transient',action:'retry',reason:signals.transient.join(', '),witnesses:[]};
  return {origin:'unknown',action:'hold',reason:signals.deterministic.at(-1)?.slice(0,320) || '',witnesses:[]};
}

export function missingBinding(tail) {
  return /\bcallables missing from [\w.]+:\s*\[['"]([A-Za-z_]\w*)['"]\]/i.exec(tail || '');
}

export function addedBinding(files, finding) {
  if (!finding) return;
  const binding=new RegExp('\\b\\w+\\.def\\s*\\(\\s*["\']'+finding[1]+'["\']');
  for (const file of files) {
    if (!/\.(?:cc|cpp|cxx|cu)$/.test(file.filename)) continue;
    const added=(file.patch || '').split('\n').filter(line=>line.startsWith('+') && !line.startsWith('+++')).map(line=>line.slice(1)).join('\n');
    if (binding.test(added)) return {reason:finding[0],path:file.filename};
  }
}
