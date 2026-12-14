'use strict';
let probeJob=null;
function stopProbe(){
  if(probeJob){probeJob.worker?.terminate();probeJob=null;}
}
function probeClose(bar,tf){
  const half=tf==='60' && (bar.session==='Pre' && Market.et(bar.t).startsWith('09:00') ||
    bar.session==='Intraday' && Market.et(bar.t).startsWith(earlyCloses.has(Market.day(bar.t))?'12:30':'15:30'));
  return bar.t+(half?30:+tf)*minute;
}
function probeBars(raw,tf,asof){
  const daily=tf==='D',span=daily?86400000:Number(tf)*60000;
  const result=[];
  for(const b of raw){
    if(b.t>=asof || !daily && b.t+span>asof)continue;
    const hm=Market.et(b.t).slice(0,5);
    if(!daily && (hm<'09:30'||hm>=(earlyCloses.has(Market.day(b.t))?'13:00':'16:00')))continue;
    result.push({openTime:b.t,closeTime:b.t+span,open:b.o,high:b.h,low:b.l,close:b.c,volume:b.v??NaN});
  }
  return result;
}
// Preserve the source's outside-hours bars. Never infer cash prices from them.
function extendedBars(s,tf,asof){
  const temp={...s,seriesDirty:true,chartSession:'all',period:tf+'m'};
  updateSeries(temp);
  const out=[];
  for(const b of temp.bars){
    if(b.session==='Intraday')continue;
    const closeTime=probeClose(b,tf);
    if(closeTime<=asof)out.push({openTime:b.t,closeTime,open:b.o,high:b.h,low:b.l,close:b.c,volume:b.v??NaN});
  }
  return out;
}
// US cash hours begin at :30. The closing hour may contain a single half-hour.
const earlyCloses=new Set(['2023-07-03','2023-11-24','2024-07-03','2024-11-29','2024-12-24','2025-07-03','2025-11-28','2025-12-24','2026-11-27','2026-12-24','2027-11-26','2028-07-03','2028-11-24']);
function cashHours(halves){
  const byTime=new Map(halves.map(b=>[b.openTime,b])),hours=[];
  for(const b of halves){
    const hm=Market.et(b.openTime).slice(0,5),early=earlyCloses.has(Market.day(b.openTime));
    if(!hm.endsWith(':30') || hm>=(early?'13:00':'16:00'))continue;
    if(hm===(early?'12:30':'15:30')){hours.push({...b});continue;}
    const next=byTime.get(b.openTime+30*minute);
    if(next)hours.push({...b,high:Math.max(b.high,next.high),low:Math.min(b.low,next.low),close:next.close,closeTime:next.closeTime,volume:b.volume+next.volume});
  }
  return hours;
}
async function probeHistory(job,s,code,frame){
  let raw=[];
  const key=code+'/'+frame;
  s.orpCache??=new Map();
  const cache=s.orpCache.get(key);
  const now=Date.now();
  if(cache && now<cache.until)raw=cache.raw;
  else{
    try{
      const tail=frame!=='D' && cache?.raw?.length && now-cache.fetched<10*Number(frame)*60000;
      const count=frame==='D'?140:tail?12:1000;
      const data=await rpc('quote.candlesticks',{symbol:code,period:frame==='D'?'day':frame+'m',count,adjust:'none'});
      raw=Market.bars(data);
      if(tail){
        const merged=new Map(cache.raw.map(b=>[b.t,b]));
        for(const b of raw)merged.set(b.t,b);
        raw=[...merged.values()].sort((a,b)=>a.t-b.t).slice(-1000);
      }
      s.orpCache.set(key,{raw,fetched:now,until:now+(frame==='D'?300000:12000)});
    }catch(e){
      if(job!==probeJob)return [];
      s.orpCache.set(key,{raw:[],until:now+(code==='.TNX.US' && /301600|invalid symbol/i.test(e.message)?3600000:60000)});
    }
  }
  return raw;
}
// Keep the broker's actual TNX open as the baseline. A later first quote
// cannot stand in for 09:30, and missing bars must not be forward-filled.
function tnxForCashSession(main,quotes){
  const direct=new Map(quotes.map(b=>[b.openTime,b]));
  const days=new Set(quotes.filter(b=>Market.et(b.openTime).startsWith('09:30:') && b.open>0).map(b=>Market.day(b.openTime)));
  return main.map(b=>days.has(Market.day(b.openTime)) && direct.get(b.openTime) ||
    {openTime:b.openTime,closeTime:b.closeTime,open:NaN,high:NaN,low:NaN,close:NaN,volume:NaN});
}
async function runProbe(job,s,symbol,tf,asof){
  const feeds={},missing=[];
  const reference=symbol==='SOXX'?'SOXX':'SPY';
  const requests=[[symbol,tf],[symbol,'D'],['VIX',tf],[reference,tf],[reference,'D'],['UUP',tf],['TNX',tf]];
  for(const [id,frame] of requests){
    if(job!==probeJob || s!==active)return;
    feeds[id]??={};
    if(frame in feeds[id])continue;
    const inputFrame=frame==='60'?'30':frame;
    let raw=[];
    if(s.ibkr){
      raw=ibRows(s,id,inputFrame);
    }else if(s.mode==='demo'){
      if(id===symbol && frame===tf){
        const temp={...s,seriesDirty:true,chartSession:'all',period:inputFrame+'m'};updateSeries(temp);
        raw=temp.bars.filter(b=>b.session==='Intraday');
      }
      if(id===symbol && frame==='D')raw=s.daily;
    }else{
      const code=(['SPX','VIX','TNX'].includes(id)?'.':'')+id+'.US';
      raw=await probeHistory(job,s,code,inputFrame);
    }
    const sourceBars=probeBars(raw,inputFrame,asof);
    if(frame==='60')feeds[id]['30']=sourceBars;
    const bars=frame==='60'?cashHours(sourceBars):sourceBars;
    feeds[id][frame]=bars.length?bars:null;
    if(!bars.length)missing.push(id+(frame==='D'?' 日线':''));
  }
  if(job!==probeJob || s!==active)return;
  const main=feeds[symbol][tf];
  const extra=s.chartSession==='Intraday'||symbol==='SPX'?[]:extendedBars(s,tf,asof);
  if(!main && !extra.length)throw Error('等待已收盘 K 线');
  if(main && symbol!=='TNX' && feeds.TNX[tf]){
    const aligned=tnxForCashSession(main,feeds.TNX[tf]);
    feeds.TNX[tf]=aligned;
    if(!Number.isFinite(aligned.at(-1).close))missing.push('TNX');
  }
  if(extra.length){
    const sorted=(cash,ext)=>[...(cash||[]),...ext].sort((a,b)=>a.openTime-b.openTime);
    feeds[symbol][tf]=sorted(main,extra);
    if(tf==='60')feeds[symbol]['30']=sorted(feeds[symbol]['30'],extendedBars(s,'30',asof));
  }
  job.missing=missing;
  const worker=new Worker('orp-worker.js?v=7.38.1.3');job.worker=worker;
  const finish=(msg)=>{
    if(job!==probeJob)return;
    worker.terminate();job.worker=null;job.busy=false;
    if(msg.error){job.error=msg.error;}
    else if(!msg.rows.some(r=>r.dashboard?.length)){
      job.error='暂未收到新的已确认指标';
    }
    else{
      if(!s.ibkr && main?.length)s.orpRTH={tf,bars:main.map(b=>({t:b.openTime,o:b.open,h:b.high,l:b.low,c:b.close,v:Number.isFinite(b.volume)?b.volume:null,session:'Intraday',sessionDate:Market.day(b.openTime)}))};
      s.seriesDirty=true;
      job.lines=msg.lines||[];
      job.values=new Map(msg.rows.map(r=>[r.t,r]));
      job.readings=msg.rows.filter(r=>r.dashboard?.length);
    }
    invalidate();
  };
  worker.onmessage=e=>finish(e.data);
  worker.onerror=e=>finish({error:'ORP 运行失败 · '+e.message});
  worker.postMessage({symbol,period:tf,feeds,options:orpPrefs});
}
function syncProbe(s){
  const enabled=$('orpEnabled').checked && s.period!=='line' && s.period!=='day';
  if(!enabled){stopProbe();return;}
  if(s.ibkr && !s.ibReady || s.mode==='live' && !s.historyAt && !s.minutes.size)return;
  const symbol=s.symbol.replace(/^\./,'').replace(/\.US$/,''),tf=String(parseInt(s.period));
  const asof=s.mode==='demo'?Market.stamp(s.q.timestamp):Date.now();
  if(!Number.isFinite(asof))return;
  const cashOnly=s.chartSession==='Intraday';
  const same=probeJob?.s===s && probeJob.tf===tf && probeJob.cashOnly===cashOnly;
  if(same && (probeJob.busy || s.closed))return;
  // The quote can arrive before the first history response. Look for an
  // actual closed candle, including after-hours gaps, not a wall-clock slot.
  const expected=s.bars.findLast(b=>probeClose(b,tf)<=asof)?.t;
  if(same && probeJob.revision===s.ibRevision && probeJob.expected===expected){
    const behind=expected!=null && !probeJob.values?.get(expected)?.dashboard?.length;
    if((!probeJob.error && !behind) || Date.now()<probeJob.retryAt)return;
  }
  const previous=same?probeJob:null;stopProbe();
  const job={s,tf,cashOnly,expected,retryAt:Date.now()+20000,busy:true,values:previous?.values,lines:previous?.lines,readings:previous?.readings,missing:previous?.missing||[]};probeJob=job;
  job.revision=s.ibRevision;
  runProbe(job,s,symbol,tf,asof).catch(e=>{
    if(probeJob===job){job.busy=false;job.error=e.message;invalidate();}
  });
}
function confirmedProbe(s,bar){
  if(!bar || !$('orpEnabled').checked || ['day','line'].includes(s.period))return null;
  const tf=String(parseInt(s.period));
  const j=probeJob?.s===s && probeJob.tf===tf?probeJob:null;
  const date=bar.sessionDate||sessionDate(bar.t,bar.session);
  const belongs=r=>{
    if(!r?.dashboard?.length || r.t>bar.t || (r.t!==bar.t && r.end>bar.t))return false;
    let phase=r.ext?sessionOf(null,r.t):'Intraday';
    if(r.ext && phase==='Intraday')phase='Post'; // scheduled half-day
    return phase===bar.session && sessionDate(r.t,phase)===date;
  };
  let row=j?.values?.get(bar.t);
  if(!belongs(row))row=j?.readings?.findLast(belongs);
  // A partial refresh can contain fewer bars than the preceding one. Keep
  // the last complete snapshot within this feed, period and trading session.
  const saved=s.orpLast;
  if(saved?.tf===tf && belongs(saved.row) && (!row || saved.row.t>row.t))row=saved.row;
  if(row && bar===s.bars.at(-1) && row!==saved?.row)s.orpLast={tf,row,date,session:bar.session};
  return row||null;
}
function signalMeaning(mark){
  if(mark.startsWith('早'))return '早盘'+signalMeaning(mark.slice(1).toUpperCase());
  const meanings={'BD':'底部 MACD 柱背离','TD':'顶部 MACD 柱背离','B PROBE':'局部新低后的底部试探','T PROBE':'局部新高后的顶部试探',
    'rC':'向上突破、连续收在上沿外并离开后，首次回踩上沿','rP':'向下突破、连续收在下沿外并离开后，首次回抽下沿',
    'F CALL':'向上首次回踩通过时段、方向、VWAP 和首小时波动筛选','F PUT':'向下首次回抽通过时段、方向、VWAP 和首小时波动筛选'};
  if(meanings[mark])return meanings[mark];
  if(mark.startsWith('NEXT'))return '下一交易日候选';
  const side=mark.includes('↑')?'向上':'向下';
  if(mark.startsWith('O'))return side+'开盘延续观察'+(mark.includes('远')?'，距参考位较远':'');
  if(mark.startsWith('E'))return side+'区间扩张'+(mark.includes('✓')?'条件已确认':'仍在观察');
  return mark;
}
function interpretProbe(r,period){
  if(r.ext)return r.dashboard?.slice(2,8).map(([k,v])=>k+' '+v+'。')||[];
  const sentences=[];
  if(r.opening==='locked' && r.high>r.low){
    const width=r.high-r.low;
    const where=r.close>r.high?'高于上沿 '+fmt((r.close-r.high)/width)+'R':r.close<r.low?'低于下沿 '+fmt((r.low-r.close)/width)+'R':'位于开盘区间内';
    sentences.push('收盘 '+fmt(r.close)+'，'+where+'（1R = '+fmt(width)+'）。');
    if(r.close>r.high || r.close<r.low){
      const upper=r.close>r.high,edge=upper?r.high:r.low,sign=upper?1:-1;
      const next=(Math.floor(Math.abs(r.close-edge)/width*2+1e-8)+1)/2;
      if(next<=64)sentences.push('外侧下一档 '+(upper?'+':'−')+next+'R 在 '+fmt(edge+sign*next*width)+'，回到 '+fmt(edge)+' 可观察区间边界。');
    }
  }else sentences.push(r.opening==='gap'?'开盘区间缺少完整 K 线，扩展位暂不可用。':'开盘区间正在形成。');
  if(Number.isFinite(r.vwap)){
    const above=r.close>r.vwap,below=r.close<r.vwap;
    sentences.push('价格'+(above?'在 VWAP 上方':below?'在 VWAP 下方':'贴近 VWAP')+
      (above && r.direction<0 || below && r.direction>0?'，与当前方向分相反。':'。'));
  }
  if(Number.isFinite(r.frozen) && Number.isFinite(r.direction)){
    sentences.push('首小时冻结 '+r.frozen+' 分，当前 '+r.direction+' 分'+(r.direction*r.frozen<0?'，方向已转向。':'。'));
  }
  if(Number.isFinite(r.macd)){
    const mismatch=r.direction>0 && r.macd<0 || r.direction<0 && r.macd>0;
    sentences.push('MACD 柱 '+fmt(r.macd,3)+(mismatch?'，短线动能与方向分相反。':'。'));
  }
  if(r.lastEvent){
    const e=r.lastEvent,meanings=e.marks.map(m=>m+'（'+signalMeaning(m)+(e.counter.includes(m)?'，触发时逆势':'')+'）');
    sentences.push((e.t===r.t?'本柱':'最近 '+Market.et(e.t).slice(0,5)+' ET 柱')+'出现 '+meanings.join('、')+'。');
  }else sentences.push('当日截至本柱尚未出现上述标记。');
  if(period<=15 && r.eod && !Number.isFinite(r.power))sentences.push('收盘记录中尾盘模型未评估。');
  if(r.powerNow || r.power)sentences.push('尾盘'+({1:'急跌后的反弹观察','-1':'急拉后的回落观察',2:'底部结构已确认','-2':'顶部结构已确认'}[r.powerNow||r.power]||'已评估')+'。');
  if(Number.isFinite(r.next))sentences.push('次日模型'+({0:'已评估，无候选',1:'出现 CALL A 候选',2:'出现 CALL B 候选','-1':'出现 PUT A− 候选'}[r.next]||'已评估')+'。');
  if(period>=30)sentences.push('此周期跳过精细尾盘观察。');
  return sentences;
}
function probePanel(s,bar){
  const panel=$('orpPanel');panel.hidden=s.period==='day'||!$('orpEnabled').checked;
  $('orpSummary').hidden=panel.hidden;
  $('dayNote').hidden=s.period!=='day';
  $('orpLegend').hidden=panel.hidden||s.period==='line';
  if(panel.hidden){$('orpReading').hidden=true;return;}
  const job=probeJob;
  const r=confirmedProbe(s,bar);
  const reading=$('orpReading');reading.hidden=!r;
  $('orpData').hidden=!r || !!r.ext;
  if(r){const text=interpretProbe(r,parseInt(s.period)).join('\n');if(reading.textContent!==text)reading.textContent=text;}
  const dash=v=>Number.isFinite(v)?String(v):'—';
  const range={1:'低',2:'常规',3:'高'};
  const phase=r?.opening==='gap'?' 缺开盘K':r?.opening==='building'?' 形成中':'';
  const text=s.period==='line'?'切换到 K 线查看 ORP':r?.ext?easternStamp(r.end)+' ET · '+sessionLabel[bar.session]+'已收盘柱':job?.error||(!r?(job?.busy?'计算中…':'该时点无已确认的指标'):
    Market.day(r.t)+' '+Market.et(r.t).slice(0,5)+'–'+Market.et(r.end).slice(0,5)+' ET 已收盘柱'+(r.eod?' · 现金盘收市':'')+' · OR'+phase+' '+fmt(r.low)+'–'+fmt(r.high)+' · VWAP '+fmt(r.vwap)+
    ' · VIX '+(Number.isFinite(r.vix)?fmt(r.vix,2)+'%':'—')+(r.vix==null?' · 方向（价格四项） ':' · 方向 ')+dash(r.direction)+' / 10:30 冻结 '+dash(r.frozen)+' · 波动 '+(range[r.range]||'—')+' · ATR 消耗 '+pct(r.atr)+(r.marks.length?' · '+r.marks.join(' / '):''));
  const extra=(job?.missing.length?' · 缺 '+job.missing.join('、'):'')+(!['SPX','SPY','SOXX'].includes(s.symbol.replace(/^\./,'').split('.')[0])?' · 当前标的沿用 SPX/SPY 参数':'');
  if($('orpData').open){
    const rows=Object.entries(r?.journal||{}).map(([name,v])=>'<div class="row"><span>'+esc(name)+'</span><strong>'+fmt(v,Math.abs(v)%1?4:0)+'</strong></div>').join('');
    const bias=v=>v===1?'偏多观察':v===-1?'偏空观察':v===0?'方向未一致':'尚无有效快照';
    const early=r&&!r.ext?'<p class="hint">'+(parseInt(s.period)<=5 && orpPrefs.openingWatch711?'OR5 '+fmt(r.l5)+'–'+fmt(r.h5)+' · ':'')+
      (parseInt(s.period)<=30?'10:00 '+bias(r.early1000)+' · ':'')+(parseInt(s.period)<=15?'10:15 '+bias(r.early1015):'精细尾盘模块不适用')+'</p>':'';
    const html='<p class="hint">当前柱 '+(r?easternStamp(r.t)+' ET':'—')+' · 已评估的原脚本输出</p>'+early+rows;
    if($('orpJournal').lastHtml!==html){$('orpJournal').innerHTML=html;$('orpJournal').lastHtml=html;}
  }
  if(panel.textContent!==text+extra)panel.textContent=text+extra;
}

function renderRangeCard(s,bar){
  const r=confirmedProbe(s,bar),state=r?.opening;
  const review=readBarTime!=null||viewStart!=null||pinned!=null;
  const locked=state==='locked' && Number.isFinite(r.high) && Number.isFinite(r.low);
  const marker=$('rangeMarker');
  $('deskSymbol').textContent=s.symbol;
  $('deskSource').textContent=(s.mode==='demo'?'模拟回放':s.ibkr?'IBKR · '+s.phase:'长桥行情')+(review?' · 复盘':'');
  const phase=!$('orpEnabled').checked?'已关闭':s.period==='line'?'分时视图':!bar?'等待行情':bar.session!=='Intraday'?sessionLabel[bar.session]+'区间':
    locked?(r.close>r.high?'收在上沿外':r.close<r.low?'收在下沿外':'收在区间内'):state==='building'?'形成中':state==='gap'?'开盘数据不足':probeJob?.error?'数据不可用':'等待已收盘柱';
  $('rangeState').textContent=phase;
  $('rangeState').dataset.tone=locked?(r.close>r.high?'up':r.close<r.low?'down':'inside'):'';
  $('rangeLow').textContent=fmt(r?.low);
  $('rangeHigh').textContent=fmt(r?.high);
  $('rangeVwap').textContent=fmt(r?.vwap);
  $('rangeMacd').textContent=fmt(r?.macd,3);
  marker.hidden=!locked || r.high<=r.low || !Number.isFinite(r.close);
  if(!marker.hidden){
    const fraction=(r.close-r.low)/(r.high-r.low);
    marker.style.left=Math.max(1,Math.min(99,15+70*fraction))+'%';
  }
  const event=r?.lastEvent;
  $('probeEvent').hidden=!event;
  if(event){
    $('eventTime').textContent='最近 ORP 信号 · '+Market.et(event.t).slice(0,5)+' ET';
    $('eventTitle').textContent=event.marks.join(' / ');
    $('eventMeaning').textContent=event.marks.map(m=>signalMeaning(m)+(event.counter.includes(m)?'（逆势）':'')).join(' · ');
  }
  $('rangeNote').textContent=r?Market.day(r.t)+' · '+Market.et(r.end).slice(0,5)+' ET 收盘 '+fmt(r.close):
    !$('orpEnabled').checked?'勾选图上的 ORB / ORP 可显示区间。':s.period==='line'?'切换至 K 线周期查看开盘区间。':probeJob?.error||
    (bar && bar.session!=='Intraday'?'等待本场'+sessionLabel[bar.session]+'已收盘 K 线。':'开盘区间取美东常规盘 09:30–10:00。');
}
