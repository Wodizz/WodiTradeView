'use strict';
let hover=-1,chartBoxes=[],pinned=null,readBarTime=null,moved=false;
let viewStart=null,viewSlots=null,priceView=null,drawnPrice=null,drawnAxis=null,drag=null;
function resetViewport(){viewStart=null;viewSlots=null;priceView=null;drawnPrice=null;drawnAxis=null;drag=null;hover=-1;readBarTime=null;}
const plotLeft=10;
function defaultChartSlots(width){
  return Math.max(8,Math.min(68,Math.floor(width/12)));
}
function chartTimeAxis(series,period,session,width,anchor,completed=false){
  const daily=period==='day';
  if(daily){
    const slots=viewSlots??defaultChartSlots(width);
    const start=Math.max(0,Math.min(viewStart??Infinity,series.length-slots));
    const dx=width/slots,bars=series.slice(start,start+slots);
    const positions=new Map(bars.map((b,i)=>[b.t,(i+.5)*dx]));
    return {start,step:1,slots,dx,width,first:0,last:series.length-1,bars,offset:t=>positions.get(t),timeAt:i=>bars[i]?.t};
  }
  const step=(parseInt(period)||1)*minute;
  const sessionMinutes={Pre:330,Intraday:390,Post:240,Overnight:480};
  const defaultSlots=period==='line'?(sessionMinutes[session]||1000):defaultChartSlots(width);
  const available=Math.round((series.at(-1).t-series[0].t)/step)+1;
  const slots=viewSlots??(completed?Math.min(defaultSlots,available+2):defaultSlots);
  const latestStart=Math.max(series[0].t,series.at(-1).t-(slots-1)*step);
  const center=Number.isFinite(anchor)?(Math.floor(anchor/step)-Math.floor(slots/2))*step:latestStart;
  const start=Math.max(series[0].t,Math.min(latestStart,viewStart??center));
  const dx=width/slots;
  return {start,step,slots,dx,width,first:series[0].t,last:series.at(-1).t,timeAt:i=>start+i*step,bars:series.filter(b=>b.t>=start && b.t<start+slots*step),offset:t=>((t-start)/step+.5)*dx};
}
function chartGutter(width){
  return width>=600?148:108;
}
const orpPriceLines=[
  {field:'high',name:'ORB 上沿',short:'ORB↑',color:'#75aaff'},
  {field:'low',name:'ORB 下沿',short:'ORB↓',color:'#75aaff'},
  {field:'vwap',name:'VWAP',color:'#f3af57'}
];
function activeTargets(lines,r){
  if(r?.ext || r?.opening!=='locked' || !(r.high>r.low))return [];
  const unit=r.high-r.low,targets=new Map();
  for(const {from,to,price:p} of lines){
    if(from>r.end || to<r.t)continue;
    const edge=p>r.high?r.high:r.low,n=Math.round(2*(p-edge)/unit)/2;
    if(!n || Math.abs(p-edge-n*unit)>.0001)continue;
    targets.set(n,{name:(n>0?'+':'')+n+'R',p,n,color:n>0?'#75ce9f':'#f19c96'});
  }
  return [...targets.values()];
}
// Keep close and named levels first. Use the remaining space for nearby R
// levels, then position the tags in price order without moving their lines.
function placePriceTags(tags,top,bottom,y){
  const gap=bottom-top>=(tags.length-1)*19?19:16;
  const count=Math.floor((bottom-top)/gap)+1;
  const placed=tags.slice(0,count).map(tag=>{
    const pos=y(tag.p);
    return {...tag,at:Math.max(top,Math.min(bottom,pos)),arrow:pos<top?'↑':pos>bottom?'↓':''};
  }).sort((a,b)=>b.p-a.p);
  let next=top;
  for(const tag of placed){
    tag.labelY=Math.max(next,tag.at);next=tag.labelY+gap;
  }
  next=bottom;
  for(let i=placed.length-1;i>=0;i--){
    const tag=placed[i];
    tag.labelY=Math.min(tag.labelY,next);next=tag.labelY-gap;
  }
  return placed;
}
const difColor='#7ed6ff',deaColor='#f5b87d',rsiColor='#c3a8ff';
// Reserve room for the time axis and price labels before distributing the
// remaining height. Zoom enlarges the studies inside the existing canvas.
function chartPaneSizes(height,zoom,showRSI,showMACD,showORP){
  const available=Math.max(0,height-44);
  const size=(min,share)=>Math.round(Math.max(min,available*share*zoom));
  const vol=size(20,.065),rsi=showRSI?size(42,.12):0;
  const macd=showMACD?size(42,.14):0,orp=showORP?size(40,.085):0;
  const ratio=Math.min(1,.57*available/(vol+rsi+macd+orp));
  return {vol:Math.floor(vol*ratio),rsi:Math.floor(rsi*ratio),macd:Math.floor(macd*ratio),orp:Math.floor(orp*ratio)};
}
function drawStudyLine(g,boxes,field,color,y,step){
  let prev=null;
  g.beginPath();g.strokeStyle=color;g.lineWidth=1.5;
  for(const box of boxes){
    const value=box.ind?.[field];
    if(!Number.isFinite(value)){prev=null;continue;}
    if(prev && (!step || box.b.t-prev.b.t===step))g.lineTo(box.x,y(value));
    else g.moveTo(box.x,y(value));
    prev=box;
  }
  g.stroke();g.lineWidth=1;
}
function signedRange(min,max,symmetric){
  // Include zero for both histograms, even when every visible value has one sign.
  const extent=Math.max(-min,max);
  if(!extent)return {low:-1,high:1};
  const pad=extent*.07;
  return symmetric?{low:-extent-pad,high:extent+pad}:
    {low:min<0?min-pad:0,high:max>0?max+pad:0};
}
function axisNumber(v){
  if(!v)return '0';
  return (v>0?'+':'−')+Number(Math.abs(v).toPrecision(3)).toString();
}
function studyPanel(g,left,right,top,height,title,parameters){
  g.fillStyle='#121c27';g.fillRect(left,top,right-left,height);
  g.fillStyle='#2a3949';g.fillRect(left,top,g.canvas.clientWidth-left,1);
  const center=top+height/2,room=g.canvas.clientWidth-right-59;
  const detail=parameters && room>=50 && height>=38;
  g.fillStyle='#c3d1df';g.fillText(title,right+56,center+(detail?-3:4),room);
  if(detail){g.fillStyle='#90a2b5';g.fillText(parameters,right+56,center+11,room);}
}
function studyTicks(g,left,right,low,high,y,rsi=false){
  const ticks=rsi?[30,70]:[...new Set([0,high,low])];
  for(const val of ticks){
    const yy=y(val);
    g.strokeStyle=val===0?'#718398':'#344354';g.setLineDash(val===0?[]:[3,4]);g.beginPath();
    g.moveTo(left,yy);g.lineTo(right,yy);g.stroke();g.setLineDash([]);
    if(!rsi && val!==0 && Math.abs(yy-y(0))<12)continue;
    g.fillStyle='#a7b8ca';g.fillText(rsi?String(val):axisNumber(val),right+5,yy+4,47);
  }
}
function drawOscillator(g,boxes,top,left,right,step,rsi,height,symmetric){
  const pad=rsi?2:7,bottom=top+height-pad,plotTop=top+pad;
  studyPanel(g,left,right,top,height,rsi?'RSI 14':'MACD',rsi?'':'12/26/9');
  let low=0,high=100;
  if(!rsi){
    let min=0,max=0;
    for(const {ind} of boxes){
      if(!ind)continue;
      min=Math.min(min,ind.dif,ind.dea,ind.histogram_x2);max=Math.max(max,ind.dif,ind.dea,ind.histogram_x2);
    }
    ({low,high}=signedRange(min,max,symmetric));
  }
  const y=v=>bottom-(v-low)/(high-low)*(bottom-plotTop);
  studyTicks(g,left,right,low,high,y,rsi);
  if(rsi)drawStudyLine(g,boxes,'rsi14',rsiColor,y,step);
  else{
    for(const {x,bw,ind} of boxes){
      if(!ind)continue;
      const v=ind.histogram_x2;if(!v)continue;
      g.fillStyle=v>=0?'#358e7c':'#a55b67';
      g.fillRect(x-bw/2,Math.min(y(0),y(v)),bw,Math.max(1,Math.abs(y(v)-y(0))));
    }
    drawStudyLine(g,boxes,'dif',difColor,y,step);drawStudyLine(g,boxes,'dea',deaColor,y,step);
  }
}
function referenceClose(s,bar){
  const quoteTime=Market.stamp(s.q.timestamp);
  if(s.period!=='day' && Number.isFinite(quoteTime) && s.q.trade_session===bar.session &&
      sessionDate(quoteTime,bar.session)===bar.sessionDate && Number(s.q.prev_close)>0)return Number(s.q.prev_close);
  for(let i=s.daily.length-1;i>=0;i--){
    const b=s.daily[i];
    if(b.c>0 && Market.day(b.t)<bar.sessionDate)return b.c;
  }
  return null;
}
function drawChart(s,events,stats={}) {
  const daily=s.period==='day',isLine=s.period==='line';
  const rsiOn=!isLine && $('rsiEnabled').checked,macdLines=!isLine && $('macdEnabled').checked;
  const cv=document.getElementById('chart'),w=cv.clientWidth,h=cv.clientHeight;
  if(w<2||h<2)return;
  const width=Math.max(1,w-chartGutter(w)-plotLeft);
  const zoomScale=!viewSlots||isLine?1:Math.max(.9,Math.min(1.25,Math.pow(defaultChartSlots(width)/viewSlots,.25)));
  const orpOn=probeJob?.s===s && probeJob.tf===String(parseInt(s.period)) && !!probeJob.values && $('orpEnabled').checked && !isLine && !daily;
  const orpHistogram=orpOn && $('orpMacd').checked;
  const sizes=chartPaneSizes(h,zoomScale,rsiOn,macdLines,orpHistogram);
  const overlay=orpOverlays(s);
  const indicators=rsiOn||macdLines?chartTechnicals(s):null,symmetric=$('zeroSymmetric').checked;
  const dpr=window.devicePixelRatio||1;
  if(cv.width!==Math.round(w*dpr)||cv.height!==Math.round(h*dpr)){cv.width=Math.round(w*dpr);cv.height=Math.round(h*dpr);}
  const g=cv.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);
  $('scaleBasis').hidden=true;chartBoxes=[];drawnAxis=null;drawnPrice=null;g.font='12px Consolas,monospace';
  function label(t,x,y,c='#8e9ca7'){g.fillStyle=c;g.fillText(t,x,y);}
  function line(x,y,end,ey,color){g.strokeStyle=color;g.beginPath();g.moveTo(x,y);g.lineTo(end,ey);g.stroke();}
  if(!s.bars.length){showChartFocus(-1);label(daily?'暂无日线行情':sessionLabel[s.chartSession]+' · 暂无分钟成交数据',24,h/2);return;}
  const left=plotLeft,right=w-chartGutter(w),top=14,timeline=h-20;
  const macdTop=timeline-sizes.macd,rsiTop=macdTop-sizes.rsi,volTop=rsiTop-sizes.vol;
  const orpTop=volTop-sizes.orp,bottom=orpTop-10,volBottom=rsiTop-2,volH=sizes.vol-5;
  const tail=s.bars.at(-1),quoteT=Market.stamp(s.q.timestamp);
  const pastSession=daily?(Number.isFinite(quoteT) && tail.sessionDate!==Market.day(quoteT)):Number.isFinite(quoteT) && quoteT-tail.t>=(parseInt(s.period)||1)*minute &&
    (Market.day(tail.t)!==Market.day(quoteT)||tail.session!==s.q.trade_session);
  const axis=chartTimeAxis(s.bars,s.period,s.chartSession,Math.max(1,right-left),pinned?.t,pastSession);
  drawnAxis=axis;
  if(!axis.bars.length){
    showChartFocus(-1);label(Market.day(axis.start)+' '+Market.et(axis.start).slice(0,5)+' ET · 此窗口无成交，可拖动或回到实时',12,h/2);return;
  }
  const {bars,dx}=axis,bw=Math.max(1/(window.devicePixelRatio||1),dx*.70);
  const last=bars.at(-1),reading=orpOn?confirmedProbe(s,last):null;
  const orpTags=reading?orpPriceLines.map(l=>({...l,p:reading[l.field]})).filter(l=>Number.isFinite(l.p)):[];
  const extensions=orpOn && $('orpTargets').checked
    ?(probeJob.lines||[]).filter(l=>l.from<=(reading?.end??last.t) && l.to>=axis.start):[];
  const targets=activeTargets(extensions,reading);
  const options=$('walls').checked && viewStart==null && !pinned && readBarTime==null && !pastSession && (!s.lbClosed || s.ibOnline) && !s.closed
    ?chartLevels(stats):[];
  let low=Math.min(...bars.map(b=>b.l)),high=Math.max(...bars.map(b=>b.h));
  for(const b of bars)for(const curve of overlay){
    const price=curve.values.get(b.t);
    if(Number.isFinite(price)){low=Math.min(low,price);high=Math.max(high,price);}
  }
  if($('priceScale').value==='levels'){
    for(const {p} of [...options,...orpTags,...targets.filter(l=>Math.abs(l.n)<=1)]){
      low=Math.min(low,p);high=Math.max(high,p);
    }
  }
  const pad=Math.max((high-low)*.13,high*.0005);low-=pad;high+=pad;
  const relative=$('priceScale').value==='change';
  const ref=relative?referenceClose(s,bars.at(-1)):null;
  if(relative){
    $('scaleBasis').hidden=false;
    $('scaleBasis').textContent=ref?'0% 参考收盘 '+fmt(ref):'缺参考收盘 · 使用价格轴';
  }
  if(ref){
    const half=priceView?.ref===ref?(priceView.high-priceView.low)/2:Math.max(high-ref,ref-low);
    low=ref-half;high=ref+half;
  }else if(priceView && !priceView.ref){low=priceView.low;high=priceView.high;}
  drawnPrice={low,high,ref,top,bottom};
  const y=p=>top+(high-p)/(high-low)*(bottom-top);
  const tickCount=Math.max(1,Math.min(9,Math.floor((right-left)/85)));
  const stride=Math.ceil(axis.slots/tickCount);
  for(let i=0;i<axis.slots;i+=stride){
    const x=left+(i+.5)*dx;
    line(x,top,x,bottom,'#202c38');
  }
  const gridTicks=[];
  const intervals=ref?4:5;
  for(let i=0;i<=intervals;i++){
    const price=high-(high-low)*i/intervals,yy=y(price);
    line(left,yy,right,yy,'#25313e');gridTicks.push({price,yy});
  }
  line(right,top,right,timeline,'#344354');
  studyPanel(g,left,right,volTop,sizes.vol,'成交量');
  const maxVolume=Math.max(0,...bars.map(b=>b.v||0));
  if(maxVolume){g.fillStyle='#a7b8ca';g.fillText(compact(maxVolume),right+5,volTop+sizes.vol/2+4,47);}
  const vmax=maxVolume||1,ms=(parseInt(s.period)||1)*60000;
  const hits=bars.map(()=>[]),barIndex=new Map(bars.map((b,i)=>[daily?b.sessionDate:b.t,i]));
  if(document.getElementById('markers').checked){
    for(const e of events){const i=barIndex.get(daily?Market.day(e.t):bucketStart(e.t,ms,sessionOf(null,e.t)));if(i!=null)hits[i].push(e);}
  }
  // Draw levels behind the candles. Overlapping option strikes share one
  // horizontal stroke while their distinct names remain on the price axis.
  g.save();g.beginPath();g.rect(left,top,right-left,bottom-top);g.clip();
  for(const l of extensions){
    if(l.from>=axis.start+axis.step*axis.slots || l.price<low || l.price>high)continue;
    line(left+axis.offset(l.from),y(l.price),left+axis.offset(l.to),y(l.price),l.color||'#71899c');
  }
  g.setLineDash([5,4]);
  const drawn=new Set();
  for(const {p,color} of options){
    if(p<low || p>high || drawn.has(p))continue;
    drawn.add(p);
    line(left,y(p),right,y(p),color);
  }
  g.setLineDash([]);g.restore();
  bars.forEach((b,i)=>{
    const x=left+axis.offset(b.t),up=b.c>=b.o,col=up?'#4dd6b2':'#fa8391';
    g.save();g.beginPath();g.rect(left,top,right-left,bottom-top);g.clip();
    if(isLine){
      const prev=bars[i-1];
      if(prev && prev.session===b.session && b.t-prev.t<=minute)line(x-dx,y(prev.c),x,y(b.c),'#ffb54b');
      else {g.fillStyle='#ffb54b';g.fillRect(x-1,y(b.c)-1,2,2);}
    }else{
      line(x,y(b.h),x,y(b.l),col);g.fillStyle=col;g.fillRect(x-bw/2,Math.min(y(b.o),y(b.c)),bw,Math.max(1.2,Math.abs(y(b.o)-y(b.c))));
    }
    g.restore();g.fillStyle=col;g.globalAlpha=.50;g.fillRect(x-bw/2,volBottom-(b.v||0)/vmax*volH,bw,(b.v||0)/vmax*volH);g.globalAlpha=1;
    chartBoxes.push({x,b,hits:hits[i],dx,bw,ind:indicators?.get(b.t)});

  });
  const lineStep=daily?0:ms;
  g.save();g.beginPath();g.rect(left,top,right-left,bottom-top);g.clip();
  if(orpOn){
    for(const {field,color} of orpPriceLines){
      const vwap=field==='vwap';
      g.beginPath();g.strokeStyle=color;g.lineWidth=vwap?1.6:1.3;g.setLineDash(vwap?[]:[5,3]);
      let prev=null;
      for(const {b,x} of chartBoxes){
        const value=probeJob.values.get(b.t)?.[field];
        if(!Number.isFinite(value)){prev=null;continue;}
        if(prev && b.t-prev.t===ms && prev.session===b.session && prev.sessionDate===b.sessionDate)g.lineTo(x,y(value));
        else g.moveTo(x,y(value));
        prev=b;
      }
      g.stroke();
    }
    g.setLineDash([]);g.lineWidth=1;
  }
  for(const curve of overlay){
    g.beginPath();g.strokeStyle=curve.color;g.lineWidth=curve.width;
    let prev,prior;
    for(const {b,x} of chartBoxes){
      const value=curve.values.get(b.t);
      if(!Number.isFinite(value)){prev=null;continue;}
      if(!prev || b.t-prev.t!==ms)g.moveTo(x,y(value));
      else if(!curve.wait || curve.frame*minute<=ms || prior!==value)g.lineTo(x,y(value));
      prior=value;
      prev=b;
    }
    g.stroke();g.lineWidth=1;
  }
  g.restore();
  if(rsiOn)drawOscillator(g,chartBoxes,rsiTop,left,right,lineStep,true,sizes.rsi,symmetric);
  if(macdLines)drawOscillator(g,chartBoxes,macdTop,left,right,lineStep,false,sizes.macd,symmetric);
  if(orpOn){
    g.save();g.beginPath();g.rect(left,top,right-left,bottom-top);g.clip();
    const used=[];
    function signal(text,x,anchor,above,color,boxed){
      g.font='bold 10px "Segoe UI","Microsoft YaHei UI",sans-serif';
      const width=g.measureText(text).width+6;
      x=Math.max(left,Math.min(x-width/2,right-width));
      for(let i=0;i<5;i++){
        const yy=anchor+(above?-1:1)*(13+i*14);
        if(yy<top+6||yy>bottom-6||used.some(a=>Math.abs(yy-a.y)<13 && x<a.end && x+width>a.x))continue;
        used.push({x,end:x+width,y:yy});
        g.fillStyle=boxed?color:'#101821ce';g.fillRect(x,yy-6,width,13);
        label(text,x+3,yy+4,boxed?'white':color);
        break;
      }
      g.font='12px Consolas,monospace';
    }
    for(const box of chartBoxes){
      const r=probeJob.values.get(box.b.t);
      if(!r)continue;
      for(const shape of r.shapes){
        const topSignal=['T PROBE','TD','F PUT','rP'].includes(shape.label);
        const color=r.counter?.includes(shape.label)?'#ff9800':typeof shape.color==='string'?shape.color:topSignal?'#f19b87':'#70d6ad';
        const yy=Math.max(top+6,Math.min(bottom-6,y(shape.price)));
        if(['F PUT','F CALL','rP','rC'].includes(shape.label)){
          signal(shape.label,box.x,yy,topSignal,topSignal?'#be4758':'#167c60',true);
          continue;
        }
        g.fillStyle=color;g.beginPath();
        if(shape.label==='TD'||shape.label==='BD'){
          g.moveTo(box.x,yy-4);g.lineTo(box.x+4,yy);g.lineTo(box.x,yy+4);g.lineTo(box.x-4,yy);
        }else{
          const sign=topSignal?1:-1;
          g.moveTo(box.x,yy+4*sign);g.lineTo(box.x-4,yy-3*sign);g.lineTo(box.x+4,yy-3*sign);
        }
        g.closePath();g.fill();
        signal(shape.label,box.x,yy,topSignal,color,false);
      }
      for(const note of r.marks.filter(m=>!r.shapes.some(sh=>sh.label===m))){
        const above=/↓|PUT|早T/.test(note);
        signal(note,box.x,y(above?box.b.h:box.b.l),above,above?'#be4758':'#167c60',true);
      }
    }
    g.restore();
    if(orpHistogram){
      studyPanel(g,left,right,orpTop,sizes.orp,'ORP ×2');
      const values=bars.map(b=>probeJob.values.get(b.t)?.macd);
      const valid=values.filter(Number.isFinite);
      const range=signedRange(Math.min(0,...valid),Math.max(0,...valid),symmetric);
      const upper=orpTop+7,lower=volTop-7;
      const oy=v=>lower-(v-range.low)/(range.high-range.low)*(lower-upper);
      const zero=oy(0);
      studyTicks(g,left,right,range.low,range.high,oy);
      for(const [i,v] of values.entries()){
        if(!Number.isFinite(v)||v===0)continue;
        g.fillStyle=v>=0?'#51b69a':'#de8273';
        g.fillRect(chartBoxes[i].x-bw/2,Math.min(zero,oy(v)),bw,Math.max(1,Math.abs(zero-oy(v))));
      }
    }
  }
  for(let i=0;i<axis.slots;i+=stride){
    const t=axis.timeAt(i);if(t==null)continue;
    if(!daily && s.chartSession!=='all' && t>bars.at(-1).t && sessionOf(null,t)!==s.chartSession)continue;
    label(daily?Market.day(t).slice(5):Market.et(t).slice(0,5),Math.max(left,left+axis.offset(t)-12),h-4);
  }
  const tags=[...orpTags,...options];
  if(last.c>=low && last.c<=high)tags.unshift({name:'收',p:last.c,color:'#e5ecf2',close:true});
  tags.push(...targets.filter(l=>l.p>=low && l.p<=high)
    .sort((a,b)=>Math.abs(a.p-last.c)-Math.abs(b.p-last.c)));
  const placed=placePriceTags(tags,top,bottom,y);
  const x=right+10,tagWidth=w-x-2;
  for(const tag of placed){
    const name=w<600 && tag.short?tag.short:tag.name;
    const text=tag.arrow+name+' '+tag.p.toFixed(2);
    line(right,tag.at,x,tag.labelY,tag.color);
    g.fillStyle=tag.close?'#354654':'#1b2938';g.fillRect(x,tag.labelY-7,tagWidth,15);
    g.fillStyle=tag.color;g.fillRect(x,tag.labelY-7,2,15);
    g.fillText(text,x+6,tag.labelY+4,tagWidth-9);
  }
  for(const {price,yy} of gridTicks){
    const atZero=ref && Math.abs(price-ref)<1e-8;
    if(atZero)label('0%',left+4,yy-4,'#b6c9da');
    if(placed.every(tag=>Math.abs(tag.labelY-yy)>14))label(ref?(atZero?'0%':axisNumber((price/ref-1)*100)+'%'):price.toFixed(2),right+7,yy+4);
  }
  for(const [i,group] of hits.entries()){
    if(!group.length)continue;
    const item=(pinned && group.includes(pinned)?pinned:null)||group.reduce((a,b)=>a.premium>b.premium?a:b);
    const {b,x}=chartBoxes[i];
    if(b.h<low || b.l>high)continue;
    const yy=item.side==='B'?Math.min(bottom+3,y(b.l)+10):Math.max(10,y(b.h)-10);
    const col=item.side==='B'?'#4bd3a2':item.side==='S'?'#ed816c':'#a6b1ba';
    g.fillStyle='#121b21';g.strokeStyle=col;g.beginPath();g.arc(x,yy,6,0,Math.PI*2);g.fill();g.stroke();
    g.font='bold 9px Consolas';label(item.side,x-2.7,yy+3,col);g.font='12px Consolas,monospace';
  }
  showChartFocus(hover>=0?hover:readBarTime!=null?chartBoxes.findIndex(b=>b.b.t===readBarTime):pinnedIndex());
}
function pinnedIndex(){
  return pinned?chartBoxes.findIndex(box=>box.hits.includes(pinned)):-1;
}
function showChartFocus(index){
  const tip=document.getElementById('tooltip'),cross=document.getElementById('crosshair');
  const box=chartBoxes[index];
  tip.hidden=cross.hidden=!box;
  const shown=box?.b||chartBoxes.at(-1)?.b;
  const daily=active?.period==='day';
  const html=orpOverlays(active).map(c=>'<span style="color:'+esc(c.color)+'">EMA '+c.frame+'m · '+c.length+' '+fmt(c.values.get(shown?.t))+'</span>').join('');
  const el=$('maLegend');el.hidden=!html;if(el.lastHtml!==html){el.innerHTML=html;el.lastHtml=html;}
  $('barStamp').textContent=shown?(daily?shown.sessionDate:Market.et(shown.t).slice(0,5)+' ET')+' · '+(box?'选读':'最新柱'):'等待 K 线';
  for(const [id,key] of [['barOpen','o'],['barHigh','h'],['barLow','l'],['barClose','c']])$(id).textContent=fmt(shown?.[key]);
  $('barClose').className=shown?(shown.c>=shown.o?'positive':'negative'):'';
  if(!box)return;
  const b=box.b;
  cross.style.left=box.x+'px';
  tip.textContent=(daily?'日 K '+b.sessionDate:sessionLabel[b.session]+' '+Market.day(b.t)+' '+Market.et(b.t)+' ET')+'\nO '+b.o.toFixed(2)+'  H '+b.h.toFixed(2)+'\nL '+b.l.toFixed(2)+'  C '+b.c.toFixed(2)+'\n成交量 '+fmt(b.v,0)+'  大单 '+box.hits.length+' 笔';
  if(box.ind && $('rsiEnabled').checked)tip.textContent+='\nRSI14 '+fmt(box.ind.rsi14);
  if(box.ind && $('macdEnabled').checked)tip.textContent+='\nDIF '+fmt(box.ind.dif,3)+'  DEA '+fmt(box.ind.dea,3);
  const probe=probeJob?.values?.get(b.t);
  if(probe)tip.textContent+='\nOR '+fmt(probe.low)+'–'+fmt(probe.high)+'  VWAP '+fmt(probe.vwap)+'\nMACD ×2 '+fmt(probe.macd,3)+(probe.marks.length?'\n'+probe.marks.map(m=>m+' '+signalMeaning(m)+(probe.counter.includes(m)?'（逆势）':'')).join(' · '):'');
  const w=canvas.clientWidth,tw=tip.offsetWidth;
  tip.style.left=Math.max(0,box.x+tw+12<=w?box.x+12:box.x-tw-12)+'px';
}
const canvas=document.getElementById('chart');
function shiftView(start,axis){
  readBarTime=null;
  const latest=axis.last-(axis.slots-1)*axis.step;
  viewStart=Math.max(axis.first,Math.min(latest,axis.first+Math.round((start-axis.first)/axis.step)*axis.step));hover=-1;
  invalidate();
}
function zoomView(factor,x){
  const a=drawnAxis;if(!a)return;
  const slots=viewSlots??a.slots;
  const available=Math.ceil((a.last-a.first)/a.step)+1;
  const next=Math.max(8,Math.min(Math.max(16,available,slots),Math.round(slots*factor)));
  if(next===slots)return;
  const follow=viewStart==null && !pinned && readBarTime==null;
  const lastStart=Math.max(a.first,a.last-(slots-1)*a.step);
  const start=viewStart??(follow?lastStart:a.start);
  const cursor=x??(follow?plotLeft+a.width:plotLeft+a.width/2);
  const fraction=Math.max(0,Math.min(1,(cursor-plotLeft)/a.width));
  const anchor=start+(slots-next)*fraction*a.step;
  const endStart=Math.max(a.first,a.last-(next-1)*a.step);
  const snapped=Math.max(a.first,Math.min(endStart,a.first+Math.round((anchor-a.first)/a.step)*a.step));
  viewSlots=next;
  viewStart=follow && (x==null||snapped===endStart)?null:snapped;
  if(readBarTime!=null){
    const pos=active.period==='day'?active.bars.findIndex(b=>b.t===readBarTime):readBarTime;
    if(pos<snapped || pos>=snapped+next*a.step)readBarTime=null;
  }
  hover=-1;invalidate();
}
canvas.addEventListener('wheel',e=>{
  if(!drawnAxis)return;e.preventDefault();
  if(e.shiftKey || Math.abs(e.deltaX)>Math.abs(e.deltaY))shiftView(drawnAxis.start+Math.sign(e.deltaX||e.deltaY)*Math.max(1,Math.round(drawnAxis.slots/10))*drawnAxis.step,drawnAxis);
  else zoomView(e.deltaY<0?.8:1.25,e.offsetX);
},{passive:false});
canvas.addEventListener('pointerdown',e=>{
  if(e.button!==0 || !drawnAxis)return;
  moved=false;drag={axis:drawnAxis,x:e.clientX,y:e.clientY,price:e.offsetX>canvas.clientWidth-chartGutter(canvas.clientWidth) && e.offsetY>=drawnPrice?.top && e.offsetY<=drawnPrice?.bottom?drawnPrice:null};canvas.setPointerCapture(e.pointerId);canvas.focus({preventScroll:true});
});
canvas.addEventListener('pointermove',e=>{
  if(drag && (Math.abs(e.clientX-drag.x)>3||Math.abs(e.clientY-drag.y)>3))moved=true;
  if(drag?.price){
    const p=drag.price,mid=(p.high+p.low)/2,half=(p.high-p.low)/2*Math.exp(Math.max(-3,Math.min(3,(e.clientY-drag.y)/140)));
    priceView={low:mid-half,high:mid+half,ref:p.ref};invalidate();return;
  }
  if(drag && Math.abs(e.clientX-drag.x)>2)shiftView(drag.axis.start-(e.clientX-drag.x)/drag.axis.dx*drag.axis.step,drag.axis);
});
canvas.addEventListener('lostpointercapture',()=>{drag=null;});
function resetChartView(){clearReview();setChartView();}
function readingBar(s){
  if(readBarTime!=null)return s.bars.find(b=>b.t===readBarTime);
  if(pinned && viewStart==null)return chartBoxes[pinnedIndex()]?.b;
  return chartBoxes.at(-1)?.b;
}
canvas.addEventListener('click',e=>{
  if(moved || e.offsetX>canvas.clientWidth-chartGutter(canvas.clientWidth))return;
  const box=chartBoxes.find(b=>Math.abs(b.x-e.offsetX)<=b.dx/2);if(!box)return;
  readBarTime=readBarTime===box.b.t?null:box.b.t;invalidate();
});
canvas.addEventListener('dblclick',resetChartView);
document.getElementById('resetChart').onclick=resetChartView;
document.getElementById('zoomIn').onclick=()=>zoomView(.8);
document.getElementById('zoomOut').onclick=()=>zoomView(1.25);
canvas.addEventListener('keydown',e=>{
  const a=drawnAxis;if(!a)return;
  if(e.key==='ArrowLeft'||e.key==='ArrowRight')shiftView(a.start+(e.key==='ArrowLeft'?-1:1)*a.step*Math.max(1,Math.round(a.slots/10)),a);
  else if(e.key==='+'||e.key==='=')zoomView(.8);
  else if(e.key==='-')zoomView(1.25);
  else if(e.key==='Home'||e.key==='End')resetChartView();else return;
  e.preventDefault();
});
canvas.addEventListener('mousemove',e=>{
  if(drag)return;
  const next=chartBoxes.findIndex(b=>Math.abs(b.x-e.offsetX)<=b.dx/2);
  if(next!==hover){hover=next;showChartFocus(next>=0?next:readBarTime!=null?chartBoxes.findIndex(box=>box.b.t===readBarTime):pinnedIndex());}
});
canvas.addEventListener('mouseleave',()=>{hover=-1;showChartFocus(readBarTime!=null?chartBoxes.findIndex(box=>box.b.t===readBarTime):pinnedIndex());});
document.getElementById('orpData').ontoggle=()=>invalidate();

function drawIVProfile(cv,keys,strikes,spot){
  const w=cv.clientWidth,h=cv.clientHeight,dpr=window.devicePixelRatio||1;
  if(!w || !h)return;
  if(cv.width!==Math.round(w*dpr)||cv.height!==Math.round(h*dpr)){cv.width=Math.round(w*dpr);cv.height=Math.round(h*dpr);}
  const g=cv.getContext('2d');g.setTransform(dpr,0,0,dpr,0,0);g.clearRect(0,0,w,h);
  const values=keys.flatMap(k=>Object.values(strikes.get(k))).filter(v=>v>0);
  g.font='12px Consolas, monospace';g.fillStyle='#b3c2ce';
  if(!values.length){g.fillText('暂无可用 IV',12,28);return;}
  const low=Math.min(...values),high=Math.max(...values),pad=Math.max((high-low)*.1,.002);
  const x=k=>42+(k-keys[0])/(keys.at(-1)-keys[0]||1)*(w-68);
  const y=v=>10+(high+pad-v)/(high-low+2*pad)*(h-34);
  for(const v of new Set([low,(low+high)/2,high])){
    g.fillText((v*100).toFixed(1)+'%',0,y(v)+4);
    g.strokeStyle='#2d3942';g.beginPath();g.moveTo(42,y(v));g.lineTo(w-12,y(v));g.stroke();
  }
  if(spot>=keys[0] && spot<=keys.at(-1)){
    g.strokeStyle='#ffb54b';g.setLineDash([3,4]);g.beginPath();g.moveTo(x(spot),8);g.lineTo(x(spot),h-20);g.stroke();g.setLineDash([]);
  }
  for(const side of ['P','C']){
    g.strokeStyle=g.fillStyle=side==='P'?'#e99965':'#74aef8';
    let previous=null;
    for(const k of keys){
      const v=strikes.get(k)[side];
      if(!(v>0)){previous=null;continue;}
      if(previous){g.beginPath();g.moveTo(previous.x,previous.y);g.lineTo(x(k),y(v));g.stroke();}
      g.fillRect(x(k)-1.4,y(v)-1.4,2.8,2.8);previous={x:x(k),y:y(v)};
    }
  }
  g.fillStyle='#b3c2ce';
  for(const k of new Set([keys[0],keys.at(-1)]))g.fillText(String(k),x(k)-12,h-4);
}
