import {readFileSync,renameSync,writeFileSync} from 'node:fs';
import {runInJob} from './job-context.mjs';
import {periodicIntervalLimits} from './periodic-job-policy.mjs';

const errorSummary=error=>String(error?.message || error).split('\n')[0]
  .replace(/(?:mongodb(?:\+srv)?:\/\/|https?:\/\/)\S+/gi,'[url]')
  .replace(/\b(?:gh[pousr]_|github_pat_|xox[abprs]-|sk-)[\w-]+/g,'[redacted]').slice(0,180);
const empty=()=>({up:0,down:0});

export function periodicJobs(clock=Date.now,{trafficFile}={}) {
  const jobs=new Map();
  let settings={};
  const history=Object.create(null);
  if (trafficFile) {
    try {
      for (const [id,totals] of Object.entries(JSON.parse(readFileSync(trafficFile,'utf8')))) {
        if (periodicIntervalLimits(id) && Number.isFinite(totals.up) && Number.isFinite(totals.down)) history[id]=totals;
      }
    } catch {}
  }
  let trafficDirty=false;
  function saveTraffic() {
    if (!trafficFile || !trafficDirty) return;
    const temporary=trafficFile+'.'+process.pid+'.tmp';
    writeFileSync(temporary,JSON.stringify(history),{mode:0o600});
    renameSync(temporary,trafficFile);
    trafficDirty=false;
  }
  const run=id=>jobs.get(id)?.launch(true) || {status:'unavailable'};
  function start(id,defaultInterval,task,{immediate=true}={}) {
    if (jobs.has(id)) throw Error('Duplicate periodic job: '+id);
    const bounds=periodicIntervalLimits(id);
    const total=history[id] || empty();
    const row={id,interval:defaultInterval,defaultInterval,
      ...(bounds?{minInterval:bounds[0],maxInterval:bounds[1]}:{}),
      status:'waiting',summary:'waiting',lastAt:null,finishedAt:null,nextAt:null,traffic:{last:null,total}};
    let controller,stopped=false,timer;
    function launch(manual=false) {
      if (stopped) return {status:'unavailable'};
      if (controller) return {status:'busy'};
      controller=new AbortController();
      void tick(controller,manual);
      return {status:'started'};
    }
    function cancel() {
      if (!controller) return {status:'idle'};
      row.status='cancelling';
      row.summary='jobCancelling';
      controller.abort();
      return {status:'cancelling'};
    }
    async function tick(active,manual) {
      const bytes=empty();
      const account=(down,up)=>{
        bytes.down+=down;bytes.up+=up;
        total.down+=down;total.up+=up;
        if (bounds) {history[id]=total;trafficDirty=true;}
      };
      Object.assign(row,{lastAt:clock(),status:'running',summary:'running',error:undefined,traffic:{last:bytes,total}});
      try {
        const result=await runInJob({signal:active.signal,account,requestJob:run},()=>task({manual,signal:active.signal}));
        Object.assign(row,{status:['failed','skipped'].includes(result?.status)?result.status:'done',
          summary:typeof result?.summary==='string'?result.summary.slice(0,40):'completed',count:Number.isFinite(result?.count)?result.count:undefined});
      } catch(error) {
        Object.assign(row,{status:'failed',summary:'failed',error:errorSummary(error),count:undefined});
      } finally {
        if (active.signal.aborted) Object.assign(row,{status:'cancelled',summary:'jobCancelled',error:undefined,count:undefined});
        row.finishedAt=clock();
        controller=undefined;
        try {saveTraffic();} catch {}
      }
    }
    function apply() {
      if (stopped) return;
      const saved=Object.hasOwn(settings,id)?settings[id]:undefined;
      const valid=bounds && Number.isInteger(saved) && saved>=bounds[0] && saved<=bounds[1];
      const interval=valid?saved:defaultInterval;
      if (timer && row.interval===interval) {row.overridden=Boolean(valid);return;}
      clearInterval(timer);
      Object.assign(row,{interval,overridden:Boolean(valid),nextAt:clock()+interval});
      timer=setInterval(()=>{
        row.nextAt=clock()+row.interval;
        launch();
      },interval);
      timer.unref();
    }
    jobs.set(id,{row,apply,launch,cancel});
    apply();
    if (immediate) launch();
    return ()=>{stopped=true;clearInterval(timer);};
  }
  function configure(values={}) {
    settings=values;
    for (const job of jobs.values()) job.apply();
  }
  return {start,configure,saveTraffic,run,
    cancel:id=>jobs.get(id)?.cancel() || {status:'unavailable'},
    snapshot:()=>[...jobs.values()].map(({row})=>({...row,traffic:{
      last:row.traffic.last && {...row.traffic.last},total:{...row.traffic.total},
    }}))};
}
