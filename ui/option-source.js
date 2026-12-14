'use strict';
// One view row per exact contract. The two raw records remain independent,
// so late snapshots cannot erase live values or leak into another expiry.
const optionFields=['last','vol','oi','iv','delta','gamma'];
function optionCode(s,date,k,side){
  const root=s.symbol==='.SPX.US'?'SPXW':ibSymbol(s);
  return root+date.replaceAll('-','').slice(2)+side+Math.round(k*1000)+'.US';
}
function ibContracts(s,date,items){
  const contracts=new Map();
  for(const [code,k,side,oi] of items||[]){
    if(!['C','P'].includes(side) || !Number.isFinite(k) || k<=0 || code!==optionCode(s,date,k,side))continue;
    contracts.set(code,{symbol:code,k,side,mult:100,oi:Number.isFinite(oi)&&oi>=0?oi:null,
      last:null,vol:null,iv:null,delta:null,gamma:null});
  }
  return [...contracts.values()];
}
function ibDay(raw){
  return /^\d{8}$/.test(raw)?raw.slice(0,4)+'-'+raw.slice(4,6)+'-'+raw.slice(6):'';
}
function feedName(s){
  if(s.mode==='demo')return '模拟';
  if(!s.rows.length)return s.ibOnline?'IBKR 查询中':'等待期权';
  let ib=false,lb=false;
  for(const r of s.rows){
    if(!r.lb){lb=true;continue;}
    for(const src of Object.values(r.providers)){
      if(src==='IBKR')ib=true;
      if(src==='长桥')lb=true;
    }
    if(ib && lb)return 'IBKR + 长桥';
  }
  return ib?'IBKR':lb?'长桥':'等待期权';
}
function optionProvider(s,row,field){
  if(s.mode==='demo')return '模拟';
  return row.providers?.[field]||(!row.lb?'长桥':'—');
}
function initOptionSources(s){
  s.optionBackup={books:new Map(),depth:new Map()};
  for(const r of s.rows){
    r.lb={symbol:r.symbol,k:r.k,side:r.side};
    r.providers={};
  }
}
function flushIbPackets(s){
  const packets=s.pendingIb||[];
  s.pendingIb=null;
  for(const packet of packets)ibOptionPacket(s,packet);
}
function syncOptionRow(s,r,now=Date.now()){
  if(!r.lb)return;
  const lb=r.lb;
  const ib=s.ibOnline && r.ib && now-r.ib.at<=90000?r.ib:null;
  const priorOI=r.oi,priorGamma=r.gamma,priorIV=r.iv;
  for(const field of optionFields){
    let use=Number.isFinite(ib?.[field]);
    if(field==='last')use=use && ib.t>0 && (!(lb.t>ib.t) || now-ib.t<=60000);
    if(field==='vol')use=use && !!ib.volumeDay && !(ib.volumeDay<lb.volumeDay);
    // OI is a daily value, not an intraday tick.
    if(field==='oi')use=s.ibOnline && Number.isFinite(r.ib?.oi) && r.ib.day===Market.day(now);
    const value=use?r.ib[field]:lb[field];
    r[field]=Number.isFinite(value)?value:null;
    r.providers[field]=r[field]==null?null:use?'IBKR':'长桥';
  }
  const price=r.providers.last==='IBKR'?ib:lb;
  r.mult=r.ibContract?100:lb.mult??null;
  r.t=price.t;r.source=price.source;r.priceSession=price.priceSession;r.tradeTime=price.tradeTime;
  r.volumeDay=r.providers.vol==='IBKR'?ib.volumeDay:lb.volumeDay;
  if(r.t)s.latestOptionTime=Math.max(s.latestOptionTime||0,r.t);
  if(r.oi!==priorOI || r.gamma!==priorGamma || r.iv!==priorIV){
    s.flipKey=null;
    if(r.oi!==priorOI)s.chainTime=now;
  }
  const book=ib?.book,backup=s.optionBackup.books.get(r.symbol)?.at(-1);
  const best=book||backup;
  r.providers.book=book?'IBKR':backup?'长桥':null;
  if(r.best===best)return;
  r.best=best;
  if(!best){
    s.depth.delete(r.symbol);s.books.delete(r.symbol);return;
  }
  if(book){
    s.depth.set(r.symbol,{
      bids:new Map([[1,{pos:1,p:book.bid,v:book.bidSize}]]),
      asks:new Map([[1,{pos:1,p:book.ask,v:book.askSize}]])
    });
  }else s.depth.set(r.symbol,s.optionBackup.depth.get(r.symbol));
  const history=s.books.get(r.symbol)||[];
  history.push(best);
  s.books.set(r.symbol,history.filter(b=>now-b.t<=6000 || b===best).slice(-200));
}
function needBackup(r,field){
  if(!r.lb)return true;
  const missing=k=>r.providers[k]!=='IBKR';
  const stale=r.ib?.t>0 && Date.now()-r.ib.t>60000;
  if(field==='quote')return stale||missing('last')||missing('vol');
  if(field==='depth')return missing('book');
  if(field==='trades')return !(Date.now()-r.ibTradeAt<60000);
  if(field==='greeks')return missing('delta')||missing('gamma');
  return stale||['last','vol','iv','oi'].some(missing);
}
function recordOptionTrade(s,r,tick,provider){
  const event=Market.trade(r,tick,s.books.get(r.symbol));
  if(!event || event.premium<10000 && event.size<50)return;
  // Suppress a matching print across the two feeds during handover only.
  const other=s.events.findLast(e=>e.symbol===r.symbol && e.provider!==provider && !e.matched &&
    e.px===event.px && e.size===event.size && Math.abs(e.t-event.t)<1000);
  if(other){
    other.matched=true;
    if(provider==='IBKR')Object.assign(other,event,{provider});
    return;
  }
  s.events.push({...event,provider});
  if(s.events.length>5000)s.events.splice(0,s.events.length-5000);
}
function ibOptionPacket(s,m){
  if(!s.ibOnline)return;
  if(!s.optionBackup){
    (s.pendingIb??=[]).push(m);
    if(s.pendingIb.length>100)s.pendingIb.shift();
    return;
  }
  if(ibDay(m.expiry)!==s.expiry)return;
  const now=Date.now(),day=Market.day(now);
  for(const data of m.rows||[]){
    const row=s.lookup.get(data.symbol)||s.lookup.get('.'+data.symbol);
    if(!row?.lb || data.symbol!==optionCode(s,s.expiry,row.k,row.side))continue;
    const ib={at:now,day,source:'quote'};
    if(data.t>0 && data.t<=now+5000 && Number.isFinite(data.last) && data.last>0){
      ib.t=ib.tradeTime=data.t;ib.last=data.last;
      if(row.ib?.t>ib.t){ib.t=ib.tradeTime=row.ib.t;ib.last=row.ib.last;}
    }
    for(const key of ['vol','oi','iv','delta','gamma']){
      const v=data[key];
      if(Number.isFinite(v) && (key==='delta'?Math.abs(v)<=1:key==='iv'?v>0:v>=0))ib[key]=v;
    }
    if(ib.vol!=null)ib.volumeDay=ib.t?Market.day(ib.t):null;
    if(data.book?.length===4){
      const [bid,bidSize,ask,askSize]=data.book;
      if(data.book.every(v=>Number.isFinite(v)&&v>0) && ask>=bid)
        ib.book={bid,bidSize,ask,askSize,t:now};
    }
    row.ib=ib;
    row.ibContract=true;
    syncOptionRow(s,row,now);
    if(Object.values(row.providers).includes('IBKR')){
      if(!s.chainTime)s.chainTime=now;
      s.lastOptionPacket=now;
    }
    if(s.watchSymbols.includes(row.symbol))for(const [t,price,volume] of data.trades||[]){
      if(!(price>0 && volume>0 && t>0 && t<=now+5000))continue;
      row.ibTradeAt=now;
      s.lastTickTime=Math.max(s.lastTickTime||0,t);
      recordOptionTrade(s,row,{timestamp:t,price,volume},'IBKR');
    }
  }
  invalidate();
}
function dropIbOptions(s){
  s.ibOnline=false;
  s.pendingIb=null;s.forceBackup=true;
  for(const r of s.rows){
    if(!r.lb)continue;
    r.ib=null;r.ibTradeAt=null;syncOptionRow(s,r);
  }
  s.wallCache?.clear();s.wallResult=null;s.flipKey=null;
  s.refreshOptions?.();
}
async function ensureLongbridge(s){
  if(!s.ibkr && !s.lbClosed)return;
  if(s.lbReady && !s.lbClosed)return;
  if(!s.lbInit)s.lbInit=rpc('initialize').then(()=>{
    s.lbReady=true;s.lbClosed=false;
  }).finally(()=>{s.lbInit=null;});
  await s.lbInit;
}
async function ibOptionWindow(s,expiry,spot,scope,watch){
  if(s.ibConnecting)await s.ibConnecting;
  if(s!==active || s.closed || !s.ibOnline)return null;
  s.ibWindowAttempt=Date.now();
  try{
    const result=await rpc('ibkr.window',{expiry:expiry||'',spot,scope,watch});
    if(s!==active || s.closed || !s.ibOnline)return null;
    const date=ibDay(result.expiry);
    if(!date || (expiry && date!==expiry))return null;
    const rows=ibContracts(s,date,result.rows);
    for(const r of rows)r.ibContract=true;
    if(!rows.length)return null;
    return {date,dates:result.dates.map(ibDay).filter(Boolean),rows,total:result.total,spot:result.spot||spot};
  }catch{return null;}
}
async function optionWindow(s,preferred,spot,scope,watch){
  const today=Market.day(Date.now()),spx=s.symbol==='.SPX.US';
  const requested=preferred>=today?preferred:'';
  const primary=await ibOptionWindow(s,requested,spot,scope,watch);
  if(s!==active || s.closed)return;
  if(primary && primary.rows.length>=scope*2)return {...primary,ib:true};
  // When IBKR returns a partial strike window, only supplement contracts
  // for that exact expiry. SPX monthly AM contracts never replace SPXW.
  try{
    await ensureLongbridge(s);
    if(s!==active || s.closed)return;
    spot=primary?.spot||spot;
    if(!(spot>0)){
      // Use a separate anchor solely to choose strikes. Do not inject
      // prices from the other provider into the selected chart or ORP.
      const [quote]=await rpc('quote.quote',{symbols:[s.symbol]});
      if(s!==active || s.closed)return;
      spot=Number(quote?.last_done);
      if(!(spot>0))throw Error('等待标的现价以选取期权行权价');
    }
    const rawDates=await rpc('quote.option_chain_expiry_date_list',{symbol:s.symbol});
    if(s!==active || s.closed)return;
    const dates=[...new Set([...rawDates.map(Market.date),...(primary?.dates||[])])]
      .filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d) && d>=today).sort();
    const date=primary?.date||requested||(spx?today:dates[0]);
    if(!date)throw Error('该标的无可用到期日');
    if(!dates.includes(date))dates.push(date);
    const raw=spx?await spxwWindow(s,date,scope,spot):await rpc('quote.option_chain_info_by_date',{symbol:s.symbol,expiry_date:date});
    if(s!==active || s.closed)return;
    const backup=selectContracts(raw,spot,scope);
    const rows=new Map((primary?.rows||[]).map(r=>[r.symbol,r]));
    for(const r of backup.rows){
      const key=optionCode(s,date,r.k,r.side);
      if(primary && r.symbol.replace(/^\./,'')!==key)continue;
      if(!rows.has(key))rows.set(key,r);
    }
    return {date,dates:dates.sort(),rows:[...rows.values()],total:Math.max(primary?.total||0,backup.total),ib:!!primary,spot};
  }catch(e){
    if(!primary)throw e;
    return {...primary,ib:true};
  }
}
