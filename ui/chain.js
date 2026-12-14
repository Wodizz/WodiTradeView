'use strict';

const chainPrices=new Intl.NumberFormat('en-US',{minimumFractionDigits:2,maximumFractionDigits:3});
const chainIntegers=new Intl.NumberFormat('en-US');
function midText(book){
  if(!(book?.bid>0 && book.ask>=book.bid))return '—';
  return chainPrices.format((book.bid+book.ask)/2);
}
function fiveLevels(bids,asks,time,status,count=5){
  let rows='',buy=0,sell=0;
  for(let level=1;level<=count;level++){
    const bid=bids?.get(level),ask=asks?.get(level);
    if(bid)buy++;
    if(ask)sell++;
    rows+='<tr><th scope="row">'+level+'</th><td class="up">'+fmt(bid?.p)+'</td><td>'+fmt(bid?.v,0)+'</td><td class="down">'+fmt(ask?.p)+'</td><td>'+fmt(ask?.v,0)+'</td></tr>';
  }
  return '<table class="depth-five"><thead><tr><th>档位</th><th>买价 $</th><th>买量</th><th>卖价 $</th><th>卖量</th></tr></thead><tbody>'+rows+'</tbody></table>'+
    '<p class="hint">'+esc(status)+' · 买 '+buy+'/'+count+' 档，卖 '+sell+'/'+count+' 档'+(time?' · 本机接收 '+easternStamp(time)+' ET':'')+'</p>';
}

const chainLabels={last:'最新价',iv:'IV',bid:'Bid',mid:'Mid',ask:'Ask',vol:'成交量',oi:'OI',delta:'Delta',gamma:'Gamma'};
const chainView={rows:null,mode:'',side:'',legs:[],strikes:[],atm:null};

function renderExpiries(s){
  const rail=$('chainDates');
  const key=s.dates.join('/');
  if(rail.dataset.dates!==key){
    rail.dataset.dates=key;rail.dataset.selected='';
    rail.innerHTML=s.dates.map(d=>'<button data-expiry="'+esc(d)+'">'+esc(d)+'</button>').join('');
  }
  if(rail.dataset.selected!==s.expiry){
    rail.dataset.selected=s.expiry;
    for(const b of rail.children){
      const selected=b.dataset.expiry===s.expiry;
      b.setAttribute('aria-pressed',selected);
      if(selected)rail.scrollLeft+=b.getBoundingClientRect().left-rail.getBoundingClientRect().left-(rail.clientWidth-b.offsetWidth)/2;
    }
  }
}
function centerStrike(){
  const box=$('chainScroll'),atm=chainView.atm;
  if(!atm)return;
  box.scrollTop+=atm.getBoundingClientRect().top-box.getBoundingClientRect().top-(box.clientHeight-atm.offsetHeight)/2;
}
function buildChain(s,mode){
  const oldScroll=$('chainScroll').scrollTop,sameRows=s.rows===chainView.rows;
  const calls=chainSide!=='P',puts=chainSide!=='C';
  const left=mode==='prices'?['iv','last','bid','mid','ask']:['oi','vol','gamma','delta'];
  const right=mode==='prices'?['bid','mid','ask','last','iv']:['delta','gamma','vol','oi'];
  const group=(side,label)=>'<th colspan="'+left.length+'" class="group '+side+'">'+label+'</th>';
  const headers=fields=>fields.map(f=>'<th scope="col" class="field-'+f+'">'+chainLabels[f]+'</th>').join('');
  $('chainHead').innerHTML='<tr>'+(calls?group('call','Call 看涨'):'')+'<th rowspan="2" scope="col" class="strike">行权价</th>'+(puts?group('put','Put 看跌'):'')+'</tr><tr>'+(calls?headers(left):'')+(puts?headers(right):'')+'</tr>';
  const pairs=new Map();
  for(const r of s.rows){
    if(!pairs.has(r.k))pairs.set(r.k,{C:[],P:[]});
    pairs.get(r.k)[r.side].push(r);
  }
  const body=document.createDocumentFragment(),legs=[],strikes=[];
  function cells(tr,r,fields){
    if(!r){const td=tr.insertCell();td.colSpan=fields.length;td.className='unlisted';td.textContent='—';return;}
    const elements=[];
    for(const f of fields){
      const td=tr.insertCell();td.className='field-'+f;td.dataset.id=r.symbol;
      let out=td;
      if(f==='mid'||f==='delta'){
        out=document.createElement('button');out.className='row-action';out.setAttribute('aria-label','查看 '+r.symbol+' 合约详情');td.append(out);
      }
      elements.push({f,td,out});
    }
    legs.push({r,elements});
  }
  for(const [k,pair] of [...pairs].sort((a,b)=>a[0]-b[0])){
    const count=Math.max(calls?pair.C.length:0,puts?pair.P.length:0);
    for(let i=0;i<count;i++){
      const tr=document.createElement('tr');
      if(calls)cells(tr,pair.C[i],left);
      const strike=document.createElement('th');strike.scope='row';strike.className='strike';strike.textContent=chainPrices.format(k);tr.append(strike);
      if(puts)cells(tr,pair.P[i],right);
      body.append(tr);strikes.push({k,tr});
    }
  }
  if(!strikes.length){
    const tr=document.createElement('tr'),td=tr.insertCell();td.colSpan=1+left.length*(Number(calls)+Number(puts));td.className='empty';td.textContent='等待该到期日的行权价';body.append(tr);
  }
  $('matrix').replaceChildren(body);
  Object.assign(chainView,{rows:s.rows,mode,side:chainSide,legs,strikes,atm:null});
  $('chainTable').classList.toggle('both',calls && puts);
  if(sameRows)$('chainScroll').scrollTop=oldScroll;
  return !sameRows;
}

function renderChain(s,spot){
  renderExpiries(s);
  const mode=$('chainFields').value;
  let recenter=false;
  if(chainView.rows!==s.rows || chainView.mode!==mode || chainView.side!==chainSide)recenter=buildChain(s,mode);
  if(!s.rows.length)$('matrix').querySelector('.empty').textContent=s.warnings['期权链']||'正在查询期权链 · IBKR 优先，缺失时使用长桥';
  const today=Market.day(s.mode==='demo'?Market.stamp(s.q.timestamp):Date.now());
  for(const leg of chainView.legs){
    const {r,elements}=leg,book=optionBook(s,r.symbol);
    const key=[r.t,r.last,r.vol,r.volumeDay,r.iv,r.oi,r.delta,r.gamma,r.source,...Object.values(r.providers||{}),book?.t,book?.bid,book?.ask,today].join('/');
    const itm=spot>0 && (r.side==='C'?r.k<spot:r.k>spot);
    if(leg.itm!==itm){
      for(const {td} of elements)td.classList.toggle('in-money',itm);
      leg.itm=itm;
    }
    if(leg.key===key)continue;
    leg.key=key;
    for(const {f,td,out} of elements){
      let value;
      if(f==='bid'||f==='ask')value=book?.[f]>0?chainPrices.format(book[f]):'—';
      else if(f==='mid')value=midText(book);
      else if(f==='iv')value=r.iv>0?pct(r.iv):'—';
      else if(f==='last')value=r.last>0?chainPrices.format(r.last):'—';
      else if(f==='vol'||f==='oi')value=r[f]==null?'—':chainIntegers.format(r[f]);
      else value=fmt(r[f],f==='delta'?3:4);
      if(out.textContent!==value)out.textContent=value;
      const historical=f==='last' && Number.isFinite(r.t) && Market.day(r.t)!==today || f==='vol' && r.volumeDay && r.volumeDay!==today;
      td.classList.toggle('historical',Boolean(historical));
      td.title=r.symbol+' · '+optionProvider(s,r,['bid','ask','mid'].includes(f)?'book':f)+' · '+chainLabels[f]+(f==='bid'||f==='mid'||f==='ask'?' · 盘口接收 '+easternStamp(book?.t)+' ET':f==='last'?' · 行情 '+easternStamp(r.t)+' ET':f==='vol' && r.volumeDay?' · '+r.volumeDay:'');
    }
  }
  let nearest=null;
  if(spot>0)for(const item of chainView.strikes)if(!nearest || Math.abs(item.k-spot)<Math.abs(nearest.k-spot))nearest=item;
  if(chainView.atm!==nearest?.tr){
    chainView.atm?.classList.remove('at-money');chainView.atm=nearest?.tr;chainView.atm?.classList.add('at-money');
  }
  $('chainAtm').disabled=!nearest;
  $('chainUnderlying').textContent=s.symbol==='.SPX.US'?'SPX '+fmt(spot)+' · '+optionClassLabel(s):s.symbol+' · $'+fmt(spot);
  const days=s.expiry?Math.round((Date.parse(s.expiry)-Date.parse(today))/86400000):null;
  $('chainFoot').textContent='期权 '+feedName(s)+' · '+(days!=null?s.expiry+' 到期（'+days+' 天）':'等待到期日')+' · 当前窗口 '+new Set(s.rows.map(r=>r.k)).size+' 档 · 价格单位 USD'+(mode==='prices'?' · Mid 为买一与卖一的中点':' · OI 为前次结算持仓')+' · 底纹为实值，历为历史日期';
  if(recenter && nearest)centerStrike();
}
function bindChain(){
  $('chainFields').onchange=invalidate;
  $('chainAtm').onclick=centerStrike;
  $('chainDates').onclick=e=>{
    const date=e.target.closest('[data-expiry]')?.dataset.expiry;
    if(!date || date===active.expiry)return;
    $('expiry').value=date;$('expiry').dispatchEvent(new Event('change'));
  };
  for(const [id,dir] of [['expiryPrev',-1],['expiryNext',1]]){
    $(id).onclick=()=>$('chainDates').scrollBy({left:dir*$('chainDates').clientWidth*.8,behavior:'smooth'});
  }
}
