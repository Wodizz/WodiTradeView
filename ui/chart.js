'use strict';
let hover=-1,chartBoxes=[],pinned=null;
function chartTimeAxis(series,period,session,width){
  const step=(parseInt(period)||1)*minute;
  const sessionMinutes={Pre:330,Intraday:390,Post:240,Overnight:480};
  const slots=period==='line'?(sessionMinutes[session]||1000):Math.max(1,Math.min(100,Math.floor(width/8)));
  const start=Math.max(series[0].t,series.at(-1).t-(slots-1)*step);
  const dx=width/slots;
  return {start,step,slots,dx,bars:series.filter(b=>b.t>=start),offset:t=>((t-start)/step+.5)*dx};
}
function drawChart(s,stats,events) {
  const cv=document.getElementById('chart'),rect=cv.getBoundingClientRect(),w=rect.width,h=rect.height;
  if(w<2||h<2)return;
  const dpr=window.devicePixelRatio||1;
  if(cv.width!==Math.round(w*dpr)||cv.height!==Math.round(h*dpr)){cv.width=Math.round(w*dpr);cv.height=Math.round(h*dpr);}
  const g=cv.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);
  chartBoxes=[];g.font='11px Consolas,monospace';
  function label(t,x,y,c='#8e9ca7'){g.fillStyle=c;g.fillText(t,x,y);}
  function line(x,y,end,ey,color,dash=[]){g.strokeStyle=color;g.setLineDash(dash);g.beginPath();g.moveTo(x,y);g.lineTo(end,ey);g.stroke();g.setLineDash([]);}
  const isLine=s.period==='line';
  if(!s.bars.length){document.getElementById('tooltip').hidden=true;label(sessionLabel[s.chartSession]+' · 暂无分钟成交数据',24,h/2);return;}
  const left=8,right=w-58,top=17,bottom=h-58,volH=28,volBottom=h-19;
  const axis=chartTimeAxis(s.bars,s.period,s.chartSession,Math.max(1,right-left));
  const {bars,dx}=axis,bw=Math.max(1,Math.min(10,dx*.65));
  let low=Math.min(...bars.map(b=>b.l)),high=Math.max(...bars.map(b=>b.h));
  const levels=document.getElementById('walls').checked?chartLevels(stats):[];
  for(const level of levels){low=Math.min(low,level.p);high=Math.max(high,level.p);}
  const pad=Math.max((high-low)*.13,high*.0005);low-=pad;high+=pad;
  const y=p=>top+(high-p)/(high-low)*(bottom-top);
  for(let i=0;i<5;i++){const yy=top+(bottom-top)*i/4;line(left,yy,right,yy,'#263038');label((high-(high-low)*i/4).toFixed(2),right+5,yy+4);}
  const vmax=Math.max(1,...bars.map(b=>b.v||0)),ms=(parseInt(s.period)||1)*60000;
  const hits=bars.map(()=>[]);
  if(document.getElementById('markers').checked){
    for(const e of events){const i=bars.findIndex(b=>e.t>=b.t && e.t<b.t+ms);if(i>=0)hits[i].push(e);}
  }
  bars.forEach((b,i)=>{
    const x=left+axis.offset(b.t),up=b.c>=b.o,col=up?'#4bd3a2':'#ed816c';
    if(isLine){
      const prev=bars[i-1];
      if(prev && prev.session===b.session && b.t-prev.t<=minute)line(x-dx,y(prev.c),x,y(b.c),'#ffb54b');
      else {g.fillStyle='#ffb54b';g.fillRect(x-1,y(b.c)-1,2,2);}
    }else{
      line(x,y(b.h),x,y(b.l),col);g.fillStyle=col;g.fillRect(x-bw/2,Math.min(y(b.o),y(b.c)),bw,Math.max(1.2,Math.abs(y(b.o)-y(b.c))));
    }
    g.globalAlpha=.52;g.fillRect(x-bw/2,volBottom-(b.v||0)/vmax*volH,bw,(b.v||0)/vmax*volH);g.globalAlpha=1;
    chartBoxes.push({x,b,hits:hits[i],dx});

  });
  const tickCount=Math.max(1,Math.min(6,Math.floor((right-left)/65)));
  const stride=Math.ceil(axis.slots/tickCount);
  for(let i=0;i<axis.slots;i+=stride){
    const t=axis.start+i*axis.step;
    if(s.chartSession!=='all' && t>bars.at(-1).t && sessionOf(null,t)!==s.chartSession)continue;
    label(Market.et(t).slice(0,5),Math.max(left,left+axis.offset(t)-12),h-4);
  }
  const last=bars.at(-1),lastY=y(last.c);
  line(chartBoxes.at(-1).x,lastY,right,lastY,'#ffb54b',[2,3]);
  g.fillStyle='#3b3022';g.fillRect(right,lastY-8,56,16);label(last.c.toFixed(2),right+4,lastY+4,'#ffb54b');
  const sorted=levels.map(l=>({...l,yy:y(l.p)})).sort((a,b)=>a.yy-b.yy);
  let bottomLabel=top-16;
  for(const l of sorted){
    l.labelY=Math.max(l.yy,bottomLabel+16);bottomLabel=l.labelY;
    line(left,l.yy,right,l.yy,l.color,[4,5]);
  }
  for(let i=sorted.length-1;i>=0;i--){
    const l=sorted[i],next=sorted[i+1];
    l.labelY=Math.min(l.labelY,next?next.labelY-16:bottom);
    const text=l.name+'  '+l.p.toFixed(2),wid=g.measureText(text).width+12;
    line(right-wid,l.labelY,right-wid-14,l.yy,l.color);
    g.fillStyle='#101820';g.fillRect(right-wid,l.labelY-7,wid,14);
    label(text,right-wid+4,l.labelY+4,l.color);
  }
  for(const [i,group] of hits.entries()){
    if(!group.length)continue;
    const item=group.find(e=>e===pinned)||group.reduce((a,b)=>a.premium>b.premium?a:b);
    const {b,x}=chartBoxes[i], yy=item.side==='B'?Math.min(bottom+3,y(b.l)+10):Math.max(10,y(b.h)-10);
    const col=item.side==='B'?'#4bd3a2':item.side==='S'?'#ed816c':'#a6b1ba';
    g.fillStyle='#121b21';g.strokeStyle=col;g.beginPath();g.arc(x,yy,6,0,Math.PI*2);g.fill();g.stroke();
    g.font='bold 9px Consolas';label(item.side,x-2.7,yy+3,col);g.font='11px Consolas,monospace';
  }
  const focus=pinned?chartBoxes.findIndex(box=>pinned.t>=box.b.t && pinned.t<box.b.t+ms):hover;
  if(focus>=0 && focus<bars.length){
    const box=chartBoxes[focus];line(box.x,top,box.x,volBottom,'#738494',[3,4]);
    const tip=document.getElementById('tooltip'), b=box.b;
    tip.textContent=sessionLabel[b.session]+' '+Market.day(b.t)+' '+Market.et(b.t)+' ET\nO '+b.o.toFixed(2)+'  H '+b.h.toFixed(2)+'\nL '+b.l.toFixed(2)+'  C '+b.c.toFixed(2)+'\n量 '+(b.v??'—')+'  大单 '+box.hits.length+' 笔';
    tip.style.left=Math.max(0,Math.min(w-205,box.x+12))+'px';tip.style.top='8px';tip.hidden=false;
  } else document.getElementById('tooltip').hidden=true;
}
const canvas=document.getElementById('chart');
canvas.addEventListener('mousemove',e=>{pinned=null;hover=chartBoxes.findIndex(b=>Math.abs(b.x-e.offsetX)<=b.dx/2);invalidate();});
canvas.addEventListener('mouseleave',()=>{hover=-1;invalidate();});
new ResizeObserver(()=>invalidate()).observe(canvas);
