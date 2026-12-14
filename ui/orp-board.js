'use strict';
const orpPrefs=(()=>{
  let data={};
  try{data=JSON.parse(localStorage.getItem('orpDisplay'))||{};}catch{}
  const ema=(i,n,color)=>({enabled:true,frame:3,length:n,source:'c',offset:0,color,width:2,wait:true,...data.ema?.[i]});
  return {show:data.show!==false,reverse:!!data.reverse,openingWatch711:!!data.openingWatch711,openingWaves:!!data.openingWaves,
    ema:[ema(0,6,'#5794ff'),ema(1,21,'#dc699c')]};
})();
function bindOrpBoard(){
  const save=()=>{localStorage.setItem('orpDisplay',JSON.stringify(orpPrefs));invalidate();};
  $('orpDash').checked=orpPrefs.show;
  $('orpDash').onchange=()=>{orpPrefs.show=$('orpDash').checked;save();};
  $('orpDay').onclick=()=>{
    clearReview();period='1m';cls('period',period);$('chartSession').value='Intraday';
    $('orpEnabled').checked=$('orpDash').checked=orpPrefs.show=true;
    setChartView();viewSlots=390;saveChartPrefs();save();
  };
  $('orpSetup').onclick=()=>{
    const check=b=>b?' checked':'';
    const choices=(values,current)=>Object.entries(values).map(([k,v])=>'<option value="'+k+'"'+(k===String(current)?' selected':'')+'>'+v+'</option>').join('');
    const ema=orpPrefs.ema.map((e,i)=>`<fieldset id="orpEma${i}">
      <legend><label><input type="checkbox" name="enabled"${check(e.enabled)}> EMA ${i?'慢线':'快线'}</label></legend>
      <label>周期 <select name="frame">${choices({1:'1m',3:'3m',5:'5m',15:'15m',30:'30m',60:'1h'},e.frame)}</select></label>
      <label>长度 <input type="number" name="length" min="1" max="1000" value="${e.length}" required></label>
      <label>来源 <select name="source">${choices({c:'收盘',o:'开盘',h:'最高',l:'最低',hl2:'HL2',hlc3:'HLC3',ohlc4:'OHLC4'},e.source)}</select></label>
      <label>偏移 <input type="number" name="offset" min="-500" max="500" value="${e.offset}" required></label>
      <label>线宽 <input type="number" name="width" min="1" max="5" value="${e.width}" required></label>
      <label>颜色 <input type="color" name="color" value="${esc(e.color)}"></label>
      <label class="wide"><input type="checkbox" name="wait"${check(e.wait)}> 等待所选周期收盘</label>
    </fieldset>`).join('');
    dialog(`<small>OPENING RANGE PROBE · 7.38.1</small><h2>ORP 图表设置</h2>
      <form id="orpForm">
      <div class="dialogrow"><label>仪表盘涨跌配色 <select name="reverse">${choices({false:'红涨绿跌',true:'绿涨红跌'},orpPrefs.reverse)}</select></label></div>
      <div class="dialogrow"><label><input type="checkbox" name="openingWatch711"${check(orpPrefs.openingWatch711)}> 开盘延续 O↑ / O↓</label>
      <label><input type="checkbox" name="openingWaves"${check(orpPrefs.openingWaves)}> 早盘背离与 Probe</label></div>
      ${ema}<p>偏移单位为图表 K 线。均线只用于显示。开盘信号仅在脚本支持的周期生效。</p>
      <div class="actions"><button class="ctaBtn">应用设置</button></div></form>`);
    $('orpForm').onsubmit=ev=>{
      ev.preventDefault();
      const f=ev.target.elements;
      orpPrefs.reverse=f.reverse.value==='true';
      for(const key of ['openingWatch711','openingWaves']){
        if(orpPrefs[key]!==f[key].checked)stopProbe();
        orpPrefs[key]=f[key].checked;
      }
      orpPrefs.ema=orpPrefs.ema.map((_,i)=>Object.fromEntries(Array.from($('orpEma'+i).elements,
        el=>[el.name,el.type==='checkbox'?el.checked:['frame','length','offset','width'].includes(el.name)?+el.value:el.value])));
      $('dialog').close();save();
    };
  };
}
// Aggregate source minutes before sampling onto the chart. A partially formed
// higher-timeframe candle never changes the seed used for the next candle.
function orpEmaSeries(minutes,bars,span,cfg,asof){
  const points=new Map(),frame=cfg.frame*minute,alpha=2/(cfg.length+1);
  let bucket,seed,k=0,completed;
  function step(b){
    const x=cfg.source==='hl2'?(b.h+b.l)/2:cfg.source==='hlc3'?(b.h+b.l+b.c)/3:
      cfg.source==='ohlc4'?(b.o+b.h+b.l+b.c)/4:b[cfg.source];
    return seed==null?x:seed+alpha*(x-seed);
  }
  for(const [i,bar] of bars.entries()){
    const until=Math.min(bar.t+span,asof);
    while(k<minutes.length && minutes[k].t<until){
      const m=minutes[k++],t=bucketStart(m.t,frame,m.session);
      if(!bucket||bucket.t!==t||bucket.session!==m.session){
        if(bucket)seed=step(bucket);
        const short=cfg.frame===60 && (m.session==='Pre' && Market.et(t).startsWith('09:00') ||
          m.session==='Intraday' && Market.et(t).startsWith(earlyCloses.has(Market.day(t))?'12:30':'15:30'));
        bucket={...m,t,end:t+(short?30*minute:frame)};
      }else{
        bucket.c=m.c;bucket.h=Math.max(bucket.h,m.h);bucket.l=Math.min(bucket.l,m.l);
      }
      if(bucket.end<=until)completed=step(bucket);
    }
    if(bucket && bucket.end<=until)completed=step(bucket);
    const dest=bars[i+cfg.offset],value=cfg.wait?completed:bucket?step(bucket):undefined;
    if(dest && Number.isFinite(value))points.set(dest.t,value);
  }
  return points;
}
function orpOverlays(s){
  if(!$('orpEnabled').checked||s.period==='day'||s.period==='line')return [];
  const cfg=orpPrefs.ema,asof=s.mode==='demo'?Market.stamp(s.q.timestamp):Date.now();
  const now=Math.floor(asof/minute);
  if(s.emaCache?.bars===s.bars && s.emaCache.cfg===cfg && s.emaCache.now===now)return s.emaCache.lines;
  const src=[...s.minutes.values()].filter(b=>s.chartSession==='all'||s.chartSession===b.session).sort((a,b)=>a.t-b.t);
  const lines=[],seen=new Set();
  for(const c of cfg){
    const key=[c.frame,c.length,c.source,c.offset,c.wait].join('/');
    if(!c.enabled || seen.has(key))continue;
    seen.add(key);
    lines.push({...c,values:orpEmaSeries(src,s.bars,parseInt(s.period)*minute,c,asof)});
  }
  s.emaCache={bars:s.bars,cfg,now,lines};
  return lines;
}
function biasColor(n){return !n?'rgb(77, 88, 102)':n>0?'rgb(178, 45, 57)':'rgb(0, 119, 83)';}
function biasText(n){return (n>0?'+':'')+n+(n>0?' 多':n<0?' 空':' 中性');}
// Update only the live score and price statistics. Confirmed decisions, event
// markers, journal and 10:30 score always use the worker output.
function previewDirection(r,b,symbol,vix){
  const weight=b.v>0?b.v:1;
  const mean=(r.pv+(b.h+b.l+b.c)/3*weight)/(r.weight+weight);
  const high=Math.max(b.h,r.dayHigh),low=Math.min(b.l,r.dayLow),width=high-low;
  const clv=width?(b.c-low)/width:.5;
  const above=(r.above+(b.c>mean?1:0))/(r.bars+1);
  const move=symbol==='SOXX'?(b.c-r.dayOpen)/r.atr20:(b.c/r.dayOpen-1);
  const limit=symbol==='SOXX'?.25:.0015;
  const accept=r.opening!=='locked'?0:b.c>r.high && r.up>=2?1:b.c<r.low && r.down>=2?-1:0;
  const change=vix>0 && r.vixOpen>0?vix/r.vixOpen-1:null;
  const vol=change==null?r.vixScore||0:change<=-.005?1:change>=.005?-1:0;
  const score=(move>=limit?1:move<=-limit?-1:0)+(clv>=.75?1:clv<=.25?-1:0)+(above>=.65?1:above<=.35?-1:0)+accept+vol;
  return {score,width,mean};
}
function visiblePhase(s,bar){
  let best,part;
  for(const {b} of chartBoxes){
    if(b.t>bar.t)break;
    if(!part || part.session!==b.session || part.date!==b.sessionDate){
      part={session:b.session,date:b.sessionDate,t:b.t,o:b.o,h:b.h,l:b.l,n:0,pv:0,w:0,balance:0};
    }
    const weight=b.v>0?b.v:1;
    part.n++;part.h=Math.max(part.h,b.h);part.l=Math.min(part.l,b.l);part.c=b.c;
    part.pv+=(b.h+b.l+b.c)/3*weight;part.w+=weight;part.balance+=Math.sign(b.c-part.pv/part.w);
    part.end=probeJob?.values?.get(b.t)?.end??b.t;
    if(!best||part.n>=best.n)best=part;
  }
  if(!best)return null;
  const {session,t,o,c,h,l,pv,w,balance,n,end}=best,range=h-l;
  const vote=(x,band)=>Math.abs(x)>band?Math.sign(x):0;
  const score=n<2?null:vote(c-o,range*.1)+vote(c-(h+l)/2,range*.15)+vote(c-pv/w,range*.05)+vote(balance,n*.2);
  return [sessionLabel[session]+'  '+(score==null?'待定':biasText(score))+' · '+n+' 根\n'+Market.day(t).slice(5)+' '+Market.et(t).slice(0,5)+' 至 '+Market.et(end).slice(0,5)+' ET',biasColor(score)];
}
// Leave the table in place before the first confirmed candle. Raw quotes
// may be shown, but no provisional signal or score is invented.
function pendingDashboard(s,bar,symbol){
  const phase=bar?.session||s.chartSession,ext=phase!=='Intraday' && phase!=='all';
  const heading=symbol+' · '+sessionLabel[phase]+' · '+parseInt(s.period)+'分';
  const rows=[['ORP v7.38.1',heading,'','#22415b','#FFFFFF']];
  const time=bar?Market.et(bar.t).slice(0,5)+' ET':'—';
  const fields=ext?['K线时间','价格','本段低 / 高','本段 VWAP','开段区间','背离 / Probe','最近信号','复核 强/弱/失','最近常规盘',sessionLabel[phase]+'方向','四时段综合','屏幕主段']:
    ['常规盘方向','振幅 / ATR','今日思路','日型许可','执行','开盘区间','Probe','T试探复核','B试探复核','尾盘','次日','Journal','早盘观察','10:30结构'];
  for(const key of fields){
    const value=key==='K线时间'?time:key==='价格'?fmt(bar?.c):key==='常规盘方向'?'待确认':'—';
    const dark=key.endsWith('方向')||key.endsWith('区间');
    rows.push([key,value,key==='常规盘方向'?'10:30 待定':'',dark?'#30485e':'#dce5ec',dark?'#FFFFFF':'','#30485e']);
  }
  return rows;
}
function updateOrpGrid(rows){
  const grid=$('orpGrid');
  const tint=bg=>orpPrefs.reverse?(bg===biasColor(1)?biasColor(-1):bg===biasColor(-1)?biasColor(1):bg):bg;
  rows.forEach(([key,value,split,bg,fg,other,tip],i)=>{
    let row=grid.children[i];
    if(!row){row=document.createElement('div');grid.append(row);}
    const cls='orp-row'+(split?' split':'')+(key.endsWith('方向')?' direction':'');
    if(row.className!==cls)row.className=cls;
    function cell(n,text,background,title){
      let el=row.children[n];
      if(!el){el=document.createElement('span');row.append(el);}
      if(el.textContent!==text)el.textContent=text;
      const color=tint(background);
      if(el.bg!==color){el.style.background=color;el.bg=color;}
      if(el.fg!==fg){el.style.color=fg==='#FFFFFF'?'#fff':'#172434';el.fg=fg;}
      if(el.title!==(title||''))el.title=title||'';
    }
    cell(0,key,i?bg:'#192332',i?tip:'Opening Range Probe · VincentWangCD');
    cell(1,value,bg,tip);
    if(split)cell(2,split,other,'美东 10:30 锁定的首小时方向分');
    else row.children[2]?.remove();
  });
  while(grid.children.length>rows.length)grid.lastElementChild.remove();
}
function renderOrpBoard(s,bar){
  const board=$('orpBoard');
  board.hidden=!orpPrefs.show||!$('orpEnabled').checked||['day','line'].includes(s.period);
  if(board.hidden)return;
  const job=probeJob?.s===s?probeJob:null;
  const saved=s.orpLast,now=Date.now();
  const reconnect=!bar && !s.bars.length && s.mode==='live' && saved?.tf===String(parseInt(s.period)) &&
    (s.chartSession==='all'||s.chartSession===saved.session) && sessionOf(null,now)===saved.session &&
    sessionDate(now,saved.session)===saved.date;
  const r=reconnect?saved.row:confirmedProbe(s,bar);
  const symbol=s.symbol.replace(/^\./,'').split('.')[0],unit=symbol==='SPX'?'点':'美元';
  const rows=r?r.dashboard.map(a=>a.slice()):pendingDashboard(s,bar,symbol);
  const partial=r && bar && r.end===bar.t && !r.ext && readBarTime==null && !pinned && viewStart==null && !s.closed &&
    bar.t+parseInt(s.period)*minute>(s.mode==='demo'?Market.stamp(s.q.timestamp):Date.now());
  const reference=s.ibFeeds?.get('VIX')?.latest;
  const preview=partial?previewDirection(r,bar,symbol,reference?.t>=bar.t?reference.c:null):null;
  if(r && !r.ext){
    const prev=r.prev>0?r.prev:bar?referenceClose(s,bar):null;
    const percent=prev>0?Math.round(((partial?bar.c:r.close)/prev-1)*10000)/100:null;
    const headline=Market.day(r.t)+' '+symbol+' '+parseInt(s.period)+'分 · 当日 '+(percent==null?'—':(percent>0?'+':'')+fmt(percent)+'%');
    rows.unshift(['ORP v7.38.1',headline,'',biasColor(percent),'#FFFFFF','','相对前一交易日收盘价']);
    for(const row of rows){
      if(row[0]==='开盘区间' && r.opening==='gap')row[1]='开盘 K 线不完整';
      if(row[0]==='常规盘方向'){
        row[1]=row[1].replace('实时','截至');
        if(preview){
          row[1]='盘中 '+Market.et(Market.stamp(s.q.timestamp)).slice(0,5)+' '+biasText(preview.score);
          row[3]=biasColor(preview.score);
        }
      }
      if(row[0]==='振幅 / ATR' && preview){
        row[1]=fmt(preview.width)+' '+unit+' · 昨收比 '+(prev>0?fmt(100*preview.width/prev)+'%':'—')+' · '+fmt(preview.width/r.atr20)+' ATR';
      }
    }
  }else if(r?.ext && !reconnect){
    const focus=rows.find(a=>a[0]==='屏幕主段'),reading=visiblePhase(s,r);
    if(focus && reading)[focus[1],focus[3]]=reading;
  }
  updateOrpGrid(rows);
  const provider=s.mode==='demo'?'模拟':s.ibkr?'IBKR':'长桥';
  const stamp=r?'确认至 '+Market.day(r.end).slice(5)+' '+Market.et(r.end).slice(0,5)+' ET':job?.busy?'计算中':'等待已收盘 K 线';
  const state=provider+' · '+stamp+(preview?' · 方向暂估':'');
  const warning=job?.error||s.warnings.IBKR||(s.closed?'连接中断':'');
  const note=[warning||(reconnect?'重新连接中':r && r.end<bar.t?'保留最近确认值':''),job?.missing?.length?'缺 '+job.missing.join('、'):''].filter(Boolean).join(' · ');
  const source=$('orpSource'),caption=state+'\n'+note;
  if(source.lastCaption!==caption){
    source.innerHTML='<span>'+esc(state)+'</span><span class="'+(note?'orp-warning':'')+'">'+esc(note||'Opening Range Probe · VincentWangCD')+'</span>';
    source.title=caption;source.lastCaption=caption;
  }
}
