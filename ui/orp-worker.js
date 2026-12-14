'use strict';
// The desktop host only runs the two pinned, locally distributed indicators.
importScripts('vendor/pinets/pinets.min.browser.js');
const sources=new Map();
const markers={
  'Top Probe':'T PROBE','Bottom Probe':'B PROBE','Top Divergence':'TD','Bottom Divergence':'BD',
  'FOLLOW PUT':'F PUT','FOLLOW CALL':'F CALL','RAW PUT retest':'rP','RAW CALL retest':'rC'
};
const fields={'OR High':'high','OR Low':'low','Session VWAP':'vwap','J_LiveDirection':'direction',
  'J_Direction1030':'frozen','J_RangeCode':'range','J_FH_ATR_Used':'fhATR','J_Day_ATR_Used':'atr',
  'J_VIX_ChangePct':'vix','J_ExpansionSignal':'expansion','J_PH_SignalCode':'power','J_ND_SignalCode':'next',
  'J_711_EventMask':'events','J_EOD_FLAG':'eod'};
const series={
  early1015:'earlyCode1015',early1000:'earlyCode1000',macd:'tigerHist',locked:'orReady ? 1 : 0',
  powerNow:'powerNowCode',bull:'bull710 ? 1 : 0',bear:'bear710 ? 1 : 0',
  h5:'chartMinutes719 <= 5 and opening717.intact and opening717.minutes >= 5 ? opening717.hi5 : na',
  l5:'chartMinutes719 <= 5 and opening717.intact and opening717.minutes >= 5 ? opening717.lo5 : na',
  ext:'extBar ? 1 : 0',extStart:'extBar ? ext.start : na',prev:'chartPrevClose',atr20:'atr20',
  dayHigh:'liveHigh',dayLow:'liveLow',dayOpen:'rthOpen',pv:'cumPV',weight:'cumW',above:'liveAboveVWAPBars',
  bars:'liveBars',up:'upAccept',down:'downAccept',vixOpen:'vixOpen',vixScore:'liveScoreVIX'
};
// PineTS only returns the final table. Capture the script's own formatted rows
// as it walks each prefix so looking back never reveals a later decision.
function instrument(source,options){
  for(const flag of ['openingWatch711','openingWaves']){
    if(options?.[flag])source=source.replace(flag+' = input.bool(false',flag+' = input.bool(true');
  }
  source=source.replace(/^if orpSymbolActive and showDashboard and \(\(barstate.*$/m,
    'if orpSymbolActive and showDashboard and timeframe.isminutes and (extBar or inRTH)')
    .replace('extBar and (leadingBar735 or time == last_bar_time)','extBar')
    .replace('(marketDay7171 >= latestLoadedDate or barstate.islastconfirmedhistory or barstate.islast)','inRTH')
    .replace('if barstate.islast\n    if not enableFollow','if inRTH\n    if not enableFollow')
    // These record fields are written only at EOD. The prefix already has
    // the two live review counters and absorption state at this close.
    .replace(/r\.rec([TB])(Strong|Weak|Fail)\b/g,(_,side,key)=>
      (side==='T'?'top':'bottom')+'Review734.'+key.toLowerCase())
    .replace('f_abs_compact(r.recAbsorptionText)','f_abs_compact(absorptionTextCurrent)')
    .replace('    for r in dashRows733',`    string snapshot = ""
    for r in dashRows733
        snapshot += r.caption + "¦" + f_dash_compact723(r.reading) + "¦" + r.secondReading + "¦" + str.tostring(r.bg) + "¦" + str.tostring(r.fg) + "¦" + str.tostring(r.secondBG) + "¦" + r.tip + "§"`)
    .replace('    dashRows733.clear()', '    plot(snapshot, "Wodi Dashboard")\n    dashRows733.clear()');
  for(const [key,expr] of Object.entries(series)){
    fields['Wodi '+key]=key;
    source+='\nplot('+expr+', "Wodi '+key+'")';
  }
  return source;
}
self.onmessage=async({data})=>{
  try{
    const {symbol,period,feeds}=data,main=feeds[symbol][period];
    const script=symbol==='SOXX'?'SOXX_ORP':'ORP';
    if(!sources.has(script)){
      const res=await fetch('vendor/orp/'+script+'.pine',{cache:'no-store'});
      if(!res.ok)throw Error('无法读取 ORP 源码');
      sources.set(script,(await res.text()).replace(/\r\n/g,'\n'));
    }
    // Missing references are NA at every timestamp; never substitute another instrument's price.
    const absent=main.slice(0,1).map(b=>({...b,open:NaN,high:NaN,low:NaN,close:NaN,volume:NaN}));
    const provider={
      getSymbolInfo:async id=>({ticker:id.split(':').pop(),tickerid:id,timezone:'America/New_York',session:'0930-1600',
        type:['VIX','TNX','SPX'].includes(id.split(':').pop())?'index':'fund',currency:'USD',mintick:.01}),
      getMarketData:async(id,tf)=>feeds[id.split(':').pop()]?.[tf]||absent
    };
    const engine=new PineTSLib.PineTS(provider,symbol,period,main.length);
    const ctx=await engine.run(instrument(sources.get(script),data.options));
    const results=new Map(main.map(b=>[b.openTime,{t:b.openTime,end:b.closeTime,close:b.close,marks:[],shapes:[],journal:{}}]));
    for(const p of ctx.plots['Wodi Dashboard']?.data||[]){
      const r=results.get(p.time);
      if(r && typeof p.value==='string')r.dashboard=p.value.split('§').filter(Boolean).map(row=>row.split('¦'));
    }
    for(const [name,plot] of Object.entries(ctx.plots)){
      if(!name.startsWith('J_'))continue;
      for(const p of plot.data){if(Number.isFinite(p.value) && results.has(p.time))results.get(p.time).journal[name]=p.value;}
    }
    for(const [name,field] of Object.entries(fields)){
      for(const point of ctx.plots[name]?.data||[]){
        const r=results.get(point.time);
        if(r && Number.isFinite(point.value))r[field]=point.value;
      }
    }
    for(const [name,label] of Object.entries(markers)){
      for(const point of ctx.plots[name]?.data||[]){
        const r=results.get(point.time);
        if(r && Number.isFinite(point.value) && point.value!==0){
          r.marks.push(label);
          r.shapes.push({label,price:point.value,color:point.options?.color});
        }
      }
    }
    const ny=new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    let expectedOpen=0,openingCount=0,opened=false,closed=false;
    for(const [t,r] of results){
      if(r.ext){
        r.opening=!Number.isFinite(r.high)?'gap':r.end<r.extStart+1800000?'building':'locked';
        for(const key of ['early1000','early1015','h5','l5','powerNow','bull','bear'])delete r[key];
        continue;
      }
      const [h,m]=ny.format(t).split(':').map(Number),offset=h*60+m-570;
      const open=t-offset*60000;
      if(open!==expectedOpen){expectedOpen=open;openingCount=0;opened=offset===0;closed=false;}
      if(!opened || closed){results.delete(t);continue;}
      if(r.eod===1)closed=true;
      if(offset<30)openingCount++;
      r.opening=period==='60'?(r.locked===1?'locked':'gap'):offset+Number(period)<30?'building':openingCount*Number(period)===30?'locked':'gap';
      if(r.opening==='gap'){delete r.high;delete r.low;}
      if(r.events&1)r.marks.push('O↑');
      if(r.events&2)r.marks.push('O↓');
      if(r.expansion)r.marks.push('E'+(r.expansion>0?'↑':'↓')+(Math.abs(r.expansion)===2?'✓':'?'));

    }
    for(const note of ctx.plots.__labels__?.data.at(-1)?.value||[]){
      const r=results.get(note.x);
      if(!r || note._deleted || note.xloc!=='bt')continue;
      for(const text of (note.text||'').split('\n')){
        if(/^O[↑↓]/.test(text)){
          r.marks=r.marks.filter(m=>!m.startsWith(text.slice(0,2)));r.marks.push(text);
        }else if(/^(NEXT (CALL|PUT)|早[TB])/.test(text) && !r.marks.includes(text))r.marks.push(text);
      }
    }
    let lastEvent=null,lastDay=null;
    for(const r of results.values()){
      const day=r.extStart??new Date(r.t).toISOString().slice(0,10);
      if(day!==lastDay){lastEvent=null;lastDay=day;}
      r.counter=r.marks.filter(m=>((m==='TD'||m==='T PROBE') && r.bull===1)||((m==='BD'||m==='B PROBE') && r.bear===1));
      if(r.marks.length)lastEvent={t:r.t,marks:r.marks,counter:r.counter};
      r.lastEvent=lastEvent;
    }
    // Preserve each R tier's actual activation and end, including half days.
    const lines=(ctx.plots.__lines__?.data.at(-1)?.value||[])
      .filter(l=>!l._deleted && l.xloc==='bt' && Number.isFinite(l.y1) && l.y1===l.y2 && l.x2>=l.x1)
      .map(l=>({from:l.x1,to:l.x2,price:l.y1,color:l.color}));
    self.postMessage({rows:[...results.values()],lines});
  }catch(e){self.postMessage({error:'ORP 计算失败 · '+String(e.message||e).slice(0,140)});}
};
