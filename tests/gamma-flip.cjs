const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const ctx=vm.createContext({});
for(const f of ['analytics','levels'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../ui/'+f+'.js'),'utf8'),ctx);
const now=Date.parse('2026-11-30T15:30:00Z'),exp='2026-12-04',iv=.3;
const legs=[{k:99,oi:100,mult:100,iv,side:'P'},{k:101,oi:100,mult:100,iv,side:'C'}];
const calc=(r,t=now)=>vm.runInContext('gammaFlip('+JSON.stringify(r)+',100,"'+exp+'",'+t+')',ctx);
const years=(Date.parse(exp+'T21:00:00Z')-now)/(365*86400000);
assert.ok(Math.abs(calc(legs).price-Math.sqrt(99*101)*Math.exp(-iv*iv*years/2))<1e-6);
assert.ok(!calc([legs[0]]).price);
assert.equal(calc([legs[0],{...legs[0],side:'C'}]).count,0);
assert.equal(calc([{...legs[0],k:101,oi:25},legs[1]]).count,0);
assert.ok(!calc(legs,Date.parse('2026-12-05T00:00:00Z')).price);
console.log('PASS analytical root, missing side, flat profile, no crossing and expired options.');

