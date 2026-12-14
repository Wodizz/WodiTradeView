const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ctx=vm.createContext({window:{},invalidate(){}});
const run=code=>vm.runInContext(code,ctx);
for(const file of ['analytics.js','feed.js'])run(fs.readFileSync(path.join(__dirname,'../ui',file),'utf8'));

(async()=>{
  run(`const s=active=empty('.SPX.US','live','5m'),date='2026-12-18';
    s.q.last_done=7401;
    const c={symbol:'SPXW261218C7400000.US',expiry_date:date,direction:'Call',strike_price:7400};
    const mixed=[c,c,{...c,symbol:'SPX261218C7400000.US'},
      {...c,symbol:'SPXW261217C7400000.US'},{...c,direction:'Put'},{...c,strike_price:7410}];
    let requested;
    rpc=async(method,p)=>{
      if(method==='quote.option_chain_info_by_date')return [];
      requested=p.symbols;return mixed;
    };`);
  const found=await run("spxwWindow(s,date,3)");
  assert.equal(found.length,1);
  assert.equal(found[0].symbol,'SPXW261218C7400000.US');
  assert.equal(run('requested.length'),6);
  run("rpc=async()=>[]");
  assert.equal((await run("spxwWindow(s,date,3)")).length,0);
  run(`s.rows=selectContracts([c],7401,3).rows;
    const r=s.rows[0],time=Date.parse('2026-12-18T19:00:00Z');
    s.lookup.set(r.symbol,r);s.watchSymbols=[r.symbol];s.ibkr=true;
    rpc=async(method,p)=>{
      if(method==='quote.option_quote')return [{...c,open_interest:400,contract_multiplier:100,
        implied_volatility:.165,timestamp:time,last_done:8.1,volume:42}];
      if(method==='quote.calc_indexes')return [{symbol:c.symbol,delta:.55,gamma:.021}];
      if(method==='quote.subscribe')return {subscribed:[{symbol:c.symbol,fields:p.fields}]};
      throw Error('Unexpected request '+method);
    };`);
  await run('fetchOptions(s,true)');
  assert.equal(run('r.iv'),.165);
  assert.equal(run('r.oi'),400);
  assert.equal(run('s.greekFresh'),1);
  await run('subscribeOptions(s)');
  assert.equal(run('s.monitored.size'),1);
  run(`push(s,{method:'quote.depth',params:{symbol:r.symbol,bids:[{price:8,volume:10}],asks:[{price:8.2,volume:12}]}});
    push(s,{method:'quote.trades',params:{symbol:r.symbol,trades:[{timestamp:time+1000,price:9,volume:120}]}});
    push(s,{method:'quote.updated',params:{symbol:s.symbol,timestamp:time+1000,last_done:9999}});`);
  assert.equal(run('s.q.last_done'),7401);
  assert.equal(run('s.books.get(r.symbol).at(-1).bid'),8);
  await run('fetchOptions(s,false)');
  assert.equal(run('r.last'),9);
  assert.equal(run('s.events[0].premium'),108000);
  console.log('PASS SPXW expiry, direct lookup, Longbridge snapshot/Greeks, trades and isolation of the IBKR underlying.');
})().catch(e=>{console.error(e);process.exitCode=1;});
