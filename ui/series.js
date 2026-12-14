'use strict';
const Sessions = ['Intraday','Pre','Post','Overnight'];
const sessionLabel = {Intraday:'常规',Pre:'盘前',Post:'盘后',Overnight:'夜盘',all:'全部时段'};
const minute = 60000;
function sessionOf(value,t) {
  if(Sessions.includes(value))return value;
  if(value!=null && /^[0-3]$/.test(String(value)))return Sessions[+value];
  const hm=Market.et(t).slice(0,5);
  return hm<'04:00'||hm>='20:00'?'Overnight':hm<'09:30'?'Pre':hm<'16:00'?'Intraday':'Post';
}
function sessionDate(t,sess) {
  return Market.day(sess==='Overnight' && Market.et(t).slice(0,2)>='20'?t+8*3600000:t);
}
function quotePoint(s,raw,sess,pushed) {
  const t=Market.stamp(raw.timestamp),px=Market.num(raw.last_done);
  if(!Number.isFinite(t)||!(px>0))return;
  const old=s.sessionQuotes.get(sess),oldT=Market.stamp(old?.timestamp);
  if(t<oldT)return;
  const sameSession=old && sessionDate(oldT,sess)===sessionDate(t,sess);
  const prev=Market.num(raw.prev_close)>0?+raw.prev_close:sameSession?old.prev_close:null;
  if(!pushed && t===oldT && old.fromPush){
    if(prev>0)old.prev_close=prev;
    return;
  }
  const volume=Market.num(raw.volume),priorVolume=sameSession?Market.num(old.volume):null;
  const same=t===oldT && px===Number(old?.last_done) && (volume==null||volume===priorVolume);
  const q={fromPush:pushed,symbol:s.symbol,trade_session:sess,timestamp:raw.timestamp,last_done:px,prev_close:prev,volume:volume??priorVolume};
  s.sessionQuotes.set(sess,q);
  if(!Number.isFinite(Market.stamp(s.q.timestamp)) || t>=Market.stamp(s.q.timestamp))s.q=q;
  if(same)return;
  if(sess==='Intraday')updateDailyQuote(s,q);

  const key=Math.floor(t/minute)*minute;
  let b=s.minutes.get(key);
  const inc=pushed && Market.num(raw.current_volume)>0?+raw.current_volume:null;
  if(!b){b={t:key,o:px,h:px,l:px,c:px,v:null,session:sess};s.minutes.set(key,b);}
  b.h=Math.max(b.h,px);b.l=Math.min(b.l,px);b.c=px;b.lastTick=t;
  if(inc!=null){b.tickVolume=(b.tickVolume||0)+inc;b.v=Math.max(b.historyVolume||0,b.tickVolume);}
  s.seriesDirty=true;
}
function acceptQuote(s,q,pushed=false) {
  if(q?.symbol!==s.symbol)return;
  const ts=Market.stamp(q.timestamp);
  if(Number.isFinite(ts))quotePoint(s,q,sessionOf(q.trade_session??(pushed?undefined:'Intraday'),ts),pushed);
  if(!pushed)for(const [key,sess] of [['pre_market_quote','Pre'],['post_market_quote','Post'],['overnight_quote','Overnight']]){
    if(q[key])quotePoint(s,q[key],sess,false);
  }
}
function mergeHistory(s,raw,requestedAt) {
  const latest=Math.floor(Math.max(Market.stamp(s.q.timestamp)||0,requestedAt)/minute)*minute;
  for(const r of raw){
    const [bar]=Market.bars([r]);if(!bar)continue;
    bar.session=sessionOf(r.trade_session,bar.t);
    const old=s.minutes.get(bar.t);
    // An older fetch must not erase in-flight highs or a newer close.
    if(old?.lastTick && (bar.t>=latest || old.lastTick>=requestedAt || bar.t===Math.floor(Market.stamp(s.q.timestamp)/minute)*minute)){
      bar.h=Math.max(bar.h,old.h);bar.l=Math.min(bar.l,old.l);
      bar.c=old.c;bar.lastTick=old.lastTick;bar.tickVolume=old.tickVolume;
      bar.historyVolume=bar.v;bar.v=bar.v==null&&old.v==null?null:Math.max(bar.v||0,old.v||0);
    }else{bar.historyVolume=bar.v;}
    s.minutes.set(bar.t,bar);
  }
  trimMinutes(s);s.seriesDirty=true;
}
function trimMinutes(s){
  if(s.minutes.size>1800){const keys=[...s.minutes.keys()].sort((a,b)=>a-b);for(const k of keys.slice(0,-1550))s.minutes.delete(k);}
}
function bucketStart(t,span,session){
  const shift=span===60*minute && session==='Intraday'?30*minute:0;
  return Math.floor((t-shift)/span)*span+shift;
}
function updateDailyQuote(s,q){
  const b=s.daily?.at(-1),t=Market.stamp(q?.timestamp);
  if(!b || !Number.isFinite(t) || !(t>=s.dailyAt) || !(q.last_done>0) || Market.day(t)!==Market.day(b.t))return;
  b.c=Number(q.last_done);b.h=Math.max(b.h,b.c);b.l=Math.min(b.l,b.c);b.v=q.volume??b.v;
}
function updateSeries(s) {
  if(!s.seriesDirty)return;
  if(s.period==='day'){
    s.bars=s.daily.map(b=>({...b,session:'Intraday',sessionDate:Market.day(b.t)}));
    s.seriesDirty=false;return;
  }
  let src=[...s.minutes.values()].sort((a,b)=>a.t-b.t);
  if(s.chartSession!=='all') {
    src=src.filter(b=>b.session===s.chartSession);
    if(src.length){const date=s.reviewDate || sessionDate(src.at(-1).t,s.chartSession);
      src=src.filter(b=>(b.sessionDate??=sessionDate(b.t,b.session))===date);}
  }
  const span=(parseInt(s.period)||1)*minute;
  const result=[];
  for(const b of src){
    const t=bucketStart(b.t,span,b.session),last=result.at(-1);
    if(!last||last.t!==t||last.session!==b.session){result.push({t,o:b.o,h:b.h,l:b.l,c:b.c,v:b.v,session:b.session,sessionDate:b.sessionDate??=sessionDate(b.t,b.session)});continue;}
    last.h=Math.max(last.h,b.h);last.l=Math.min(last.l,b.l);last.c=b.c;
    last.v=last.v==null||b.v==null?null:last.v+b.v;
  }
  if(s.chartSession==='Intraday' && s.orpRTH?.tf===String(parseInt(s.period))){
    const date=s.reviewDate||result.at(-1)?.sessionDate||s.orpRTH.bars.at(-1)?.sessionDate;
    const merged=new Map(result.map(b=>[b.t,b]));
    for(const b of s.orpRTH.bars)if(b.sessionDate===date)merged.set(b.t,b);
    s.bars=[...merged.values()].sort((a,b)=>a.t-b.t);
  }else s.bars=result;
  s.seriesDirty=false;
}
