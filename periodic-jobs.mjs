import { periodicIntervalLimits } from './periodic-job-policy.mjs';
const errorSummary=error=>String(error?.message || error).split('\n')[0]
  .replace(/(?:mongodb(?:\+srv)?:\/\/|https?:\/\/)\S+/gi,'[url]')
  .replace(/\b(?:gh[pousr]_|github_pat_|xox[abprs]-|sk-)[\w-]+/g,'[redacted]').slice(0,180);

export function periodicJobs(clock=Date.now) {
  const jobs=new Map();
  let settings={};
  function start(id,defaultInterval,task,{immediate=true}={}) {
    if (jobs.has(id)) throw Error('Duplicate periodic job: '+id);
    const bounds=periodicIntervalLimits(id);
    const row={id,interval:defaultInterval,defaultInterval,
      ...(bounds?{minInterval:bounds[0],maxInterval:bounds[1]}:{}),
      status:'waiting',summary:'waiting',lastAt:null,finishedAt:null,nextAt:null};
    let running=false,stopped=false,timer;
    async function tick() {
      row.nextAt=clock()+row.interval;
      if (running) return;
      running=true;
      Object.assign(row,{lastAt:clock(),status:'running',summary:'running',error:undefined});
      try {
        const result=await task();
        Object.assign(row,{status:['failed','skipped'].includes(result?.status)?result.status:'done',
          summary:typeof result?.summary==='string'?result.summary.slice(0,40):'completed',count:Number.isFinite(result?.count)?result.count:undefined});
      } catch(error) {
        Object.assign(row,{status:'failed',summary:'failed',error:errorSummary(error),count:undefined});
      } finally {
        row.finishedAt=clock();
        running=false;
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
      timer=setInterval(()=>void tick(),interval);
      timer.unref();
    }
    jobs.set(id,{row,apply});
    apply();
    if (immediate) void tick();
    return ()=>{stopped=true;clearInterval(timer);};
  }
  function configure(values={}) {
    settings=values;
    for (const job of jobs.values()) job.apply();
  }
  return {start,configure,snapshot:()=>[...jobs.values()].map(({row})=>({...row}))};
}
