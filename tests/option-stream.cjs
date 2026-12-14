const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = vm.createContext({window: {}, invalidate() {}});
const run = code => vm.runInContext(code, ctx);
for (const name of ['analytics.js', 'feed.js']) {
  run(fs.readFileSync(path.join(__dirname, '../ui', name), 'utf8'));
}

async function main() {
  run(`active=empty('QQQ.US','live','1m');
    const s=active, yesterday=Date.parse('2026-11-27T18:15:00Z'), today=Date.parse('2026-11-30T13:15:00Z');
    s.rows=['C','P'].map(symbol=>({symbol,mult:100,side:symbol,k:657}));
    const [call,put]=s.rows;
    s.lookup=new Map(s.rows.map(r=>[r.symbol,r]));s.watchSymbols=['C'];
    const ack={quote:new Set(),trades:new Set(),depth:new Set()};
    let partial=true,requested=[];
    rpc=async(method,{symbols,fields})=>{
      if(method==='quote.option_quote')return [{symbol:'C',last_done:2,timestamp:yesterday,volume:10}];
      const field=fields[0];requested.push([field,symbols.join(',')]);
      for(const symbol of symbols)if(!(partial && symbol==='P'))ack[field].add(symbol);
      return {subscribed:[...ack[field]].map(symbol=>({symbol,fields})),quotes:[]};
    };`);
  await run('subscribeOptions(s)');
  assert.equal(run('s.quoteSymbols.size'), 1);
  assert.equal(run('s.monitored.size'), 1);
  assert.equal(run('s.depthSymbols.size'), 1);
  assert.match(run("s.warnings['期权报价']"), /未获订阅确认/);
  run('partial=false;requested=[]');
  await run('subscribeOptions(s)');
  assert.equal(run('JSON.stringify(requested)'), '[["quote","P"],["depth","P"]]');
  assert.equal(run('s.quoteSymbols.size'), 2);
  await assert.rejects(run('fetchOptions(s,false)'), /1\/2/);
  run(`push(s,{method:'quote.updated',params:{symbol:'C',last_done:2,timestamp:yesterday,volume:10}});
    push(s,{method:'quote.depth',params:{symbol:'C',bids:[{position:1,price:2.5,volume:7}],asks:[]}});
  `);
  assert.equal(run('s.latestOptionTime'), run('yesterday'));
  assert.ok(run('s.lastOptionPacket > yesterday'));
  assert.equal(run("s.books.get('C').at(-1).bid"), 2.5);
  run("orderBook(s,'C',{bids:[{position:3,price:2.2,volume:5}],asks:[{position:1,price:3,volume:1}]})");
  assert.equal(run("s.depth.get('C').bids.get(3).p"), 2.2);
  run("orderBook(s,'C',{bids:[{position:1,price:0,volume:0}]})");
  assert.equal(run("s.books.get('C').at(-1).bid"), undefined);
  assert.equal(run("s.depth.get('C').bids.has(2)"), false);
  assert.equal(run("s.depthSymbols.size"), 2);
  run(`push(s,{method:'quote.updated',params:{symbol:'C',last_done:4,timestamp:today,trade_session:'Pre',volume:1}});
    push(s,{method:'quote.trades',params:{symbol:'C',trades:[{timestamp:today,price:4.1,volume:3,trade_session:'Pre'}]}});
    optionQuote(s,call,{timestamp:today,last_done:3},'snapshot');
    optionQuote(s,call,{timestamp:yesterday,last_done:2,volume:10},'snapshot');
  `);
  assert.equal(run('call.last'), 4.1);
  assert.equal(run('call.t'), run('today'));
  assert.equal(run('call.vol'), 10);
  assert.equal(run("call.volumeDay"), '2026-11-27');
  assert.equal(run("Market.stats([{side:'C',vol:10,volumeDay:'2026-11-27'},{side:'P',vol:5,volumeDay:'2026-11-30'}],657,'2026-11-30').vol"), null);
  assert.equal(run('s.lastTickTime'), run('today'));
  run("optionQuote(s,put,{timestamp:yesterday,last_done:1,pre_market_quote:{timestamp:today,last_done:3.5}},'snapshot')");
  assert.equal(run('put.priceSession'), 'Pre');
  assert.equal(run('put.last'), 3.5);
  run("s.closed=true;push(s,{method:'quote.updated',params:{symbol:'P',last_done:10,timestamp:today+1000}})");
  assert.equal(run('put.last'), 3.5);
  console.log('PASS confirmed coverage, retry, partial snapshots, old initial push, book receipt, per-session volume, timestamp ordering and disconnect.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
