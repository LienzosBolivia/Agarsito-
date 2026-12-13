const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function setup(options={}){
 let time=0,next=0,allowed=true,starts=[],ends=[],painted=[];const timers=new Map(),observers=[];
 const schedule=(fn,delay)=>{timers.set(++next,{at:time+delay,fn});return next;};
 function advance(ms){const end=time+ms;while(true){const job=[...timers].filter(([,j])=>j.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!job)break;time=Math.max(time,job[1].at);timers.delete(job[0]);job[1].fn();}time=end;}
 class Events{
  constructor(){this.events={};}
  addEventListener(type,fn,options){(this.events[type]??=[]).push({fn,capture:options===true || !!options?.capture});}
  fire(type,target,props={}){
   const event={type,target,isTrusted:true,cancelable:true,button:0,pointerId:1,pointerType:'mouse',clientX:100,clientY:20,
    preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;},...props};
   const list=this.events[type]||[];
   for(const item of list.filter(x=>x.capture)){item.fn(event);if(event.stopped)return event;}
   if(type==='input' && inputs.includes(target))painted.push([target.id,target.value]);
   for(const item of list.filter(x=>!x.capture)){item.fn(event);if(event.stopped)break;}
   return event;
  }
 }
 const view=new Events();view.setTimeout=schedule;view.clearTimeout=id=>timers.delete(id);view.performance={now:()=>time};
 const doc=new Events();doc.defaultView=view;doc.visibilityState='visible';
 const root=new Events(),inputs=[];root.ownerDocument=doc;root.contains=input=>inputs.includes(input);root.querySelectorAll=()=>inputs;
 function input(id){const style={values:{},setProperty(k,v){this.values[k]=v;}};
  const value={id,type:'range',value:'50',min:'0',max:'100',step:'1',dataset:{},disabled:false,style,parentElement:{},
   matches:selector=>selector==='input[type="range"]',closest:()=>null,removeAttribute(){},setAttribute(){}};
  inputs.push(value);return value;
 }
 const a=input('a'),b=input('b');
 const c=vm.createContext({Date,MutationObserver:class{constructor(fn){observers.push(fn);}observe(){}}});
 vm.runInContext(fs.readFileSync('slider-hold.js','utf8'),c);
 const control=c.installSliderHoldControls(root,{canEdit:()=>allowed,onStart:input=>starts.push([input.id,input.value]),onEnd:input=>{ends.push([input.id,input.value]);options.onEnd?.();}});
 const native=(input,value)=>{input.value=String(value);return root.fire('input',input);};
 const done=input=>root.fire('change',input);
 return {root,view,doc,a,b,control,native,done,advance,elapse:ms=>{time+=ms;},starts,ends,painted,observers,input,deny(){allowed=false;}};
}
const finger=(id,x=100,y=20)=>({identifier:id,clientX:x,clientY:y});
test('native input remains usable: a short touch is blocked, an unlocked native edit reaches the app',()=>{
 const s=setup(),{root,view,a}=s;
 const down=root.fire('pointerdown',a);assert.equal(down.prevented,undefined,'Native dragging must receive pointerdown');
 s.native(a,90);assert.equal(a.value,'50');assert.equal(s.painted.length,0);
 view.fire('pointerup',a);s.advance(2500);assert.equal(s.control.unlocked,undefined);
 root.fire('pointerdown',a);s.advance(2000);assert.equal(s.control.unlocked,a);
 const event=s.native(a,70);assert.equal(event.stopped,undefined);assert.equal(a.value,'70');assert.deepEqual(s.painted,[['a','70']]);
 assert.deepEqual(s.starts,[['a','50']],'Undo snapshots the previous value, not the native proposal');
 s.done(a);assert.deepEqual(s.ends,[['a','70']]);s.advance(4000);assert.equal(s.control.unlocked,undefined);
 s.native(a,90);assert.equal(a.value,'70');
});
test('a phone with suspended timers unlocks from elapsed time on native input',()=>{
 const s=setup(),{root,a}=s;
 const start=root.fire('touchstart',a,{changedTouches:[finger(7)]});assert.equal(start.prevented,undefined);
 s.elapse(2200);assert.equal(a.dataset.sliderHolding,'true');
 s.native(a,80);assert.equal(s.control.unlocked,a);assert.equal(a.value,'80');assert.deepEqual(s.starts,[['a','50']]);
 assert.equal(a.dataset.sliderHolding,'false');assert.equal(a.dataset.sliderLocked,'false');
});
test('a completed hold can unlock on release even when no timer or move was delivered',()=>{
 const s=setup(),{root,view,a}=s;
 root.fire('touchstart',a,{changedTouches:[finger(7)]});s.elapse(2300);
 view.fire('touchend',a,{changedTouches:[finger(7)]});assert.equal(s.control.unlocked,a);
 root.fire('touchstart',a,{changedTouches:[finger(8)]});s.native(a,85);assert.equal(a.value,'85');
 s.done(a);view.fire('touchend',a,{changedTouches:[finger(8)]});s.advance(4000);assert.equal(s.control.unlocked,undefined);
});
test('the direct mode always restores native controls without a hold and preserves undo callbacks',()=>{
 const s=setup();s.control.setDirectMode(true);assert.equal(s.control.directMode,true);
 for(const input of [s.a,s.b]){assert.equal(input.dataset.sliderLocked,'false');assert.equal(input.style.values['pointer-events'],'auto');}
 s.root.fire('pointerdown',s.a);s.native(s.a,80);s.done(s.a);
 s.root.fire('pointerdown',s.b);s.native(s.b,30);s.done(s.b);s.advance(10000);
 assert.equal(s.a.value,'80');assert.equal(s.b.value,'30');assert.deepEqual(s.starts,[['a','50'],['b','50']]);assert.equal(s.ends.length,2);
 s.control.setDirectMode(false);assert.equal(s.a.dataset.sliderLocked,'true');s.native(s.a,90);assert.equal(s.a.value,'80');
});
test('only one range accepts native changes; another finger must complete its own hold',()=>{
 const s=setup(),{root,view,a,b}=s;
 root.fire('touchstart',a,{changedTouches:[finger(1)]});s.advance(2000);s.native(a,70);s.done(a);
 root.fire('touchstart',b,{changedTouches:[finger(2)]});assert.equal(s.control.unlocked,undefined);
 s.native(a,90);s.native(b,95);assert.equal(a.value,'70');assert.equal(b.value,'50');
 view.fire('touchend',a,{changedTouches:[finger(1)]});s.advance(2000);assert.equal(s.control.unlocked,b);
 s.native(b,80);s.done(b);view.fire('touchend',b,{changedTouches:[finger(2)]});s.advance(4000);assert.equal(s.control.unlocked,undefined);
});
test('compatibility pointer and touch starts do not restart the two-second clock',()=>{
 const s=setup(),{root,view,a}=s;
 root.fire('pointerdown',a,{pointerType:'touch',pointerId:3});s.advance(500);
 root.fire('touchstart',a,{changedTouches:[finger(9)]});view.fire('pointercancel',a,{pointerType:'touch',pointerId:3});
 s.advance(1500);assert.equal(s.control.unlocked,a);s.native(a,80);assert.equal(a.value,'80');
});
test('native vertical scrolling is not prevented and cannot complete a hold',()=>{
 const s=setup(),{root,view,a}=s;
 root.fire('touchstart',a,{changedTouches:[finger(1,100,100)]});s.advance(500);
 const move=view.fire('touchmove',a,{changedTouches:[finger(1,100,50)]});assert.equal(move.prevented,undefined);
 s.advance(3000);view.fire('touchend',a,{changedTouches:[finger(1,100,50)]});s.native(a,90);
 assert.equal(a.value,'50');assert.equal(s.control.unlocked,undefined);assert.equal(s.starts.length,0);
});
test('history synchronization cancels pending holds and rejects stale native values after undo',()=>{
 const s=setup(),{root,a}=s;
 root.fire('touchstart',a,{changedTouches:[finger(1)]});s.advance(2000);s.native(a,70);s.done(a);
 s.control.lock();a.value='0';s.control.sync();s.native(a,70);assert.equal(a.value,'0');
 root.fire('touchstart',a,{changedTouches:[finger(2)]});s.elapse(1000);s.control.sync();s.elapse(3000);s.native(a,70);assert.equal(a.value,'0');
 root.fire('touchstart',a,{changedTouches:[finger(3)]});s.advance(2000);s.native(a,10);assert.equal(a.value,'10');assert.deepEqual(s.starts.at(-1),['a','0']);
});
test('native keyboard edits are blocked until a hold; timer starvation also works on key release',()=>{
 const s=setup(),{root,a}=s;
 assert.equal(root.fire('keydown',a,{key:'ArrowRight'}).prevented,true);
 root.fire('keydown',a,{key:' '});s.elapse(2200);root.fire('keyup',a,{key:' '});assert.equal(s.control.unlocked,a);
 assert.equal(root.fire('keydown',a,{key:'ArrowRight'}).prevented,undefined);
 s.native(a,51);s.done(a);assert.equal(a.value,'51');s.advance(4000);
 assert.equal(root.fire('keydown',a,{key:'ArrowRight'}).prevented,true);
});
test('busy controls remain protected, new controls start locked, and relocking survives callback failure',()=>{
 const s=setup({onEnd(){throw Error('save failed');}}),{root,a}=s;
 const c=s.input('dynamic');s.observers[0]();s.native(c,90);assert.equal(c.value,'50');
 a.disabled=true;root.fire('pointerdown',a);s.advance(3000);assert.equal(s.control.unlocked,undefined);
 a.disabled=false;root.fire('pointerdown',a);s.advance(2000);s.native(a,70);
 assert.throws(()=>s.control.lock(),/save failed/);assert.equal(s.control.unlocked,undefined);assert.equal(a.dataset.sliderLocked,'true');
 s.control.setDirectMode(true);s.deny();s.native(a,90);assert.equal(a.value,'70');
});
test('repeated native touch cycles relock correctly without losing the next edit',()=>{
 const s=setup(),{root,view,a}=s;
 for(let i=0;i<3;i++){
  root.fire('touchstart',a,{changedTouches:[finger(i)]});s.advance(2000);s.native(a,60+i*10);s.done(a);
  view.fire('touchend',a,{changedTouches:[finger(i)]});root.fire('focusout',a);assert.equal(s.control.unlocked,a);
  s.advance(4000);assert.equal(s.control.unlocked,undefined);s.native(a,95);assert.equal(a.value,String(60+i*10));
 }
 assert.equal(s.starts.length,3);assert.equal(s.ends.length,3);
});
