'use strict';
function sample(s,preferred,scope,watch) {
  const id=s.symbol.replace(/\.US$/,'');
  let seed=[...id].reduce((a,c)=>a*17+c.charCodeAt(0),27)>>>0;
  const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  const base=({'.SPX':7404.2,QQQ:645.04,SPY:674.32,NVDA:125.18,AAPL:245.76,TSLA:352.64})[id]||80+seed%350;
  const t0=Date.parse('2026-11-23T14:30:00Z'),asof=t0+269*60000+41000;
  const minutes=[];let price=base*0.991;
  for(let i=0;i<270;i++){
    const o=price, swing=Math.sin(i/17)*0.00034+(rand()-0.47)*0.0015;
    price=o*(1+swing);
    minutes.push({t:t0+i*60000,o,h:Math.max(o,price)+base*rand()*0.0006,l:Math.min(o,price)-base*rand()*0.0006,c:price,v:Math.round(24000+rand()*120000)});
  }
  const scale=base/price;
  for(const b of minutes)for(const k of ['o','h','l','c'])b[k]*=scale;
  for(const bar of minutes)s.minutes.set(bar.t,{...bar,session:'Intraday'});
  // The previous overnight session crosses midnight in New York.
  const nightStart=t0-13.5*3600000;
  let nightPrice=base*.982;
  for(let i=0;i<480;i++){
    const t=nightStart+i*minute,o=nightPrice;
    nightPrice=o*(1+0.00017*Math.sin(i/19)+0.00009*Math.cos(i/7));
    s.minutes.set(t,{t,o,h:Math.max(o,nightPrice)*1.00012,l:Math.min(o,nightPrice)*.9999,
      c:nightPrice,v:120+i%47*14,session:'Overnight'});
  }

  let hist=base*0.89;
  for(let i=230;i>0;i--){const t=t0-i*86400000,d=new Date(t).getUTCDay();if(d===0||d===6)continue;
    const o=hist;hist*=1+(rand()-0.5)*0.024;
    s.daily.push({t,o,h:Math.max(o,hist)*1.003,l:Math.min(o,hist)*.997,c:hist,v:Math.round(3e7*(1+.25*Math.sin(i)))});}
  const factor=(base*0.993)/s.daily.at(-1).c;for(const b of s.daily)for(const k of ['o','h','l','c'])b[k]*=factor;
  s.daily.push({t:t0,o:minutes[0].o,h:Math.max(...minutes.map(b=>b.h)),l:Math.min(...minutes.map(b=>b.l)),c:base,v:minutes.reduce((v,b)=>v+b.v,0)});
  s.dailyAt=asof;
  s.demoStart=asof;s.demoBase=base;
  s.q={trade_session:"Intraday",symbol:s.symbol,last_done:base,prev_close:base*0.993,volume:minutes.reduce((a,b)=>a+b.v,0),timestamp:new Date(asof).toISOString()};
  s.dates=['2026-11-23','2026-11-24','2026-11-25','2026-11-27','2026-12-04'];s.expiry=s.dates.includes(preferred)?preferred:s.dates[0];
  const optionSeed=seed;
  function expiryRows(date){
    let optionState=optionSeed;
    const next=()=>((optionState=(Math.imul(optionState,1664525)+1013904223)>>>0)/4294967296);
    return demoOptionRows(id,date,s.dates.indexOf(date),base,asof,next);
  }
  s.demoWallRows=expiryRows;s.wallAnchor=base;
  const all=demoOptionRows(id,s.expiry,s.dates.indexOf(s.expiry),base,asof,rand);
  const ks=[...new Set(all.map(r=>r.k))].sort((a,b)=>Math.abs(a-base)-Math.abs(b-base));
  const included=new Set(ks.slice(0,scope)),watched=new Set(ks.slice(0,watch));
  s.total=all.length;s.rows=all.filter(r=>included.has(r.k));s.lookup=new Map(s.rows.map(r=>[r.symbol,r]));
  const tracked=s.rows.filter(r=>watched.has(r.k));s.monitored=new Set(tracked.map(r=>r.symbol));s.asked=tracked.length;
  for(let i=0;i<48;i++){
    const min=60+Math.floor(rand()*209),r=tracked[Math.floor(rand()*tracked.length)],size=Math.round(75+rand()*1400);
    const t=t0+min*60000+Math.round(rand()*39000),px=Math.round(r.last*(0.8+rand()*0.5)*100)/100;
    const pick=rand(),spread=0.02,book={t:t-300,bid:pick<0.43?px:px-spread,ask:pick>0.53?px:px+spread};
    const event=Market.trade(r,{timestamp:t,price:px,volume:size},[book]);if(event)s.events.push(event);
  }
  for(const row of s.rows){
    row.tradeTime=row.t;
    const cents=Math.round(row.last*100);
    const depth=direction=>Array.from({length:5},(_,i)=>({position:i+1,price:(cents+direction*(i+1))/100,volume:(i+1)*8}));
    orderBook(s,row.symbol,{bids:depth(-1),asks:depth(1)},true,asof);
  }
  s.latestOptionTime=asof;s.lastTickTime=asof;
  s.events.sort((a,b)=>a.t-b.t);s.chainTime=asof;s.greekTime=asof;s.greekAttempt=asof;s.greekFresh=s.rows.length;s.phase='模拟回放';
  const side=d=>Array.from({length:5},(_,i)=>({p:base+d*(i+1)*0.01,v:Math.round(rand()*35+2)*100}));
  s.seriesDirty=true;updateSeries(s);
  s.stockBook={t:asof,ask:side(1),bid:side(-1)};
}

function demoOptionRows(id,expiry,idx,base,asof,rand){
  if(id==='.SPX')id='SPXW';
  const step=id==='SPXW'?5:base<180?0.5:1,atm=Math.round(base/step)*step;
  const all=[];
  for(let i=-50;i<=50;i++)for(const side of ['C','P']){
    const k=atm+i*step,near=Math.exp(-Math.abs(i)/11);
    const concentration=side==='C'?Math.exp(-Math.abs(i-4-idx)/1.5):Math.exp(-Math.abs(i+4+idx)/1.4);
    const oi=Math.round((800+1500*rand()+18000*concentration)*near*(1+idx/8));
    all.push({k,side,symbol:id+expiry.replaceAll('-','').slice(2)+side+Math.round(k*1000)+'.US',oi,
      vol:Math.round((300+16000*rand())*near/(idx+1)),iv:0.24+Math.abs(i)*0.003+rand()*0.03,
      gamma:0.022*near/(1+idx*0.3),delta:(side==='C'?1:0)-1/(1+Math.exp(-i/4)),
      last:Math.max(0.02,Math.max(0,(base-k)*(side==='C'?1:-1))+near*(1.4+idx*0.4)),mult:100,t:asof});
  }
  return all;
}

function playSample(s){
  let steps=0;
  function advance(){
    if(s!==active || steps>=480)return;
    steps++;
    const timestamp=s.demoStart+steps*15000;
    const px=s.demoBase*(1+.00055*Math.sin(steps/5)+.0002*Math.sin(steps/2));
    const size=120+steps%41*8;
    acceptQuote(s,{symbol:s.symbol,trade_session:'Intraday',timestamp,last_done:px,prev_close:s.q.prev_close,
      volume:Number(s.q.volume)+size,current_volume:size},true);
    invalidate();refreshTimer=setTimeout(advance,1000);
  }
  refreshTimer=setTimeout(advance,1000);
}
