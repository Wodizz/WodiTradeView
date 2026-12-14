const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const context = vm.createContext({window: {}, invalidate() {}});
const run = code => vm.runInContext(code, context);
for (const file of ['analytics.js', 'feed.js']) {
  run(fs.readFileSync(path.join(__dirname, '../ui', file), 'utf8'));
}

async function testGreeks() {
  run(`active = empty('QQQ.US', 'live', '1m');
    active.rows = Array.from({length: 504}, (_, i) => ({symbol: 'S' + i}));
    active.lookup = new Map(active.rows.map(r => [r.symbol, r]));
    var symbols = [...active.lookup.keys()];
    var simulate = 'full';
    rpc = async (method, {symbols: batch}) => {
      if (simulate === 'fail' || (simulate === 'partial' && batch[0] === 'S500')) throw Error('timeout');
      return batch.map(symbol => ({symbol, delta: 0.5, gamma: 0.02}));
    };`);
  await run('refreshGreeks(active, symbols)');
  assert.equal(run('active.greekFresh'), 504);
  await run('refreshGreeks(active, symbols)');
  assert.equal(run('active.greekCached'),504);
  assert.equal(run('active.greekFresh'),0);
  run("greekCache.clear(); simulate = 'partial'");
  await run('refreshGreeks(active, symbols)');
  assert.equal(run('active.greekFresh'), 500);
  assert.equal(run("active.lookup.get('S500').gamma"), null);
  assert.match(run('active.warnings.Greeks'), /部分更新/);
  run("greekCache.clear(); simulate = 'fail'; active.greekTime = 12345");
  await run('refreshGreeks(active, symbols)');
  assert.equal(run('active.greekTime'), 12345);
  assert.ok(run('active.greekAttempt > active.greekTime'));
  assert.equal(run('active.greekFresh'), 0);
  assert.equal(run("active.lookup.get('S0').gamma"), 0.02);
  run("simulate = 'full'");
  await run('refreshGreeks(active, symbols)');
  assert.equal(run('active.warnings.Greeks'), undefined);
  assert.equal(run('active.greekFresh'), 504);
  run("greekCache.clear(); var hits=0; rpc=async()=>{hits++;throw Error('301606 request rate limit')}");
  await run('refreshGreeks(active,symbols)');
  assert.match(run('active.warnings.Greeks'),/长桥返回限流/);
  assert.equal(run('hits'),1);
  await run('refreshGreeks(active,symbols)');
  assert.equal(run('hits'),1);
  assert.equal(run("greekRateLimit(Error('301604 permission denied'))"),false);
  assert.equal(run("greekRateLimit(Error('本机等待长桥响应超时'))"),false);

}

function testVolume() {
  run(`var bars = Array.from({length: 22}, (_, i) => ({
    session: 'Intraday', sessionDate: '2026-11-30', v: i === 20 ? 20 : 10
  }));`);
  assert.equal(run('Market.volumeRatio(bars)'), 2);
  run("bars[0].session = 'Pre'");
  assert.equal(run('Market.volumeSample(bars).count'), 19);
  assert.equal(run('Market.volumeRatio(bars)'), null);
  run("bars[0].session = 'Intraday'; bars[0].sessionDate = '2026-11-27'");
  assert.equal(run('Market.volumeRatio(bars)'), null);
  run("bars[0].sessionDate = '2026-11-30'; bars[7].v = null");
  assert.equal(run('Market.volumeSample(bars).count'), 19);
}

testGreeks().then(() => {
  testVolume();
  console.log('PASS Greeks batch failure, timestamps, recovery, same-session volume baseline and missing samples.');
}).catch(error => { console.error(error); process.exitCode = 1; });
