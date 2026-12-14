const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ui=path.join(__dirname,'../ui');

let result;
const worker=vm.createContext({performance,console,URL,importScripts(){},self:{postMessage(value){result=value;}},
  fetch:async file=>({ok:true,text:async()=>fs.readFileSync(path.join(ui,file),'utf8')})});
vm.runInContext(fs.readFileSync(path.join(ui,'vendor/pinets/pinets.min.browser.js'),'utf8'),worker);
vm.runInContext(fs.readFileSync(path.join(ui,'orp-worker.js'),'utf8'),worker);

async function calculate(symbol,day,count,skip=-1){
  const t=Date.parse(day+'T14:30:00Z');
  const bars=[];
  for(let i=0;i<count;i++){
    if(i===skip)continue;
    bars.push({openTime:t+i*300000,closeTime:t+(i+1)*300000,open:100+i*.1,high:101+i*.1,
      low:99+i*.1,close:100.2+i*.1,volume:100+i});
  }
  const feeds={[symbol]:{'5':bars}};
  await worker.self.onmessage({data:{feeds,symbol,period:'5'}});
  assert.ifError(result.error);
  return result.rows;
}
(async()=>{
  const regular=await calculate('SPY','2026-11-23',16);
  const lock=regular[5].end;
  assert.ok(result.lines.some(l=>l.from===lock && l.price===102.75)); // +0.5R
  assert.ok(result.lines.some(l=>l.from===lock && l.price===97.75)); // -0.5R
  assert.ok(result.lines.every(l=>l.from>=lock && l.to>=l.from));
  assert.equal(regular[4].opening,'building');
  assert.equal(regular[6].high,101.5);
  assert.equal(regular[6].low,99);
  assert.equal(regular[6].opening,'locked');
  assert.ok(Number.isFinite(regular[12].frozen));
  assert.equal(regular[10].frozen,undefined);
  assert.equal(regular[11].journal.J_Direction1030,regular[12].frozen);
  assert.ok(Number.isFinite(regular[11].journal.J_RangeCode));
  assert.equal(regular[11].journal.J_Post1030_ReturnPct,undefined);
  assert.equal(regular[11].dashboard.length,14);
  assert.match(regular[10].dashboard[0][2],/待定/);
  assert.doesNotMatch(regular[11].dashboard[0][2],/待定/);
  assert.match(regular[5].dashboard[0][1],/10:00/);
  assert.equal(regular[6].vix,undefined);
  assert.ok(!regular.some(r=>r.eod));
  const half=await calculate('SPY','2026-11-27',42);
  assert.deepEqual(Array.from(half.filter(r=>r.eod),r=>r.t),[Date.parse('2026-11-27T17:55:00Z')]);
  assert.equal(half.at(-1).power,undefined);
  const gap=await calculate('SOXX','2026-11-23',16,2);
  assert.equal(gap.at(-1).opening,'gap');
  assert.equal(gap.at(-1).high,undefined);
  assert.equal(gap.at(-1).frozen,undefined);
  assert.equal((await calculate('SPY','2026-11-23',16,0)).length,0);
  // The opening hour's second half has an extreme which must never enter OR30.
  const start=Date.parse('2026-11-23T14:30:00Z');
  const halfHours=Array.from({length:8},(_,i)=>({openTime:start+i*1800000,closeTime:start+(i+1)*1800000,
    open:100,high:i===1?148:104,low:i===1?82:98,close:101,volume:500}));
  const hours=halfHours.filter((_,i)=>i%2===0).map((b,i)=>({...b,closeTime:b.openTime+3600000,high:i===0?148:104,low:i===0?82:98}));
  await worker.self.onmessage({data:{symbol:'SPY',period:'60',feeds:{SPY:{'30':halfHours,'60':hours}}}});
  assert.ifError(result.error);
  assert.equal(result.rows[0].high,104);
  assert.equal(result.rows[0].low,98);
  assert.equal(result.rows[0].end,start+3600000);
  const ext=Array.from({length:18},(_,i)=>({openTime:start+(i-9)*300000,closeTime:start+(i-8)*300000,
    open:100,high:101,low:99,close:100.5,volume:100}));
  const daily=Array.from({length:32},(_,i)=>({openTime:start+(i-31)*86400000,closeTime:start+(i-30)*86400000,
    open:99,high:102,low:98,close:i===31?155:100,volume:5000}));
  const ref=ext.slice(9).map((b,i)=>({...b,close:20-i*.1}));
  await worker.self.onmessage({data:{symbol:'SOXX',period:'5',feeds:{SOXX:{'5':ext,D:daily},VIX:{'5':ref}}}});
  assert.ifError(result.error);
  const pre=result.rows[8],cash=result.rows.at(-1);
  assert.ok(pre.ext);
  assert.match(pre.dashboard[0][1],/盘前/);
  assert.match(pre.dashboard[5][1],/数据不足/);
  assert.equal(pre.dashboard[11][0],'四时段综合');
  assert.equal(pre.direction,undefined);
  assert.equal(cash.prev,100);
  assert.equal(cash.atr20,4);
  assert.equal(cash.dashboard[0][0],'常规盘方向');
  assert.equal(cash.dashboard[1][1].includes('0.50 ATR'),true);
  assert.ok(Math.abs(cash.vix+4)<.001);
  assert.equal(cash.frozen,undefined);
  assert.equal(cash.h5,undefined);
  console.log('PASS both upstream Pine scripts, OR30, first-hour freeze, missing VIX, incomplete opens, partial days and scheduled half-day close.');
})().catch(e=>{console.error(e);process.exitCode=1;});
