const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
let now=Date.parse('2026-12-18T19:00:00Z'),listener;
const ctx=vm.createContext({
  window:{chrome:{webview:{addEventListener:(_,fn)=>{listener=fn;}}}},
  localStorage:{getItem:()=>null},invalidate(){},setTimeout(fn,ms){if(ms===2800)fn();return 1;},clearTimeout(){},
  Date:class extends Date{static now(){return now;}}
});
const run=code=>vm.runInContext(code,ctx);
for(const name of ['analytics','series','feed','option-source','ibkr','walls']){
  run(fs.readFileSync(path.join(__dirname,'../ui',name+'.js'),'utf8'));
}
const packet=(rows,expiry='20261218',session=0)=>listener({data:{session,batch:[{host:'ibkr',kind:'options',expiry,rows}]}});
const call='SPXW261218C6400000.US',put='SPXW261218P6400000.US';
ctx.call=call;ctx.put=put;
const s=run("const s=active=empty('.SPX.US','live','5m');s.ibkr=true;s.ibOnline=true;s.q.last_done=6400;s");
const ib={symbol:call,last:2.8,t:now,vol:410,oi:0,book:[2.75,3,2.85,7],iv:.15,delta:0,gamma:.03};
const lb={symbol:call,last_done:2.5,timestamp:now,volume:390,open_interest:90,implied_volatility:.17,contract_multiplier:100};
const calls=[];
ctx.mock=async(method,params)=>{
  calls.push([method,params]);
  switch(method){
    case 'ibkr.window':return {dates:['20261218'],expiry:'20261218',total:2,rows:[[call,6400,'C'],[put,6400,'P'],['SPX261218C6400000.US',6400,'C']]};
    case 'initialize':return true;
    case 'quote.option_chain_expiry_date_list':return ['2026-12-18'];
    case 'quote.option_chain_info_by_date':return [{symbol:call,strike_price:6400,direction:'C'},{symbol:put,strike_price:6400,direction:'P'}];
    case 'quote.option_quote':return params.symbols.map(symbol=>({...lb,symbol}));
    case 'quote.calc_indexes':return params.symbols.map(symbol=>({symbol,delta:-.51,gamma:.025,open_interest:21}));
    case 'quote.subscribe':return {subscribed:params.symbols.map(symbol=>({symbol,fields:params.fields}))};
    case 'ibkr.oi':return [['SPXW261221C6400000.US',6400,'C',400],['SPXW261221P6400000.US',6400,'P',null]];
    default:throw Error(method);
  }
};
run('rpc=mock');
(async()=>{
  const win=await run("optionWindow(s,'',6400,1,1)");
  assert.equal(win.rows.length,2);
  assert.deepEqual(calls.map(c=>c[0]),['ibkr.window']);
  ctx.win=win;
  packet([ib]); // messages can be queued in the same host batch as the RPC reply
  run("s.expiry=win.date;s.rows=win.rows;s.lookup=new Map(s.rows.map(r=>[r.symbol,r]));s.watchSymbols=[call,put];initOptionSources(s);flushIbPackets(s)");
  const c=s.lookup.get(call),p=s.lookup.get(put);
  assert.equal(c.oi,0);assert.equal(c.delta,0);
  assert.equal(c.last,2.8);
  assert.equal(c.providers.book,'IBKR');
  await run("ensureLongbridge(s); fetchOptions(s,true)");
  assert.deepEqual(Array.from(calls.find(c=>c[0]==='quote.option_quote')[1].symbols),[put]);
  assert.deepEqual(Array.from(calls.find(c=>c[0]==='quote.calc_indexes')[1].symbols),[put]);
  assert.equal(p.last,2.5);assert.equal(p.providers.last,'长桥');
  assert.equal(run('feedName(s)'),'IBKR + 长桥');
  packet([{...ib,iv:null,gamma:null}]);
  await run('fetchOptions(s,true)');
  assert.equal(c.iv,.17);assert.equal(c.gamma,.025);assert.equal(c.delta,0);
  assert.equal(c.oi,0);assert.equal(c.vol,410);assert.equal(c.last,2.8);
  run("push(s,{method:'quote.depth',params:{symbol:call,bids:[{price:2,volume:1}],asks:[{price:3,volume:1}]}})");
  assert.equal(s.books.get(call).at(-1).bid,2.75);
  packet([{...ib,last:99}],'20261219');
  packet([{...ib,last:99}],'20261218',1);
  packet([{...ib,symbol:'SPX261218C6400000.US',last:99}]);
  assert.equal(c.last,2.8);
  run("push(s,{method:'quote.trades',params:{symbol:call,trades:[{price:2.8,volume:500,timestamp:Date.now()}]}})");
  packet([{...ib,trades:[[now,2.8,500]]}]);
  assert.equal(s.events.length,1);assert.equal(s.events[0].provider,'IBKR');
  packet([{symbol:call}]); // permission loss or delayed data
  assert.equal(c.oi,90);assert.equal(c.providers.last,'长桥');
  assert.equal(s.books.get(call).at(-1).bid,2);
  packet([ib]);assert.equal(c.iv,.15);assert.equal(c.providers.last,'IBKR');
  now+=94000;
  run("syncOptionRow(s,s.lookup.get(call))");
  assert.equal(c.providers.book,'长桥');assert.equal(c.providers.gamma,'长桥');
  packet([{...ib,t:now}]);
  assert.equal(c.providers.book,'IBKR');
  run("s.wallAnchor=6400;s.wallResult={dates:['2026-12-21']}");
  const extra=await run("cachedWallExpiry(s,'2026-12-21',1)");
  assert.deepEqual(Array.from(extra,r=>r.oi),[400,21]);
  assert.deepEqual(Array.from(calls.at(-1)[1].symbols),['SPXW261221P6400000.US']);
  run('dropIbOptions(s)');
  assert.equal(c.iv,.17);assert.equal(c.oi,90);
  assert.equal(c.providers.book,'长桥');
  assert.equal(run('feedName(s)'),'长桥');
  calls.length=0;
  const backup=await run("optionWindow(s,'',6400,1,1)");
  assert.equal(backup.rows.length,2);
  assert.ok(!calls.some(c=>c[0].startsWith('ibkr.')));
  assert.equal(s.q.last_done,6400);
  // Exercise the normal startup/refresh path. A fully covered IB window
  // does not even initialize the backup. The same window survives an outage.
  calls.length=0;
  ctx.ready=async(method,params)=>{
    const reply=await ctx.mock(method,params);
    if(method==='ibkr.window'){
      const sample={...ib,t:now,trades:[[now,2.8,3]]};
      packet([sample,{...sample,symbol:put}]);
    }
    return reply;
  };
  const second=run("const second=active=empty('.SPX.US','live','5m');second.ibkr=second.ibOnline=true;second.q.last_done=6400;rpc=ready;second");
  await run("liveOptions(second,'',1,1)");
  assert.deepEqual(calls.map(x=>x[0]),['ibkr.window']);
  assert.equal(run('feedName(second)'),'IBKR');
  run('dropIbOptions(second)');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run('feedName(second)'),'长桥');
  assert.equal(second.lookup.get(call).last,2.5);
  assert.ok(calls.some(x=>x[0]==='quote.option_quote'));
  await run("second.ibOnline=true;second.recoverOptions()");
  assert.equal(run('feedName(second)'),'IBKR');
  assert.equal(second.lookup.get(call).last,2.8);
  assert.equal(second.q.last_done,6400);
  // An offline gateway must leave the ordinary Longbridge startup intact.
  calls.length=0;
  await run("const third=active=empty('.SPX.US','live','5m');third.q.last_done=6400;rpc=mock;liveOptions(third,'',1,1)");
  assert.ok(!calls.some(x=>x[0].startsWith('ibkr.')));
  assert.equal(run("third.lookup.get(put).iv"),.17);
  assert.equal(run("third.lookup.get(call).mult"),100);
  console.log('PASS IB preference per contract/field, zeroes, delayed/absent/stale fallback, recovery, SPXW, combined tape and other expiries.');
})().catch(e=>{console.error(e);process.exitCode=1;});
