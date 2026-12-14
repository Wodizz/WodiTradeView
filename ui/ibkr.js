'use strict';
function ibSettings(){
  const port=Number(localStorage.getItem('ibPort')),client=Number(localStorage.getItem('ibClient'));
  return {port:port>0&&port<=65535?port:7496,client:client>0&&client<=2147483647?client:738};
}
function ibSymbol(s){return s.symbol.replace(/^\./,'').replace(/\.US$/,'');}
async function startIbkr(s){
  s.ibFeeds??=new Map();
  s.ibOnline=false;
  s.ibConnecting=new Promise(resolve=>{s.finishIbConnect=resolve;});
  const {port,client}=ibSettings();
  try{
    await rpc('ibkr.start',{symbol:ibSymbol(s),port,client,chart:s.ibkr});
  }catch(e){
    if(s===active)ibUnavailable(s,e.message);
  }
}
function startOptionFeed(s){
  if(s.optionStarted || s!==active || s.closed)return;
  s.optionStarted=true;
  liveOptions(s,preferred,prefs.scope,prefs.watch).catch(e=>issue(s,'期权',e));
}
function ibUnavailable(s,reason){
  if(s.ibEnded)return;
  s.ibEnded=true;
  s.finishIbConnect?.();
  if(s.ibOnline)dropIbOptions(s);
  if(s.ibkr){
    s.phase='连接中断';
    issue(s,'IBKR',reason);
    startOptionFeed(s);
  }
  s.ibStatus=reason;
  // Reconnect just the IB socket. Keep the Longbridge feed and its tape.
  const attempts=s.ibAttempts||0;
  if(!reason.includes('setup-ibkr.cmd')){
    s.ibAttempts=attempts+1;
    s.ibRetryTimer=setTimeout(()=>{
      if(s!==active || s.closed)return;
      s.ibEnded=false;
      startIbkr(s);
    },Math.min(300000,30000*2**attempts));
  }
  invalidate();
}
function ibSession(t){
  const phase=sessionOf(null,t);
  if(phase==='Intraday' && earlyCloses.has(Market.day(t)) && Market.et(t)>='13:00')return 'Post';
  return phase;
}
function ibRows(s,id,frame){
  const feed=s.ibFeeds.get(id);
  if(!feed)return [];
  if(frame==='D')return feed.daily;
  const src=[...feed.minutes.values()].filter(b=>b.session==='Intraday').sort((a,b)=>a.t-b.t);
  if(frame==='1')return src;
  const result=[],span=Number(frame)*minute;
  for(const b of src){
    const t=bucketStart(b.t,span,b.session),last=result.at(-1);
    if(last?.t!==t||last.session!==b.session){result.push({...b,t,first:b.t,count:1});continue;}
    last.h=Math.max(last.h,b.h);last.l=Math.min(last.l,b.l);last.c=b.c;
    last.v=last.v==null||b.v==null?null:last.v+b.v;last.count++;
  }
  // Do not let a partial aggregate stand in for the cash open or the first hour.
  return result.filter(b=>Market.et(b.t)>='10:30'||(b.first===b.t && b.count===+frame));
}
// Include the new session in both the primary and reference daily series
// so Pine's close[1] and ATR[1] still point to the previous trading day.
function ibDaily(feed,updated){
  const last=feed.daily.at(-1),b=feed.latest;
  if(!last || b?.session!=='Intraday')return;
  const day=Market.day(b.t);
  if(Market.day(last.t)<day){
    const cash=[...feed.minutes.values()].filter(a=>a.session==='Intraday' && Market.day(a.t)===day);
    if(!Market.et(cash[0].t).startsWith('09:30'))return;
    feed.daily.push({t:cash[0].t,o:cash[0].o,h:Math.max(...cash.map(a=>a.h)),l:Math.min(...cash.map(a=>a.l)),
      c:cash.at(-1).c,v:cash.every(a=>a.v!=null)?cash.reduce((sum,a)=>sum+a.v,0):null});
  }else if(updated && Market.day(last.t)===day){
    last.h=Math.max(last.h,b.h);last.l=Math.min(last.l,b.l);last.c=b.c;
  }
}
function ibUpdateQuote(s,feed,updated){
  const b=feed.latest;if(!b)return;
  const date=sessionDate(b.t,b.session);
  let v=null;
  for(const a of feed.minutes.values()){
    if(a.session===b.session && a.v!=null && (a.sessionDate??=sessionDate(a.t,a.session))===date)v=(v||0)+a.v;
  }
  const prev=feed.daily.findLast(d=>Market.day(d.t)<date);
  s.q={symbol:s.symbol,timestamp:b.t,trade_session:b.session,last_done:b.c,prev_close:prev?.c??null,volume:v};
  s.sessionQuotes.set(b.session,s.q);
  if(updated && b.session==='Intraday' && feed.daily.length && Market.day(feed.daily.at(-1).t)===date)feed.daily.at(-1).v=v;
  s.daily=feed.daily;s.minutes=feed.minutes;s.historyAt=Date.now();s.seriesDirty=true;
  if(updated)s.ibUpdate=Date.now();
  s.phase=s.ibUpdate && Date.now()-b.t<2*minute?'推送中':'历史 K 线';
  if(s.ibConnecting)startOptionFeed(s);
}
function onIbkr(s,m){
  if(!s || s.mode!=='live' || s.closed)return;
  if(m.kind==='connected'){
    s.ibOnline=true;s.ibEnded=false;s.ibStatus='';s.ibAttempts=0;
    s.finishIbConnect?.();
    if(s.ibkr){
      s.ibFeeds=new Map();s.ibReady=false;s.ibUpdate=null;
      s.phase='同步 K 线';delete s.warnings.IBKR;
    }
    if(!s.ibkr && s.phase==='连接失败')startOptionFeed(s);
    s.recoverOptions?.();
  }
  if(m.kind==='lost'||m.kind==='ended'){
    ibUnavailable(s,m.code===326?'客户 ID 已被占用，请更换 ID':
      '请核对已登录的 TWS / Gateway、API 端口 '+ibSettings().port+' 和本机连接授权'+(m.code?' · '+m.code:''));
    return;
  }
  if(m.kind==='options'){ibOptionPacket(s,m);return;}
  if(!s.ibkr || s.ibEnded)return;
  s.lastContact=Date.now();
  const id=m.symbol,primary=ibSymbol(s);
  if(m.kind==='bars'){
    if(!s.ibFeeds.has(id))s.ibFeeds.set(id,{minutes:new Map(),daily:[]});
    const feed=s.ibFeeds.get(id);
    for(const [t,o,h,l,c,v] of m.rows){
      if(!Number.isFinite(t)||![o,h,l,c].every(n=>n>0&&Number.isFinite(n)))continue;
      const b={t,o,h,l,c,v};
      if(m.daily){feed.daily.push(b);continue;}
      b.session=ibSession(t);
      if(['SPX','VIX','TNX'].includes(id) && b.session!=='Intraday')continue;
      const old=feed.minutes.get(t),span=parseInt(s.period)*minute;
      if(m.update && s.ibReady && span && bucketStart(t,span,b.session)+span<=Date.now() &&
         (!old || old.o!==o || old.h!==h || old.l!==l || old.c!==c || old.v!==v)){
        s.ibRevision=(s.ibRevision||0)+1;
      }
      feed.minutes.set(t,b);
      if(!feed.latest || t>=feed.latest.t)feed.latest=b;
    }
    while(feed.minutes.size>3500)feed.minutes.delete(feed.minutes.keys().next().value);
    ibDaily(feed,m.update);
    if(id===primary)ibUpdateQuote(s,feed,m.update);
  }
  if(m.kind==='warning' || m.kind==='missing'){
    const name='IB '+(id||'行情')+(m.daily?' 日线':'');
    issue(s,name,(m.code?'错误 '+m.code+' · ':'')+'未取得完整行情，请检查合约及 API 行情权限');
    if(id===primary && m.kind==='missing' && !m.daily)s.phase='标的无数据';
  }
  if(m.kind==='ready'){
    s.ibReady=true;
    if(!s.minutes.size){s.phase='标的无数据';startOptionFeed(s);}
  }
  if(m.kind==='heartbeat' && s.ibUpdate && (Date.now()-s.ibUpdate>90000 || Date.now()-s.q.timestamp>2*minute))s.phase='等待推送';
  invalidate();
}
