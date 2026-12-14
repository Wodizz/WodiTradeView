'use strict';
// Values are in bar order. Zooming and scrolling never change the seed.
function technicalSeries(bars,daily){
  const result=new Map(),periods=daily?[5,10,20,60]:[],sums=periods.map(()=>0);
  let fast,slow,signal,ema6,ema21,gain=0,loss=0;
  const ema=(prior,price,n)=>prior==null?price:prior+(price-prior)*2/(n+1);
  for(const [i,b] of bars.entries()){
    const price=b.c,values={};
    if(daily){
      periods.forEach((n,j)=>{
        sums[j]+=price-(i>=n?bars[i-n].c:0);
        values['ma'+n]=i+1>=n?sums[j]/n:null;
      });
    }else{
      values.ema6=ema6=ema(ema6,price,6);
      values.ema21=ema21=ema(ema21,price,21);
    }
    fast=ema(fast,price,12);slow=ema(slow,price,26);
    values.dif=fast-slow;values.dea=signal=ema(signal,values.dif,9);
    values.histogram_x2=2*(values.dif-signal);
    if(i){
      const change=price-bars[i-1].c,up=Math.max(change,0),down=Math.max(-change,0);
      gain=i<=14?gain+up/14:(13*gain+up)/14;
      loss=i<=14?loss+down/14:(13*loss+down)/14;
    }
    values.rsi14=i<14?null:gain+loss===0?50:100*gain/(gain+loss);
    result.set(b.t,values);
  }
  return result;
}
function chartTechnicals(s){
  if(s.period==='line')return null;
  if(s.technicalBars===s.bars)return s.technicals;
  let src=s.bars;
  if(s.period!=='day' && s.chartSession!=='all'){
    const all={...s,chartSession:'all',seriesDirty:true};updateSeries(all);
    const history=new Map(all.bars.filter(b=>b.session===s.chartSession).map(b=>[b.t,b]));
    if(s.chartSession==='Intraday' && s.orpRTH?.tf===String(parseInt(s.period))){
      for(const b of s.orpRTH.bars)history.set(b.t,b);
    }
    for(const b of src)history.set(b.t,b);
    src=[...history.values()].sort((a,b)=>a.t-b.t);
  }
  s.technicals=technicalSeries(src,s.period==='day');s.technicalBars=s.bars;
  return s.technicals;
}
