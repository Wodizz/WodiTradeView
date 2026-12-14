const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const ui=path.join(__dirname,'../ui');
const nodes={orpEnabled:{checked:true},orpBoard:{},orpSource:{}};
const tasks=[];
let now=Date.parse('2026-12-14T05:06:00Z');
const ctx=vm.createContext({window:{},Date:class extends Date{static now(){return now;}},
  localStorage:{getItem:()=>JSON.stringify({corner:'tl'})},
  $:id=>nodes[id],fmt:n=>String(n),esc:s=>s,invalidate(){},chartBoxes:[],
  Worker:class{postMessage(data){tasks.push(this);}terminate(){}}
});
const run=code=>vm.runInContext(code,ctx);
for(const file of ['analytics','series','feed','ibkr','orp-board','orp']){
  run(fs.readFileSync(path.join(ui,file+'.js'),'utf8'));
}
const state=run(`const s=active=empty('QQQ.US','live','5m');
  s.chartSession='Overnight'; s.ibkr=true; s.ibReady=true; s.historyAt=Date.now();
  s.ibFeeds=new Map([['QQQ',{daily:[],minutes:s.minutes}]]);
  let table; updateOrpGrid=rows=>{table=rows;};
  s`);
const t=Date.parse('2026-12-14T04:40:00Z'); // 23:40 ET the preceding evening
function bar(t){
  state.minutes.set(t,{t,session:'Overnight',o:600,h:602,l:600,c:601,v:100});
  state.q={trade_session:'Overnight',timestamp:t};
  state.seriesDirty=true;
  run('updateSeries(s)');
}
function row(t,tag){
  return {t,end:t+300000,ext:1,dashboard:[['ORP v7.38.1','QQQ · 夜盘 · 5分'],['本段 VWAP',tag]]};
}
function check(tag){
  run('renderOrpBoard(s,s.bars.at(-1))');
  assert.equal(nodes.orpBoard.hidden,false);
  assert.equal(run('table[1][1]'),tag);
}
assert.equal(run('orpPrefs.corner'),undefined);
bar(t);bar(t+25*60000);
run('syncProbe(s)');
assert.equal(tasks.length,1);
run('renderOrpBoard(s,s.bars.at(-1))');
assert.equal(run('table.length'),13);
tasks[0].onmessage({data:{rows:[row(t,'A')],lines:[]}});
check('A'); // Missing several bars across ET midnight, worker already idle.
assert.match(nodes.orpSource.innerHTML,/23:45 ET/);
assert.match(nodes.orpSource.innerHTML,/保留最近确认值/);
now+=5*60000;
run('syncProbe(s)');
assert.equal(tasks.length,2);
check('A');
tasks[1].onmessage({data:{rows:[],lines:[]}});
check('A');
now+=21000;
run('syncProbe(s)');
assert.equal(tasks.length,3);
tasks[2].onmessage({data:{rows:[row(t,'A'),row(t+25*60000,'B')],lines:[]}});
check('B');
assert.equal(run('confirmedProbe(s,s.bars[0]).dashboard[1][1]'),'A');
run('s.ibRevision=1;syncProbe(s)');
tasks[3].onmessage({data:{rows:[row(t,'A')],lines:[]}});
check('B'); // a truncated refresh cannot roll back the latest readout
run('s.ibRevision=2;syncProbe(s)');
tasks[4].onmessage({data:{error:'test outage'}});
check('B');
assert.match(nodes.orpSource.innerHTML,/test outage/);
assert.equal(run("confirmedProbe(s,{t:s.bars[0].t-300000,session:'Overnight'})"),null);
assert.equal(run("confirmedProbe(s,{t:s.bars[1].t+86400000,session:'Overnight'})"),null);
assert.equal(run("confirmedProbe(s,{t:s.bars[1].t+4*3600000,session:'Pre'})"),null);
assert.equal(run("confirmedProbe(empty('SPY.US','live','5m'),s.bars[1])"),null);
state.period='1m';assert.equal(run('confirmedProbe(s,s.bars[1])'),null);
state.period='5m';nodes.orpEnabled.checked=false;run('renderOrpBoard(s,s.bars[1])');
assert.equal(nodes.orpBoard.hidden,true);
console.log('PASS fixed dashboard, sparse overnight candles, retries, rollover, empty and partial refresh, and history isolation.');
