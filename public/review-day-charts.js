import {uiCopy} from './i18n.js';
const hour = 3600000;
export const seriesNames={merged:uiCopy("ui.all-merges"),myMerges:uiCopy("ui.my-merges"),reviewed:uiCopy("ui.reviewed"),approved:uiCopy("ui.all-approvals"),myApprovals:uiCopy("ui.my-approvals"),
  slackShared:uiCopy("ui.shared-on-slack"),slackReviewed:uiCopy("ui.reviewed-2"),slackApproved:uiCopy("ui.slack-approved"),slackMerged:uiCopy("ui.merged-2")};

export function hourlyReviewDay(rows,window,login,now=Date.now()) {
  const start=Date.parse(window.windowStart),end=Date.parse(window.windowEnd);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end<=start) return [];
  const keys=Object.keys(seriesNames);
  const bins=Array.from({length:Math.ceil((end-start)/hour)},(_,index)=>{
    const at=start+index*hour;
    const until=Math.min(at+hour,end);
    return {at,until,added:{},through:Math.min(until,now),counts:at<=now?Object.fromEntries(keys.map(key=>[key,0])):null};
  });
  const mine=login?.toLowerCase();
  for (const row of rows) {
    if (row.removed || row.draft) continue;
    const first=new Map();
    const add=(key,at)=>{
      if (!(at>=start && at<end && at<=now)) return;
      if (at<(first.get(key) ?? Infinity)) first.set(key,at);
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
      const reviewer=typeof review.login==='string'?review.login.toLowerCase():'';
      if (reviewer && reviewer===row.author?.toLowerCase()) continue;
      const at=Date.parse(review.at);
      add('reviewed',at);
      if (review.bindingApproval===true) {
        add('approved',at);
        if (fromSlack && at>=shared) add('slackApproved',at);
        if (mine && !review.automated && reviewer===mine) add('myApprovals',at);
      }
      if (fromSlack && at>=shared) firstSlackReview=Math.min(firstSlackReview,at);
    }
    add('slackReviewed',firstSlackReview);
    for (const [key,at] of first) {
      const bin=bins[Math.floor((at-start)/hour)];
      (bin.added[key] ??= []).push(row.id);
      bin.counts[key]++;
    }
  }
  const totals=Object.fromEntries(keys.map(key=>[key,0]));
  for (const {counts} of bins) if (counts) for (const key of keys) {
    totals[key]+=counts[key];
    counts[key]=totals[key];
  }
  return bins;
}

const colors={merged:['#17664f','#83d3ad'],myMerges:['#aa4a17','#ffae74'],reviewed:['#285eaf','#8eb8ff'],
  approved:['#17664f','#83d3ad'],myApprovals:['#aa4a17','#ffae74'],slackShared:['#285eaf','#8eb8ff'],
  slackReviewed:['#17664f','#83d3ad'],slackApproved:['#7854a4','#cfb2f5'],slackMerged:['#aa4a17','#ffae74']};

export function drawReviewDayCharts(root,bins,{language,timeZone,dark,throughLabel,onSelect}) {
  const time=new Intl.DateTimeFormat(language,{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  for (const card of root.querySelectorAll('[data-review-day-chart]')) {
    const canvas=card.querySelector('canvas');
    const ctx=canvas.getContext('2d');
    const output=card.querySelector('output');
    const tooltip=card.querySelector('.trend-tooltip');
    if (!ctx || !bins.length) {
      ctx?.clearRect(0,0,canvas.width,canvas.height);
      output.textContent='';
      tooltip.hidden=true;
      tooltip.replaceChildren();
      canvas.onclick=canvas.onpointermove=canvas.onpointerleave=canvas.onblur=canvas.onkeydown=null;
      continue;
    }
    const entries=[...card.querySelectorAll('[data-review-day-series]')].map(input=>{
      const key=input.dataset.reviewDaySeries;
      return {key,input,color:colors[key][Number(dark)],label:input.labels[0].textContent.trim()};
    });
    const selected=entries.filter(entry=>entry.input.checked);
    const left=36,right=canvas.width-23,top=13,bottom=canvas.height-27;
    const start=bins[0].at;
    const end=bins.at(-1).until;
    const x=at=>left+(right-left)*(at-start)/(end-start);
    const pointX=bin=>x(bin.counts?bin.through:bin.at);
    const highest=Math.max(1,...bins.flatMap(bin=>selected.map(({key})=>bin.counts?.[key] || 0)));
    const step=Math.ceil(highest/4);
    const maximum=Math.ceil(highest/step)*step;
    const y=value=>bottom-(bottom-top)*value/maximum;
    const color=getComputedStyle(card).getPropertyValue('--muted');
    const grid=getComputedStyle(card).getPropertyValue('--line');
    const latest=bins.findLastIndex(bin=>bin.counts);
    let point=Math.max(0,latest);
    function choose(key,index) {
      onSelect(key,bins[index].through,new Set(bins.slice(0,index+1).flatMap(bin=>bin.added[key] || [])));
    }
    function choices(index) {
      const bin=bins[index];
      output.replaceChildren();
      if (!bin?.counts || !selected.length) return;
      output.append(throughLabel+' '+time.format(bin.through));
      for (const {key,label} of selected) {
        const button=document.createElement('button');
        button.type='button';
        button.dataset.trendKey=key;
        button.textContent=label+' '+bin.counts[key];
        button.disabled=!bin.counts[key];
        button.onclick=()=>choose(key,index);
        output.append(button);
      }
    }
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
      const endLabel=time.format(end);
      const endLabelLeft=right-ctx.measureText(endLabel).width/2;
      let previousLabelRight=-Infinity;
      for (let index=0;index<bins.length;index+=stride) {
        const at=bins[index].at;
        const label=time.format(at);
        const labelX=x(at);
        const halfWidth=ctx.measureText(label).width/2;
        if (labelX-halfWidth<previousLabelRight+8 || labelX+halfWidth+8>endLabelLeft) continue;
        ctx.fillText(label,labelX,bottom+19);
        previousLabelRight=labelX+halfWidth;
      }
      ctx.fillText(endLabel,right,bottom+19);
      if (cursor) {
        const cursorX=pointX(bins[point]);
        ctx.beginPath();ctx.moveTo(cursorX,top);ctx.lineTo(cursorX,bottom);ctx.stroke();
      }
      selected.forEach(({key,color})=>{
        ctx.strokeStyle=color;
        ctx.fillStyle=color;
        ctx.lineWidth=2.5;
        ctx.setLineDash(['myMerges','myApprovals','slackMerged'].includes(key)?[6,4]:[]);
        ctx.beginPath();
        ctx.moveTo(left,y(0));
        let previousCount=0;
        for(let i=0;i<=latest;i++) {
          const bin=bins[i];
          const count=bin.counts[key];
          const xAt=pointX(bin);
          ctx.lineTo(xAt,y(previousCount));
          ctx.lineTo(xAt,y(count));
          previousCount=count;
        }
        ctx.stroke();
        const dot=cursor?point:latest;
        if(bins[dot]?.counts) {
          ctx.beginPath();ctx.arc(pointX(bins[dot]),y(bins[dot].counts[key]),3,0,Math.PI*2);ctx.fill();
        }
      });
      const bin=bins[point];
      const timeLabel=bin.counts?throughLabel+' '+time.format(bin.through):time.format(bin.at);
      tooltip.hidden=!cursor || !bin.counts || !selected.length;
      if (!tooltip.hidden) {
        const heading=document.createElement('strong');
        heading.textContent=timeLabel;
        tooltip.replaceChildren(heading,...selected.map(({key,label,color})=>{
          const item=document.createElement('div');
          const marker=document.createElement('span');
          marker.style.backgroundColor=color;
          item.append(marker,label+' '+bin.counts[key]);
          return item;
        }));
        const plotWidth=canvas.clientWidth;
        tooltip.style.maxWidth=plotWidth+'px';
        tooltip.style.whiteSpace='normal';
        tooltip.style.overflowWrap='anywhere';
        const anchor=pointX(bin)*plotWidth/canvas.width;
        const width=tooltip.offsetWidth;
        tooltip.style.left=Math.max(0,anchor+10+width<=plotWidth?anchor+10:anchor-10-width)+'px';
      }
    }
    function locate(event) {
      const bounds=canvas.getBoundingClientRect();
      const target=(event.clientX-bounds.left)*canvas.width/bounds.width;
      point=bins.reduce((best,bin,index)=>{
        const candidateX=pointX(bin);
        const bestX=pointX(bins[best]);
        if (candidateX===bestX) return bin.counts && !bins[best].counts ? index : best;
        return Math.abs(candidateX-target)<Math.abs(bestX-target) ? index : best;
      },0);
      return bounds;
    }
    canvas.onpointermove=event=>{locate(event);render(true);};
    canvas.onclick=event=>{
      const bounds=locate(event);
      const bin=bins[point];
      if (!bin.counts || Math.abs(pointX(bin)*bounds.width/canvas.width-(event.clientX-bounds.left))>14) return;
      const distance=({key})=>Math.abs(y(bin.counts[key])*bounds.height/canvas.height-(event.clientY-bounds.top));
      const hits=selected.filter(entry=>bin.counts[entry.key]>0 && distance(entry)<=14);
      hits.sort((a,b)=>distance(a)-distance(b));
      if (hits.length && (hits.length===1 || bin.counts[hits[0].key]!==bin.counts[hits[1].key]))
        return choose(hits[0].key,point);
      if (hits.length) {
        choices(point);
        output.querySelector('button:enabled')?.focus();
      }
    };
    canvas.onpointerleave=canvas.onblur=()=>{point=Math.max(0,latest);render(false);};
    canvas.onkeydown=event=>{
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      point=Math.max(0,Math.min(bins.length-1,point+(event.key==='ArrowLeft'?-1:1)));
      choices(point);
      render(true);
    };
    choices(latest);
    render(false);
  }
}
