const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const element={addEventListener(){}};
const ctx=vm.createContext({document:{getElementById:()=>element},invalidate(){}});
const run=code=>vm.runInContext(code,ctx);
for(const name of ['analytics.js','series.js','chart.js']){
  run(fs.readFileSync(path.join(__dirname,'../ui',name),'utf8'));
}
const get=expr=>JSON.parse(JSON.stringify(run(expr)));
assert.deepEqual(get('signedRange(-2,8,true)'),{low:-8.56,high:8.56});
assert.equal(run('signedRange(0,8,false).low'),0);
assert.equal(run('signedRange(-3,0,false).high'),0);
assert.deepEqual(get('signedRange(0,0,true)'),{low:-1,high:1});
run(`const t=Date.parse('2026-11-23T15:00:00Z'),active={period:'5m',q:{},daily:[{t:t-86400000,c:90},{t,c:120}]};
  const bars=Array.from({length:120},(_,i)=>({t:t+i*5*minute,sessionDate:Market.day(t),session:'Intraday'}));
  function frame(){drawnAxis=chartTimeAxis(bars,active.period,'all',840,null);}
  frame();`);
assert.equal(run('referenceClose(active,bars[0])'),90);
run('zoomView(.8);zoomView(.8);frame()');
assert.equal(run('drawnAxis.slots'),43);
assert.equal(run('viewStart'),null);
assert.equal(run('drawnAxis.bars.at(-1).t'),run('bars.at(-1).t'));
run('const anchor=drawnAxis.timeAt(14),px=plotLeft+drawnAxis.offset(anchor);zoomView(.8,px);frame()');
assert.ok(run('Math.abs(plotLeft+drawnAxis.offset(anchor)-px)<=drawnAxis.dx/2+.001'));
run("resetViewport(); active.period='day';frame();zoomView(.8);frame()");
assert.equal(run('drawnAxis.bars.at(-1).t'),run('bars.at(-1).t'));
console.log('PASS linked minute/day zoom, consecutive zoom events, cursor anchor, zero scales and historical reference.');
