const errorSummary=error=>String(error?.message || error).split('\n')[0]
  .replace(/(?:mongodb(?:\+srv)?:\/\/|https?:\/\/)\S+/gi,'[url]')
  .replace(/\b(?:gh[pousr]_|github_pat_|xox[abprs]-|sk-)[\w-]+/g,'[redacted]').slice(0,180);

export function periodicJobs(clock=Date.now) {
  const jobs=new Map();
  function start(id,interval,task,{immediate=true}={}) {
    if (jobs.has(id)) throw Error('Duplicate periodic job: '+id);
    const row={id,interval,status:'waiting',summary:'waiting',lastAt:null,finishedAt:null,nextAt:clock()+interval};
    jobs.set(id,row);
    let running=false;
    async function tick() {
      row.nextAt=clock()+interval;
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
    const timer=setInterval(()=>void tick(),interval);
    timer.unref();
    if (immediate) void tick();
    return ()=>clearInterval(timer);
  }
  return {start,snapshot:()=>[...jobs.values()].map(row=>({...row}))};
}
