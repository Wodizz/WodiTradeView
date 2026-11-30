'use strict';
window.AiPanel=(()=>{
  const bridge=window.chrome?.webview, requests=new Map();
  let nextId=0,config=null,busy=null,context='',lastSnapshot=null;
  const iso=t=>Number.isFinite(t)?new Date(t).toISOString():null;
  function modelRequest(action,params={}){
    const id=++nextId;
    const promise=new Promise((resolve,reject)=>{
      if(!bridge){reject(Error('请在桌面终端中使用模型接口。'));return;}
      const timer=setTimeout(()=>{requests.delete(id);reject(Error('桌面接口响应超时。'));},action==='ai.analyze'?110000:12000);
      requests.set(id,{resolve,reject,timer});
      bridge.postMessage({action,id,params});
    });
    return {id,promise};
  }
  bridge?.addEventListener('message',({data})=>{
    if(data.host!=='ai.reply')return;
    const req=requests.get(data.id);if(!req)return;
    requests.delete(data.id);clearTimeout(req.timer);
    if(data.error)req.reject(Error(data.error));else req.resolve(data.result);
  });
  function viewKey(){
    const s=active;
    return JSON.stringify([session,s?.symbol,s?.mode,s?.expiry,s?.chartSession,s?.period,prefs.premium,prefs.lots,$('side').value]);
  }
  function stop(){
    if(busy){modelRequest('ai.cancel',{target:busy.id}).promise.catch(()=>{});busy=null;}
  }
  function sync(){
    const key=viewKey();
    if(context!==key){
      context=key;stop();lastSnapshot=null;
      $('aiResult').textContent='';$('aiMeta').textContent='';$('aiJson').textContent='';$('aiInput').open=false;
    }
    $('aiRun').disabled=Boolean(busy)||!(Number(active?.q.last_done)>0);
    $('aiRun').textContent=busy?'分析中…':lastSnapshot?'重新分析':'分析当前指标';
    $('aiStop').hidden=!busy;
  }
  function snapshot(){
    const s=active;updateSeries(s);
    const spot=Market.num(s.q.last_done),t=Market.stamp(s.q.timestamp),stats=Market.stats(s.rows,spot);
    const position=Market.position(s.daily,spot,t),flip=currentFlip(s,spot);
    const selected=$('side').value;
    const flow=s.events.filter(e=>(e.premium>=prefs.premium||e.size>=prefs.lots)&&(!selected||selected===e.side));
    const groups={};
    for(const side of ['B','S','?']){
      const buys=flow.filter(e=>e.side===side);
      groups[side]={count:buys.length,premium_usd:buys.reduce((v,e)=>v+e.premium,0)};
    }
    const atm=[...s.rows].filter(r=>r.iv>0).sort((a,b)=>Math.abs(a.k-spot)-Math.abs(b.k-spot));
    const leg=r=>r?{strike:r.k,side:r.side,iv_fraction:r.iv,last_trade_utc:iso(r.t)}:null;
    const wall=r=>r?{strike:r.k,oi_contracts:r.oi,distance_fraction:r.k/spot-1}:null;
    const last=s.bars.at(-1),report=s.mode==='live'?cot?.[0]:null;
    return {
      schema_version:1,captured_utc:new Date().toISOString(),data_mode:s.mode,symbol:s.symbol,expiry:s.expiry||null,
      feed_status:s.phase,unavailable_components:Object.keys(s.warnings),quote_session:s.q.trade_session,
      underlying:{last:spot,reference_close:Market.num(s.q.prev_close),volume_shares:Market.num(s.q.volume),last_quote_utc:iso(t)},
      scope:{quotes_received:s.rows.filter(r=>r.last!=null).length,contracts_in_window:s.rows.length,contracts_listed:s.total,streamed_contracts:s.monitored.size,
        option_snapshot_utc:iso(s.chainTime),greeks_refresh_utc:iso(s.greekTime),latest_option_trade_utc:iso(Math.max(...s.rows.map(r=>r.t).filter(Number.isFinite)))},
      positioning:{pc_volume:stats.vol,pc_oi:stats.oi,call_wall:wall(stats.call),put_wall:wall(stats.put),
        signed_gex_usd_per_one_percent:stats.net,gex_contracts:stats.valid,gex_sign_assumption:'Call positive, Put negative',
        gamma_flip_estimate:flip.price??null,flip_reason:flip.reason||null,flip_window_fraction:0.15,
        nearest_call_iv:leg(atm.find(r=>r.side==='C')),nearest_put_iv:leg(atm.find(r=>r.side==='P'))},
      large_prints:{threshold_premium_usd:prefs.premium,or_contracts:prefs.lots,side_filter:selected||'all',window:'retained prints since subscription (max 5000 candidates)',counts_and_premium_by_estimated_side:groups,
        largest:[...flow].sort((a,b)=>b.premium-a.premium).slice(0,5).map(e=>({utc:iso(e.t),strike:e.k,call_or_put:e.type,estimated_side:e.side,price:e.px,contracts:e.size,premium_usd:e.premium}))},
      chart:{session:s.chartSession,period:s.period==='line'?'1m line':s.period,last_bar_start_utc:iso(last?.t),completed_bar_volume_ratio:Market.volumeRatio(s.bars),
        recent_bars:s.bars.slice(-8).map(b=>({utc:iso(b.t),session:b.session,o:b.o,h:b.h,l:b.l,c:b.c,v:b.v}))},
      underlying_book:s.stockBook?{received_utc:iso(s.stockBook.t),bids:s.stockBook.bid.slice(0,3),asks:s.stockBook.ask.slice(0,3)}:null,
      cta_model:position?{net_fraction:position.net,annualized_hv20_fraction:position.hv,ma20_60_120:position.levels}:null,
      nasdaq_cftc_weekly:report?{as_of:report.report_date_as_yyyy_mm_dd?.slice(0,10),leveraged_long:Market.num(report.lev_money_positions_long),leveraged_short:Market.num(report.lev_money_positions_short),total_oi:Market.num(report.open_interest_all),cached_after_refresh_error:Boolean(cotError)}:null
    };
  }
  function summary(snap,model){
    const quote=Market.stamp(snap.underlying.last_quote_utc);
    return [snap.symbol,snap.data_mode==='demo'?'模拟':'长桥',snap.expiry||'无到期日',sessionLabel[snap.chart.session],snap.chart.period,
      '标的报价 '+(Number.isFinite(quote)?Market.day(quote)+' '+Market.et(quote):'—')+' ET',
      '截取 '+Market.et(Market.stamp(snap.captured_utc))+' ET',model].filter(Boolean).join(' · ');
  }
  async function configure(){
    try{config=await modelRequest('ai.config').promise;}catch(e){$('aiResult').textContent=e.message;return;}
    dialog('<h2>AI 模型接口</h2><form id="aiForm"><label>服务地址<input required id="aiUrl" type="url" autocomplete="off"></label><span class="hint">可填 Base URL 或完整的 /chat/completions 地址。</span><label>模型 ID<input required id="aiModel" maxlength="250" placeholder="填写服务商控制台中的模型 ID" autocomplete="off"></label><label>API Key<input id="aiKey" type="password" autocomplete="new-password"></label><p class="hint">密钥由 Windows 为当前用户加密保存。本机模型可留空。</p><p role="status" id="aiConfigError"></p><div class="actions"><button class="ctaBtn">保存接口</button><button type="button" id="aiClear" class="outline">清除配置</button></div></form>');
    $('aiUrl').value=config.endpoint;$('aiModel').value=config.model;
    $('aiKey').placeholder=config.hasKey?'已保存，同一地址留空可继续使用':'填写服务商 API Key';
    const form=$('aiForm'),err=$('aiConfigError');
    async function commit(clear){
      const controls=[...form.querySelectorAll('button')];controls.forEach(b=>b.disabled=true);
      const args=clear?{}:{endpoint:$('aiUrl').value.trim(),model:$('aiModel').value.trim(),key:$('aiKey').value.trim()};
      try{
        const updated=await modelRequest(clear?'ai.clear':'ai.save',args).promise;config=updated;stop();lastSnapshot=null;
        if(form.isConnected){$('aiKey').value='';$('dialog').close();}
        $('aiMeta').textContent='';$('aiJson').textContent='';$('aiInput').open=false;
        $('aiResult').textContent=clear?'接口配置已清除。':'已保存 '+config.model+'，可分析当前指标。';
        sync();
      }catch(e){err.textContent=e.message;}finally{controls.forEach(b=>b.disabled=false);}
    }
    form.onsubmit=e=>{e.preventDefault();commit(false);};$('aiClear').onclick=()=>commit(true);
  }
  async function analyze(){
    if(busy || !(Number(active?.q.last_done)>0))return;
    const clicked=viewKey();
    try{
      if(!config)config=await modelRequest('ai.config').promise;
      if(clicked!==viewKey())return;
      if(!config.configured){await configure();return;}
      if(busy)return;
      const key=viewKey(),snap=snapshot();lastSnapshot=snap;
      const req=modelRequest('ai.analyze',{snapshot:snap});busy=req;sync();
      $('aiMeta').textContent=summary(snap,config.model);$('aiResult').textContent='正在解读这份快照…';$('aiJson').textContent=JSON.stringify(snap,null,2);
      try{
        const result=await req.promise;
        if(req===busy && key===viewKey())$('aiResult').textContent=result.text;
      }catch(e){if(req===busy && key===viewKey())$('aiResult').textContent=e.message;}
      finally{if(req===busy)busy=null;sync();}
    }catch(e){$('aiResult').textContent=e.message;sync();}
  }
  $('dialog').addEventListener('close',()=>{if($('aiKey'))$('aiKey').value='';});
  $('aiRun').onclick=analyze;$('aiConfig').onclick=configure;
  $('aiStop').onclick=()=>{stop();$('aiResult').textContent='已取消分析。';sync();};
  $('aiInput').ontoggle=()=>{if($('aiInput').open && active)$('aiJson').textContent=JSON.stringify(lastSnapshot||snapshot(),null,2);};
  $('aiJump').onclick=()=>{if(page!=='monitor')document.querySelector('[data-page="monitor"]').click();$('aiPanel').scrollIntoView({block:'center'});$('aiRun').focus({preventScroll:true});};
  sync();return {sync};
})();
