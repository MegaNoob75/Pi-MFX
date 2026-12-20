/* Original lane geometry checks. No browser timing or scoring is simulated. */
const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const sandbox={window:{},document:{readyState:'loading',addEventListener(){}}};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../pigts/web/highway.js'),'utf8'),sandbox);
function context(){const log=[];return new Proxy({log,createLinearGradient(){return {addColorStop(){}};}},{get(t,k){return k in t?t[k]:(...args)=>log.push([k,...args]);},set(t,k,v){t[k]=v;return true;}});}
const plan={settings:{courses:[[40],[45],[50],[55],[59],[64]],capo:0,handedness:'right',notesPerBeat:2},steps:[
 {index:0,note:'E2',targetKind:'note',position:{string:0,fret:0}},
 {index:1,note:'C',targetKind:'chord',chord:'C',positions:[{string:1,fret:3},{string:2,fret:2},{string:3,fret:0}]}]};
const before=JSON.stringify(plan),draw=sandbox.window.pigtsHighway.draw;
let ctx=context(),result=draw(ctx,{plan});
assert.equal(result.drawn,4);assert.ok(ctx.log.some(r=>r[0]==='fillText'&&r[1]==='O'));
assert.ok(ctx.log.some(r=>r[0]==='fillText'&&r[1].includes('waits')));
ctx=context();draw(ctx,{plan,index:1});assert.ok(ctx.log.some(r=>r[0]==='fillText'&&r[1]==='TOGETHER'));
ctx=context();draw(ctx,{plan,hidden:true});assert.ok(!ctx.log.some(r=>r[0]==='roundRect'));
ctx=context();result=draw(ctx,{plan,mode:'timed',quarter:-1,countIn:1});assert.equal(result.timed,true);
assert.ok(ctx.log.some(r=>r[0]==='fillText'&&r[1]==='GET READY · 1'));
assert.equal(JSON.stringify(plan),before,'renderer must not alter the lesson or score');
const right=context(),left=context();draw(right,{plan,index:0});draw(left,{plan:{...plan,settings:{...plan.settings,handedness:'left'}},index:0});
const openX=c=>c.log.filter(r=>r[0]==='roundRect').at(-1)[1];assert.ok(openX(right)<480&&openX(left)>480);
console.log('String lanes: targets, chords, open markers, count-in, recall hiding, handedness and read-only rendering passed.');
