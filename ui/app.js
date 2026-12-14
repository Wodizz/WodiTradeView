'use strict';
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(v,d=2)=>v==null||!Number.isFinite(+v)?'—':Number(v).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const compactFormat=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
const compact=v=>v==null||!Number.isFinite(+v)?'—':compactFormat.format(v);
const pct=v=>v==null?'—':fmt(v*100,1)+'%';
const signed=v=>v==null?'—':(v>0?'+':'')+pct(v);
const signclass=v=>v==null?'':v>=0?'positive':'negative';
const cls=(id,v)=>$(id).querySelectorAll('button').forEach(b=>{const on=b.dataset.v===v;b.classList.toggle('sel',on);b.setAttribute('aria-pressed',on);});
const saved=(()=>{try{return JSON.parse(localStorage.getItem('monitorPrefs'))||{};}catch{return {};}})();
let prefs={premium:100000,lots:500,scope:41,watch:9,...saved};
const normalizeTicker=value=>value.trim().toUpperCase().replace(/\.US$/,'').replace(/^\.?SPXW?$/,'SPX');
const tickerPattern=/^[A-Z][A-Z0-9.-]{0,14}$/;
function readWatchlist(){
  try{const a=JSON.parse(localStorage.getItem('watchlist'));if(Array.isArray(a))return [...new Set(a.filter(x=>typeof x==='string').map(normalizeTicker).filter(x=>tickerPattern.test(x)))];}catch{}
  return ['QQQ','SPY','NVDA'];
}
let watchlist=readWatchlist();
const restoredTicker=normalizeTicker(localStorage.getItem('activeTicker')||'');
let ticker=tickerPattern.test(restoredTicker||'')?restoredTicker:watchlist[0]||'QQQ',mode=localStorage.getItem('lastFeed')==='demo'||!host?'demo':'live',period='5m',metric='oi',panel='signal',chainSide='',page='monitor',paint=0,viewEvents=[],preferred='';
let chartPrefs={};
try{chartPrefs=JSON.parse(localStorage.getItem('chartPrefs'))||{};}catch{}
if(['line','1m','5m','15m','30m','60m','day'].includes(chartPrefs.period))period=chartPrefs.period;
if(Sessions.includes(chartPrefs.session))$('chartSession').value=chartPrefs.session;
if(['price','levels','change'].includes(chartPrefs.scale))$('priceScale').value=chartPrefs.scale;
const chartToggles=['zeroSymmetric','rsiEnabled','macdEnabled','markers','orpEnabled','orpMacd','walls','orpTargets'];
for(const id of chartToggles)if(typeof chartPrefs[id]==='boolean')$(id).checked=chartPrefs[id];
cls('period',period);
function saveChartPrefs(){
  chartPrefs={period,session:pinned?chartPrefs.session||'all':$('chartSession').value,scale:$('priceScale').value};
  for(const id of chartToggles)chartPrefs[id]=$(id).checked;
  localStorage.setItem('chartPrefs',JSON.stringify(chartPrefs));
}
function clearReview(){
  hover=-1;
  if(pinned)$('chartSession').value=chartPrefs.session||'all';
  pinned=null;
  if(active)active.reviewDate=null;
}
function invalidate(){if(!paint)paint=requestAnimationFrame(()=>{paint=0;render();});}
function row(label,value,cl=''){return '<div class="row"><span>'+label+'</span><strong class="'+cl+'">'+value+'</strong></div>';}
function kpi(title,value,c='',detail=''){return '<div class="kpi" title="'+esc(detail)+'"><span>'+title+'</span><b class="'+c+'">'+value+'</b>'+(detail?'<small>'+detail+'</small>':'')+'</div>';}
function start(retrying=false) {
  const previous=active;
  stopProbe();resetViewport();
  if(!retrying)backoff=0;reset();clearReview();$('tooltip').hidden=true;
  const s=empty(ticker==='SPX'?'.SPX.US':ticker+'.US',mode,period);s.chartSession=$('chartSession').value;active=s;
  s.ibkr=mode==='live' && localStorage.getItem('lastFeed')==='ibkr';
  if(retrying && previous?.symbol===s.symbol && previous.mode===mode && previous.ibkr===s.ibkr){
    s.orpLast=previous.orpLast;
  }
  if(mode==='demo'){sample(s,preferred,prefs.scope,prefs.watch);playSample(s);}
  else{
    startIbkr(s);
    if(!s.ibkr)live(s,preferred,prefs.scope,prefs.watch).catch(e=>{
      if(s!==active||s.closed)return;
      s.phase='连接失败';issue(s,'长桥',e);
      if(s.ibOnline)startOptionFeed(s);else retryConnection(s);
    });
  }
  invalidate();
}
function updateTable(table,html){
  if(table.lastMarkup===html)return;
  const key=table.contains(document.activeElement)?document.activeElement.dataset.key:null;
  table.innerHTML=html;table.lastMarkup=html;
  if(key)table.querySelector('[data-key="'+CSS.escape(key)+'"]')?.focus({preventScroll:true});
}
function easternStamp(time){
  return Number.isFinite(time)?Market.day(time)+' '+Market.et(time):'—';
}
function optionClassLabel(s){
  if(s.symbol!=='.SPX.US')return '';
  const day=Market.day(s.mode==='demo'?Market.stamp(s.q.timestamp):Date.now());
  return 'SPXW · '+(s.expiry===day?'0DTE':'PM')+(s.rows.length?'':' · 待确认');
}
function showOptionFreshness(){
  const s=active,el=$('optionFresh');
  el.hidden=!s || s.mode!=='live';
  if(el.hidden){$('optionClock').classList.remove('aged');return;}
  const time=s.latestOptionTime,now=Date.now();
  const seconds=Number.isFinite(time)?Math.floor((now-time)/1000):null;
  let age='等待带时间戳的行情';
  if(seconds!=null){
    if(seconds < -5)age='行情时间快于本机 '+Math.abs(seconds)+' 秒';
    else if(Market.day(time)!==Market.day(now))age='历史行情';
    else if(seconds<60)age='距今 '+Math.max(0,seconds)+' 秒';
    else age='距今 '+Math.floor(seconds/60)+' 分钟';
  }
  const wanted=s.rows.length;
  const ibCount=s.rows.filter(r=>r.providers && Object.values(r.providers).includes('IBKR')).length;
  const lbCount=s.rows.filter(r=>r.providers && Object.values(r.providers).includes('长桥')).length;
  const coverage='期权 '+feedName(s)+' · IBKR '+ibCount+'/'+wanted+' · 长桥 '+lbCount+'/'+wanted+
    ' · 近价逐笔范围 '+s.asked+' 份'+(s.ibStatus?' · IBKR '+s.ibStatus:'');
  const state=s.closed?'连接中断 · 显示留存数据':coverage+(s.lbClosed?' · 长桥已断开':'');
  const message=(s.symbol==='.SPX.US'?optionClassLabel(s)+' · '+s.expiry+' ET　｜　':'')+state+'　｜　窗口最新期权价 '+easternStamp(time)+' ET · '+age+'　｜　最近收到期权推送 '+easternStamp(s.lastOptionPacket)+' ET';
  if(el.textContent!==message)el.textContent=message;
  el.classList.toggle('aged',s.closed || (s.lbClosed && !s.ibOnline) || seconds==null || seconds>=60 || seconds < -5);
  $('optionClock').classList.toggle('aged',el.classList.contains('aged'));
}
function optionBook(s,symbol){
  return s.books.get(symbol)?.at(-1);
}
function showDetail(s){
  const el=$('detailDepth');
  if(!el || !$('dialog').open || el.dataset.symbol==null)return;
  const r=s.lookup.get(el.dataset.symbol);
  if(!r || s!==active)return;
  const book=optionBook(s,r.symbol);
  const levels=s.depth.get(r.symbol);
  const backupLevels=r.providers?.book==='IBKR'?s.optionBackup?.depth.get(r.symbol):null;
  const extraDepth=backupLevels && (backupLevels.asks.size>1 || backupLevels.bids.size>1);
  const status=s.mode==='demo'?'模拟盘口':r.providers?.book==='IBKR'?'IBKR 买一 / 卖一':s.closed||s.lbClosed?'连接中断，显示留存盘口':s.depthSymbols.has(r.symbol)?'盘口已订阅':el.dataset.note||'查询盘口快照…';
  const sources=s.mode==='demo'?'':row('价格 / 成交量 / OI 来源',['last','vol','oi'].map(k=>optionProvider(s,r,k)).join(' / '))+
    row('IV / Delta / Gamma 来源',['iv','delta','gamma'].map(k=>optionProvider(s,r,k)).join(' / '))+
    row('盘口来源',optionProvider(s,r,'book'));
  const html=row('到期日 / 行权价',esc(s.expiry)+' · '+fmt(r.k)+' '+(r.side==='C'?'Call':'Put'))+
    row('最新行情价 / 行情时间 ET',fmt(r.last)+' · '+easternStamp(r.t))+
    row('IV / Delta / Gamma',pct(r.iv)+' / '+fmt(r.delta,3)+' / '+fmt(r.gamma,4))+
    row('成交量 / 前结算 OI',fmt(r.vol,0)+(r.volumeDay?' ('+esc(r.volumeDay)+')':'')+' / '+fmt(r.oi,0))+
    row('Mid / 合约乘数',midText(book)+' / '+fmt(r.mult,0))+
    sources+fiveLevels(levels?.bids,levels?.asks,book?.t,status,r.providers?.book==='IBKR'?1:5)+
    (extraDepth?fiveLevels(backupLevels.bids,backupLevels.asks,s.optionBackup.books.get(r.symbol)?.at(-1)?.t,'长桥独立深度快照'):'');
  if(el.lastMarkup!==html){el.innerHTML=html;el.lastMarkup=html;}
}
function render(){
  const s=active;if(!s)return;updateSeries(s);showOptionFreshness();showDetail(s);
  const spot=Market.num(s.q.last_done),prev=Market.num(s.q.prev_close),change=spot!=null&&prev>0?(spot-prev)/prev:null;
  const wallScope=$('wallScope');
  const walls=currentWalls(s,Number(wallScope.value),prefs.scope);
  const stats=Market.stats(s.rows,spot,s.mode==='live'?Market.day(Date.now()):null),t=Market.stamp(s.q.timestamp),cta=Market.position(s.daily,spot,t);
  const provider=s.ibkr?'IBKR':'长桥';
  $('spxIndexTime').hidden=s.mode!=='live'||s.symbol!=='.SPX.US';
  if(!$('spxIndexTime').hidden)$('spxIndexTime').textContent=provider+' SPX 指数 '+fmt(spot)+' 点 · '+easternStamp(t)+' ET';
  $('name').textContent=ticker;$('mode').textContent=s.mode==='demo'?'模拟回放 · 15×':provider+' · '+s.phase;
  $('quoted').innerHTML='<strong>'+fmt(spot)+'</strong><span class="change '+signclass(change)+'">'+signed(change)+(s.symbol==='.SPX.US'?'　点　':'　USD　')+(sessionLabel[s.q.trade_session]||'')+'</span>';
  $('kpis').innerHTML=kpi((sessionLabel[s.q.trade_session]||'标的')+'成交量',compact(Market.num(s.q.volume)))+kpi('当日 P/C 量比',fmt(stats.vol))+kpi('净 GEX 估算 $/1%',compact(stats.net),signclass(stats.net),'有效 '+stats.valid+' / '+s.rows.length+' 合约')+kpi('CTA 模型净仓',signed(cta?.net),signclass(cta?.net));
  const connected=s.mode==='live' && ['已连接','推送中'].includes(s.phase);
  $('connect').textContent=s.mode==='demo'?'模拟 · 行情连接':provider+' · '+s.phase;
  $('connect').dataset.state=connected?'online':/失败|中断|无响应|未完成|无数据/.test(s.phase)?'error':'waiting';
  $('connect').title=(s.lastContact?'最近行情通信 '+Market.et(s.lastContact)+' ET　':'')+'点击管理连接';
  if($('connectionDetail'))$('connectionDetail').textContent=$('connect').textContent+'　'+(s.lastContact?Market.et(s.lastContact)+' ET':'');
  drawWatchlist();
  const sel=$('expiry'),key=s.dates.join(',');
  if(sel.dataset.key!==key){sel.dataset.key=key;sel.innerHTML=s.dates.map(d=>'<option>'+esc(d)+'</option>').join('');}
  sel.value=s.expiry;sel.disabled=!s.dates.length;
  $('coverage').textContent=(s.symbol==='.SPX.US'?optionClassLabel(s)+' · ':'')+'窗口报价 '+s.rows.filter(r=>r.last!=null).length+' / '+s.rows.length+' 合约 · '+(s.spxwDirect?'近价直查已返回 ':'到期日共 ')+s.total+' 合约';
  const strikes=s.rows.map(r=>r.k),tracked=s.rows.filter(r=>s.monitored.has(r.symbol)||Date.now()-r.ibTradeAt<60000).map(r=>r.k);
  const low=Math.min(...tracked),high=Math.max(...tracked);
  const nearEdge=tracked.length>0 && spot>0 && (spot<=low+(high-low)*.15 || spot>=high-(high-low)*.15);
  $('strikeRange').textContent=strikes.length?'快照 '+fmt(Math.min(...strikes))+'–'+fmt(Math.max(...strikes))+' · 逐笔 '+(tracked.length?fmt(low)+'–'+fmt(high):'未订阅')+(nearEdge?' · 现价接近或越过边缘':''):'等待行权价窗口';
  $('strikeRange').classList.toggle('amber',nearEdge);
  $('recenter').hidden=!strikes.length || s.mode!=='live';
  const cached=s.greekCached||0;
  const ibGreeks=s.rows.filter(r=>r.providers?.delta==='IBKR' && r.providers.gamma==='IBKR').length;
  const greekState=s.greekRefreshing?'更新中':s.mode==='live' && Date.now()<greekCooldownUntil?'长桥限流 · 退避中':s.greekTime||s.greekAttempt?'新取 '+s.greekFresh+' · 复用 '+cached+' / '+s.rows.length:'等待更新';
  $('greekStatus').textContent='Greeks '+(ibGreeks?'IBKR '+ibGreeks+' / '+s.rows.length+(ibGreeks<s.rows.length?' · 长桥 '+greekState:''):greekState)+(s.greekTime?' · 最近数据 '+Market.et(s.greekTime)+' ET':'');
  const requests=greekRequestCount(),lastRequest=greekRequests.at(-1);
  $('greekStatus').title='本终端近 60 秒 Greeks 请求 '+requests+' 次'+(lastRequest?' · 最近一批 '+lastRequest.count+' 份合约':'')+
    (s.greekAttempt?' · 最近请求 '+easternStamp(s.greekAttempt)+' ET':'');
  const errors=Object.entries(s.warnings).map(([k,v])=>k+' · '+v);
  $('deskSource').hidden=page==='chain';
  const spx=s.symbol==='.SPX.US';
  if(s.optionBackup)s.latestOptionTime=s.rows.reduce((t,r)=>Math.max(t,r.t||0),0)||null;
  $('quoteClock').textContent=(spx?'SPX ':'标的 ')+easternStamp(t)+' ET';
  $('optionClock').textContent=(spx?optionClassLabel(s):'期权')+' · '+feedName(s)+' '+easternStamp(s.latestOptionTime)+' ET';
  $('feedInfo').classList.toggle('warning',!!errors.length || nearEdge);
  $('feedInfo').textContent=(errors.length?Object.keys(s.warnings)[0]+' · '+errors.length+' 项提示':nearEdge?'现价接近窗口边缘':'行情详情')+' ⌃';
  $('feedInfo').title=errors.join(' · ')||'查看订阅范围、行情时间与连接状态';
  $('notice').hidden=!errors.length;$('notice').textContent=errors.join('　|　');
  $('status').textContent=(s.ibkr?'IBKR · '+s.phase:s.mode==='demo'?'模拟样本':'Longbridge OpenAPI')+
    (s.ibkr?'　·　标的分钟柱 ':'　·　标的成交 ')+easternStamp(t)+' ET　·　期权 '+feedName(s)+' · '+easternStamp(s.chainTime)+' ET';
  const eligible=s.events.filter(e=>(e.premium>=prefs.premium||e.size>=prefs.lots));
  const filter=$('side').value,events=eligible.filter(e=>!filter||e.side===filter).sort((a,b)=>b.t-a.t);viewEvents=events.slice(0,180);
  if(page==='chain'){renderChain(s,spot);return;}
  stats.call=walls.call;stats.put=walls.put;stats.flip=currentFlip(s,spot);
  const dateText=walls.dates.join('、');
  const caption=walls.status==='已统计'?'统计日期 '+dateText+' · 每期近价 '+walls.scope+' 档':
    walls.status+(walls.missing.length?' · 已取 '+walls.covered+' 份 OI · 待补 '+walls.missing.join('、'):'')+(dateText?' · 目标日期 '+dateText:'');
  if($('wallDates').textContent!==caption)$('wallDates').textContent=caption;
  $('wallDates').title='按前次结算 OI 统计 · 有效合约 '+walls.covered+'/'+walls.expected+(walls.detail?' · '+walls.detail:'');

  const tiles=[['Call Wall',stats.call?.k,'call','合计 OI '+fmt(walls.call?.oi,0)+' 张'],['Put Wall',stats.put?.k,'put','合计 OI '+fmt(walls.put?.oi,0)+' 张'],['Gamma Flip',stats.flip.price,'flip',(s.expiry||'—')+' · '+(stats.flip.reason||('估算 '+stats.flip.used+'/'+s.rows.length+' 合约'))]];
  $('keylevels').title='期权墙：'+caption+'；Gamma Flip 到期日：'+(s.expiry||'—');
  $('keylevels').innerHTML=tiles.map(([title,p,cl,detail])=>{
    const gap=p>0&&spot>0?(p>spot?'+':'')+fmt((p/spot-1)*100,2)+'%':'';
    return '<div class="'+cl+'" title="'+esc(detail)+'"><span>'+title+'</span><b>'+fmt(p)+'</b><small>'+gap+'</small><small class="level-detail">'+esc(detail)+'</small></div>';
  }).join('');
  const daily=s.period==='day',lineChart=s.period==='line';
  $('chartSession').hidden=daily;
  for(const id of ['rsiEnabled','macdEnabled'])$(id).closest('label').hidden=lineChart;
  $('orpEnabled').closest('label').hidden=daily;
  $('rangeCard').hidden=daily;
  $('orpSetup').hidden=daily||lineChart;
  $('zeroSymmetric').closest('label').hidden=lineChart || (!$('macdEnabled').checked && (daily || !$('orpMacd').checked || !$('orpEnabled').checked));
  syncProbe(s);
  drawChart(s,events,stats);
  const lastBar=chartBoxes.at(-1)?.b,volume=Market.volumeSample(s.bars);
  const reading=readingBar(s)??(readBarTime==null && viewStart==null && !pinned?s.bars.at(-1):null);
  probePanel(s,reading);
  renderOrpBoard(s,reading);
  renderRangeCard(s,reading);
  $('returnLive').hidden=!pinned && viewStart==null && readBarTime==null;
  $('chartMode').textContent=readBarTime!=null?'选柱解读':viewStart!=null?'历史预览':pinned?'定位成交 · '+Market.day(pinned.t)+' '+Market.et(pinned.t)+' ET':lastBar && !daily && s.chartSession!=='all' && lastBar.session!==s.q.trade_session?'最近一场'+sessionLabel[lastBar.session]:s.mode==='demo'?'跟随回放':s.ibkr?'IBKR · '+s.phase:'跟随最新';
  $('returnLive').textContent=s.mode==='demo'?'回到回放':'回到实时';
  if(daily)$('chartfoot').textContent=lastBar?'常规盘日 K · '+(s.mode==='demo'?'模拟回放':s.ibkr?'IBKR TRADES':'前复权')+' · 图中最新交易日 '+lastBar.sessionDate:'等待日线行情';
  else $('chartfoot').textContent=lastBar?sessionLabel[s.chartSession]+' · 图中最新 '+sessionLabel[lastBar.session]+' '+Market.day(lastBar.t)+' '+Market.et(lastBar.t).slice(0,5)+' ET'+(pinned||viewStart!=null?'':' · '+(sessionLabel[volume.session]||'同段')+'量比 '+(volume.ratio==null?'—':fmt(volume.ratio)+'×')+'（样本 '+volume.count+'/20）'):sessionLabel[s.chartSession]+' · 当前返回范围内无成交数据';
  if(!$('strikesPanel').hidden)ladder(s,spot);
  if(!$('riskPanel').hidden)analysis(s,stats,cta,eligible);
  if($('tapePanel').hidden)return;
  $('filterlabel').textContent='单笔权利金 ≥ $'+compact(prefs.premium)+' 或张数 ≥ '+fmt(prefs.lots,0)+'　·　点击成交定位 K 线';
  updateTable($('tape'),viewEvents.map((e,i)=>'<tr data-row="'+i+'"><td><button class="row-action" data-key="'+esc([e.symbol,e.t,e.size,e.px].join('/'))+'" title="'+esc(e.provider||'模拟')+' · 定位到此笔成交">'+Market.et(e.t)+'</button></td><td class="'+(e.type==='C'?'call':'put')+'">'+e.k+' '+(e.type==='C'?'CALL':'PUT')+'</td><td class="'+(e.side==='B'?'up':e.side==='S'?'down':'')+'">'+({B:'估买',S:'估卖','?':'未判定'}[e.side])+'</td><td>'+fmt(e.px)+'</td><td>'+fmt(e.size,0)+'</td><td>'+fmt(e.premium,0)+'</td></tr>').join('')||'<tr><td colspan="6" class="empty">'+(s.monitored.size||s.ibOnline && s.asked?'等待符合条件的逐笔成交':'当前无逐笔订阅')+'</td></tr>');
  $('tapef').textContent='本次订阅保留窗口　·　'+events.length+' 笔匹配　·　权利金合计 $'+compact(events.reduce((a,e)=>a+e.premium,0));
}
function ladder(s,spot) {
  const strikes=new Map();
  const volumeDay=s.mode==='live'?Market.day(Date.now()):null;
  for(const r of s.rows){
    const pair=strikes.get(r.k)||{};
    if(metric==='net'){
      const value=Market.gex(r,spot);
      if(value==null)pair[r.side]=null;
      else if(pair[r.side]!==null)pair[r.side]=(pair[r.side]||0)+value;
    }else if(metric==='iv')pair[r.side]=r.iv>0?r.iv:null;
    else if(metric==='vol' && volumeDay && r.volumeDay!==volumeDay)pair[r.side]=null;
    else pair[r.side]=metric==='gex'?Market.gex(r,spot):r[metric];
    strikes.set(r.k,pair);
  }
  const keys=[...strikes.keys()].sort((a,b)=>Math.abs(a-spot)-Math.abs(b-spot)),atm=keys[0];
  const full=metric==='net'||metric==='iv';
  const visible=(full?keys:keys.slice(0,11)).sort((a,b)=>b-a);
  const head=$('ladhead'),isIV=metric==='iv',isNet=metric==='net';
  head.innerHTML=isNet?'<b>负敞口</b><span>行权价</span><b>正敞口</b>':'<b class="put">Put</b><span>行权价</span><b class="call">Call</b>';
  $('ivChart').hidden=!isIV;
  $('ladder').classList.toggle('full',full);
  const net=k=>{
    const p=strikes.get(k),values=Object.values(p);
    return values.every(v=>v!=null)?values.reduce((sum,v)=>sum+v,0):null;
  };
  const max=Math.max(1,...visible.flatMap(k=>isNet?[Math.abs(net(k)||0)]:Object.values(strikes.get(k)).map(v=>Math.abs(v||0))));
  function cell(v){
    const width=v==null||isIV?0:Math.abs(v)/max*100;
    return '<div class="barcell"><i style="width:'+width+'%"></i><span>'+(isIV?pct(v):compact(v))+'</span></div>';
  }
  $('ladder').innerHTML=visible.map(k=>{
    const pair=strikes.get(k),value=isNet?net(k):null;
    const left=isNet?(value<0?cell(value):'<div></div>'):cell(pair.P);
    const right=isNet?(value==null||value>=0?cell(value):'<div></div>'):cell(pair.C);
    return '<div class="ladrow '+(k===atm?'atm':'')+'">'+left+'<b>'+fmt(k,k%1?2:0)+'</b>'+right+'</div>';
  }).join('')||'<div class="empty">等待行权价数据</div>';
  if(isIV)drawIVProfile($('ivChart'),visible.slice().reverse(),strikes,spot);
  const descriptions={oi:'前次结算持仓 · 最近 11 档',vol:'当日累计成交张数 · 最近 11 档',gex:'两侧 GEX · 美元 / 标的变动 1% · 最近 11 档',net:'净 GEX · 每档加总 Call 与 Put，美元 / 1% · 全窗口',iv:'IV 按行权价排列 · 缺失点留空 · 全窗口'};
  $('ladfoot').textContent=descriptions[metric]+' · 高亮为近现价档';
}
function analysis(s,st,cta,events){
  const a=$('analysis');if(panel==='book'){
    const b=s.stockBook;
    const bids=new Map((b?.bid||[]).map((v,i)=>[v.pos??i+1,v]));
    const asks=new Map((b?.ask||[]).map((v,i)=>[v.pos??i+1,v]));
    const html=fiveLevels(bids,asks,b?.t,s.mode==='demo'?'模拟盘口':s.closed?'连接中断，显示留存盘口':'标的盘口');
    if(a.innerHTML!==html)a.innerHTML=html;
    return;
  }
  if(panel==='cta'){
    let html=row('标的趋势模型净仓',signed(cta?.net),signclass(cta?.net));
    if(cta)html+=row('20 / 60 / 120 日均线',cta.levels.map(v=>fmt(v)).join(' / '))+row('20 日年化历史波动率',pct(cta.hv));
    if(!cta)html+='<p class="insight">等待足够的日线数据。</p>';
    a.innerHTML=html;return;
  }
  const top=events.length?events.reduce((a,b)=>a.premium>b.premium?a:b):null;
  a.innerHTML=row('Call / Put 持仓墙',fmt(st.call?.k)+' / '+fmt(st.put?.k))+row('Put / Call 持仓比',fmt(st.oi))+
    row('净 GEX 估算 · '+st.valid+'/'+s.rows.length+' 合约',compact(st.net),signclass(st.net))+
    row('最大单笔权利金',top?'$'+compact(top.premium)+' · '+top.k+top.type:'—')+
    '<p class="insight">'+(st.vol==null?'当日双边成交量尚不完整，或 Call 成交量为零。':st.vol>1?'当前范围内 Put 成交张数高于 Call。':st.vol<1?'当前范围内 Call 成交张数高于 Put。':'当前范围内 Put 与 Call 成交张数相同。')+
    (top?'　已识别大单 '+events.length+' 笔，方向未判定 '+events.filter(e=>e.side==='?').length+' 笔。':'')+'</p>';
}
function dialog(html){$('dialogContent').innerHTML=html;if(!$('dialog').open)$('dialog').showModal();}
function connectDialog(){
  const cfg=ibSettings();
  dialog(`<small>MARKET DATA</small><h2>行情连接</h2><p id="connectionDetail"></p>
    <div class="provider-line"><h3>长桥</h3><div class="actions"><button class="outline" id="login">长桥授权</button><button class="ctaBtn" id="goLive">连接长桥</button></div></div>
    <p>标的和 ORP 使用长桥。美股期权需有相应行情权限。</p>
    <form id="ibConnect">
    <div class="provider-line"><h3>IBKR</h3><small>127.0.0.1 · 只读</small></div>
    <p>登录本机 IB Gateway 或 TWS 并开启 Socket API。端口以客户端设置为准。</p>
    <div class="ib-ports"><select id="ibPreset" aria-label="IBKR 客户端与账户类型">
    <option value="4001">IB Gateway · 实盘</option><option value="4002">IB Gateway · 模拟</option>
    <option value="7496">TWS · 实盘</option><option value="7497">TWS · 模拟</option>
    <option value="">自定义端口</option></select>
    <label>端口 <input type="number" id="ibPort" required min="1" max="65535" value="${cfg.port}"></label>
    <label>客户 ID <input type="number" id="ibClient" required min="1" max="2147483647" value="${cfg.client}"></label></div>
    <p><b>期权自动选源</b>　无论主图选哪家，期权优先使用 IBKR。缺失字段自动从已授权的长桥补充。</p>
    <div class="actions"><button type="button" id="saveIb" class="outline">保存 IB 设置，主图用长桥</button>
    <button class="ctaBtn" id="goIbkr">连接 IBKR</button></div></form>`);
  const preset=$('ibPreset'),port=$('ibPort');
  const syncPreset=()=>{preset.value=Array.from(preset.options).some(o=>o.value===port.value)?port.value:'';};
  syncPreset();
  port.oninput=syncPreset;
  preset.onchange=()=>{if(preset.value)port.value=preset.value;else port.select();};
  function connectFeed(source){
    if(!host){$('connectionDetail').textContent='请从 WodiTradeView.exe 连接行情';return;}
    mode='live';localStorage.setItem('lastFeed',source);preferred='';$('dialog').close();start();
  }
  function useIbSettings(source){
    if(!$('ibConnect').reportValidity())return;
    localStorage.setItem('ibPort',$('ibPort').valueAsNumber);
    localStorage.setItem('ibClient',$('ibClient').valueAsNumber);
    connectFeed(source);
  }
  $('ibConnect').onsubmit=e=>{e.preventDefault();useIbSettings('ibkr');};
  $('saveIb').onclick=()=>useIbSettings('live');
  $('connectionDetail').textContent=$('connect').textContent;
  $('goLive').onclick=()=>connectFeed('live');
  $('login').onclick=()=>{if(!host){$('dialogContent').insertAdjacentHTML('beforeend','<p>请打开桌面程序完成登录。</p>');return;}
    mode='live';if(!active.ibkr)localStorage.setItem('lastFeed','live');preferred='';reset();clearReview();active=empty(ticker==='SPX'?'.SPX.US':ticker+'.US',mode,period);active.phase='等待授权';invalidate();$('dialog').close();host.postMessage({action:'login'});};
}
function drawWatchlist(){
  const key=watchlist.join('/')+':'+ticker,el=$('watchlist');if(el.dataset.key===key)return;
  el.dataset.key=key;el.innerHTML=watchlist.map(v=>'<span class="symbol-chip"><button data-ticker="'+v+'" class="'+(v===ticker?'sel':'')+'">'+v+'</button><button data-remove="'+v+'" aria-label="移除 '+v+'" title="移除 '+v+'">×</button></span>').join('')||'<span>暂无自选</span>';
}
function changeTicker(value,add=false,reconnect=false){
  const v=normalizeTicker(value);
  if(!tickerPattern.test(v)){dialog('<h2>请输入有效美股代码</h2><p>例如 QQQ、SPY、NVDA 或 AAPL.US。</p>');return;}
  if(add && !watchlist.includes(v)){watchlist.push(v);localStorage.setItem('watchlist',JSON.stringify(watchlist));}
  $('ticker').value=v;localStorage.setItem('activeTicker',v);
  if(v!==ticker || reconnect || (v==='SPX' && (!active.rows.length || preferred))){ticker=v;preferred='';start();}else invalidate();
}
$('search').onsubmit=e=>{e.preventDefault();changeTicker($('ticker').value,true);};
$('addTicker').onclick=()=>{
  dialog('<h2>添加自选标的</h2><form id="addForm"><label class="dialogrow">美股代码<input id="newSymbol" placeholder="例如 AMD" maxlength="20" required autofocus></label><div class="actions"><button class="ctaBtn">加入并查看</button></div></form>');
  $('newSymbol').focus();$('addForm').onsubmit=e=>{e.preventDefault();const v=$('newSymbol').value;$('dialog').close();changeTicker(v,true);};
};
$('watchlist').onclick=e=>{
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.ticker){changeTicker(b.dataset.ticker);return;}
  const v=b.dataset.remove,i=watchlist.indexOf(v);if(i<0)return;
  watchlist.splice(i,1);localStorage.setItem('watchlist',JSON.stringify(watchlist));
  if(v===ticker && watchlist.length)changeTicker(watchlist[Math.min(i,watchlist.length-1)]);else invalidate();
};
$('ticker').value=ticker;
document.querySelectorAll('.nav').forEach(b=>b.onclick=()=>{page=b.dataset.page;document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('active',n===b));$('monitor').hidden=page!=='monitor';$('chain').hidden=page!=='chain';invalidate();});
$('expiry').onchange=()=>{preferred=$('expiry').value;start();};
$('connect').onclick=connectDialog;
function buttons(id,fn){$(id).onclick=e=>{const b=e.target.closest('button');if(!b)return;cls(id,b.dataset.v);fn(b.dataset.v);invalidate();};}
function setChartView(){
  resetViewport();
  active.period=period;active.chartSession=$('chartSession').value;active.seriesDirty=true;
  hover=-1;$('tooltip').hidden=true;invalidate();
}
buttons('period',v=>{if(v==='day')clearReview();period=v;setChartView();saveChartPrefs();});
$('chartSession').onchange=()=>{const selected=$('chartSession').value;clearReview();$('chartSession').value=selected;setChartView();saveChartPrefs();};
buttons('metric',v=>metric=v);buttons('analysisTabs',v=>panel=v);buttons('chainSide',v=>chainSide=v);
$('side').onchange=()=>{clearReview();setChartView();};
for(const id of [...chartToggles,'priceScale'])$(id).onchange=()=>{if(id==='priceScale')priceView=null;saveChartPrefs();invalidate();};
$('returnLive').onclick=()=>{clearReview();setChartView();(period==='day'?$('period').querySelector('.sel'):$('chartSession')).focus({preventScroll:true});};
$('tape').onclick=e=>{
  const el=e.target.closest('[data-row]');if(!el)return;
  const event=viewEvents[+el.dataset.row],bar=active.minutes.get(Math.floor(event.t/minute)*minute);
  if(!bar){
    const times=[...active.minutes.keys()];
    const range=times.length?[Math.min(...times),Math.max(...times)].map(t=>Market.day(t)+' '+Market.et(t).slice(0,5)).join(' 至 ')+' ET':'暂无分钟历史';
    dialog('<h2>此分钟缺少标的行情</h2><p>成交时间 '+Market.day(event.t)+' '+Market.et(event.t)+' ET</p><p>已加载范围 '+range+'</p>');return;
  }
  if(period==='day'){period='5m';cls('period',period);}
  if(!pinned)chartPrefs.session=$('chartSession').value;
  pinned=event;active.reviewDate=sessionDate(bar.t,bar.session);
  $('chartSession').value=bar.session;$('markers').checked=true;setChartView();
  if(narrowDesk.matches)setDeskFocus(true);
  $('returnLive').hidden=false;$('returnLive').focus({preventScroll:true});
};
$('recenter').onclick=()=>{
  const source=active;
  dialog('<h2>按现价重新居中</h2><p>将为 '+esc(source.symbol)+' 的 '+esc(source.expiry)+' 到期合约重建订阅，清空本次大单记录。</p><div class="actions"><button id="cancelCenter" class="outline">取消</button><button id="confirmCenter" class="ctaBtn">重建订阅</button></div>');
  $('cancelCenter').focus();$('cancelCenter').onclick=()=>$('dialog').close();
  $('confirmCenter').onclick=()=>{$('dialog').close();if(active===source){preferred=source.expiry;start();}};
};
$('settings').onclick=()=>{
  const opt=(v,now)=>'<option '+(v===now?'selected':'')+'>'+v+'</option>';
  dialog('<h2>监控设置</h2><form id="prefs"><label class="dialogrow">单笔权利金门槛（USD）<input type="number" min="10000" max="1000000000" required id="premium" value="'+prefs.premium+'"></label><label class="dialogrow">或单笔合约张数<input type="number" min="50" max="1000000" required id="lots" value="'+prefs.lots+'"></label><label class="dialogrow">快照覆盖的近价行权价数<select id="scope">'+[21,41,81].map(v=>opt(v,prefs.scope)).join('')+'</select></label><label class="dialogrow">逐笔订阅的近价行权价数<select id="watch">'+[3,9,15].map(v=>opt(v,prefs.watch)).join('')+'</select></label><p>每档含可用 Call / Put。改变覆盖范围会建立新订阅，并清空本次大单记录。</p><button class="ctaBtn">应用设置</button></form><div class="dialogrow"><span>离线工具</span><button type="button" class="outline" id="goDemo">模拟回放</button></div>');
  $('goDemo').onclick=()=>{mode='demo';localStorage.setItem('lastFeed','demo');preferred='';$('dialog').close();start();};
  $('prefs').onsubmit=e=>{e.preventDefault();const old=prefs;prefs=Object.fromEntries(['premium','lots','scope','watch'].map(k=>[k,Number($(k).value)]));localStorage.setItem('monitorPrefs',JSON.stringify(prefs));$('dialog').close();if(old.scope!==prefs.scope||old.watch!==prefs.watch){preferred=active.expiry;start();}else if(pinned && pinned.premium<prefs.premium && pinned.size<prefs.lots){clearReview();setChartView();}else invalidate();};
};
$('method').onclick=()=>dialog('<h2>计算口径</h2><p><b>大单方向</b>　使用本机在成交时间之前 2.5 秒内收到的最近有效买一卖一。成交价达到卖一记为估买，达到或低于买一记为估卖。其余标为未判定。多腿、开平仓与交易者身份无法由单笔确认。</p><p><b>净 GEX</b>　每份合约按 Gamma × 前结算 OI × 合约乘数 × 标的价² × 1% 计算，假设 Call 为正、Put 为负。仅汇总本到期日覆盖范围内有有效 Gamma 的合约。OI 墙按图上列出的到期日和每期近价窗口统计，同一行权价的 Call 和 Put 持仓各自加总后取最大值。</p><p><b>Gamma Flip</b>　按所选到期日及合约窗口固定 IV、OI，Black–Scholes 模型取零利率和零股息，在现价 ±15% 寻找净 GEX 变号点。存在多个时取最近一个。按到期日美东 16:00 估算剩余时间，提前收盘及特殊结算可能产生偏差。</p><p><b>CTA 模型</b>　将现价与此前已完成交易日的 20 / 60 / 120 日均价比较，三项方向等权。模型净仓 = 平均方向 × min(1, 15% / 20 日年化波动率)。正负号表示多空，100% 表示模型仓位上限。</p><p><b>图表</b>　同根 K 线默认标记权利金最大的匹配成交。圆点依附标的 K 线高低点，表中成交价为期权价格。</p>');
$('matrix').onclick=async e=>{
  const tr=e.target.closest('[data-id]');if(!tr)return;const s=active,r=s.lookup.get(tr.dataset.id);if(!r)return;
  dialog('<h2>'+esc(r.symbol)+'</h2><div id="detailDepth"></div>');
  const dest=$('detailDepth');
  dest.dataset.symbol=r.symbol;showDetail(s);
  if(s.mode==='demo')return;
  if(s.closed || s.lbClosed || (s.depthSymbols.has(r.symbol) && s.optionBackup?.depth.has(r.symbol)))return;
  const previous=s.optionBackup?.books.get(r.symbol)?.at(-1);
  try{
    await ensureLongbridge(s);
    if(!dest.isConnected || s!==active || s.closed)return;
    const snap=await rpc('quote.depth',{symbol:r.symbol});
    if(!dest.isConnected || s!==active || s.closed)return;
    if(previous===s.optionBackup?.books.get(r.symbol)?.at(-1))orderBook(s,r.symbol,snap,true);
    dest.dataset.note='查询时的盘口快照';showDetail(s);invalidate();
  }catch(err){if(dest.isConnected && s===active){dest.dataset.note='盘口快照查询失败';showDetail(s);}}

};
$('wallScope').onchange=()=>{invalidate();};
const narrowDesk=matchMedia('(max-width: 819px)');
function setDeskFocus(focused){
  document.body.classList.toggle('focused-desk',focused);
  $('focusDesk').setAttribute('aria-pressed',String(focused));
  $('focusDesk').textContent=focused?'展开侧栏':'专注看盘';
}
function showDeskPanel(name){
  setDeskFocus(false);
  for(const button of $('sideRail').querySelectorAll('[data-desk]')){
    const selected=button.dataset.desk===name;
    button.setAttribute('aria-pressed',String(selected));
    $(button.getAttribute('aria-controls')).hidden=!selected;
  }
  invalidate();
}
$('sideRail').querySelector('.rail-tabs').onclick=e=>{
  const button=e.target.closest('[data-desk]');
  if(button)showDeskPanel(button.dataset.desk);
};
$('focusDesk').onclick=()=>setDeskFocus(!document.body.classList.contains('focused-desk'));
$('closeRail').onclick=()=>{setDeskFocus(true);$('focusDesk').focus();};
narrowDesk.onchange=()=>setDeskFocus(narrowDesk.matches);
setDeskFocus(narrowDesk.matches);
new ResizeObserver(invalidate).observe(canvas);
bindChain();
bindOrpBoard();
setInterval(showOptionFreshness,1000);
start();
