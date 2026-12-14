const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const ui=path.join(__dirname,'../ui');
const nodes=new Map();
function $(id){
  if(!nodes.has(id))nodes.set(id,{style:{},addEventListener(){}});
  return nodes.get(id);
}
const strokes=[],labels=[],tags=[];
let points=[];
const g={
  canvas:$('chart'),setTransform(){},clearRect(){},save(){},restore(){},clip(){},rect(){},fillRect(){},
  beginPath(){points=[];},moveTo(x,y){points.push([x,y]);},lineTo(x,y){points.push([x,y]);},
  stroke(){strokes.push({color:this.strokeStyle,width:this.lineWidth,points});},
  measureText(t){return {width:t.length*7};},fillText(text,x,y){labels.push(text);if(/^(?:[↑↓])?(?:收 |ORB|VWAP|Call Wall|Put Wall|Gamma Flip|[+-][\d.]+R )/.test(text))tags.push({text,x,y});},
  setLineDash(){},closePath(){},fill(){}
};
Object.assign(g.canvas,{clientWidth:1000,clientHeight:660,getContext:()=>g});
for(const id of ['orpEnabled','rsiEnabled','macdEnabled','averages','walls','orpTargets'])$(id).checked=true;
$('priceScale').value='levels';
const context=vm.createContext({window:{devicePixelRatio:1},document:{getElementById:$},$,
  compact:String,fmt:String,esc:String,invalidate(){},localStorage:{getItem:()=>null}});
const run=code=>vm.runInContext(code,context);
for(const name of ['analytics','series','levels','indicators','orp-board','orp','chart']){
  run(fs.readFileSync(path.join(ui,name+'.js'),'utf8'));
}
run("const t=Date.parse('2026-11-23T14:30:00Z');"+
    "const bars=Array.from({length:45},(_,i)=>({t:t+i*minute,o:100+i/10,h:101+i/10,l:99+i/10,c:100.5+i/10,v:30,session:'Intraday',sessionDate:Market.day(t)}));"+
    "const active={symbol:'QQQ.US',chartSession:'all',period:'1m',bars,minutes:new Map(bars.map(b=>[b.t,b])),daily:[],q:{timestamp:t+45*minute,trade_session:'Intraday'},mode:'demo'};"+
    "const stats={call:{k:103},put:{k:99},flip:{price:103.01}};"+
    "const line={from:t+30*minute,to:t+55*minute,price:104,color:'#149966'};"+
    "probeJob={s:active,tf:'1',lines:[line,{...line,price:98},{...line,from:t+50*minute,price:105}],"+
    "values:new Map(bars.map((b,i)=>[b.t,{t:b.t,end:b.t+minute,high:102,low:100,vwap:101+i*.01,h5:102,l5:100,opening:i<29?'building':'locked',dashboard:[['test']],marks:[],shapes:i===20?[{label:'BD',price:b.l}]:[]}]))};"+
    "orpPrefs.ema=[{...orpPrefs.ema[0],length:7,frame:5,width:3,color:'#13579b'},{...orpPrefs.ema[1],length:22,frame:3,width:4,color:'#d15151'}];");
function check(expected,{orp=true,walls=true,targets=true}={}){
  strokes.length=labels.length=tags.length=0;
  run('drawChart(active,[],stats)');
  const bottom=run('drawnPrice.bottom');
  const base=new Set(['#202c38','#25313e','#344354','#4dd6b2','#fa8391']);
  const plot=strokes.filter(s=>!base.has(s.color) && s.points.some(([x,y])=>x<1000-148 && y<=bottom));
  const known=['#75aaff','#f3af57','#149966','#74aef8','#e99965','#caa1fe'];
  const overlays=plot.filter(s=>!known.includes(s.color));
  assert.deepEqual(overlays.map(s=>[s.color,s.width]),expected);
  const count=color=>plot.filter(s=>s.color===color).length;
  assert.equal(count('#75aaff'),orp?2:0);
  assert.equal(count('#f3af57'),orp?1:0);
  assert.equal(count('#149966'),targets?2:0);
  for(const color of known.slice(3))assert.equal(count(color),walls?1:0);
  const names=[...(orp?['ORB 上沿 102.00','ORB 下沿 100.00','VWAP 101.44']:[]),
    ...(walls?['Call Wall 103.00','Put Wall 99.00','Gamma Flip 103.01']:[]),
    ...(targets?['+1R 104.00','-1R 98.00']:[])];
  assert.deepEqual(tags.map(t=>t.text).sort(),['收 104.90',...names].sort());
  for(const [i,tag] of tags.entries()){
    assert.ok(tag.x>1000-148 && tag.x<1000);
    assert.ok(tag.y>=14 && tag.y<=bottom+4);
    if(i)assert.ok(tag.y-tags[i-1].y>=16);
  }
  assert.equal(($('maLegend').innerHTML.match(/<span /g)||[]).length,expected.length);
  assert.equal($('maLegend').hidden,!expected.length);
  assert.doesNotMatch($('maLegend').innerHTML,/RSI|DIF|DEA|EMA6|EMA21|VWAP/);
  assert.ok(!labels.some(t=>/EMA6|EMA21|首小时|10:00 OR/.test(t)));
  assert.ok(labels.includes('RSI 14') && labels.includes('MACD'));
}
check([['#13579b',3],['#d15151',4]]);
assert.match($('maLegend').innerHTML,/EMA 5m · 7/);
assert.ok(labels.includes('BD'));
run('showChartFocus(20)');
assert.match($('tooltip').textContent,/RSI14.*\nDIF.*DEA.*\nOR .*VWAP/);
run('const original=orpPrefs.ema;orpPrefs.ema=[original[0],{...original[0],color:"#d15151"}]');
check([['#13579b',3]]);
run('orpPrefs.ema=original');
run('orpPrefs.ema=orpPrefs.ema.map((c,i)=>({...c,enabled:i===1}))');
check([['#d15151',4]]);
run('orpPrefs.ema=orpPrefs.ema.map(c=>({...c,enabled:false}))');
check([]);
$('orpTargets').checked=false;check([],{targets:false});
$('orpTargets').checked=true;
run('readBarTime=t+10*minute');check([],{walls:false});
run('readBarTime=null');$('walls').checked=false;check([],{walls:false});
$('walls').checked=true;$('orpEnabled').checked=false;check([],{orp:false,targets:false});
$('orpEnabled').checked=true;
run('orpPrefs.ema=orpPrefs.ema.map(c=>({...c,enabled:true}));active.period="day"');
check([],{orp:false,targets:false});
console.log('PASS only ORP moving averages, VWAP, ORB, timed R extensions, live option levels and collision-free right-hand price labels.');
