'use strict';
const host=window.chrome?.webview, pending=new Map();
let session=0,requestId=0,active=null, refreshTimer=0, heartbeatTimer=0, retryTimer=0, backoff=0;
function rpc(method,params={}) {
  return new Promise((resolve,reject)=>{
    if(!host) return reject(Error('请从 WodiTradeView.exe 启动桌面终端'));
    const id=++requestId, timer=setTimeout(()=>{pending.delete(id);reject(Error('长桥响应超时，可重新连接'));},25000);
    pending.set(id,{resolve,reject,timer});host.postMessage({action:'request',session,id,method,params});
  });
}
function reset() {
  ++session;clearTimeout(heartbeatTimer);clearTimeout(refreshTimer);clearTimeout(retryTimer);
  for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('视图已切换'));}
  pending.clear();host?.postMessage({action:'reset',session});
}
function empty(symbol,mode,period) {
  return {symbol,mode,period,q:{},rows:[],dates:[],expiry:'',bars:[],minutes:new Map(),sessionQuotes:new Map(),chartSession:'all',seriesDirty:true,daily:[],events:[],books:new Map(),depth:new Map(),
    lookup:new Map(),monitored:new Set(),warnings:{},phase:'连接中',total:0,asked:0,chainTime:null,greekTime:null,stockBook:null};
}
function issue(s,key,err) {if(s!==active)return; s.warnings[key]=String(err?.message||err).slice(0,300);invalidate();}
async function optional(s,key,fn) {try{await fn();if(s===active)delete s.warnings[key];}catch(e){issue(s,key,e);}}
function connected(s,viaPush=false){
  if(s!==active || s.closed)return;
  if(viaPush)s.streaming=true;
  s.lastContact=Date.now();s.phase=s.streaming?'已连接':'仅快照';invalidate();
}
function mergeQuote(s,q) {
  acceptQuote(s,q);
}
function orderBook(s,symbol,raw,full=false) {
  let levels=s.depth.get(symbol);
  if(!levels || full) levels={asks:new Map(),bids:new Map()};
  for(const side of ['asks','bids']) for(const [i,r] of (raw[side]||[]).entries()) {
    const pos=Number(r.position??i+1);
    if(!(Number(r.price)>0) || !(Number(r.volume)>0))levels[side].delete(pos);
    else levels[side].set(pos,{p:Number(r.price),v:Number(r.volume)});
  }
  s.depth.set(symbol,levels);
  const sorted=side=>[...levels[side]].sort((a,b)=>a[0]-b[0]).map(a=>a[1]);
  const ask=sorted('asks'),bid=sorted('bids'),t=Date.now();
  if(symbol===s.symbol){s.stockBook={ask,bid,t};return;}
  const history=s.books.get(symbol)||[];history.push({t,ask:ask[0]?.p,bid:bid[0]?.p});
  s.books.set(symbol,history.filter(b=>t-b.t<=6000).slice(-200));
}
function push(s,m) {
  const p=m.params||{},sym=p.symbol;
  if(m.method==='quote.updated' && sym===s.symbol){
    acceptQuote(s,p,true);trimMinutes(s);connected(s,true);
  }
  if(m.method==='quote.depth' && (sym===s.symbol || s.lookup.has(sym)))orderBook(s,sym,p);
  if(m.method==='quote.trades' && s.lookup.has(sym)){
    const row=s.lookup.get(sym);
    for(const tick of p.trades||[]){
      const tickTime=Market.stamp(tick.timestamp), tickPrice=Market.num(tick.price);
      if(tickPrice>0 && Number.isFinite(tickTime) && (!Number.isFinite(row.t) || tickTime>=row.t)){row.last=tickPrice;row.t=tickTime;}
      const e=Market.trade(row,tick,s.books.get(sym));
      if(e && (e.premium>=10000 || e.size>=50)){s.events.push(e);}
    }
    if(s.events.length>5000)s.events.splice(0,s.events.length-5000);
  }
  invalidate();
}
host?.addEventListener('message',({data})=>{
  if(data.host==='loginDone'){
    if(active?.mode==='live' && active.phase==='等待授权'){
      if(data.ok)start();else{active.phase='授权未完成';issue(active,'授权','登录窗口已退出，可重新授权');}
    }
    return;
  }
  if(data.session!==session)return;
  for(const m of data.batch||[]){
    if(m.host==='closed'){
      for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('行情进程已退出，请检查长桥授权'));}
      pending.clear();
      if(active?.mode==='live'){active.closed=true;active.phase='连接中断';invalidate();
        if(backoff<3){clearTimeout(retryTimer);retryTimer=setTimeout(()=>start(true),Math.min(30000,3000*2**backoff++));}}
    } else if(m.id!=null){
      const p=pending.get(m.id);if(!p)continue;pending.delete(m.id);clearTimeout(p.timer);
      if(m.error)p.reject(Error(m.error.message));else p.resolve(m.result);
    } else if(active)push(active,m);
  }
});
function selectContracts(raw,spot,count) {
  const rows=raw.flatMap(r=>{
    if(r.standard_attr==='Old')return [];
    const side=['Call','C'].includes(r.direction)?'C':['Put','P'].includes(r.direction)?'P':null;
    return side && r.symbol && Number(r.strike_price)>0?[{symbol:r.symbol,k:Number(r.strike_price),side,oi:null,vol:null,gamma:null,iv:null,last:null,mult:null}]:[];
  });
  const keys=[...new Set(rows.map(r=>r.k))].sort((a,b)=>Math.abs(a-spot)-Math.abs(b-spot)||a-b);
  const kSet=new Set(keys.slice(0,count));
  return {rows:rows.filter(r=>kSet.has(r.k)),keys,total:rows.length};
}
async function fetchOptions(s,greeks) {
  const symbols=[...s.lookup.keys()];
  for(let i=0;i<symbols.length;i+=100){
    if(s!==active)return;
    const batch=symbols.slice(i,i+100);
    const quotes=await rpc('quote.option_quote',{symbols:batch});
    if(s!==active)return;
    for(const q of quotes){const r=s.lookup.get(q.symbol);if(!r)continue;
      const qt=Market.stamp(q.timestamp);
      if(!Number.isFinite(r.t) || qt>=r.t){r.last=Market.num(q.last_done);r.t=qt;}
      Object.assign(r,{oi:Market.num(q.open_interest),vol:Market.num(q.volume),
        iv:Market.num(q.implied_volatility),mult:Market.num(q.contract_multiplier)});}
    if(greeks)await optional(s,'Greeks',async()=>{
      const indexes=await rpc('quote.calc_indexes',{symbols:batch,indexes:['delta','gamma']});
      for(const g of indexes){const r=s.lookup.get(g.symbol);if(r){r.gamma=Market.num(g.gamma);r.delta=Market.num(g.delta);}}
    });
  }
  s.chainTime=Date.now(); if(greeks)s.greekTime=Date.now();
}
async function fetchBars(s) {
  const at=Date.now();
  const count=at-(s.historyAt||0)>9*minute?1000:12;
  const data=await rpc('chart.minutes',{symbol:s.symbol,count});
  if(s!==active)return;
  if(!Array.isArray(data?.candlesticks) || !data.candlesticks.length)throw Error('未收到全时段分钟历史，继续跟随实时报价');
  mergeHistory(s,data.candlesticks,at);s.historyAt=at;invalidate();
}
async function live(s,preferred,scope,watch) {
  const sym=s.symbol;
  await rpc('initialize'); if(s!==active)return;
  const [quote]=await rpc('quote.quote',{symbols:[sym]});
  if(s!==active)return;
  mergeQuote(s,quote);
  if(!(Number(s.q.last_done)>0))throw Error('没有标的报价，请检查美股代码和行情权限');
  s.phase='行情快照';invalidate();
  await optional(s,'标的推送',async()=>{
    const sub=await rpc('quote.subscribe',{symbols:[sym],fields:['quote']});
    for(const q of sub.quotes||[])mergeQuote(s,q);
    connected(s,true);backoff=0;
  });
  if(s!==active)return;
  async function heartbeat(){
    if(s!==active || s.closed)return;
    try{
      const [q]=await rpc('quote.quote',{symbols:[sym]});
      if(s!==active || s.closed)return;
      if(!q)throw Error('未返回标的报价');
      mergeQuote(s,q);connected(s);delete s.warnings['标的报价'];
    }catch(e){
      if(s!==active || s.closed)return;
      if(Date.now()-(s.lastContact||0)>25000)s.phase='行情无响应';
      issue(s,'标的报价',e);
    }
    if(s===active && !s.closed)heartbeatTimer=setTimeout(heartbeat,15000);
  }
  heartbeatTimer=setTimeout(heartbeat,15000);
  await optional(s,'K 线',()=>fetchBars(s));
  if(s!==active)return;
  await optional(s,'标的盘口',async()=>{
    orderBook(s,sym,await rpc('quote.depth',{symbol:sym}),true);
    if(s===active)await rpc('quote.subscribe',{symbols:[sym],fields:['depth']});
  });
  if(s!==active)return;
  await optional(s,'CTA 日线',async()=>{s.daily=Market.bars(await rpc('quote.candlesticks',{symbol:sym,period:'day',count:150,adjust:'forward'}));});
  if(s!==active)return;
  await optional(s,'期权链',async()=>{
    const dates=await rpc('quote.option_chain_expiry_date_list',{symbol:sym}); if(s!==active)return;
    s.dates=dates.map(Market.date).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d) && d>=Market.day(Date.now())).sort();
    s.expiry=s.dates.includes(preferred)?preferred:s.dates[0]||'';invalidate();
    if(!s.expiry)throw Error('该标的无可用到期日');
    const raw=await rpc('quote.option_chain_info_by_date',{symbol:sym,expiry_date:s.expiry}); if(s!==active)return;
    const {rows,keys,total}=selectContracts(raw,+s.q.last_done,scope);
    s.rows=rows;s.total=total;s.lookup=new Map(rows.map(r=>[r.symbol,r]));
    if(!rows.length)throw Error('所选到期日未返回标准合约');
    await optional(s,'期权快照',()=>fetchOptions(s,true));if(s!==active)return;
    const watchKs=new Set(keys.slice(0,watch)),symbols=rows.filter(r=>watchKs.has(r.k)).map(r=>r.symbol);
    s.asked=symbols.length;
    await optional(s,'期权逐笔',async()=>{
      await rpc('quote.subscribe',{symbols,fields:['trades']});
      s.monitored=new Set(symbols);
    });
    if(s!==active)return;
    await optional(s,'期权盘口',()=>rpc('quote.subscribe',{symbols,fields:['depth']}));
  });
  if(s!==active)return;
  invalidate();
  let cycle=0;
  async function refresh() {
    if(s!==active)return;
    if(s!==active)return;
    await optional(s,'K 线',()=>fetchBars(s));
    if(s!==active)return;
    if(s.rows.length)await optional(s,'期权快照',()=>fetchOptions(s,++cycle%4===0));
    if(s!==active)return;
    if(s.expiry && s.expiry<Market.day(Date.now())){start();return;}
    if(s.daily.length && Market.day(Date.now())!==s.dayLoaded){start();return;}
    invalidate();refreshTimer=setTimeout(refresh,15000);
  }
  s.dayLoaded=Market.day(Date.now());refreshTimer=setTimeout(refresh,15000);
}
