'use strict';

// "today" is already an Eastern calendar date. Add calendar days in UTC
// so a DST change does not add or drop an expiry at the end of the window.
function wallDates(dates,today,days){
  const start=Date.parse(today+'T00:00:00Z');
  if(!Number.isFinite(start))return [];
  const end=new Date(start+(days-1)*86400000).toISOString().slice(0,10);
  return [...new Set(dates.filter(d=>d>=today && d<=end))].sort();
}

// Multiple contracts at one strike, including those from different expiries,
// contribute independently. Repeated symbols within one chain count only once.
function summedWalls(chains,spot){
  const totals={C:new Map(),P:new Map()};
  let covered=0,expected=0;
  for(const rows of chains){
    const seen=new Set();
    for(const r of rows){
      if(seen.has(r.symbol))continue;
      seen.add(r.symbol);expected++;
      if(!Number.isFinite(r.oi)||r.oi<0)continue;
      covered++;
      const side=totals[r.side];
      side.set(r.k,(side.get(r.k)||0)+r.oi);
    }
  }
  function largest(side){
    let best=null;
    for(const [k,oi] of totals[side]){
      if(!oi)continue;
      const distance=Math.abs(k-spot),prior=best?Math.abs(best.k-spot):Infinity;
      if(!best||oi>best.oi||oi===best.oi&&(distance<prior||distance===prior&&k<best.k))best={k,oi};
    }
    return best;
  }
  return {call:largest('C'),put:largest('P'),covered,expected};
}

let wallRetryAfter=0,oiDay='';
const wallChains=new Map(),contractOI=new Map();
function resetWallDay(day){
  if(day!==oiDay){oiDay=day;wallChains.clear();contractOI.clear();}
}
function wallQuotaError(e){
  return /301606|too many option securities request within one minute|too many requests|rate.?limit/i.test(e.message);
}
async function cachedWallExpiry(s,date,scope){
  s.wallCache??=new Map();
  let entry=s.wallCache.get(date);
  if(!entry || Date.now()>=entry.until){
    entry={rows:null,until:Date.now()+3600000};s.wallCache.set(date,entry);
  }
  if(entry.pending)return entry.pending;
  entry.pending=(async()=>{
    if(s.mode==='demo'){
      entry.rows=nearStrikeWindow(s.demoWallRows(date),s.wallAnchor,scope).rows;
      return entry.rows;
    }
    const day=Market.day(Date.now());resetWallDay(day);
    if(s.ibOnline && !entry.ibTried){
      entry.ibTried=true;
      try{
        const items=await rpc('ibkr.oi',{expiry:date,spot:s.wallAnchor,scope,watch:1});
        if(s!==active || s.closed || oiDay!==day)throw Error('行情会话已结束');
        if(s.ibOnline){
          const rows=ibContracts(s,date,items);
          if(rows.length)entry.rows=rows;
        }
      }catch{
        if(s!==active || s.closed || oiDay!==day)throw Error('行情会话已结束');
      }
    }
    if(!entry.rows){
      if(s.ibkr)await ensureLongbridge(s);
      if(s!==active || s.closed)return [];
      const chainKey=s.symbol+'/'+date;
      let raw=wallChains.get(chainKey);
      if(!raw){
        if(Date.now()<wallRetryAfter)throw Error('长桥期权分钟限额，等待续取');
        raw=await rpc('quote.option_chain_info_by_date',{symbol:s.symbol,expiry_date:date});
        if(s!==active || s.closed || oiDay!==day)throw Error('行情会话已结束');
        if(s.symbol==='.SPX.US')raw=spxwContracts(raw,date);
        if(raw.length)wallChains.set(chainKey,raw);
      }
      entry.rows=[...new Map(selectContracts(raw,s.wallAnchor,scope).rows.map(r=>[r.symbol,r])).values()];
    }
    for(const r of entry.rows){
      const saved=contractOI.get(r.symbol);
      if(r.oi==null && saved && saved.until>Date.now())r.oi=saved.oi;
    }
    const pending=entry.rows.filter(r=>r.oi==null);
    if(pending.length && s.ibkr)await ensureLongbridge(s);
    for(let i=0;i<pending.length;i+=12){
      if(active!==s || s.closed || !s.wallResult.dates.includes(date))throw Error('范围已切换');
      if(Date.now()<wallRetryAfter)throw Error('长桥期权分钟限额，等待续取');
      const batch=pending.slice(i,i+12);
      const quotes=await rpc('quote.calc_indexes',{symbols:batch.map(r=>r.symbol),indexes:['oi']});
      if(s!==active || s.closed || oiDay!==day)throw Error('行情会话已结束');
      const bySymbol=new Map(quotes.map(q=>[q.symbol,Market.num(q.open_interest)]));
      for(const r of batch){
        const oi=bySymbol.get(r.symbol);
        if(oi!=null && oi>=0){r.oi=oi;contractOI.set(r.symbol,{oi,until:entry.until});}
      }
    }
    return entry.rows;
  })();
  try{return await entry.pending;}
  catch(e){if(wallQuotaError(e))wallRetryAfter=Date.now()+61000;throw e;}
  finally{entry.pending=null;}
}
function currentWalls(s,days,scope){
  const clock=s.mode==='demo'?Market.stamp(s.q.timestamp):Date.now();
  const today=Number.isFinite(clock)?Market.day(clock):'';
  const old=s.wallResult;
  if(old && old.ready===s.wallFeedReady && old.list===s.dates && old.day===today && old.days===days && old.scope===scope &&
    (old.loading || s.closed || Date.now()<old.retryAt || old.chainTime===s.chainTime && Date.now()<old.until))return old;
  const dates=wallDates(s.dates,today,days);
  const result={ready:s.wallFeedReady,list:s.dates,day:today,days,scope,dates,used:[],missing:[],covered:0,expected:0,call:null,put:null,
    chainTime:s.chainTime,until:Date.now()+30000,loading:false,status:'等待到期日'};
  s.wallResult=result;
  if(s.mode==='live' && s.chainTime && s.wallSavedAt!==s.chainTime){
    resetWallDay(today);s.wallSavedAt=s.chainTime;
    for(const r of s.rows)if(r.oi!=null && r.oi>=0)contractOI.set(r.symbol,{oi:r.oi,until:s.chainTime+3600000});
  }
  if(!dates.length){
    if(s.symbol==='.SPX.US' && !s.rows.length)result.status='等待 SPXW 合约';
    else if(s.wallDatesLoaded || s.dates.length)result.status=days===1?'美东 '+today+' 无当天到期合约':'所选 '+days+' 天内无到期合约';
    return result;
  }
  if(!(s.wallAnchor>0)||s.closed || (dates.includes(s.expiry) && !s.chainTime) || (s.mode==='live' && !s.wallFeedReady && dates.some(d=>d!==s.expiry))){
    result.status=s.closed?'连接中断':'等待行情快照';return result;
  }
  const apply=entries=>{
    if(s!==active || s.wallResult!==result)return;
    const valid=[];
    for(const [i,item] of entries.entries()){
      if(!item.rows?.length){result.missing.push(dates[i]);continue;}
      const {covered,expected}=summedWalls([item.rows],s.wallAnchor);
      result.expected+=expected;result.covered+=covered;
      if(item.error || covered!==expected){result.missing.push(dates[i]);continue;}
      result.used.push(dates[i]);valid.push(item.rows);
    }
    result.loading=false;
    if(result.missing.length){
      result.retryAt=Math.max(Date.now()+30000,wallRetryAfter);
      result.status=Date.now()<wallRetryAfter?'长桥期权分钟限额 · '+Market.et(wallRetryAfter)+' ET 后续取':'OI 不完整';
      result.detail=entries.find(v=>v.error)?.error?.message||'部分合约缺少 OI';
      return;
    }
    Object.assign(result,summedWalls(valid,s.wallAnchor));result.status='已统计';
    result.until=Date.now()+300000;
  };
  const cached=dates.map(date=>{
    if(date===s.expiry)return s.rows;
    const entry=s.wallCache?.get(date);
    return entry && Date.now()<entry.until && entry.rows?.length && entry.rows.every(r=>r.oi!=null)?entry.rows:null;
  });
  if(cached.every(Boolean)){
    apply(cached.map(rows=>({rows})));return result;
  }
  result.loading=true;result.status='读取 OI';
  async function gather(){
    const entries=[];
    for(const [i,date] of dates.entries()){
      if(s!==active || s.wallResult!==result)return;
      try{entries.push({rows:cached[i]||await cachedWallExpiry(s,date,scope)});}
      catch(error){entries.push({error,rows:s.wallCache?.get(date)?.rows});}
    }
    apply(entries);
    if(s===active && s.wallResult===result)invalidate();
  }
  gather();
  return result;
}
