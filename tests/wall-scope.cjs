const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const ctx=vm.createContext({invalidate(){}}),run=code=>vm.runInContext(code,ctx);
for(const f of ['analytics.js','walls.js'])run(fs.readFileSync(path.join(__dirname,'../ui',f),'utf8'));
const value=code=>JSON.parse(JSON.stringify(run(code)));
async function settle(){await new Promise(resolve=>setImmediate(resolve));}
(async()=>{
  // Weekends, year rollover, sparse expiries and the inclusive last day.
  const calendar=['2026-12-31','2026-12-28','2027-01-03','2027-01-04','2027-01-26','2027-01-27','2026-12-24','2026-12-31'];
  ctx.calendar=calendar;
  assert.deepEqual(value("wallDates(calendar,'2026-12-28',1)"),['2026-12-28']);
  assert.deepEqual(value("wallDates(calendar,'2026-12-28',7)"),['2026-12-28','2026-12-31','2027-01-03']);
  assert.deepEqual(value("wallDates(calendar,'2026-12-28',30)"),['2026-12-28','2026-12-31','2027-01-03','2027-01-04','2027-01-26']);
  assert.deepEqual(value("wallDates(['2027-03-19','2027-03-20'],'2027-03-13',7)"),['2027-03-19']);
  run(`let active={mode:'demo',q:{timestamp:'2026-11-24T02:00:00Z'},dates:['2026-11-25','2026-11-23','2026-11-24','2026-11-24'],expiry:'2026-11-24',wallAnchor:101,chainTime:1};
    function legs(prefix,c,p){return [{k:100,oi:c,side:'C',symbol:prefix+'C1'},{k:102,oi:50,side:'C',symbol:prefix+'C2'},{k:102,oi:p,side:'P',symbol:prefix+'P'}]}
    const chain={'2026-11-23':legs('A',90,10),'2026-11-24':legs('B',2,35),'2026-11-25':legs('D',5,100)};
    active.rows=chain[active.expiry];
    let calls=0;active.demoWallRows=d=>{calls++;return chain[d]};function nearStrikeWindow(rows){return {rows}}
    function preview(n){return currentWalls(active,n,41)}`);
  run('preview(1)');await settle();
  assert.deepEqual(value('preview(1).used'),['2026-11-23']);
  assert.deepEqual(value('preview(1).call'),{k:100,oi:90});
  run('preview(7)');await settle();
  assert.deepEqual(value('preview(7).used'),['2026-11-23','2026-11-24','2026-11-25']);
  assert.deepEqual(value('preview(7).call'),{k:102,oi:150});
  assert.deepEqual(value('preview(7).put'),{k:102,oi:145});
  assert.equal(run('calls'),2);
  assert.equal(run("summedWalls([[chain['2026-11-23'][0],chain['2026-11-23'][0]]],101).call.oi"),90);
  run("active.rows[0].oi=null;active.chainTime++;preview(7)");await settle();
  assert.equal(run('preview(7).call'),null);assert.deepEqual(value('preview(7).missing'),['2026-11-24']);
  run("active.q.timestamp='2026-11-26T15:00:00Z'");
  assert.deepEqual(value('preview(1).dates'),[]);assert.match(run('preview(1).status'),/无当天/);
  run("active.q.timestamp='2026-11-23T16:00:00Z';preview(7);preview(1)");await settle();
  assert.equal(run('active.wallResult.days'),1);
  run(`active={mode:'live',symbol:'QQQ.US',wallAnchor:101,wallResult:{dates:['D']}};
    const contracts=Array.from({length:15},(_,k)=>({k:k+90,symbol:'x'+k,side:'C',oi:null}));
    function selectContracts(){return {rows:contracts.map(r=>({...r}))}}
    let batches=[],blocked=true;
    async function rpc(method,params){
      if(method==='quote.option_chain_info_by_date')return [];
      batches.push(params.symbols.slice());
      if(blocked && batches.length===2)throw Error('301607 Too many option securities request within one minute');
      return params.symbols.map(symbol=>({symbol,open_interest:2}));
    }`);
  await assert.rejects(run("cachedWallExpiry(active,'D',41)"),/301607/);
  assert.equal(run("active.wallCache.get('D').rows.filter(r=>r.oi===2).length"),12);
  await assert.rejects(run("cachedWallExpiry(active,'D',41)"),/分钟限额/);
  assert.equal(run('batches.length'),2);
  run('wallRetryAfter=0;blocked=false');
  await run("cachedWallExpiry(active,'D',41)");
  assert.deepEqual(value('batches[2]'),['x12','x13','x14']);
  console.log('PASS Eastern session date, strict 0DTE, cross-expiry strike sums, missing OI, deduplication, cache reuse and switch races.');
})().catch(e=>{console.error(e);process.exitCode=1;});
