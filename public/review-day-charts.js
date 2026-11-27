const hour = 3600000;
export const seriesNames={merged:'全部合并',myMerges:'我本人合并',reviewed:'已审查',approved:'全部批准',myApprovals:'我本人批准',
  slackShared:'Slack 收录',slackReviewed:'Slack 已审查',slackMerged:'Slack 已合并'};

export function hourlyReviewDay(rows,window,login,now=Date.now()) {
  const start=Date.parse(window.windowStart),end=Date.parse(window.windowEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end<=start) return [];
  const bins=Array.from({length:Math.ceil((end-start)/hour)},(_,index)=>({at:start+index*hour,
    counts:start+index*hour<=now?Object.fromEntries(Object.keys(seriesNames).map(key=>[key,0])):null}));
  const mine=login?.toLowerCase();
  for (const row of rows) {
    if (row.removed || row.draft) continue;
    const counted=new Set();
    const add=(key,at)=>{
      if (!(at>=start && at<end && at<=now)) return;
      const index=Math.floor((at-start)/hour);
      const event=key+':'+index;
      if (counted.has(event)) return;
      counted.add(event);
      bins[index].counts[key]++;
    };
    const merged=Date.parse(row.mergedAt);
    const shared=Date.parse(row.slackSource?.firstAt || row.slackSource?.at);
    const fromSlack=shared>=start && shared<end && shared<=now;
    const local=Date.parse(row.localReviewAt);
    let firstSlackReview=fromSlack && local>=shared?local:Infinity;
    add('reviewed',local);
    add('merged',merged);
    if (mine && row.mergedBy?.toLowerCase()===mine) add('myMerges',merged);
    if (fromSlack) {
      add('slackShared',shared);
      if (merged>=shared) add('slackMerged',merged);
    }
    for (const review of row.reviewEvents || []) {
      if (review.login.toLowerCase()===row.author?.toLowerCase()) continue;
      const at=Date.parse(review.at);
      add('reviewed',at);
      if (review.approved) {
        add('approved',at);
        if (mine && !review.automated && review.login.toLowerCase()===mine) add('myApprovals',at);
      }
      if (fromSlack && at>=shared) firstSlackReview=Math.min(firstSlackReview,at);
    }
    add('slackReviewed',firstSlackReview);
  }
  return bins;
}

const colors={merged:['#17664f','#83d3ad'],myMerges:['#aa4a17','#ffae74'],reviewed:['#285eaf','#8eb8ff'],
  approved:['#17664f','#83d3ad'],myApprovals:['#aa4a17','#ffae74'],slackShared:['#285eaf','#8eb8ff'],
  slackReviewed:['#17664f','#83d3ad'],slackMerged:['#aa4a17','#ffae74']};

export function drawReviewDayCharts(root,bins,{language,timeZone,dark}) {
  const time=new Intl.DateTimeFormat(language,{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  for (const card of root.querySelectorAll('[data-review-day-chart]')) {
    const canvas=card.querySelector('canvas');
    const ctx=canvas.getContext('2d');
    if (!ctx || !bins.length) continue;
    const entries=[...card.querySelectorAll('[data-review-day-series]')].map(input=>{
      const key=input.dataset.reviewDaySeries;
      return {key,input,color:colors[key][Number(dark)],label:input.labels[0].textContent.trim()};
    });
    const selected=entries.filter(entry=>entry.input.checked);
    const output=card.querySelector('output');
    const left=36,right=canvas.width-23,top=13,bottom=canvas.height-27;
    const gap=(right-left)/Math.max(1,bins.length-1);
    const highest=Math.max(1,...bins.flatMap(bin=>selected.map(({key})=>bin.counts?.[key] || 0)));
    const step=Math.ceil(highest/4);
    const maximum=Math.ceil(highest/step)*step;
    const y=value=>bottom-(bottom-top)*value/maximum;
    const color=getComputedStyle(card).getPropertyValue('--muted');
    const grid=getComputedStyle(card).getPropertyValue('--line');
    const latest=bins.findLastIndex(bin=>bin.counts);
    let point=Math.max(0,latest);
    function render(cursor) {
      ctx.clearRect(0,0,canvas.width,canvas.height);
      ctx.font='12px system-ui';
      ctx.fillStyle=color;
      ctx.textAlign='right';
      ctx.strokeStyle=grid;
      ctx.lineWidth=1;
      ctx.setLineDash([]);
      for(let value=0;value<=maximum;value+=step){
        ctx.beginPath();ctx.moveTo(left,y(value));ctx.lineTo(right,y(value));ctx.stroke();
        ctx.fillText(value,left-8,y(value)+4);
      }
      ctx.textAlign='center';
      const stride=Math.max(1,Math.ceil(bins.length/6));
      for(let index=0;index<bins.length;index+=stride) ctx.fillText(time.format(bins[index].at),left+index*gap,bottom+19);
      if (cursor) {
        const x=left+point*gap;
        ctx.beginPath();ctx.moveTo(x,top);ctx.lineTo(x,bottom);ctx.stroke();
      }
      selected.forEach(({key,color})=>{
        ctx.strokeStyle=color;
        ctx.fillStyle=color;
        ctx.lineWidth=2.5;
        ctx.setLineDash(['myMerges','myApprovals','slackMerged'].includes(key)?[6,4]:[]);
        ctx.beginPath();
        for(let i=0;i<=latest;i++) {
          const value=bins[i].counts[key];
          if(i===0) ctx.moveTo(left,y(value));
          else ctx.lineTo(left+i*gap,y(value));
        }
        ctx.stroke();
        const dot=cursor?point:latest;
        if(bins[dot]?.counts) {
          ctx.beginPath();ctx.arc(left+dot*gap,y(bins[dot].counts[key]),3,0,Math.PI*2);ctx.fill();
        }
      });
      const bin=bins[point];
      output.textContent=selected.length?time.format(bin.at)+' · '+selected.map(({key,label})=>label+' '+(bin.counts?.[key] ?? '—')).join(' · '):'';
    }
    canvas.onpointermove=event=>{
      point=Math.round(Math.max(0,Math.min(bins.length-1,(event.offsetX*canvas.width/canvas.clientWidth-left)/gap)));
      render(true);
    };
    canvas.onpointerleave=()=>{point=Math.max(0,latest);render(false);};
    canvas.onkeydown=event=>{
      if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      point=Math.max(0,Math.min(bins.length-1,point+(event.key==='ArrowLeft'?-1:1)));
      render(true);
    };
    render(false);
  }
}
