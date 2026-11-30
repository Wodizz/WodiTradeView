'use strict';
const $=id=>document.getElementById(id);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmt=(v,d=2)=>v==null||!Number.isFinite(+v)?'—':Number(v).toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const compact=v=>v==null||!Number.isFinite(+v)?'—':new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2}).format(v);
const pct=v=>v==null?'—':fmt(v*100,1)+'%';
const signed=v=>v==null?'—':(v>0?'+':'')+pct(v);
const signclass=v=>v==null?'':v>=0?'positive':'negative';
const cls=(id,v)=>$(id).querySelectorAll('button').forEach(b=>b.classList.toggle('sel',b.dataset.v===v));
const saved=(()=>{try{return JSON.parse(localStorage.getItem('monitorPrefs'))||{};}catch{return {};}})();
let prefs={premium:100000,lots:500,scope:41,watch:9,...saved};
const tickerPattern=/^[A-Z][A-Z0-9.-]{0,14}$/;
function readWatchlist(){
  try{const a=JSON.parse(localStorage.getItem('watchlist'));if(Array.isArray(a))return [...new Set(a.filter(x=>typeof x==='string' && tickerPattern.test(x)))];}catch{}
  return ['QQQ','SPY','NVDA'];
}
let watchlist=readWatchlist();
const restoredTicker=localStorage.getItem('activeTicker');
let ticker=tickerPattern.test(restoredTicker||'')?restoredTicker:watchlist[0]||'QQQ',mode=localStorage.getItem('lastFeed')==='live'?'live':'demo',period='5m',metric='oi',panel='signal',chainSide='',page='monitor',paint=0,viewEvents=[],preferred='';
let cot=null,cotBusy=false,cotError='',cotChecked=0;
function invalidate(){if(!paint)paint=requestAnimationFrame(()=>{paint=0;render();});}
function row(label,value,cl=''){return '<div class="row"><span>'+label+'</span><strong class="'+cl+'">'+value+'</strong></div>';}
function kpi(title,value,c=''){return '<div class="kpi"><span>'+title+'</span><b class="'+c+'">'+value+'</b></div>';}
function start(retrying=false) {
  if(!retrying)backoff=0;reset();hover=-1;pinned=null;$('tooltip').hidden=true;
  const s=empty(ticker+'.US',mode,period);s.chartSession=$('chartSession').value;active=s;
  if(mode==='demo'){sample(s,preferred,prefs.scope,prefs.watch);playSample(s);}
  else {live(s,preferred,prefs.scope,prefs.watch).catch(e=>{if(s!==active||s.closed)return;s.phase='连接失败';issue(s,'长桥',e);});loadCot();}
  invalidate();
}
async function loadCot(){
  if(cotBusy || Date.now()-cotChecked<3600000)return;
  cotBusy=true;cotChecked=Date.now();cotError='';
  const url=new URL('https://publicreporting.cftc.gov/resource/gpe5-46if.json');
  url.search=new URLSearchParams({cftc_contract_market_code:'209742','$limit':'2','$order':'report_date_as_yyyy_mm_dd DESC',
    '$select':'market_and_exchange_names,report_date_as_yyyy_mm_dd,lev_money_positions_long,lev_money_positions_short,open_interest_all'});
  try{
    const res=await fetch(url,{signal:AbortSignal.timeout(12000)});if(!res.ok)throw Error('HTTP '+res.status);
    const raw=await res.json();if(!(raw[0]?.open_interest_all>0))throw Error('无可用报告');
    cot=raw;localStorage.setItem('nasdaqCot',JSON.stringify(raw));
  }catch(e){cotError='CFTC 更新失败';try{cot=JSON.parse(localStorage.getItem('nasdaqCot'));}catch{}}
  finally{cotBusy=false;invalidate();}
}
function render(){
  const s=active;if(!s)return;updateSeries(s);window.AiPanel?.sync();
  const spot=Market.num(s.q.last_done),prev=Market.num(s.q.prev_close),change=spot!=null&&prev>0?(spot-prev)/prev:null;
  const stats=Market.stats(s.rows,spot),t=Market.stamp(s.q.timestamp),cta=Market.position(s.daily,spot,t);
  $('name').textContent=ticker;$('mode').textContent=s.mode==='demo'?'模拟回放 · 15×':'长桥 · '+s.phase;
  $('quoted').innerHTML='<strong>'+fmt(spot)+'</strong><span class="change '+signclass(change)+'">'+signed(change)+'　USD　'+(sessionLabel[s.q.trade_session]||'')+'</span>';
  $('kpis').innerHTML=kpi((sessionLabel[s.q.trade_session]||'标的')+'成交量',compact(Market.num(s.q.volume)))+kpi('Put / Call 量比',fmt(stats.vol))+kpi('净 GEX 估算 $/1%',compact(stats.net),signclass(stats.net))+kpi('CTA 模型净仓',signed(cta?.net),signclass(cta?.net));
  const connected=s.mode==='live' && s.phase==='已连接';
  $('connect').textContent=s.mode==='demo'?'模拟 · 连接长桥':'长桥 · '+s.phase;
  $('connect').dataset.state=connected?'online':/失败|中断|无响应|未完成/.test(s.phase)?'error':'waiting';
  $('connect').title=(s.lastContact?'最近行情通信 '+Market.et(s.lastContact)+' ET　':'')+'点击管理连接';
  if($('connectionDetail'))$('connectionDetail').textContent=$('connect').textContent+'　'+(s.lastContact?Market.et(s.lastContact)+' ET':'');
  drawWatchlist();
  const sel=$('expiry'),key=s.dates.join(',');
  if(sel.dataset.key!==key){sel.dataset.key=key;sel.innerHTML=s.dates.map(d=>'<option>'+esc(d)+'</option>').join('');}
  sel.value=s.expiry;sel.disabled=!s.dates.length;
  $('coverage').textContent='快照 '+s.rows.filter(r=>r.last!=null).length+'/'+s.total+' 合约　·　逐笔 '+s.monitored.size+' 合约';
  const errors=Object.entries(s.warnings).map(([k,v])=>k+' · '+v);
  $('notice').hidden=!errors.length;$('notice').textContent=errors.join('　|　');
  $('status').textContent=(s.mode==='demo'?'模拟样本':'Longbridge OpenAPI')+'　·　标的成交 '+(Number.isFinite(t)?Market.day(t)+' '+Market.et(t):'—')+' ET　·　期权快照 '+Market.et(s.chainTime)+' ET';
  const eligible=s.events.filter(e=>(e.premium>=prefs.premium||e.size>=prefs.lots));
  const filter=$('side').value,events=eligible.filter(e=>!filter||e.side===filter).sort((a,b)=>b.t-a.t);viewEvents=events.slice(0,180);
  if(page==='chain'){
    const list=s.rows.filter(r=>!chainSide||r.side===chainSide).sort((a,b)=>a.k-b.k||a.side.localeCompare(b.side));
    $('matrix').innerHTML=list.map(r=>'<tr data-id="'+esc(r.symbol)+'"><td>'+esc(r.symbol)+'</td><td>'+fmt(r.k)+'</td><td class="'+(r.side==='C'?'call':'put')+'">'+r.side+'</td><td>'+fmt(r.last)+'</td><td>'+fmt(r.vol,0)+'</td><td>'+fmt(r.oi,0)+'</td><td>'+pct(r.iv)+'</td><td>'+fmt(r.delta,3)+'</td><td>'+fmt(r.gamma,4)+'</td><td>'+Market.et(r.t)+'</td></tr>').join('')||'<tr><td colspan="10" class="empty">等待期权行情</td></tr>';return;
  }
  stats.flip=currentFlip(s,spot);
  const tiles=[['Call Wall',stats.call?.k,'call','最高 Call OI'],['Put Wall',stats.put?.k,'put','最高 Put OI'],['Gamma Flip',stats.flip.price,'flip',stats.flip.reason||('估算 · '+stats.flip.used+'/'+s.rows.length+' 合约')]];
  $('keylevels').title=(s.expiry||'未选到期日')+' · 当前窗口 '+s.rows.length+' 份合约 · 价格取最新期权快照';
  $('keylevels').innerHTML=tiles.map(([title,p,cl,detail])=>'<div class="'+cl+'"><span>'+title+'</span><b>'+fmt(p)+'</b><small>'+(p>0&&spot>0?signed(p/spot-1)+' · ':'')+detail+'</small></div>').join('');
  drawChart(s,stats,events);
  const lastBar=s.bars.at(-1);
  $('chartfoot').textContent=lastBar?sessionLabel[s.chartSession]+' · 图中最新 '+sessionLabel[lastBar.session]+' '+Market.day(lastBar.t)+' '+Market.et(lastBar.t).slice(0,5)+' ET　·　最近完成量比 '+fmt(Market.volumeRatio(s.bars))+'×':sessionLabel[s.chartSession]+' · 当前返回范围内无成交数据';
  ladder(s,spot);$('filterlabel').textContent='单笔权利金 ≥ $'+compact(prefs.premium)+' 或张数 ≥ '+fmt(prefs.lots,0)+'　·　点击成交定位 K 线';
  $('tape').innerHTML=viewEvents.map((e,i)=>'<tr data-row="'+i+'"><td>'+Market.et(e.t)+'</td><td class="'+(e.type==='C'?'call':'put')+'">'+e.k+' '+(e.type==='C'?'CALL':'PUT')+'</td><td class="'+(e.side==='B'?'up':e.side==='S'?'down':'')+'">'+({B:'估买',S:'估卖','?':'未判定'}[e.side])+'</td><td>'+fmt(e.px)+'</td><td>'+fmt(e.size,0)+'</td><td>'+fmt(e.premium,0)+'</td></tr>').join('')||'<tr><td colspan="6" class="empty">'+(s.monitored.size?'等待符合条件的逐笔成交':'当前无逐笔订阅')+'</td></tr>';
  $('tapef').textContent='本次订阅保留窗口　·　'+events.length+' 笔匹配　·　权利金合计 $'+compact(events.reduce((a,e)=>a+e.premium,0));
  analysis(s,stats,cta,eligible);
}
function ladder(s,spot) {
  const strikes=new Map();
  for(const r of s.rows){const pair=strikes.get(r.k)||{};pair[r.side]=metric==='gex'?Market.gex(r,spot):r[metric];strikes.set(r.k,pair);}
  const keys=[...strikes.keys()].sort((a,b)=>Math.abs(a-spot)-Math.abs(b-spot)),atm=keys[0];
  const visible=keys.slice(0,11).sort((a,b)=>b-a),max=Math.max(1,...visible.flatMap(k=>Object.values(strikes.get(k)).map(v=>Math.abs(v||0))));
  const cell=v=>'<div class="barcell"><i style="width:'+Math.min(100,Math.abs(v||0)/max*100)+'%"></i><span>'+compact(v)+'</span></div>';
  $('ladder').innerHTML=visible.map(k=>{const a=strikes.get(k);return '<div class="ladrow '+(k===atm?'atm':'')+'">'+cell(a.P)+'<b>'+fmt(k,k%1?1:0)+'</b>'+cell(a.C)+'</div>';}).join('')||'<div class="empty">等待行权价数据</div>';
  $('ladfoot').textContent=(metric==='oi'?'OI 为前次结算持仓':metric==='vol'?'VOL 为当日合约累计成交张数':'GEX 为每变动 1% 的美元敏感度估算')+'　·　高亮为平值附近';
}
function analysis(s,st,cta,events){
  const a=$('analysis');if(panel==='book'){
    const b=s.stockBook;
    const side=(name,list,cl)=>'<div>'+row(name,'数量')+(list||[]).slice(0,5).map(x=>row(fmt(x.p),fmt(x.v,0),cl)).join('')+'</div>';
    a.innerHTML=b?'<div class="book">'+side('标的买盘 $',b.bid,'up')+side('标的卖盘 $',b.ask,'down')+'</div><p class="insight">盘口接收 '+Market.et(b.t)+' ET · 显示权限内前五档</p>':'<div class="empty">尚无可用盘口</div>';return;
  }
  if(panel==='cta'){
    let html=row('标的趋势模型净仓',signed(cta?.net),signclass(cta?.net));
    if(cta)html+=row('20 / 60 / 120 日均线',cta.levels.map(v=>fmt(v)).join(' / '))+row('20 日年化历史波动率',pct(cta.hv));
    if(s.mode==='demo')html+='<p class="insight">模拟价格用于演示模型。连接后显示最新可得的 CFTC 纳指期货周报。</p>';
    else if(cot?.length){
      const r=cot[0],l=+r.lev_money_positions_long,short=+r.lev_money_positions_short,oi=+r.open_interest_all;
      html+=row('纳指期货 · 杠杆资金空头 / OI',pct(short/oi))+row('多 / 空（张）',fmt(l,0)+' / '+fmt(short,0))+
        '<p class="insight">CFTC '+esc(r.report_date_as_yyyy_mm_dd.slice(0,10))+' 持仓 · NASDAQ MINI · 周度净仓 '+fmt(l-short,0)+' 张。'+esc(cotError)+'</p>';
    } else html+='<p class="insight">'+(cotBusy?'读取 CFTC 周报…':'CFTC 周报暂不可用。'+esc(cotError))+'</p>';
    a.innerHTML=html;return;
  }
  const top=events.length?events.reduce((a,b)=>a.premium>b.premium?a:b):null;
  a.innerHTML=row('Call / Put 持仓墙',fmt(st.call?.k)+' / '+fmt(st.put?.k))+row('Put / Call 持仓比',fmt(st.oi))+
    row('净 GEX 估算 · '+st.valid+'/'+s.rows.length+' 合约',compact(st.net),signclass(st.net))+
    row('最大单笔权利金',top?'$'+compact(top.premium)+' · '+top.k+top.type:'—')+
    '<p class="insight">'+(st.vol==null?'等待双边期权成交量。':st.vol>1?'当前范围内 Put 成交张数高于 Call。':st.vol<1?'当前范围内 Call 成交张数高于 Put。':'当前范围内 Put 与 Call 成交张数相同。')+
    (top?'　已识别大单 '+events.length+' 笔，方向未判定 '+events.filter(e=>e.side==='?').length+' 笔。':'')+'</p>';
}
function dialog(html){$('dialogContent').innerHTML=html;if(!$('dialog').open)$('dialog').showModal();}
function connectDialog(){
  dialog('<small>MARKET DATA</small><h2>长桥行情连接</h2><p id="connectionDetail"></p><p>使用长桥官方登录窗口在本机完成 OAuth 授权。已有授权可直接连接。美股期权需要开通 OPRA 美股期权行情（OpenAPI）。</p><div class="actions"><button class="ctaBtn" id="goLive">连接行情</button><button class="outline" id="login">长桥授权登录</button><button class="outline" id="goDemo">模拟模式</button></div>');
  $('connectionDetail').textContent=$('connect').textContent;
  $('goLive').onclick=()=>{mode='live';localStorage.setItem('lastFeed','live');preferred='';$('dialog').close();start();};
  $('login').onclick=()=>{if(!host){$('dialogContent').insertAdjacentHTML('beforeend','<p>请打开桌面程序完成登录。</p>');return;}
    mode='live';localStorage.setItem('lastFeed','live');preferred='';reset();active=empty(ticker+'.US',mode,period);active.phase='等待授权';invalidate();$('dialog').close();host.postMessage({action:'login'});};
  $('goDemo').onclick=()=>{mode='demo';localStorage.setItem('lastFeed','demo');preferred='';$('dialog').close();start();};
}
function drawWatchlist(){
  const key=watchlist.join('/')+':'+ticker,el=$('watchlist');if(el.dataset.key===key)return;
  el.dataset.key=key;el.innerHTML=watchlist.map(v=>'<span class="symbol-chip"><button data-ticker="'+v+'" class="'+(v===ticker?'sel':'')+'">'+v+'</button><button data-remove="'+v+'" aria-label="移除 '+v+'" title="移除 '+v+'">×</button></span>').join('')||'<span>暂无自选</span>';
}
function changeTicker(value,add=false){
  const v=value.trim().toUpperCase().replace(/\.US$/,'');
  if(!tickerPattern.test(v)){dialog('<h2>请输入有效美股代码</h2><p>例如 QQQ、SPY、NVDA 或 AAPL.US。</p>');return;}
  if(add && !watchlist.includes(v)){watchlist.push(v);localStorage.setItem('watchlist',JSON.stringify(watchlist));}
  $('ticker').value=v;localStorage.setItem('activeTicker',v);
  if(v!==ticker){ticker=v;preferred='';start();}else invalidate();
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
  active.period=period;active.chartSession=$('chartSession').value;active.seriesDirty=true;
  hover=-1;pinned=null;$('tooltip').hidden=true;invalidate();
}
buttons('period',v=>{period=v;setChartView();});
$('chartSession').onchange=setChartView;
buttons('metric',v=>metric=v);buttons('analysisTabs',v=>panel=v);buttons('chainSide',v=>chainSide=v);
for(const id of ['side','walls','markers'])$(id).onchange=invalidate;
$('tape').onclick=e=>{const el=e.target.closest('[data-row]');if(!el)return;pinned=viewEvents[+el.dataset.row];$('markers').checked=true;
  if(!chartBoxes.some(({b})=>pinned.t>=b.t && pinned.t<b.t+(parseInt(period)||1)*60000)){dialog('<h2>成交在图表窗口以外</h2><p>此笔成交于 '+Market.day(pinned.t)+' '+Market.et(pinned.t)+' ET。可切换较长 K 线周期。</p>');pinned=null;}
  invalidate();};
$('settings').onclick=()=>{
  const opt=(v,now)=>'<option '+(v===now?'selected':'')+'>'+v+'</option>';
  dialog('<h2>监控设置</h2><form id="prefs"><label class="dialogrow">单笔权利金门槛（USD）<input type="number" min="10000" max="1000000000" required id="premium" value="'+prefs.premium+'"></label><label class="dialogrow">或单笔合约张数<input type="number" min="50" max="1000000" required id="lots" value="'+prefs.lots+'"></label><label class="dialogrow">快照覆盖的近价行权价数<select id="scope">'+[21,41,81].map(v=>opt(v,prefs.scope)).join('')+'</select></label><label class="dialogrow">逐笔订阅的近价行权价数<select id="watch">'+[3,9,15].map(v=>opt(v,prefs.watch)).join('')+'</select></label><p>每档含可用 Call / Put。改变覆盖范围会建立新订阅，并清空本次大单记录。</p><button class="ctaBtn">应用设置</button></form>');
  $('prefs').onsubmit=e=>{e.preventDefault();const old=prefs;prefs=Object.fromEntries(['premium','lots','scope','watch'].map(k=>[k,Number($(k).value)]));localStorage.setItem('monitorPrefs',JSON.stringify(prefs));$('dialog').close();if(old.scope!==prefs.scope||old.watch!==prefs.watch){preferred=active.expiry;start();}else invalidate();};
};
$('method').onclick=()=>dialog('<h2>计算口径</h2><p><b>大单方向</b>　使用本机在成交时间之前 2.5 秒内收到的最近有效买一卖一。成交价达到卖一记为估买，达到或低于买一记为估卖。其余标为未判定。多腿、开平仓与交易者身份无法由单笔确认。</p><p><b>净 GEX</b>　每份合约按 Gamma × 前结算 OI × 合约乘数 × 标的价² × 1% 计算，假设 Call 为正、Put 为负。仅汇总本到期日覆盖范围内有有效 Gamma 的合约。OI 墙取两侧持仓量各自最大的行权价。</p><p><b>Gamma Flip</b>　按所选到期日及合约窗口固定 IV、OI，Black–Scholes 模型取零利率和零股息，在现价 ±15% 寻找净 GEX 变号点。存在多个时取最近一个。按到期日美东 16:00 估算剩余时间，提前收盘及特殊结算可能产生偏差。</p><p><b>CTA 模型</b>　将现价与此前已完成交易日的 20 / 60 / 120 日均价比较，三项方向等权。模型净仓 = 平均方向 × min(1, 15% / 20 日年化波动率)。正负号表示多空，100% 表示模型仓位上限。</p><p><b>CFTC 周报</b>　NASDAQ MINI 期货杠杆资金空头张数 ÷ 市场总未平仓。所有股票页面共用这个纳指市场背景。该分类包括多种杠杆基金。</p><p><b>图表</b>　同根 K 线默认标记权利金最大的匹配成交。圆点依附标的 K 线高低点，表中成交价为期权价格。</p>');
$('matrix').onclick=async e=>{
  const tr=e.target.closest('[data-id]');if(!tr)return;const s=active,r=s.lookup.get(tr.dataset.id);if(!r)return;
  const title='<h2>'+esc(r.symbol)+'</h2>';dialog(title+row('最新期权成交价',fmt(r.last))+row('合约乘数',fmt(r.mult,0))+'<div id="detailDepth">查询合约盘口…</div>');
  if(mode==='demo'){$('detailDepth').textContent='模拟模式仅展示标的盘口。';return;}
  const dest=$('detailDepth');try{const data=await rpc('quote.depth',{symbol:r.symbol});if(dest.isConnected && s===active)dest.innerHTML=row('买一 / 数量',fmt(Market.num(data.bids?.[0]?.price))+' / '+fmt(Market.num(data.bids?.[0]?.volume),0))+row('卖一 / 数量',fmt(Market.num(data.asks?.[0]?.price))+' / '+fmt(Market.num(data.asks?.[0]?.volume),0));}
  catch(err){dest.textContent='合约盘口不可用 · '+err.message;}
};
start();
