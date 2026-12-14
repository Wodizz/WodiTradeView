'use strict';
const host=window.chrome?.webview, pending=new Map();
let session=0,requestId=0,active=null, refreshTimer=0, heartbeatTimer=0, retryTimer=0, backoff=0;
// Longbridge documents 10 calls per second and 5 concurrent quote requests.
const rpcQueue=[];
let rpcTimer=0,nextSendAt=0;
function drainRpc(){
  if(rpcTimer || pending.size>=5 || !rpcQueue.length)return;
  const delay=nextSendAt-Date.now();
  if(delay>0){rpcTimer=setTimeout(()=>{rpcTimer=0;drainRpc();},delay);return;}
  const {method,params,resolve,reject}=rpcQueue.shift(),id=++requestId;
  const timer=setTimeout(()=>{
    pending.delete(id);reject(Error(method.startsWith('ibkr.')?'本机等待 IBKR 响应超时':'本机等待长桥响应超时'));drainRpc();
  },25000);
  pending.set(id,{resolve,reject,timer,method});nextSendAt=Date.now()+105;
  try{
    host.postMessage({action:'request',session,id,method,params});
    if(method==='quote.calc_indexes' && params.indexes?.some(i=>i==='delta'||i==='gamma')){
      greekRequestCount();greekRequests.push({time:Date.now(),count:params.symbols.length});
    }
  }
  catch(e){clearTimeout(timer);pending.delete(id);reject(e);}
  drainRpc();
}
function rpc(method,params={}) {
  if(!host)return Promise.reject(Error('请从 WodiTradeView.exe 启动桌面终端'));
  return new Promise((resolve,reject)=>{rpcQueue.push({method,params,resolve,reject});drainRpc();});
}
function cancelQueuedRpc(){
  clearTimeout(rpcTimer);rpcTimer=0;
  for(const task of rpcQueue.splice(0))task.reject(Error('行情会话已结束'));
}
function reset() {
  active?.finishIbConnect?.();clearTimeout(active?.ibRetryTimer);
  ++session;clearTimeout(heartbeatTimer);clearTimeout(refreshTimer);clearTimeout(retryTimer);retryTimer=0;
  cancelQueuedRpc();
  for(const p of pending.values()){clearTimeout(p.timer);p.reject(Error('视图已切换'));}
  pending.clear();host?.postMessage({action:'reset',session});
}
function empty(symbol,mode,period) {
  return {symbol,mode,period,q:{},rows:[],dates:[],expiry:'',bars:[],minutes:new Map(),sessionQuotes:new Map(),chartSession:'all',seriesDirty:true,daily:[],events:[],books:new Map(),depth:new Map(),
    lookup:new Map(),monitored:new Set(),quoteSymbols:new Set(),depthSymbols:new Set(),watchSymbols:[],latestOptionTime:null,lastOptionPacket:null,warnings:{},phase:'连接中',total:0,asked:0,chainTime:null,greekTime:null,greekAttempt:null,greekFresh:0,stockBook:null};
}
function issue(s,key,err) {if(s!==active || s.closed)return; s.warnings[key]=String(err?.message||err).slice(0,300);invalidate();}
async function optional(s,key,fn) {try{await fn();if(s===active)delete s.warnings[key];}catch(e){issue(s,key,e);}}
function connected(s,viaPush=false){
  if(s!==active || s.closed)return;
  if(viaPush)s.streaming=true;
  s.lastContact=Date.now();s.phase=s.streaming?'已连接':'仅快照';invalidate();
}
function mergeQuote(s,q) {
  acceptQuote(s,q);
}
function orderBook(s,symbol,raw,full=false,t=Date.now()) {
  if(s.optionBackup && s.lookup.has(symbol)){
    orderBook(s.optionBackup,symbol,raw,full,t);
    syncOptionRow(s,s.lookup.get(symbol),t);
    return;
  }
  let levels=s.depth.get(symbol);
  if(!levels || full) levels={asks:new Map(),bids:new Map()};
  for(const side of ['asks','bids']) for(const [i,r] of (raw[side]||[]).entries()) {
    const pos=Number(r.position??i+1);
    if(!(Number(r.price)>0) || !(Number(r.volume)>0))levels[side].delete(pos);
    else levels[side].set(pos,{pos,p:Number(r.price),v:Number(r.volume)});
  }
  s.depth.set(symbol,levels);
  const sorted=side=>[...levels[side]].sort((a,b)=>a[0]-b[0]).map(a=>a[1]);
  if(symbol===s.symbol){s.stockBook={ask:sorted('asks'),bid:sorted('bids'),t};return;}
  const bid=levels.bids.get(1),ask=levels.asks.get(1);
  const history=s.books.get(symbol)||[];history.push({t,ask:ask?.p,bid:bid?.p,askSize:ask?.v,bidSize:bid?.v});
  s.books.set(symbol,history.filter(b=>t-b.t<=6000).slice(-200));
}
// Server timestamps order market values; local times describe receipt only.
function optionPrice(s,row,raw,source,tradeSession){
  if(row.lb){
    optionPrice(s,row.lb,raw,source,tradeSession);
    syncOptionRow(s,row);
    return;
  }
  const t=Market.stamp(raw.timestamp),price=Market.num(raw.last_done);
  if(!(price>0 && Number.isFinite(t) && t>0))return;
  if(source==='trade'){
    row.tradeTime=Math.max(row.tradeTime||0,t);
    s.lastTickTime=Math.max(s.lastTickTime||0,t);
  }
  const rank={snapshot:0,quote:1,trade:2};
  if(!Number.isFinite(row.t) || t>row.t || (t===row.t && rank[source]>=(rank[row.source]??0))){
    row.last=price;row.t=t;row.source=source;
    row.priceSession=tradeSession??null;
    s.latestOptionTime=Math.max(s.latestOptionTime||0,t);
  }
  const volume=Market.num(raw.volume);
  if(volume!=null && volume>=0 && (tradeSession==null || tradeSession==='Intraday' || tradeSession===0)
      && (t>(row.volumeTime||0) || (t===row.volumeTime && (source==='quote'||row.volumeSource!=='quote')))){
    row.vol=volume;row.volumeTime=t;row.volumeSource=source;row.volumeDay=Market.day(t);
  }
}
function optionQuote(s,row,q,source){
  optionPrice(s,row,q,source,q.trade_session);
  for(const [key,session] of [['pre_market_quote','Pre'],['post_market_quote','Post'],['overnight_quote','Overnight']]){
    if(q[key])optionPrice(s,row,q[key],source,session);
  }
}
async function subscribeOptions(s){
  const streamed=[...s.lookup.keys()];
  const groups=[['quote',s.quoteSymbols,streamed,'期权报价'],['trades',s.monitored,s.watchSymbols,'期权逐笔'],['depth',s.depthSymbols,streamed,'期权盘口']];
  for(const [field,accepted,wanted,title] of groups){
    if(s!==active || s.closed)return;
    const missing=wanted.filter(symbol=>!accepted.has(symbol) && (!s.optionBackup || needBackup(s.lookup.get(symbol),field)));
    if(!missing.length)continue;
    await optional(s,title,async()=>{
      for(let i=0;i<missing.length;i+=100){
        const symbols=missing.slice(i,i+100);
        const result=await rpc('quote.subscribe',{symbols,fields:[field]});
        if(s!==active || s.closed)return;
        for(const sub of result.subscribed||[]){
          if(s.lookup.has(sub.symbol) && sub.fields?.includes(field)){
            if(field==='quote' && !accepted.has(sub.symbol))s.lookup.get(sub.symbol).quoteConfirmed=Date.now();
            accepted.add(sub.symbol);
          }
        }
        for(const q of result.quotes||[]){
          const row=s.lookup.get(q.symbol);if(row)optionQuote(s,row,q,'snapshot');
        }
      }
      if(missing.some(symbol=>!accepted.has(symbol)))throw Error('部分合约未获订阅确认，将重试');
    });
  }
}
function retryConnection(s){
  if(s!==active || retryTimer || backoff>=3)return;
  if(s.expiry)preferred=s.expiry;
  retryTimer=setTimeout(()=>{retryTimer=0;if(s===active)start(true);},3000*2**backoff++);
}
function push(s,m) {
  if(s.closed || s.lbClosed)return;
  const p=m.params||{},sym=p.symbol,row=s.lookup.get(sym);
  if(s.ibkr && !row)return; // The IBKR feed exclusively owns underlying bars and quotes.
  if(row && ['quote.updated','quote.trades','quote.depth'].includes(m.method)){
    s.lastContact=s.lastOptionPacket=Date.now();
    if(m.method==='quote.updated'){
      row.quoteReceived=s.lastOptionPacket;optionQuote(s,row,p,'quote');
    }
  }
  if(m.method==='quote.updated' && sym===s.symbol){
    acceptQuote(s,p,true);trimMinutes(s);connected(s,true);
  }
  if(m.method==='quote.depth' && (sym===s.symbol || s.lookup.has(sym)))orderBook(s,sym,p);
  if(m.method==='quote.trades' && s.lookup.has(sym)){
    for(const tick of p.trades||[]){
      optionPrice(s,row,{timestamp:tick.timestamp,last_done:tick.price},'trade',tick.trade_session);
      if(row.lb){
        if(needBackup(row,'trades'))recordOptionTrade(s,row,tick,'长桥');
      }else{
        const e=Market.trade(row,tick,s.books.get(sym));
        if(e && (e.premium>=10000 || e.size>=50))s.events.push({...e,provider:'长桥'});
      }
    }
    if(s.events.length>5000)s.events.splice(0,s.events.length-5000);
  }
  invalidate();
}
function rejectFeedRequests(ib){
  const error=Error(ib?'IBKR 连接中断':'长桥进程已退出，请检查授权');
  for(const [id,p] of pending){
    if(p.method.startsWith('ibkr.')!==ib)continue;
    clearTimeout(p.timer);pending.delete(id);p.reject(error);
  }
  for(let i=rpcQueue.length-1;i>=0;i--){
    if(rpcQueue[i].method.startsWith('ibkr.')===ib)rpcQueue.splice(i,1)[0].reject(error);
  }
  drainRpc();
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
    if(m.host==='ibkr'){
      if(m.kind==='lost'||m.kind==='ended')rejectFeedRequests(true);
      onIbkr(active,m);
    } else if(m.host==='closed'){
      rejectFeedRequests(false);
      if(active?.ibkr || active?.ibOnline || active?.optionBackup){
        active.lbClosed=true;active.lbReady=false;
        active.quoteSymbols.clear();active.depthSymbols.clear();active.monitored.clear();
        issue(active,'长桥','长桥连接中断，IBKR 仍独立运行');
        if(!active.ibkr){
          active.phase='连接失败';
          if(active.ibOnline)startOptionFeed(active);else retryConnection(active);
        }
      }
      else if(active?.mode==='live'){active.closed=true;active.phase='连接中断';invalidate();
        retryConnection(active);}
    } else if(m.id!=null){
      const p=pending.get(m.id);if(!p)continue;pending.delete(m.id);clearTimeout(p.timer);
      if(m.error){
        const err=Error(m.error.message||'行情请求失败');
        err.rpcCode=m.error.code;p.reject(err);
      }else p.resolve(m.result);
      drainRpc();
    } else if(active)push(active,m);
  }
});
// A monthly SPX AM contract can share a strike and expiry with SPXW.
function spxwContracts(raw,date){
  const bySymbol=new Map(),ymd=date.replaceAll('-','').slice(2);
  for(const q of raw){
    const m=/^\.?SPXW(\d{6})([CP])(\d+)\.US$/.exec(q.symbol);
    if(!m || m[1]!==ymd || q.standard_attr==='Old')continue;
    if(q.expiry_date && Market.date(q.expiry_date)!==date)continue;
    if(q.direction!==m[2] && q.direction!==(m[2]==='C'?'Call':'Put'))continue;
    if(!(Number(q.strike_price)>0) || Number(q.strike_price)*1000!==Number(m[3]))continue;
    bySymbol.set(q.symbol,q);
  }
  return [...bySymbol.values()];
}
async function spxwWindow(s,day,scope,spot=s.q.last_done){
  const listed=await rpc('quote.option_chain_info_by_date',{symbol:s.symbol,expiry_date:day});
  if(s!==active || s.closed)return [];
  const contracts=spxwContracts(listed,day);
  if(contracts.length)return contracts;

  // A missing chain need not mean the individual contracts are unavailable.
  // Only accept records actually returned and matched by the quote service.
  const center=Math.round(Number(spot)/5)*5;
  const prefix='SPXW'+day.replaceAll('-','').slice(2);
  const symbols=[];
  for(let offset=-Math.floor(scope/2);offset<=Math.floor(scope/2);offset++){
    const k=center+offset*5;
    if(k>0)for(const side of ['C','P'])symbols.push(prefix+side+(k*1000)+'.US');
  }
  const found=[];
  for(let i=0;i<symbols.length;i+=100){
    if(s!==active || s.closed)return [];
    const batch=symbols.slice(i,i+100);
    const quotes=await rpc('quote.option_quote',{symbols:batch});
    found.push(...spxwContracts(quotes,day).filter(q=>batch.includes(q.symbol)));
  }
  s.spxwDirect=found.length>0;
  return found;
}
function selectContracts(raw,spot,count) {
  const rows=raw.flatMap(r=>{
    if(r.standard_attr==='Old')return [];
    const side=['Call','C'].includes(r.direction)?'C':['Put','P'].includes(r.direction)?'P':null;
    return side && r.symbol && Number(r.strike_price)>0?[{symbol:r.symbol,k:Number(r.strike_price),side,oi:null,vol:null,gamma:null,iv:null,last:null,mult:null}]:[];
  });
  return nearStrikeWindow(rows,spot,count);
}
function nearStrikeWindow(rows,spot,count){
  const keys=[...new Set(rows.map(r=>r.k))].sort((a,b)=>Math.abs(a-spot)-Math.abs(b-spot)||a-b);
  const kSet=new Set(keys.slice(0,count));
  return {rows:rows.filter(r=>kSet.has(r.k)),keys,total:rows.length};
}
async function fetchOptions(s,greeks) {
  const symbols=[...s.lookup.keys()].filter(k=>!s.optionBackup || needBackup(s.lookup.get(k),'snapshot'));
  const received=new Set();
  for(let i=0;i<symbols.length;i+=100){
    if(s!==active || s.closed)return;
    const batch=symbols.slice(i,i+100);
    const quotes=await rpc('quote.option_quote',{symbols:batch});
    if(s!==active || s.closed)return;
    for(const q of quotes){const r=s.lookup.get(q.symbol);if(!r)continue;
      received.add(q.symbol);
      const exchangeTime=Market.stamp(q.timestamp);
      if(s.quoteSymbols.has(q.symbol) && exchangeTime>r.t && Date.now()-Math.max(r.quoteReceived||0,r.quoteConfirmed||0)>60000){
        // A newer snapshot proves market activity despite a silent price stream.
        s.quoteSymbols.delete(q.symbol);
      }
      if(q.last_done>0 && Number.isFinite(exchangeTime) && exchangeTime>0){
        r.tradeTime=Math.max(r.tradeTime||0,exchangeTime);
        s.lastTickTime=Math.max(s.lastTickTime||0,exchangeTime);
      }
      optionQuote(s,r,q,'snapshot');
      Object.assign(r.lb||r,{oi:Market.num(q.open_interest),
        iv:Market.num(q.implied_volatility),mult:Market.num(q.contract_multiplier)});
      if(r.lb)syncOptionRow(s,r);
    }
  }
  if(received.size)s.chainTime=Date.now();
  if(greeks)await refreshGreeks(s,[...s.lookup.keys()]);
  if(received.size<symbols.length)throw Error('本轮返回 '+received.size+'/'+symbols.length+' 份合约，缺失项保留上次数据');
}

const greekCache=new Map(),greekRequests=[];
let greekCooldownUntil=0,greekLimitError='';
function greekRequestCount(now=Date.now()){
  while(greekRequests.length && now-greekRequests[0].time>=60000)greekRequests.shift();
  return greekRequests.length;
}
function greekRateLimit(error){
  return /\b301606\b|\b429\b|rate.?limit|too many requests|too many option securities request within one minute|限流|限频|请求过于频繁/i.test(String(error.rpcCode||'')+' '+error.message);
}
async function refreshGreeks(s,symbols) {
  if(s!==active || s.closed || s.greekRefreshing || !symbols.length)return;
  const now=Date.now(),needed=[],fresh=new Map();
  for(const [id,item] of greekCache)if(now-item.t>=60000)greekCache.delete(id);
  s.greekCached=0;
  for(const symbol of symbols){
    const cached=greekCache.get(symbol),r=s.lookup.get(symbol);
    if(r?.lb && !needBackup(r,'greeks'))continue;
    if(cached && r){
      Object.assign(r.lb||r,{delta:cached.delta,gamma:cached.gamma});s.greekCached++;
      if(r.lb)syncOptionRow(s,r);
      s.greekTime=Math.max(s.greekTime||0,cached.t);
    }else needed.push(symbol);
  }
  if(!needed.length){
    s.greekFresh=0;delete s.warnings.Greeks;return;
  }
  if(now<greekCooldownUntil){
    s.warnings.Greeks=greekLimitError+' · 客户端冷却至 '+Market.et(greekCooldownUntil)+' ET';return;
  }
  s.greekAttempt=now;s.greekRefreshing=true;let error='',received=0;
  try{
    for(let i=0;i<needed.length;i+=500){
      const batch=needed.slice(i,i+500);
      try{
        const results=await rpc('quote.calc_indexes',{symbols:batch,indexes:['delta','gamma']});
        if(s!==active || s.closed)return;
        for(const item of results){
          if(!s.lookup.has(item.symbol))continue;
          const delta=Market.num(item.delta),gamma=Market.num(item.gamma);
          if(delta!=null || gamma!=null){
            const v={delta,gamma,t:Date.now()};fresh.set(item.symbol,v);
            if(delta!=null && gamma!=null && gamma>=0)greekCache.set(item.symbol,v);
          }
        }
      }catch(e){
        if(s!==active || s.closed)return;
        error=(e.rpcCode!=null?'RPC '+e.rpcCode+' · ':'')+e.message;
        if(greekRateLimit(e)){
          greekCooldownUntil=Date.now()+60000;
          greekLimitError='长桥返回限流 · '+error;
          error=greekLimitError+' · 客户端退避 60 秒';break;
        }
      }
    }
    if(fresh.size){
      for(const symbol of needed){
        const row=s.lookup.get(symbol),v=fresh.get(symbol);
        if(row){
          Object.assign(row.lb||row,{delta:v?.delta??null,gamma:v?.gamma??null});
          if(row.lb)syncOptionRow(s,row);
        }
        if(v?.delta!=null && v.gamma!=null && v.gamma>=0)received++;
      }
      s.greekTime=Date.now();
    }
    s.greekFresh=received;
    if(received===needed.length)delete s.warnings.Greeks;
    else s.warnings.Greeks=(fresh.size?'部分更新':'未更新，保留上次数据')+(error?' · '+error:'');
  }finally{s.greekRefreshing=false;}
}
async function fetchBars(s) {
  const at=Date.now();
  const count=at-(s.historyAt||0)>9*minute?1000:12;
  const data=s.symbol==='.SPX.US'
    ?{candlesticks:await rpc('quote.candlesticks',{symbol:s.symbol,period:'1m',count,adjust:'none'})}
    :await rpc('chart.minutes',{symbol:s.symbol,count});
  if(s!==active || s.closed)return;
  if(!Array.isArray(data?.candlesticks) || !data.candlesticks.length)throw Error('未收到全时段分钟历史，继续跟随实时报价');
  mergeHistory(s,data.candlesticks,at);s.historyAt=at;invalidate();
}
async function live(s,preferred,scope,watch) {
  const sym=s.symbol;
  await rpc('initialize'); if(s!==active || s.closed)return;
  const [quote]=await rpc('quote.quote',{symbols:[sym]});
  if(s!==active || s.closed)return;
  mergeQuote(s,quote);
  if(!(Number(s.q.last_done)>0))throw Error('没有标的报价，请检查美股代码和行情权限');
  s.phase='行情快照';invalidate();
  async function subscribeStock(){
    await optional(s,'标的推送',async()=>{
      const sub=await rpc('quote.subscribe',{symbols:[sym],fields:['quote']});
      if(s!==active || s.closed)return;
      if(!sub.subscribed?.some(v=>v.symbol===sym && v.fields?.includes('quote')))throw Error('等待报价订阅确认');
      for(const q of sub.quotes||[])mergeQuote(s,q);
      s.streaming=true;connected(s);
    });
  }
  await subscribeStock();
  if(s!==active || s.closed)return;
  async function heartbeat(){
    if(s!==active || s.closed)return;
    try{
      const [q]=await rpc('quote.quote',{symbols:[sym]});
      if(s!==active || s.closed)return;
      if(!q)throw Error('未返回标的报价');
      mergeQuote(s,q);connected(s);backoff=0;s.heartbeatFailures=0;delete s.warnings['标的报价'];
    }catch(e){
      if(s!==active || s.closed)return;
      if(Date.now()-(s.lastContact||0)>25000)s.phase='行情无响应';
      issue(s,'标的报价',e);
      s.heartbeatFailures=(s.heartbeatFailures||0)+1;
      if(s.heartbeatFailures>=2 && Date.now()-(s.lastContact||0)>25000){
        s.closed=true;s.phase='连接中断';retryConnection(s);return;
      }
    }
    if(s===active && !s.closed)heartbeatTimer=setTimeout(heartbeat,15000);
  }
  heartbeatTimer=setTimeout(heartbeat,15000);
  await optional(s,'K 线',()=>fetchBars(s));
  if(s!==active || s.closed)return;
  if(sym!=='.SPX.US')await optional(s,'标的盘口',async()=>{
    orderBook(s,sym,await rpc('quote.depth',{symbol:sym}),true);
    if(s===active)await rpc('quote.subscribe',{symbols:[sym],fields:['depth']});
  });
  if(s!==active || s.closed)return;
  async function refreshDaily(){
    s.dailyAttempt=Date.now();
    await optional(s,'日 K',async()=>{
      const daily=Market.bars(await rpc('quote.candlesticks',{symbol:sym,period:'day',count:150,adjust:'forward'}));
      if(s!==active || s.closed)return;
      if(!daily.length)throw Error('暂无日线行情');
      s.daily=daily;s.dailyAt=s.dailyAttempt;updateDailyQuote(s,s.sessionQuotes.get('Intraday'));
      s.seriesDirty=true;invalidate();
    });
  }
  await refreshDaily();
  if(s!==active || s.closed)return;
  return liveOptions(s,preferred,scope,watch,subscribeStock,refreshDaily);
}
async function liveOptions(s,preferred,scope,watch,subscribeStock,refreshDaily){
  if(s.refreshOptions)return;
  s.optionStarted=true;
  const current=()=>s===active && !s.closed;
  async function loadWindow(){
    s.nextWindowAttempt=Date.now()+60000;
    await optional(s,'期权链',async()=>{
      if(!current())return;
      const win=await optionWindow(s,preferred,Number(s.q.last_done)||0,scope,watch);
      if(!current() || !win)return;
      const spot=win.spot;
      const {rows,keys,total}=nearStrikeWindow(win.rows,spot,scope);
      s.dates=win.dates;s.expiry=win.date;s.wallDatesLoaded=true;
      if(!rows.length)throw Error('所选到期日未返回标准合约');
      s.wallAnchor=spot;s.rows=rows;s.total=win.total||total;
      s.lookup=new Map(rows.map(r=>[r.symbol,r]));
      const watchKs=new Set(keys.slice(0,watch));
      s.watchSymbols=rows.filter(r=>watchKs.has(r.k)).map(r=>r.symbol);s.asked=s.watchSymbols.length;
      initOptionSources(s);
      flushIbPackets(s);
      s.wallFeedReady=true;
      invalidate();
      if(win.ib)await new Promise(resolve=>setTimeout(resolve,2800));
    });
  }
  let updating=false,cycle=0;
  async function refreshOptions(){
    if(!current() || updating)return;
    updating=true;
    try{
      if(!s.rows.length && Date.now()>=(s.nextWindowAttempt||0))await loadWindow();
      if(!current() || !s.rows.length)return;
      for(const row of s.rows)syncOptionRow(s,row);
      const greeks=cycle++%4===0 || s.forceBackup ||
        (s.rows.some(r=>r.delta==null || r.gamma==null) && Date.now()-(s.greekAttempt||0)>30000);
      s.forceBackup=false;
      const missing=s.rows.some(r=>['snapshot','quote','depth','greeks'].some(k=>needBackup(r,k))) ||
        s.watchSymbols.some(k=>needBackup(s.lookup.get(k),'trades'));
      if(missing){
        await ensureLongbridge(s);
        if(!current())return;
        await optional(s,'期权快照',()=>fetchOptions(s,false));
        if(!current())return;
        await subscribeOptions(s);
        if(current() && greeks)await refreshGreeks(s,[...s.lookup.keys()]);
      }
      if(current())delete s.warnings['长桥补充'];
    }catch(e){issue(s,'长桥补充',e);}
    finally{updating=false;if(current())invalidate();}
  }
  s.refreshOptions=refreshOptions;
  s.recoverOptions=async()=>{
    if(!current() || updating || s.restoringOptions)return;
    if(!s.rows.length){s.nextWindowAttempt=0;await refreshOptions();return;}
    s.restoringOptions=true;
    try{
      const win=await ibOptionWindow(s,s.expiry,s.wallAnchor,scope,watch);
      if(!current() || !win)return;
      for(const {symbol} of win.rows){
        const row=s.lookup.get(symbol)||s.lookup.get('.'+symbol);
        if(row)row.ibContract=true;
      }
      s.dates=[...new Set([...s.dates,...win.dates])].sort();
      s.wallCache?.clear();
      flushIbPackets(s);
    }finally{
      s.restoringOptions=false;
    }
  };
  await refreshOptions();
  if(!current())return;
  async function refresh(){
    if(!current())return;
    if(s.dayLoaded!==Market.day(Date.now())){start();return;}
    if(s.ibOnline && s.rows.length && Date.now()-s.ibWindowAttempt>180000 &&
       !s.rows.some(r=>r.ib && Object.values(r.providers).includes('IBKR')))s.recoverOptions();
    if(subscribeStock && !s.streaming)await subscribeStock();
    if(!current())return;
    if(subscribeStock)await optional(s,'K 线',()=>fetchBars(s));
    if(!current())return;
    if(refreshDaily && s.period==='day' && Date.now()-s.dailyAttempt>=60000)await refreshDaily();
    if(!current())return;
    await refreshOptions();
    if(current())refreshTimer=setTimeout(refresh,15000);
  }
  s.dayLoaded=Market.day(Date.now());refreshTimer=setTimeout(refresh,15000);
}
