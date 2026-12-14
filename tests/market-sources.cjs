const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ui=path.join(__dirname,'../ui');
const load=name=>fs.readFileSync(path.join(ui,name),'utf8');
const html=load('index.html');
assert.match(html,/connect-src 'self';/);
for(const [,file] of html.matchAll(/<script src="([^"?]+)/g))assert.ok(fs.existsSync(path.join(ui,file)),file);
const ctx=vm.createContext({window:{},invalidate(){},localStorage:{getItem(){return null;}}});
const run=src=>vm.runInContext(src,ctx);
for(const f of ['analytics.js','series.js','feed.js','option-source.js','ibkr.js','orp.js'])run(load(f));

// Absent open and minute gaps must not substitute the underlying or a different day.
const t=Date.parse('2026-11-23T14:30:00Z');
ctx.bars=[0,1,2,1440,1441].map(i=>({openTime:t+i*60000,closeTime:t+(i+1)*60000,open:100,close:102}));
ctx.verified=[0,2,4].map(i=>({...ctx.bars[i],open:40,close:41}));
const aligned=run('tnxForCashSession(bars,verified)');
assert.equal(aligned[0].open,40);
assert.equal(aligned[2].close,41);
for(const i of [1,3,4])assert.ok(Number.isNaN(aligned[i].close));
assert.equal(aligned[4].openTime,ctx.bars[4].openTime);

(async()=>{
  // Both underlying providers use automatic options. Start only once,
  // even when the same minute is revised or old preferences are present.
  run("const calls=[];rpc=async(method,p)=>calls.push([method,p]);let preferred='',prefs={};const s=active=empty('SOXX.US','live','1m');s.ibkr=true");
  run("liveOptions=async()=>calls.push(['options'])");
  await run('startIbkr(s)');
  run("const packet={kind:'bars',symbol:'SOXX',rows:[[bars[0].openTime,100,102,99,101,40]]};onIbkr(s,packet)");
  assert.equal(run('calls.length'),2);
  assert.equal(run('calls[0][1].chart'),true);
  assert.equal(run('calls[0][0]'),'ibkr.start');
  assert.equal(run('calls[0][1].symbol'),'SOXX');
  run("onIbkr(s,packet);onIbkr(s,packet)");
  assert.equal(run('calls.length'),2);
  assert.equal(run('calls[1][0]'),'options');
  run("s.lbClosed=true;packet.rows[0][4]=102;onIbkr(s,packet)");
  assert.equal(run('s.q.last_done'),102);
  console.log('PASS two broker feeds, automatic options, independent underlying updates and strictly sourced TNX.');
})().catch(e=>{console.error(e);process.exitCode=1;});
