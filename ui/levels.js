'use strict';
function gammaFlip(rows,spot,expiry,asof) {
  if(!(spot>0) || !expiry || !Number.isFinite(asof))return {reason:'等待行情'};
  // Convert the regular expiry close in New York to UTC, including DST.
  const utc=Date.parse(expiry+'T16:00:00Z');
  if(!Number.isFinite(utc))return {reason:'到期日无效'};
  const close=utc+(16-Number(Market.et(utc).slice(0,2)))*3600000;
  const years=(close-asof)/(365*86400000);
  if(!(years>0))return {reason:'估算到期时间已过'};
  const legs=rows.filter(r=>r.iv>0 && r.mult>0 && r.k>0 && r.oi>0).map(r=>{
    const width=r.iv*Math.sqrt(years);
    return {k:r.k,sign:r.side==='C'?1:-1,logK:Math.log(r.k),width,weight:Math.log(r.oi*r.mult/width)};
  });
  if(!legs.some(l=>l.sign>0)||!legs.some(l=>l.sign<0))return {reason:'缺双边 IV / OI',used:legs.length};
  function netSign(price) {
    const logS=Math.log(price),logs=[],limit=legs.length;
    let largest=-Infinity;
    for(const l of legs){
      const d=(logS-l.logK)/l.width+l.width/2;
      const value=l.weight-d*d/2;logs.push(value);largest=Math.max(largest,value);
    }
    let net=0;
    for(let i=0;i<limit;i++)net+=legs[i].sign*Math.exp(logs[i]-largest);
    return Math.abs(net)<1e-13?0:Math.sign(net);
  }
  const low=spot*.85,high=spot*1.15;
  const grid=new Set(Array.from({length:151},(_,i)=>low+(high-low)*i/150));
  for(const l of legs)if(l.k>low && l.k<high)grid.add(l.k);
  let prev=null,priorSign=0;const roots=[];
  for(const price of [...grid].sort((a,b)=>a-b)){
    const sign=netSign(price);if(!sign)continue;
    if(priorSign && sign!==priorSign){
      let a=prev,b=price;
      for(let i=0;i<36;i++){
        const m=(a+b)/2,test=netSign(m);
        if(!test){a=b=m;break;}
        if(test===priorSign)a=m;else b=m;
      }
      roots.push((a+b)/2);
    }
    prev=price;priorSign=sign;
  }
  roots.sort((a,b)=>Math.abs(a-spot)-Math.abs(b-spot));
  return {price:roots[0]??null,used:legs.length,count:roots.length,reason:roots.length?'':'±15% 内无翻转'};
}
function currentFlip(s,spot) {
  const time=s.mode==='demo'?Market.stamp(s.q.timestamp):Date.now();
  // Reprice once per five seconds, and immediately after a new chain snapshot.
  const key=[s.expiry,s.chainTime,s.rows.length,Math.floor(time/5000)].join('/');
  if(key!==s.flipKey){s.flipKey=key;s.flip=gammaFlip(s.rows,spot,s.expiry,time);}
  return s.flip;
}
function chartLevels(stats){
  return [
    {name:'Call Wall',short:'CW',p:stats.call?.k,color:'#74aef8'},
    {name:'Put Wall',short:'PW',p:stats.put?.k,color:'#e99965'},
    {name:'Gamma Flip',short:'Flip',p:stats.flip?.price,color:'#caa1fe'}
  ].filter(l=>Number.isFinite(l.p) && l.p>0);
}
