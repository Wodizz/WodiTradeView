const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const context=vm.createContext({localStorage:{getItem(){return null;}}});
const run=src=>vm.runInContext(src,context);
for(const file of ['analytics','series','orp-board','orp']){
  run(fs.readFileSync(path.join(__dirname,'../ui',file+'.js'),'utf8'));
}
const start=Date.parse('2026-11-23T14:30:00Z');
context.bars=[1,2,3,4,5,6,7].map((c,i)=>({t:start+i*60000,c,o:c-1,h:c+1,l:c-1,session:'Intraday'}));
const ema=opts=>run('orpEmaSeries(bars,bars,minute,{...orpPrefs.ema[0],length:3,'+opts+'},Infinity)');
assert.deepEqual([...ema('').values()],[3,3,3,4.5,4.5]);
assert.deepEqual([...ema('wait:false').values()],[1,2,3,3.5,4,4.5,5.75]);
assert.equal(ema('offset:1').get(start+2*60000),undefined);
assert.equal(ema('offset:1').get(start+3*60000),3);
assert.equal(ema('source:"o"').get(start+5*60000),1.5);
assert.equal(ema('source:"hl2"').get(start+5*60000),3.5);
assert.equal(run('orpPrefs.ema[1].length'),21);
assert.equal(run('orpPrefs.openingWaves'),false);
assert.equal(run('orpPrefs.openingWatch711'),false);
run("const r={dayHigh:102,dayLow:99,dayOpen:100,atr20:10,pv:300,weight:3,above:3,bars:3,high:101,up:2,opening:'locked',vixOpen:20};const bar={c:102,h:102,l:101,v:2}");
assert.equal(run("previewDirection(r,bar,'SOXX',19).score"),4);
assert.equal(run("previewDirection(r,bar,'SPY',19).score"),5);
assert.equal(run("previewDirection(r,bar,'SPY',undefined).score"),4);
assert.equal(run("r.frozen"),undefined);
console.log('PASS independent confirmed and developing 3m EMA, source, offset and provisional direction thresholds.');
