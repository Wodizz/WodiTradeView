const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
let listener,redraws=0;
const context=vm.createContext({
  window:{chrome:{webview:{addEventListener(_,fn){listener=fn;}}}},localStorage:{getItem(){return null;}},
  invalidate(){redraws++;},console
});
const run=src=>vm.runInContext(src,context);
for(const file of ['analytics','series','feed','ibkr','orp-board','orp']){
  run(fs.readFileSync(path.join(__dirname,'../ui',file+'.js'),'utf8'));
}
const start=Date.parse('2026-11-23T14:30:00Z');
const s=run("active=Object.assign(empty('SOXX.US','live','5m'),{ibkr:true,ibFeeds:new Map()})");
function send(kind,fields={},session=0){listener({data:{session,batch:[{host:'ibkr',kind,symbol:'SOXX',...fields}]}});}
const rows=Array.from({length:60},(_,i)=>[start+i*60000,100+i,102+i,99+i,101+i,20]);
send('bars',{rows},1);
assert.equal(s.minutes.size,0);
send('connected');
send('bars',{daily:true,rows:[[start-3*86400000,95,100,90,97,800]]});
send('bars',{rows});
send('ready');
assert.equal(s.q.last_done,160);
assert.equal(s.q.prev_close,97);
assert.equal(s.q.volume,1200);
assert.equal(s.ibReady,true);
assert.equal(s.daily.length,2);
send('bars',{rows:[[start+59*60000,159,167,157,166,38]],update:true});
assert.equal(s.q.volume,1218);
assert.equal(s.minutes.size,60);
assert.equal(s.daily.at(-1).c,166);
assert.equal(s.q.last_done,166);
const halves=run("probeBars(ibRows(active,'SOXX','30'),'30',active.q.timestamp+minute)");
assert.equal(halves[0].high,131);
assert.equal(halves[1].high,167);
assert.equal(run("cashHours(probeBars(ibRows(active,'SOXX','30'),'30',active.q.timestamp+minute))[0].close"),166);
assert.equal(run("probeBars(ibRows(active,'SOXX','5'),'5',active.q.timestamp)").length,11);
assert.equal(run("ibRows(active,'VIX','1')").length,0);
assert.equal(run("ibSession(Date.parse('2026-11-27T18:00:00Z'))"),'Post');
send('bars',{symbol:'VIX',rows:[[start,17,18,16,17,null]]});
assert.equal(s.q.last_done,166);
assert.equal(run("ibRows(active,'VIX','1')[0].v"),null);
run("updateSeries(active)");
assert.equal(s.bars.at(-1).c,166);
run("active.minutes.delete(active.bars[0].t+minute)");
assert.equal(run("ibRows(active,'SOXX','5')[0].t"),start+300000);
send('missing',{symbol:'TNX',code:162});
assert.match(s.warnings['IB TNX'],/162/);
assert.ok(redraws>0);
console.log('PASS IBKR session fencing, references, cumulative updates, daily close, half days, incomplete cash buckets and permission errors.');
