export function trafficSize(bytes,language) {
  if (!Number.isFinite(bytes)) return '—';
  const units=['B','KB','MB','GB','TB'];
  let index=0;
  while (bytes>=1000 && index<units.length-1) {bytes/=1000;index++;}
  return new Intl.NumberFormat(language,{maximumFractionDigits:index?2:0}).format(bytes)+' '+units[index];
}

export function drawTrafficChart(canvas,data,{minutes,language,timeZone,rateSuffix}) {
  const width=canvas.clientWidth;
  if (!width || !data.samples.length) return;
  const height=250;
  const scale=Math.min(2,window.devicePixelRatio || 1);
  canvas.width=width*scale;
  canvas.height=height*scale;
  const ctx=canvas.getContext('2d');
  ctx.scale(scale,scale);
  const style=getComputedStyle(canvas);
  const colors={down:style.getPropertyValue('--traffic-down'),up:style.getPropertyValue('--traffic-up')};
  const end=Math.floor(Date.now()/60000)*60000+60000;
  const start=end-minutes*60000;
  const samples=data.samples.filter(point=>point.at>=start && point.at<end && point.ms>0);
  const yMax=Math.max(1,...samples.flatMap(point=>[point.down,point.up].map(bytes=>bytes*1000/point.ms)));
  const left=width<500?69:85,right=width-12,top=12,bottom=height-30;
  const x=at=>left+(right-left)*(at-start)/(end-start);
  const y=value=>bottom-(bottom-top)*value/yMax;
  ctx.font='11px system-ui';
  ctx.fillStyle=style.getPropertyValue('--muted');
  ctx.strokeStyle=style.getPropertyValue('--line');
  ctx.textAlign='right';
  for (let step=0;step<=4;step++) {
    const value=yMax*step/4;
    ctx.beginPath();
    ctx.moveTo(left,y(value));
    ctx.lineTo(right,y(value));
    ctx.stroke();
    ctx.fillText(trafficSize(value,language)+rateSuffix,left-6,y(value)+4,left-8);
  }
  const format=new Intl.DateTimeFormat(language,{timeZone,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  const ticks=width<500?3:6;
  for (let index=0;index<=ticks;index++) {
    const at=start+(end-start)*index/ticks;
    ctx.textAlign=index===ticks?'right':index===0?'left':'center';
    ctx.fillText(format.format(at),x(at),height-8);
  }
  for (const [key,color] of Object.entries(colors)) {
    ctx.strokeStyle=color;
    ctx.fillStyle=color;
    ctx.lineWidth=2;
    ctx.setLineDash(key==='up'?[5,3]:[]);
    ctx.beginPath();
    let prior;
    for (const point of samples) {
      const rate=point[key]*1000/point.ms;
      if (prior!==point.at-60000) ctx.moveTo(x(point.at+30000),y(rate));
      else ctx.lineTo(x(point.at+30000),y(rate));
      prior=point.at;
    }
    ctx.stroke();
    if (samples.length===1) {
      const point=samples[0];
      ctx.beginPath();
      ctx.arc(x(point.at+30000),y(point[key]*1000/point.ms),2.5,0,Math.PI*2);
      ctx.fill();
    }
  }
}
