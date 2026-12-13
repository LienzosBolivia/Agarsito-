const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function setup(){
 let now=0,sequence=0,allowed=true,starts=0,ends=0;const jobs=new Map(),observers=[];
 const schedule=(fn,delay)=>{jobs.set(++sequence,{at:now+delay,fn});return sequence;};
 const cancel=id=>jobs.delete(id);
 function advance(ms){const end=now+ms;while(true){const next=[...jobs].filter(([,j])=>j.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;now=next[1].at;jobs.delete(next[0]);next[1].fn();}now=end;}
 class Events{
  constructor(){this.listeners={};}
  addEventListener(type,fn){(this.listeners[type]??=[]).push(fn);}
  emit(type,target,props={}){const e={type,target,button:0,pointerId:1,clientX:100,clientY:20,preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;},...props};for(const fn of this.listeners[type]||[]){fn(e);if(e.stopped)break;}return e;}
 }
 const view=new Events();view.setTimeout=schedule;view.getComputedStyle=()=>({direction:'ltr'});
 const doc=new Events();doc.defaultView=view;doc.visibilityState='visible';
 const root=new Events();root.ownerDocument=doc;const inputs=[];root.querySelectorAll=()=>inputs;root.contains=target=>inputs.includes(target);
 function input(id){const el={id,value:'50',min:'0',max:'100',step:'1',dataset:{},disabled:false,attributes:{},
  matches:()=>true,closest:()=>null,removeAttribute(name){delete this.attributes[name];},setAttribute(name,value){this.attributes[name]=value;},
  focus(){if(doc.activeElement && doc.activeElement!==this)root.emit('focusout',doc.activeElement);doc.activeElement=this;},
  setPointerCapture(id){this.pointer=id;},hasPointerCapture(id){return this.pointer===id;},releasePointerCapture(){this.pointer=undefined;},
  getBoundingClientRect:()=>({width:227}),dispatchEvent(e){root.emit(e.type,this);}
 };inputs.push(el);return el;}
 const a=input('a'),b=input('b');
 const c=vm.createContext({Event:class{constructor(type){this.type=type;}},clearTimeout:cancel,MutationObserver:class{constructor(fn){observers.push(fn);}observe(){}},console});
 vm.runInContext(fs.readFileSync('slider-hold.js','utf8'),c);
 const controller=c.installSliderHoldControls(root,{canEdit:()=>allowed,onStart:()=>starts++,onEnd:()=>ends++});
 return {root,view,doc,a,b,input,controller,advance,observers,get starts(){return starts;},get ends(){return ends;},deny(){allowed=false;}};
}
test('tap and swipe never edit; a 2-second hold unlocks without jumping',()=>{
 const s=setup();const {root,view,a}=s;
 assert.equal(a.dataset.sliderLocked,'true');root.emit('pointerdown',a);s.advance(100);view.emit('pointerup',a);s.advance(2500);
 assert.equal(a.value,'50');assert.equal(s.controller.unlocked,undefined);
 root.emit('pointerdown',a);root.emit('pointermove',a,{clientX:150});s.advance(2500);assert.equal(s.controller.unlocked,undefined);
 root.emit('pointerdown',a);s.advance(1999);assert.equal(s.controller.unlocked,undefined);s.advance(1);
 assert.equal(s.controller.unlocked,a);assert.equal(a.value,'50');
 root.emit('pointermove',a,{clientX:150});assert.equal(a.value,'75');assert.equal(s.starts,1);
 root.emit('pointermove',a,{clientX:160});assert.equal(s.starts,1);view.emit('pointerup',a);assert.equal(s.ends,1);
 s.advance(3999);assert.equal(s.controller.unlocked,a);s.advance(1);assert.equal(s.controller.unlocked,undefined);assert.equal(a.dataset.sliderLocked,'true');
});
test('only one slider unlocks; changing controls requires another hold',()=>{
 const s=setup(),{root,view,a,b}=s;
 root.emit('pointerdown',a);s.advance(2000);root.emit('pointermove',a,{clientX:120});view.emit('pointerup',a);
 root.emit('pointerdown',b);assert.equal(a.dataset.sliderLocked,'true');assert.equal(s.controller.unlocked,undefined);
 s.advance(2000);assert.equal(s.controller.unlocked,b);assert.equal(b.value,'50');assert.equal(a.dataset.sliderLocked,'true');
 root.emit('pointermove',a,{pointerId:2,clientX:180});assert.equal(a.value,'60');
 view.emit('pointercancel',b);assert.equal(s.controller.unlocked,undefined);
});
test('disabled, hidden, blur, cancelled gesture and new controls stay protected',()=>{
 const s=setup(),{root,view,a}=s;
 root.emit('pointerdown',a);a.disabled=true;s.observers[0]();s.advance(2500);assert.equal(s.controller.unlocked,undefined);
 a.disabled=false;root.emit('pointerdown',a);s.advance(2000);view.emit('blur',a);assert.equal(s.controller.unlocked,undefined);
 const c=s.input('dynamic-brush');s.observers[0]();assert.equal(c.dataset.sliderLocked,'true');
 root.emit('pointerdown',a);view.emit('pointercancel',a);s.advance(2000);assert.equal(s.controller.unlocked,undefined);
 s.deny();root.emit('pointerdown',a);s.advance(2000);assert.equal(s.controller.unlocked,undefined);
});
test('keyboard adjustment requires holding Space or Enter, then relocks',()=>{
 const s=setup(),{root,a}=s;
 root.emit('keydown',a,{key:'ArrowRight'});assert.equal(a.value,'50');
 root.emit('keydown',a,{key:' '});s.advance(200);root.emit('keyup',a,{key:' '});s.advance(2200);assert.equal(s.controller.unlocked,undefined);
 root.emit('keydown',a,{key:'Enter'});s.advance(2000);root.emit('keyup',a,{key:'Enter'});assert.equal(s.controller.unlocked,a);
 root.emit('keydown',a,{key:'ArrowRight'});root.emit('keyup',a,{key:'ArrowRight'});assert.equal(a.value,'51');assert.equal(s.starts,1);assert.equal(s.ends,1);
 root.emit('keydown',a,{key:'Escape'});assert.equal(s.controller.unlocked,undefined);
});
