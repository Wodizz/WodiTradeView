const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ctx=vm.createContext({});
for(const file of ['analytics.js','series.js']){
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../ui',file),'utf8'),ctx);
}
vm.runInContext("var s={symbol:'QQQ.US',q:{},minutes:new Map(),sessionQuotes:new Map(),period:'5m',chartSession:'Overnight'}",ctx);
const run=code=>vm.runInContext(code,ctx);
const t=v=>Date.parse('2026-11-30T'+v+'Z');
const snapshot={symbol:'QQQ.US',timestamp:'2026-11-27T18:00:00Z',last_done:'640',
  pre_market_quote:{timestamp:'2026-11-27T14:29:00Z',last_done:'639'},
  post_market_quote:{timestamp:'2026-11-27T21:00:00Z',last_done:'641'},
  overnight_quote:{timestamp:t('04:59:20'),last_done:'645',prev_close:'641',volume:1000}};
const quote=(obj,push)=>run('acceptQuote(s,'+JSON.stringify(obj)+','+push+')');
const tick=(ts,px,vol,size)=>quote({symbol:'QQQ.US',trade_session:3,timestamp:t(ts),last_done:px,volume:vol,current_volume:size},true);
quote(snapshot,false);
assert.equal(run('s.q.trade_session'),'Overnight');
tick('04:59:40',646,1020,20);tick('04:59:50',644,1040,20);
run('updateSeries(s)');assert.equal(run('s.bars.at(-1).h'),646);assert.equal(run('s.bars.at(-1).c'),644);
tick('05:00:02',647,1050,10);tick('05:00:20',648,1060,10);
tick('05:00:20',648,1060,10);
quote(snapshot,false);
const rows=[{timestamp:t('04:59:00')/1000,open:'643',high:'647',low:'642',close:'644',volume:'300',trade_session:3},
  {timestamp:t('05:00:00')/1000,open:'647',high:'647',low:'647',close:'647',volume:'10',trade_session:3}];
run('mergeHistory(s,'+JSON.stringify(rows)+','+t('05:00:03')+');updateSeries(s)');
assert.equal(run('s.q.last_done'),648);assert.equal(run('s.bars.length'),2);
assert.equal(run('s.bars.at(-1).v'),20);assert.equal(run('s.bars.at(-1).c'),648);
assert.equal(run('s.bars[0].o'),643);assert.equal(run('s.bars[0].v'),300);
run("s.period='15m';s.seriesDirty=true;updateSeries(s)");assert.equal(run('s.bars.length'),2);
run("s.period='line';s.seriesDirty=true;updateSeries(s)");assert.equal(run('s.bars.length'),2);
tick('05:02:05',649,1065,5);run('updateSeries(s)');assert.equal(run('s.bars.length'),3);
assert.equal(run('s.bars[2].t-s.bars[1].t'),120000);
quote({...snapshot,overnight_quote:{...snapshot.overnight_quote,timestamp:t('05:02:05'),last_done:'648'}},false);
assert.equal(run('s.q.last_done'),649);
quote({symbol:'QQQ.US',trade_session:'Pre',timestamp:t('09:00:11'),last_done:650,volume:9},true);
assert.equal(run('s.q.trade_session'),'Pre');assert.equal(run('s.q.prev_close'),null);
run("s.chartSession='Overnight';s.seriesDirty=true;updateSeries(s)");assert.equal(run('s.bars.at(-1).c'),649);
assert.equal(run("sessionDate(Date.parse('2026-07-07T03:59:00Z'),'Overnight')"),'2026-07-07');
console.log('PASS overnight snapshot, all four sessions, OHLC, deduplicated volume, midnight rollover, chart periods, late history, session switch, summer time.');

