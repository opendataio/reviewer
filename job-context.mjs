import {AsyncLocalStorage} from 'node:async_hooks';
import {execFile as nativeExecFile, spawn as nativeSpawn} from 'node:child_process';
import {promisify} from 'node:util';

const scope=new AsyncLocalStorage();
const processes=new Map();
const execPromise=promisify(nativeExecFile);
const maxTrackedProcesses=1024;
export const runInJob=(context,task)=>scope.run(context,task);
export function withJobSignal(signal,task) {
  const context=scope.getStore();
  return scope.run({
    ...context,
    signal:context ? AbortSignal.any([context.signal,signal]) : signal,
    account:context?.account || (()=>{}),
  },task);
}
export function withoutJobCancellation(task) {
  const context=scope.getStore();
  return context?scope.run({...context,signal:new AbortController().signal},task):task();
}
export function requestSiblingJob(id) {
  const context=scope.getStore();
  if (context && !context.signal.aborted) context.requestJob?.(id);
}
export const jobSignal=()=>scope.getStore()?.signal;
export const checkJobCancellation=()=>jobSignal()?.throwIfAborted();

function track(child) {
  const context=scope.getStore();
  if (!context || !child.pid) return child;
  const entry={context,expires:Infinity};
  processes.set(child.pid,entry);
  child.once('close',()=>{entry.expires=Date.now()+30000;});
  while (processes.size>maxTrackedProcesses) processes.delete(processes.keys().next().value);
  return child;
}
function execOptions(file,args,{trackTransport,jobReadOnly,...options}={}) {
  const signal=jobSignal();
  if (!signal) return options;
  signal.throwIfAborted();
  // Allow a mutation that has already begun to finish and retain its receipt.
  const readOnlyGit=['fetch','ls-remote','show','log','diff','rev-parse','ls-files','status','grep','merge-base'];
  const gitCommand=args.find(arg=>readOnlyGit.includes(arg) || ['push','commit','rebase','checkout','add','update-ref'].includes(arg));
  const ghWrite=args.some(arg=>['-f','-F','--field','--raw-field','--input','--method','-X'].includes(arg));
  const nonRead=file==='git'?!readOnlyGit.includes(gitCommand):
    file==='gh'?ghWrite || args.includes('graphql'):
    ['npm','brew','/bin/sh'].includes(file);
  if (nonRead && !jobReadOnly) return options;
  return {...options,signal:options.signal?AbortSignal.any([options.signal,signal]):signal};
}
export function execFile(file,args,options,callback) {
  const child=nativeExecFile(file,args,execOptions(file,args,options),callback);
  return options?.trackTransport===false?child:track(child);
}
execFile[promisify.custom]=(file,args,options)=>{
  const promise=execPromise(file,args,execOptions(file,args,options));
  if (options?.trackTransport!==false) track(promise.child);
  return promise;
};
export function spawn(file,args,options) {
  checkJobCancellation();
  return track(nativeSpawn(file,args,options));
}

export function attributedProcesses(owned,parents,previous=new Map(),now=Date.now()) {
  for (const [pid,entry] of processes) if (entry.expires<=now) processes.delete(pid);
  const result=new Map();
  for (const [pid,identity] of owned) {
    let parent=pid;
    let entry;
    for (let depth=0;parent && depth<64;depth++) {
      const direct=processes.get(parent);
      if (direct && (!direct.identity || direct.identity===owned.get(parent))) {
        if (owned.has(parent)) direct.identity ||= owned.get(parent);
        entry=direct;
        break;
      }
      parent=parents.get(parent);
    }
    if (entry) result.set(pid,{identity,context:entry.context});
    else if (previous.get(pid)?.identity===identity) result.set(pid,previous.get(pid));
  }
  return result;
}

export function accountJobBytes(down,up=0,context=scope.getStore()) {
  if (context && (down>0 || up>0)) context.account(down,up);
}

export async function jobFetch(url,options={}) {
  const context=scope.getStore();
  if (!context) return fetch(url,options);
  context.signal.throwIfAborted();
  const method=(options.method || 'GET').toUpperCase();
  const signal=['GET','HEAD'].includes(method)?
    (options.signal?AbortSignal.any([context.signal,options.signal]):context.signal):options.signal;
  const response=await fetch(url,{...options,signal});
  if (typeof options.body==='string') accountJobBytes(0,Buffer.byteLength(options.body),context);
  if (!response.body) return response;
  const body=response.body.pipeThrough(new TransformStream({transform(chunk,controller){
    accountJobBytes(chunk.byteLength,0,context);
    controller.enqueue(chunk);
  }}));
  return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
}
