'use strict';
const Market = (() => {
  const num = v => v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v);
  const mean = a => a.reduce((s,v)=>s+v,0)/a.length;
  const clock = new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  const cal = new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'});
  const et = t => Number.isFinite(t) ? clock.format(t) : '—';
  const day = t => cal.format(t);
  function date(v) {
    if(Array.isArray(v) && v.length===2) return new Date(Date.UTC(v[0],0,v[1])).toISOString().slice(0,10);
    return String(v).slice(0,10);
  }
  function stamp(v) {
    if(typeof v==='number' || /^\d{10,13}$/.test(v)) return +v<1e11 ? +v*1000 : +v;
    return Date.parse(v);
  }
  function bars(raw) {
    const map=new Map();
    for(const r of raw) {
      const t=stamp(r.timestamp), a={t,o:num(r.open),h:num(r.high),l:num(r.low),c:num(r.close),v:num(r.volume)};
      if(Number.isFinite(t) && [a.o,a.h,a.l,a.c].every(v=>v>0)) map.set(t,a);
    }
    return [...map.values()].sort((a,b)=>a.t-b.t);
  }
  function position(daily,spot,asof) {
    if(!(spot>0) || !Number.isFinite(asof)) return null;
    const prices=daily.filter(b=>day(b.t)<day(asof)).map(b=>b.c);
    if(prices.length<120) return null;
    const levels=[20,60,120].map(n=>mean(prices.slice(-n)));
    const last=prices.slice(-21), changes=last.slice(1).map((p,i)=>Math.log(p/last[i]));
    const avg=mean(changes), hv=Math.sqrt(changes.reduce((s,r)=>s+(r-avg)**2,0)/19*252);
    if(!Number.isFinite(hv) || hv<=0) return null;
    const score=mean(levels.map(v=>Math.sign(spot-v)));
    return {levels,hv,score,net:score*Math.min(1,0.15/hv)};
  }
  function gex(r,spot) {
    if(!(spot>0 && r.mult>0 && r.gamma!=null && r.gamma>=0 && r.oi!=null)) return null;
    return (r.side==='C'?1:-1)*r.gamma*r.oi*r.mult*spot*spot*0.01;
  }
  function stats(rows,spot) {
    const totals=(side,key)=>{
      const vals=rows.filter(r=>r.side===side).map(r=>r[key]);
      return vals.length && vals.every(v=>v!=null) ? vals.reduce((s,v)=>s+v,0) : null;
    };
    function ratio(key) {const c=totals('C',key), p=totals('P',key);return c>0 && p!=null?p/c:null;}
    function wall(side) {return rows.filter(r=>r.side===side && r.oi>0).sort((a,b)=>b.oi-a.oi)[0];}
    const vals=rows.map(r=>gex(r,spot)).filter(v=>v!=null);
    return {vol:ratio('vol'),oi:ratio('oi'),put:wall('P'),call:wall('C'),
      net:vals.length?vals.reduce((s,v)=>s+v,0):null,valid:vals.length};
  }
  function trade(row,tick,books) {
    const t=stamp(tick.timestamp),px=num(tick.price),size=num(tick.volume);
    if(!(Number.isFinite(t) && px>0 && size>0 && row.mult>0)) return null;
    const book=[...(books||[])].reverse().find(b=>b.t<=t && t-b.t<=2500);
    let side='?';
    if(book && book.ask>book.bid && book.bid>0) {
      if(px>=book.ask) side='B'; else if(px<=book.bid) side='S';
    }
    return {t,px,size,side,premium:px*size*row.mult,k:row.k,type:row.side,symbol:row.symbol};
  }
  function volumeRatio(bars) {
    const completed=bars.slice(0,-1);
    if(completed.length<21) return null;
    const history=completed.slice(-21,-1).map(b=>b.v),v=completed.at(-1).v;
    if(v==null || history.some(x=>x==null)) return null;
    const avg=mean(history);return avg>0?v/avg:null;
  }
  return {num,mean,et,day,date,stamp,bars,position,gex,stats,trade,volumeRatio};
})();
if(typeof module!=='undefined') module.exports=Market;
