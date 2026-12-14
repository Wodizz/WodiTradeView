const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const sent=[];
let receive,clock=1000,nextId=0;
const timers=new Map();
const ctx=vm.createContext({
  Date:class extends Date{static now(){return clock;}},
  setTimeout(fn,ms){timers.set(++nextId,{at:clock+ms,fn});return nextId;},
  clearTimeout(id){timers.delete(id);},
  window:{chrome:{webview:{postMessage(m){if(m.action==='request')sent.push({...m,at:clock});},addEventListener(_,fn){receive=fn;}}}}
});
const run=s=>vm.runInContext(s,ctx);
run(fs.readFileSync(path.join(__dirname,'../ui/feed.js'),'utf8'));
function advance(to){
  while(true){
    const first=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
    if(!first || first[1].at>to)break;
    const [id,t]=first;timers.delete(id);clock=t.at;t.fn();
  }
  clock=to;
}
function reply(m){receive({data:{session:m.session,batch:[{id:m.id,result:[]}]}});}
(async()=>{
  const tasks=run("Array.from({length:12},(_,i)=>rpc('quote.calc_indexes',{symbols:['S'+i],indexes:['delta','gamma']}))");
  advance(2000);assert.equal(sent.length,5);
  for(const m of sent.slice())reply(m);
  advance(3000);assert.equal(sent.length,10);
  for(const m of sent.slice(5,10))reply(m);
  advance(4000);for(const m of sent.slice(10))reply(m);
  await Promise.all(tasks);
  assert.equal(sent.length,12);
  assert.equal(run('greekRequestCount()'),12);
  for(let i=1;i<sent.length;i++)assert.ok(sent[i].at-sent[i-1].at>=105);
  const switched=Promise.allSettled(run("Array.from({length:8},()=>rpc('quote.quote',{}))"));
  run('reset()');const count=sent.length;advance(5000);
  assert.equal(sent.length,count);
  assert.ok((await switched).every(r=>r.status==='rejected'));
  console.log('PASS market RPC spacing, concurrent cap, actual Greeks send count, and queued request cancellation on view switch.');
})().catch(e=>{console.error(e);process.exitCode=1;});
