import { execFile, spawn } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { attributedProcesses, accountJobBytes } from './job-context.mjs';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const run=promisify(execFile);
const minute=60000;
const header=',bytes_in,bytes_out,';
const empty=()=>({down:0,up:0});

export function trafficProcesses(output,root,known=new Map()) {
  const rows=new Map();
  for (const line of output.split('\n')) {
    const match=line.match(/^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/);
    if (match) rows.set(Number(match[1]),{parent:Number(match[2]),identity:match[3]});
  }
  const owned=new Map();
  const children=Map.groupBy(rows,([,row])=>row.parent);
  const queue=[root];
  for (const [pid,identity] of known) {
    // Keep accounted children after reparenting, but reject reused PIDs.
    if (rows.get(pid)?.identity===identity) queue.push(pid);
  }
  for (const pid of queue) {
    if (owned.has(pid) || !rows.has(pid)) continue;
    owned.set(pid,rows.get(pid).identity);
    for (const [child] of children.get(pid) || []) queue.push(child);
  }
  const lastSeen=new Set([...known.keys()].filter(pid=>!rows.has(pid)));
  return {owned,parents:new Map([...rows].map(([pid,row])=>[pid,row.parent])),pids:new Set([...owned.keys(),...lastSeen])};
}

const localAddress=value=>/^(?:127\.|\[?::1(?:\]|[.:])|\[?::ffff:127\.)/i.test(value);
export function trafficFrame(lines,pids,proxyPorts=new Set(),account=()=>{}) {
  const bytes=empty();
  let pid;
  for (const line of lines) {
    const socket=line.match(/^(?:tcp|udp)[46] (\S+)<->(\S+?),(-?\d+),(-?\d+),?$/);
    if (!socket) {
      const summary=line.match(/\.(\d+),(-?\d+),(-?\d+),?$/);
      if (summary && !/^(?:tcp|udp)[46] /.test(line)) pid=Number(summary[1]);
      continue;
    }
    if (!pids.has(pid)) continue;
    const [,local,peer,received,sent]=socket;
    if (localAddress(local) && localAddress(peer) && !proxyPorts.has(Number(peer.match(/[.:](\d+)$/)?.[1]))) continue;
    const positive=value=>Number.isSafeInteger(Number(value))?Math.max(0,Number(value)):0;
    const down=positive(received),up=positive(sent);
    bytes.down+=down;
    bytes.up+=up;
    if (down || up) account(pid,down,up);
  }
  return bytes;
}

export function configuredProxyPorts(output,environment=process.env) {
  const ports=new Set();
  const attributes=Object.fromEntries(output.split('\n').map(line=>line.trim().split(/\s+:\s+/,2)).filter(parts=>parts.length===2));
  for (const prefix of ['HTTP','HTTPS','SOCKS']) {
    if (attributes[prefix+'Enable']==='1' && localAddress((attributes[prefix+'Proxy'] || '').replace(/^localhost$/i,'127.0.0.1')+':')) {
      const port=Number(attributes[prefix+'Port']);
      if (Number.isInteger(port) && port>0 && port<=65535) ports.add(port);
    }
  }
  for (const key of ['HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy']) {
    try {
      const url=new URL(environment[key]);
      if (url.hostname==='localhost' || localAddress(url.hostname+'.')) {
        const port=Number(url.port || (url.protocol==='https:'?443:80));
        if (Number.isInteger(port) && port>0 && port<=65535) ports.add(port);
      }
    } catch {}
  }
  return ports;
}

const bin=at=>Math.floor(at/minute)*minute;
export const trafficCutoff=(at,historyMinutes)=>bin(at)-(historyMinutes-1)*minute;

export function recordTraffic(data,bytes,elapsed,at,historyMinutes) {
  const first=bin(at-elapsed);
  const last=bin(at-1);
  const volumes=Object.fromEntries(Object.entries(data.volumes).filter(([time])=>Number(time)>=trafficCutoff(at,historyMinutes)));
  let remaining={...bytes};
  for (let time=first;time<=last;time+=minute) {
    const ms=Math.min(at,time+minute)-Math.max(at-elapsed,time);
    const added=time===last?remaining:{down:Math.floor(bytes.down*ms/elapsed),up:Math.floor(bytes.up*ms/elapsed)};
    const prior=volumes[time] || {...empty(),ms:0};
    if (time>=trafficCutoff(at,historyMinutes)) volumes[time]={down:prior.down+added.down,up:prior.up+added.up,ms:prior.ms+ms};
    remaining={down:remaining.down-added.down,up:remaining.up-added.up};
  }
  return {...data,volumes,at,rates:{down:bytes.down*1000/elapsed,up:bytes.up*1000/elapsed},
    totals:{down:data.totals.down+bytes.down,up:data.totals.up+bytes.up}};
}

export function trafficMonitor(directory,policy,{platform=process.platform,now=Date.now}={}) {
  const path=join(directory,'traffic-monitor.json');
  let saved;
  try {saved=JSON.parse(readFileSync(path,'utf8'));} catch {}
  const source=typeof saved?.source==='string' && /^[\da-f-]{36}$/.test(saved.source)?saved.source:randomUUID();
  let data={source,since:saved?.since || now(),totals:saved?.totals || empty(),volumes:saved?.volumes || {}};
  const supported=platform==='darwin';
  let status=!policy.enabled?'disabled':supported?'waiting':'unsupported';
  let collector,known=new Map(),lastFrameAt,collecting=false,frameDirty=false,proxyChecked=0;
  let proxyPorts=new Set(policy.proxyPorts || []),attribution=new Map();
  const interval=policy.sampleSeconds*1000;
  const snapshot=()=>{
    const {volumes,...rest}=data;
    return {...rest,at:data.at ?? null,rates:data.rates ?? null,
      status:status==='live' && (!data.at || now()-data.at>interval*4)?'waiting':status,historyMinutes:policy.historyMinutes,
      samples:Object.entries(volumes).filter(([time])=>Number(time)>=trafficCutoff(now(),policy.historyMinutes))
        .map(([time,point])=>({at:Number(time),...point}))};
  };
  function save() {
    const {at,rates,...persisted}=data;
    const temporary=path+'.'+process.pid+'.tmp';
    writeFileSync(temporary,JSON.stringify(persisted),{mode:0o600});
    renameSync(temporary,path);
    frameDirty=false;
  }
  async function collect(lines,at,elapsed) {
    if (collecting || elapsed<=0 || elapsed>interval*4 || at-elapsed<data.since) return;
    collecting=true;
    const since=data.since;
    try {
      const {stdout}=await run('/bin/ps',['-axo','pid=,ppid=,lstart='],{env:{...process.env,LC_ALL:'C'},timeout:Math.max(1000,interval),maxBuffer:1024*1024});
      const {owned,parents,pids}=trafficProcesses(stdout,process.pid,known);
      known=owned;
      if (!owned.has(process.pid)) throw Error('Missing process tree');
      if (data.since!==since) return;
      const next=attributedProcesses(owned,parents,attribution,at);
      const delta=trafficFrame(lines,pids,proxyPorts,(pid,down,up)=>{
        const owner=next.get(pid) || (!owned.has(pid)?attribution.get(pid):null);
        if (owner) accountJobBytes(down,up,owner.context);
      });
      attribution=next;
      data=recordTraffic(data,delta,elapsed,at,policy.historyMinutes);
      frameDirty=true;
      status='live';
    } catch {status='failed';}
    finally {collecting=false;}
  }
  function start() {
    let lines=[],started=false,baseline=true;
    lastFrameAt=undefined;
    known=new Map();
    attribution=new Map();
    // A terminal makes nettop emit each frame immediately instead of batching
    // several samples in a pipe. No terminal output is recorded to disk.
    collector=spawn('/usr/bin/script',['-q','/dev/null','/usr/bin/nettop','-n','-x','-d','-s',
      String(policy.sampleSeconds),'-L','0','-J','bytes_in,bytes_out'],{stdio:['ignore','pipe','ignore']});
    const child=collector;
    const reader=createInterface({input:child.stdout});
    reader.on('line',line=>{
      if (line.trim().endsWith(header)) {
        const at=now();
        if (started && !baseline && lastFrameAt!==undefined) void collect(lines,at,at-lastFrameAt);
        if (started) {lastFrameAt=at;baseline=false;}
        started=true;
        lines=[];
      } else if (started && lines.length<8192) lines.push(line);
    });
    const failed=()=>{if (collector===child) {collector=null;status='failed';}};
    child.once('error',failed);
    child.once('close',failed);
    status='waiting';
  }
  async function checkpoint() {
    if (policy.enabled && supported) {
      if (!proxyChecked || now()-proxyChecked>=60000) {
        proxyChecked=now();
        const proxy=await run('/usr/sbin/scutil',['--proxy'],{timeout:1000,maxBuffer:16384}).catch(()=>null);
        proxyPorts=new Set([...(policy.proxyPorts || []),...configuredProxyPorts(proxy?.stdout || '')]);
      }
      if (!collector) start();
    }
    if (frameDirty) save();
    return {status:status==='failed'?'failed':['disabled','unsupported'].includes(status)?'skipped':'done',
      summary:'traffic.'+status};
  }
  function reset() {
    data={source,since:Math.max(data.since+1,now()),totals:empty(),volumes:{}};
    save();
    return snapshot();
  }
  function stop() {
    const child=collector;
    collector=null;
    child?.kill();
    if (frameDirty) save();
  }
  return {source,snapshot,checkpoint,reset,stop};
}
